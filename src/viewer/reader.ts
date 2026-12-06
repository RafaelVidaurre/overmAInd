import { storage } from "../storage-format.js";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Run, Session, Visit, Workflow } from "../model.js";
import type {
  RunDTO,
  RunStatus,
  RunSummaryDTO,
  SessionDTO,
  VisitDTO,
  WorkflowDTO,
} from "./dto.js";
import { workflowDTO } from "./layout.js";

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_LIMIT = 200;

const clip = (text: string, max: number) =>
  text.length > max ? text.slice(0, max - 1) + "…" : text;

const openVisit = (run: Run) =>
  run.visits.filter((v) => !v.superseded).at(-1) ?? undefined;

function stepOf(session: Session, run: Run, visit: Visit) {
  return session.definitions[run.file]?.steps.find((s) => s.id === visit.step);
}

function currentWait(visit: Visit | undefined) {
  const wait = visit && !visit.ended ? visit.waits?.at(-1) : undefined;
  return wait && !wait.until ? wait : undefined;
}

function ownerLabel(visit: Visit): string | null {
  const label = visit.owner?.label.trim();
  return label ? clip(label, 80) : null;
}

function runStatus(session: Session, run: Run): RunStatus {
  if (run.superseded) return "superseded";
  if (run.outputs) return "finished";
  if (session.cancelled) return "cancelled";
  if (session.displaced?.length) return "blocked";
  const visit = openVisit(run);
  if (!visit || visit.ended) return session.blocked ? "blocked" : "active";
  if (currentWait(visit)) return "waiting";
  const step = stepOf(session, run, visit);
  if (step?.check && session.blocked) return "blocked";
  return "active";
}

function liveRuns(session: Session) {
  return Object.values(session.runs).filter(
    (r) => !r.superseded && !r.outputs,
  );
}

function sessionStatus(session: Session): RunStatus {
  const root = session.runs[session.id];
  if (root.outputs || (session.finished && !session.cancelled))
    return "finished";
  if (session.cancelled) return "cancelled";
  if (session.displaced?.length || session.blocked) return "blocked";
  // Only agent work can wait. The tree is waiting when none of its open agent
  // visits is ready to be worked on.
  let waiting = false;
  for (const run of liveRuns(session)) {
    const visit = openVisit(run);
    if (!visit || visit.ended) continue;
    const step = stepOf(session, run, visit);
    if (step?.call || step?.fork || step?.check) continue;
    if (!currentWait(visit)) return "active";
    waiting = true;
  }
  return waiting ? "waiting" : "active";
}

function depth(session: Session, run: Run) {
  let n = 0;
  for (let r = run; r.parent && session.runs[r.parent]; r = session.runs[r.parent])
    n++;
  return n;
}

function blockedKind(session: Session): SessionDTO["blocked"] {
  if (session.finished) return null;
  if (session.displaced?.length) return "handoff";
  if (!session.blocked) return null;
  if (session.blocked.startsWith("Automatic advance yielded")) return "limit";
  for (const run of liveRuns(session)) {
    const visit = openVisit(run);
    if (visit && !visit.ended && visit.checkErrors?.length) return "check";
  }
  return "other";
}

function visitDTO(visit: Visit, n: number): VisitDTO {
  const wait = currentWait(visit);
  return {
    n,
    step: visit.step,
    title: visit.title,
    started: visit.started,
    ended: visit.ended ?? null,
    outcome: visit.outcome ?? null,
    next: visit.ended ? (visit.next ?? null) : null,
    superseded: Boolean(visit.superseded),
    owner: ownerLabel(visit),
    waiting: wait ? { reason: clip(wait.reason, 280), since: wait.since } : null,
    waits: visit.waits?.length ?? 0,
    checkFailures: visit.checkErrors?.length ?? 0,
    children: [...visit.children],
  };
}

function runDTO(session: Session, run: Run): RunDTO {
  const status = runStatus(session, run);
  const parent = run.parent ? session.runs[run.parent] : undefined;
  const at = parent?.visits.findIndex((v) => v.children.includes(run.id));
  return {
    id: run.id,
    parent: run.parent ?? null,
    workflow: run.file,
    status,
    waitReason:
      status === "waiting"
        ? clip(currentWait(openVisit(run))?.reason ?? "", 280)
        : null,
    parentVisit: at !== undefined && at >= 0 ? at + 1 : null,
    start: typeof run.start === "string" ? run.start : null,
    visits: run.visits.map((v, i) => visitDTO(v, i + 1)),
  };
}

function summary(session: Session): RunSummaryDTO {
  const root = session.runs[session.id];
  const flow = session.definitions[root.file];
  const live = liveRuns(session);
  const current = session.finished
    ? []
    : live
        .map((run) => ({ run, visit: openVisit(run) }))
        // A call or fork visit only follows its children; list the work.
        .filter(({ run, visit }) => {
          if (!visit || visit.ended) return false;
          const step = stepOf(session, run, visit);
          return !step?.call && !step?.fork;
        })
        .sort((a, b) => depth(session, b.run) - depth(session, a.run))
        .map(({ run, visit }) => ({
          run: run.id,
          workflow: run.file,
          step: visit!.step,
          title: visit!.title,
        }));
  return {
    id: session.id,
    workflow: root.file,
    title: flow?.title ?? root.file,
    status: sessionStatus(session),
    created: session.created,
    updated: session.updated,
    finished: session.finished ?? null,
    current,
    runs: Object.values(session.runs).filter((r) => !r.superseded).length,
    activeRuns: session.finished ? 0 : live.length,
  };
}

function sessionDTO(session: Session, focus: string): SessionDTO {
  const workflows: Record<string, WorkflowDTO> = {};
  for (const run of Object.values(session.runs)) {
    const flow: Workflow | undefined = session.definitions[run.file];
    if (flow && !workflows[run.file]) workflows[run.file] = workflowDTO(flow);
  }
  return {
    root: session.id,
    focus,
    created: session.created,
    updated: session.updated,
    finished: session.finished ?? null,
    status: sessionStatus(session),
    blocked: blockedKind(session),
    runs: Object.values(session.runs).map((r) => runDTO(session, r)),
    workflows,
  };
}

// Opens the project's run database strictly read-only. A missing database is
// an empty project: the viewer never creates state.
export class RunReader {
  private db: DatabaseSync | undefined;

  constructor(readonly path: string) {}

  private connection() {
    if (this.db) return this.db;
    if (!existsSync(this.path)) return undefined;
    const db = new DatabaseSync(this.path, { readOnly: true });
    db.exec("PRAGMA query_only=1; PRAGMA busy_timeout=5000;");
    this.db = db;
    return db;
  }

  /** Changes whenever another connection commits to the database. */
  version(): string {
    const db = this.connection();
    if (!db) return "absent";
    const row = db.prepare("PRAGMA data_version").get();
    return String(row?.data_version ?? 0);
  }

  list(): RunSummaryDTO[] {
    const db = this.connection();
    if (!db) return [];
    const rows = storage.read(db, () => db
      .prepare(
        `SELECT body FROM sessions ORDER BY finished IS NOT NULL, updated DESC LIMIT ?`,
      )
      .all(LIST_LIMIT)) ?? [];
    const out: RunSummaryDTO[] = [];
    for (const row of rows) {
      try {
        out.push(summary(JSON.parse(row.body as string)));
      } catch {
        // A record this version cannot read is skipped rather than exposed.
      }
    }
    return out;
  }

  session(id: string): SessionDTO | undefined {
    if (!RUN_ID.test(id)) return undefined;
    const db = this.connection();
    if (!db) return undefined;
    const row = storage.read(db, () => db
      .prepare(
        "SELECT body FROM sessions JOIN run_ids ON sessions.id = run_ids.root WHERE run_ids.id = ?",
      )
      .get(id));
    if (!row) return undefined;
    const session: Session = JSON.parse(row.body as string);
    if (!session.runs[id]) return undefined;
    return sessionDTO(session, id);
  }

  close() {
    this.db?.close();
    this.db = undefined;
  }
}
