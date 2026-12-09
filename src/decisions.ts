import { worklist } from "./frontier.js";
import { Problem, requireThat, type Answer, type Session, type Visit } from "./model.js";
import { report } from "./run.js";

export const WORDS_LIMIT = 4000;
export const QUESTION_LIMIT = 20000;

/** The decision a visit is waiting on: an open approval wait a tool does not own. */
export function openDecision(visit: Visit | undefined) {
  const wait = visit && !visit.ended ? visit.waits?.at(-1) : undefined;
  return wait && !wait.until && wait.kind === "approval" && !wait.action ? wait : undefined;
}

export interface AnswerInput {
  outcome: string;
  words?: string;
  via: Answer["via"];
  relay?: string;
  /** When the decision being answered was asked, so a newer question is never answered by mistake. */
  asked?: string;
}

/**
 * Record a person's answer and finish the visit with it. The answer stands in
 * for the claim: the agent that asked keeps no hold on the visit, and the next
 * agent visit stays available for whoever resumes the run.
 *
 * Returns false when the same answer was already recorded.
 */
export function answer(session: Session, visitId: string, input: AnswerInput): boolean {
  const words = input.words?.trim() || undefined;
  requireThat(!words || words.length <= WORDS_LIMIT, "Keep the words under " + WORDS_LIMIT + " characters.");
  requireThat(input.via !== "relay" || input.relay?.trim(), "Name where the person answered with --relay.");
  const work = worklist(session).find((w) => w.visit.id === visitId);
  if (!work) {
    const prior = Object.values(session.runs)
      .filter((r) => !r.superseded)
      .flatMap((r) => r.visits)
      .find((v) => v.id === visitId && !v.superseded);
    if (prior?.answer && prior.answer.outcome === input.outcome && prior.answer.words === words) return false;
    throw new Problem(
      prior?.answer ? "ANSWERED" : "STALE_VISIT",
      prior?.answer ? "This decision already has an answer." : "This visit is no longer waiting for a decision.",
    );
  }
  const { run, visit } = work;
  const wait = openDecision(visit);
  if (!wait)
    throw new Problem("NOT_A_DECISION", "This visit is not waiting for a person's decision.");
  if (input.asked && input.asked !== wait.since)
    throw new Problem("STALE_DECISION", "The question changed after it was shown. Read it again before answering.");
  const step = session.definitions[run.file].steps.find((s) => s.id === visit.step)!;
  requireThat(
    step.outcomes.includes(input.outcome),
    "Answer with one of: " + step.outcomes.join(", "),
  );
  const at = new Date().toISOString();
  wait.until = at;
  visit.answer = {
    outcome: input.outcome,
    ...(words && { words }),
    via: input.via,
    ...(input.via === "relay" && { relay: input.relay!.trim() }),
    at,
  };
  report(session, visit.id, input.outcome, words ? { words } : {});
  visit.leftUnclaimed = true;
  return true;
}
