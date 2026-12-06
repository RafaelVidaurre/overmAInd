import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  digest,
  Problem,
  requireThat,
  type Session,
  type Visit,
} from "./model.js";
import { worklist } from "./frontier.js";
import { view } from "./run.js";

export function assertOwner(visit: Visit, key?: string): asserts key is string {
  if (!key || !visit.owner || visit.owner.digest !== digest(key))
    throw new Problem(
      "CLAIM_REQUIRED",
      "This visit needs its current claim. Inspect status or resume available work.",
    );
}

export function recordFor(s: Session, id: string): Visit {
  for (const run of Object.values(s.runs)) {
    if (run.superseded) continue;
    const visit = run.visits.find((v) => v.id === id && !v.superseded);
    if (visit) return visit;
  }
  throw new Problem(
    "STALE_VISIT",
    "That visit was replaced. Use resume for current work.",
  );
}

function receipt(s: Session, visit: Visit, key: string) {
  return {
    ...view(s, s.id, visit.id),
    claim: key,
    command: ["done", s.id, visit.id, "--claim", key],
  };
}

function transfer(visit: Visit, note: string, to?: string) {
  requireThat(
    note.trim(),
    "Supply --note describing the handoff and any work already performed.",
  );
  (visit.transfers ??= []).push({
    at: new Date().toISOString(),
    from: visit.owner!.label,
    to,
    note,
  });
  delete visit.owner;
}

function continuationKey(previous: string, id: string) {
  return createHmac("sha256", previous).update(id).digest("hex");
}

// A definition edit can invalidate a claim while its agent is still working.
// Keep that assignment visible until that same capability checks in, or an
// operator takes over the exact ownership generation they observed.
export function acknowledgeEdit(
  s: Session,
  opts: { claim?: string; takeover?: string; note?: string; agent?: string },
  submittedVisit?: string,
) {
  const match = s.displaced?.findIndex((ref) => {
    const v = s.runs[ref.run].visits.find((v) => v.id === ref.visit)!;
    return (
      (!submittedVisit || v.id === submittedVisit) &&
      (Boolean(opts.takeover && opts.takeover === v.owner!.epoch) ||
        Boolean(opts.claim && digest(opts.claim) === v.owner!.digest))
    );
  });
  if (match === undefined || match < 0) return false;
  const [ref] = s.displaced!.splice(match, 1);
  const visit = s.runs[ref.run].visits.find((v) => v.id === ref.visit)!;
  transfer(visit, opts.note || "Acknowledged workflow revision", opts.agent);
  return true;
}

export interface Acquire {
  agent?: string;
  visit?: string;
  claim?: string;
  takeover?: string;
  note?: string;
}

// Called inside the same immediate SQLite transaction as advancement. A
// continuation is derived from its predecessor so a lost reply can be retried
// without writing a usable capability into history or issuing a second grant.
export function acquire(
  s: Session,
  options: Acquire,
  previous?: { visit: Visit; key: string },
) {
  if (s.displaced?.length && !s.finished) return view(s);
  const work = worklist(s);
  const target = options.takeover
    ? work.find((w) => w.visit.owner?.epoch === options.takeover)?.visit.id
    : options.visit;
  if (options.takeover && !target)
    throw new Problem(
      "STALE_OWNER",
      "The observed ownership has changed. Inspect the run before taking over.",
    );
  const label =
    options.agent?.trim() || previous?.visit.owner?.label || "agent";
  if (options.claim) {
    const held = work.find(
      (w) => w.visit.owner?.digest === digest(options.claim),
    );
    if (!held || (target && held.visit.id !== target))
      throw new Problem(
        "STALE_CLAIM",
        "This claim no longer owns the requested work. Inspect status.",
      );
    return receipt(s, held.visit, options.claim);
  }
  const chosen = target
    ? work.find((w) => w.visit.id === target)
    : work.find((w) => !w.visit.owner);
  if (!chosen) {
    if (target)
      throw new Problem(
        "STALE_VISIT",
        "That visit is no longer available. Inspect status.",
      );
    if (!work.length) return view(s);
    return {
      run: s.id,
      name: s.runs[s.id].name,
      workflow: s.runs[s.id].file,
      status: "busy",
      reason: "All ready visits have an owner.",
      held: work.map((w) => ({
        visit: w.visit.id,
        run: w.run.id,
        step: w.step.id,
        owner: w.visit.owner?.label,
        ownership: w.visit.owner?.epoch,
      })),
      command: ["status", s.id],
    };
  }
  const visit = chosen.visit;
  if (visit.owner) {
    if (!options.takeover)
      throw new Problem("BUSY", "That visit already has an owner.");
    transfer(visit, options.note ?? "", label);
  }
  const key = previous
    ? continuationKey(previous.key, visit.id)
    : randomBytes(32).toString("hex");
  visit.owner = {
    label,
    epoch: randomUUID(),
    digest: digest(key),
    since: new Date().toISOString(),
  };
  if (previous) previous.visit.continuation = visit.id;
  return receipt(s, visit, key);
}

export function repeat(s: Session, prior: Visit, key: string) {
  const next = worklist(s).find((w) => w.visit.id === prior.continuation);
  if (next) {
    const derived = continuationKey(key, next.visit.id);
    if (next.visit.owner?.digest === digest(derived))
      return receipt(s, next.visit, derived);
  }
  return view(s);
}

export function release(
  s: Session,
  id: string,
  key: string | undefined,
  note: string,
) {
  const work = worklist(s).find((w) => w.visit.id === id);
  if (!work)
    throw new Problem("STALE_VISIT", "That visit is no longer current.");
  assertOwner(work.visit, key);
  transfer(work.visit, note);
  return { ...view(s, s.id, id), command: ["resume", s.id, "--visit", id] };
}
