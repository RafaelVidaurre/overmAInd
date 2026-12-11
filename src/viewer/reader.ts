import { allowedToolUrl } from "../extensions.js";
import { askedPublications, changeable, openDecision, reviewItems, type ReviewItem } from "../decisions.js";
import { registry, type ReviewKind } from "../extensions.js";
import { publicationMetadata, publicId } from "../publications.js";
import { prose } from "./prose.js";
import { descriptors, previewFor, artifactContent } from "./results.js";
import { storage } from "../storage-format.js";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { digest, type Run, type Session, type Visit, type Workflow } from "../model.js";
import type {
  RunDTO,
  RunStatus,
  RunCheckoutDTO,
  RunSummaryDTO,
  SessionDTO,
  VisitDTO,
  WorkflowDTO,
} from "./dto.js";
import { workflowDTO } from "./layout.js";
import { type Checkout, checkouts } from "./checkouts.js";

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_LIMIT = 200;

const clip = (text: string, max: number) =>
  text.length > max ? text.slice(0, max - 1) + "…" : text;

const openVisit = (run: Run) =>
  run.visits.filter((v) => !v.superseded).at(-1) ?? undefined;

/** The outcomes a person may switch their answer to, with what each means. */
function changeOptions(step: ReturnType<typeof stepOf>) {
  return step ? { change: step.outcomes.map((name) => ({ name, ...(step.outcomeNotes?.[name] && { note: clip(step.outcomeNotes[name], 280) }) })) } : {};
}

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

function reviewDTO(db: DatabaseSync, project: string, run: Run, n: number, visit: Visit, kindId: string): NonNullable<VisitDTO["decision"]>["review"] {
  let kind: ReviewKind | undefined;
  try {
    kind = registry(project).reviews.get(kindId);
  } catch {
    kind = undefined;
  }
  if (!kind) return { kind: kindId, label: kindId, unavailable: true, verdicts: [], items: [] };
  const items = reviewItems(db, askedPublications(visit), kind.items);
  const content = (item: ReviewItem, index: number) => "/api/runs/" + run.id + "/visits/" + n + "/attachments/" + item.publication + "/" + index + "/content";
  return {
    kind: kindId,
    label: kind.label,
    verdicts: kind.verdicts,
    items: items.map((item) => {
      const still = publicationMetadata(db, (visit.publications ?? []).find((r) => publicId(r.receipt) === item.publication)!.receipt)?.artifacts.findIndex((a) => a.role === "preview" && a.mediaType.startsWith("image/"));
      const views = item.views.map((v) => {
        // A picture is its own still; a model or clip uses the tool's still when it supplied one.
        const preview = v.mediaType.startsWith("image/") ? v.index : still;
        return { label: clip(v.label, 120), mediaType: v.mediaType, url: content(item, v.index), ...(preview !== undefined && preview >= 0 && { preview: content(item, preview) }) };
      });
      return { id: item.id, title: clip(item.title, 160), ...views[0], label: clip(item.label, 120), ...(views.length > 1 && { views }) };
    }),
  };
}

/** The images a visit's questions show, found by `publication/slot`. */
function figuresOf(db: DatabaseSync, run: Run, n: number, visit: Visit) {
  return (ref: string) => {
    const [owner, slot] = ref.split("/");
    const shown = (visit.publications ?? []).find((r) => r.relation === "shown" && publicId(r.receipt).startsWith(owner));
    const data = shown && publicationMetadata(db, shown.receipt);
    const index = data ? data.artifacts.findIndex((a) => a.slot === slot) : -1;
    const art = data?.artifacts[index];
    const kind: "image" | "model" | "audio" | "video" | null = art?.mediaType.startsWith("image/") ? "image" : art?.mediaType === "model/gltf-binary" ? "model" : art?.mediaType.startsWith("audio/") ? "audio" : art?.mediaType.startsWith("video/") ? "video" : null;
    if (!art || !kind) return null;
    return { src: "/api/runs/" + run.id + "/visits/" + n + "/attachments/" + publicId(shown!.receipt) + "/" + index + "/content", label: clip(art.label, 120), kind, size: art.size };
  };
}

function decisionDTO(db: DatabaseSync, project: string, session: Session, run: Run, n: number, visit: Visit): VisitDTO["decision"] {
  const wait = openDecision(visit);
  const step = wait && stepOf(session, run, visit);
  if (!wait || !step || step.call || step.fork || step.check) return undefined;
  return {
    asked: wait.since,
    question: wait.question ? prose(wait.question, figuresOf(db, run, n, visit)) : null,
    outcomes: step.outcomes.map((name) => ({ name, ...(step.outcomeNotes?.[name] && { note: clip(step.outcomeNotes[name], 280) }) })),
    ...(wait.review && { review: reviewDTO(db, project, run, n, visit, wait.review) }),
  };
}

function answerReviewDTO(db: DatabaseSync, project: string, visit: Visit) {
  const review = visit.answer?.review;
  if (!review) return undefined;
  let verdicts: ReviewKind["verdicts"] = [];
  try {
    verdicts = registry(project).reviews.get(review.kind)?.verdicts ?? [];
  } catch {}
  // Answers name items by file or by publication, whichever the kind judged when it was answered.
  const receipts = askedPublications(visit);
  const items = new Map([...reviewItems(db, receipts), ...reviewItems(db, receipts, "publications")].map((i) => [i.id, i]));
  return {
    kind: review.kind,
    items: review.items.map((j) => ({
      label: clip(items.get(j.id)?.label ?? j.id, 120),
      verdict: j.verdict,
      verdictLabel: verdicts.find((v) => v.name === j.verdict)?.label ?? j.verdict,
      comment: j.comment,
    })),
  };
}

function visitDTO(db: DatabaseSync, project: string, session: Session, run: Run, visit: Visit, n: number, canAct: boolean): VisitDTO {
  const wait = currentWait(visit);
  const transfer = !visit.ended && !visit.owner && !visit.superseded ? visit.transfers?.at(-1) : undefined;
  const url = canAct && wait?.action && allowedToolUrl(project, wait.action.url);
  const action = url && wait?.action ? { url, label: clip(wait.action.label, 80) } : undefined;
  return {
    n,
    attachmentCount: new Set(visit.publications?.filter((ref) => ref.relation !== "shown").map((ref) => ref.receipt)).size,
    attachmentRevision: visit.publications?.length ? digest(visit.publications).slice(0, 16) : undefined,
    thumbnail: previewFor(db, run.id, n, visit),
    step: visit.step,
    title: visit.title,
    started: visit.started,
    ended: visit.ended ?? null,
    outcome: visit.outcome ?? null,
    next: visit.ended ? (visit.next ?? null) : null,
    superseded: Boolean(visit.superseded),
    owner: ownerLabel(visit),
    claimedSince: visit.owner?.since,
    released: transfer && !transfer.to ? { from: clip(transfer.from, 80), at: transfer.at } : undefined,
    waiting: wait ? { reason: clip(wait.reason, 280), since: wait.since, approval: wait.kind === "approval" || undefined, processing: wait.kind === "processing" || undefined, action } : null,
    decision: canAct ? decisionDTO(db, project, session, run, n, visit) : undefined,
    answer: visit.answer
      ? {
          outcome: visit.answer.outcome,
          words: visit.answer.words,
          via: visit.answer.via,
          relay: visit.answer.relay && clip(visit.answer.relay, 120),
          at: visit.answer.at,
          review: answerReviewDTO(db, project, visit),
          ...(visit.answer.replaces && { replaced: { outcome: visit.answer.replaces.outcome, at: visit.answer.replaces.at } }),
          // The person may still change it: what they can choose instead.
          ...(changeable(session, run, visit) && changeOptions(stepOf(session, run, visit))),
          question: (() => {
            const asked = visit.waits?.findLast((w) => w.until === visit.answer!.at)?.question;
            return asked ? prose(asked, figuresOf(db, run, n, visit)) : undefined;
          })(),
        }
      : undefined,
    waits: visit.waits?.length ?? 0,
    checkFailures: visit.checkErrors?.length ?? 0,
    children: [...visit.children],
  };
}

function callOrigin(session: Session, run: Run) {
  const parent = run.parent ? session.runs[run.parent] : undefined;
  if (!parent) return null;
  const at = parent.visits.findIndex((v) => v.children.includes(run.id));
  if (at < 0) return null;
  const visit = parent.visits[at];
  const step = stepOf(session, parent, visit);
  const index = visit.children.indexOf(run.id);
  // The runner starts fork branches by sorted name and per-item calls in input order.
  const detail = step?.fork ? Object.keys(step.fork).sort()[index] : step?.each ? `Item ${index + 1}` : null;
  return { visit: at + 1, title: detail ? `${visit.title} · ${detail}` : visit.title };
}

function runDTO(db: DatabaseSync, project: string, session: Session, run: Run): RunDTO {
  const status = runStatus(session, run);
  const origin = callOrigin(session, run);
  return {
    id: run.id,
    name: run.name,
    parent: run.parent ?? null,
    workflow: run.file,
    status,
    waitReason:
      status === "waiting"
        ? clip(currentWait(openVisit(run))?.reason ?? "", 280)
        : null,
    parentVisit: origin?.visit ?? null,
    callTitle: origin?.title ?? null,
    start: typeof run.start === "string" ? run.start : null,
    visits: run.visits.map((v, i) => visitDTO(db, project, session, run, v, i + 1, status === "waiting" && !v.superseded && !session.finished)),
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
          callTitle: callOrigin(session, run)?.title ?? null,
        }));
  return {
    id: session.id,
    workflow: root.file,
    name: root.name,
    title: flow?.title ?? root.file,
    status: sessionStatus(session),
    created: session.created,
    updated: session.updated,
    finished: session.finished ?? null,
    current,
    runs: Object.values(session.runs).filter((r) => !r.superseded).length,
    activeRuns: session.finished ? 0 : live.length,
    attachmentCount: new Set(Object.values(session.runs).flatMap((run) =>
      run.visits.flatMap((v) => (v.publications ?? []).filter((p) => p.relation !== "shown").map((p) => p.receipt)))).size,
  };
}

function sessionDTO(db: DatabaseSync, project: string, session: Session, focus: string): SessionDTO {
  const workflows: Record<string, WorkflowDTO> = {};
  for (const run of Object.values(session.runs)) {
    const flow: Workflow | undefined = session.definitions[run.file];
    if (flow && !workflows[run.file])
      workflows[run.file] = workflowDTO(flow, (file) => session.definitions[file]);
  }
  const runs = Object.values(session.runs).map((r) => runDTO(db, project, session, r));
  // A call displays its own children's evidence even when the run was opened
  // at the root. Preserve the source visit so inspection opens that attempt.
  const byId = new Map(runs.map((r) => [r.id, r]));
  type Preview = { thumbnail: NonNullable<VisitDTO["thumbnail"]>; at: string };
  const previews = new Map<string, Preview | undefined>();
  const newest = (a: Preview | undefined, b: Preview | undefined) => b && (!a || b.at >= a.at) ? b : a;
  const collect = (run: RunDTO): Preview | undefined => {
    if (previews.has(run.id)) return previews.get(run.id);
    previews.set(run.id, undefined);
    let latest: Preview | undefined;
    for (const visit of run.visits) {
      let childPreview: Preview | undefined;
      for (const id of visit.children) {
        const child = byId.get(id);
        if (child && child.status !== "superseded") childPreview = newest(childPreview, collect(child));
      }
      const own = visit.thumbnail && { thumbnail: visit.thumbnail, at: visit.ended ?? visit.started };
      const visible = own ?? childPreview;
      if (visible) visit.thumbnail = visible.thumbnail;
      if (!visit.superseded) latest = newest(latest, visible);
    }
    previews.set(run.id, latest);
    return latest;
  };
  for (const run of runs) collect(run);
  return {
    root: session.id,
    focus,
    created: session.created,
    updated: session.updated,
    finished: session.finished ?? null,
    status: sessionStatus(session),
    blocked: blockedKind(session),
    runs,
    workflows,
  };
}

// Opens the project's run database strictly read-only. A missing database is
// an empty project: the viewer never creates state.
export class RunReader {
  private db: DatabaseSync | undefined;

  constructor(readonly path: string, private readonly project = "") {}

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

  private withRun<T>(id: string, read: (db: DatabaseSync, session: Session, run: Run) => T): T | undefined {
    if (!RUN_ID.test(id)) return;
    const db = this.connection();
    if (!db) return;
    return storage.read(db, () => {
      const row = db.prepare(
        "SELECT body FROM sessions JOIN run_ids ON sessions.id = run_ids.root WHERE run_ids.id = ?",
      ).get(id);
      if (!row) return;
      const session: Session = JSON.parse(String(row.body));
      const run = session.runs[id];
      if (run) return read(db, session, run);
    });
  }

  session(id: string) {
    return this.withRun(id, (db, session) => sessionDTO(db, this.project, session, id));
  }

  locate(id: string, n: number) {
    return this.withRun(id, (_db, session, run) => {
      const visit = run.visits[n - 1];
      if (visit) return { root: session.id, visit: visit.id };
    });
  }

  attachments(id: string, n: number) {
    return this.withRun(id, (db, _session, run) => {
      const visit = run.visits[n - 1];
      if (visit) return { attachments: descriptors(db, this.project, id, n, visit.publications ?? [], _session) };
    });
  }

  content(id: string, n: number, resultId: string, slot: number | "thumbnail", head: boolean, range?: string) {
    return this.withRun(id, (db, _session, run) => {
      const visit = run.visits[n - 1];
      if (visit) return artifactContent(db, visit.publications ?? [], resultId, slot, head, range);
    });
  }

  close() {
    this.db?.close();
    this.db = undefined;
  }
}

const named = (checkout: Checkout): RunCheckoutDTO => ({
  folder: checkout.folder,
  branch: checkout.branch,
  current: checkout.current,
});

/**
 * The runs of every checkout of the project's repository. A run belongs to
 * the checkout that started it, so each worktree has its own database; this
 * reads each one read-only and lists them together, each run naming its
 * checkout. Checkouts are looked up again every few seconds, so a new
 * worktree's runs appear and a removed one's disappear without a restart.
 */
export class ProjectRuns {
  private readers = new Map<string, { checkout: Checkout; reader: RunReader }>();
  private checked = -Infinity;

  constructor(
    private readonly project: string,
    private readonly databaseFor: (checkout: string) => string,
    private readonly find: (project: string) => Checkout[] = checkouts,
    private readonly refreshMs = 5000,
  ) {}

  private all() {
    const now = performance.now();
    if (now - this.checked >= this.refreshMs) {
      this.checked = now;
      const found = this.find(this.project);
      const keep = new Set(found.map((c) => c.path));
      for (const [path, entry] of this.readers)
        if (!keep.has(path)) {
          entry.reader.close();
          this.readers.delete(path);
        }
      const next = new Map<string, { checkout: Checkout; reader: RunReader }>();
      for (const checkout of found) {
        const known = this.readers.get(checkout.path);
        next.set(checkout.path, { checkout, reader: known?.reader ?? new RunReader(this.databaseFor(checkout.path), checkout.path) });
      }
      this.readers = next;
    }
    return [...this.readers.values()];
  }

  /** Changes when any checkout's runs change, or a checkout comes or goes. */
  version(): string {
    return this.all()
      .map(({ checkout, reader }) => {
        try {
          return checkout.path + "=" + reader.version();
        } catch (error) {
          if (checkout.current) throw error;
          return checkout.path + "=unreadable";
        }
      })
      .join("|");
  }

  list(): RunSummaryDTO[] {
    const all = this.all();
    // One checkout needs no label: the page reads as it always has.
    const label = all.length > 1;
    const runs: RunSummaryDTO[] = [];
    for (const { checkout, reader } of all) {
      let listed: RunSummaryDTO[];
      try {
        listed = reader.list();
      } catch (error) {
        // Another checkout's unreadable storage never hides this one's runs.
        if (checkout.current) throw error;
        continue;
      }
      for (const run of listed) runs.push(label ? { ...run, checkout: named(checkout) } : run);
    }
    runs.sort((a, b) => Number(a.finished !== null) - Number(b.finished !== null) || (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0));
    return runs.slice(0, LIST_LIMIT);
  }

  private first<T>(read: (reader: RunReader, checkout: Checkout, several: boolean) => T | undefined): T | undefined {
    const all = this.all();
    for (const { checkout, reader } of all) {
      try {
        const found = read(reader, checkout, all.length > 1);
        if (found !== undefined) return found;
      } catch (error) {
        if (checkout.current) throw error;
      }
    }
    return undefined;
  }

  session(id: string): SessionDTO | undefined {
    return this.first((reader, checkout, several) => {
      const found = reader.session(id);
      return found && several ? { ...found, checkout: named(checkout) } : found;
    });
  }

  attachments(id: string, n: number) {
    return this.first((reader) => reader.attachments(id, n));
  }

  /** Where a visit lives: its checkout, root run and visit ID, for commands that act on it. */
  locate(id: string, n: number) {
    return this.first((reader, checkout) => {
      const found = reader.locate(id, n);
      return found && { ...found, checkout: checkout.path };
    });
  }

  content(id: string, n: number, resultId: string, slot: number | "thumbnail", head: boolean, range?: string) {
    return this.first((reader) => reader.content(id, n, resultId, slot, head, range));
  }

  close() {
    for (const { reader } of this.readers.values()) reader.close();
    this.readers.clear();
  }
}
