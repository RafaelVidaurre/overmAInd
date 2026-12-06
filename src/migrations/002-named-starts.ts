import type { DatabaseSync } from "node:sqlite";

// Format 2 lets a run record the named start it began at (`Run.start`).
// Earlier guarded releases would replay such a run from the workflow's first
// step, so the format marker fences them off. Format 1 sessions are already
// valid format 2 sessions: a run without a start begins at the first step.
export const namedStarts = {
  to: 2,
  readsPrevious: true,
  up(_db: DatabaseSync): undefined {},
};
