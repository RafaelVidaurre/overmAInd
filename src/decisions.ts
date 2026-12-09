import type { DatabaseSync } from "node:sqlite";
import type { ReviewKind } from "./extensions.js";
import { worklist } from "./frontier.js";
import { fields, Problem, requireThat, type Answer, type Json, type PublicationRef, type Session, type Visit } from "./model.js";
import { publicationMetadata, publicId } from "./publications.js";
import { report } from "./run.js";

export const WORDS_LIMIT = 4000;
export const QUESTION_LIMIT = 20000;

/** The decision a visit is waiting on: an open approval wait a tool does not own. */
export function openDecision(visit: Visit | undefined) {
  const wait = visit && !visit.ended ? visit.waits?.at(-1) : undefined;
  return wait && !wait.until && wait.kind === "approval" && !wait.action ? wait : undefined;
}

export const COMMENT_LIMIT = 2000;

/** Previews and notes accompany an item; they are not judged on their own. */
const SUPPORTING_ROLES = new Set(["preview", "note"]);

/** One published file a person judges in a review. */
export interface ReviewItem {
  id: string;
  publication: string;
  record: string;
  type: string;
  title: string;
  slot: string;
  role: string;
  label: string;
  mediaType: string;
  index: number;
  /** The files the person looks at to judge it: the item's own file, or every file of its publication. */
  views: { slot: string; role: string; label: string; mediaType: string; index: number }[];
}

/**
 * The items a review covers: each published file on the visit, once, or each
 * publication, judged once with its files as views. The files a question shows
 * only illustrate it.
 */
export function reviewItems(db: DatabaseSync, refs: readonly PublicationRef[], per: ReviewKind["items"] = "files"): ReviewItem[] {
  const seen = new Set<string>();
  const items: ReviewItem[] = [];
  for (const { receipt, relation } of refs) {
    if (relation === "shown" || seen.has(receipt)) continue;
    seen.add(receipt);
    const data = publicationMetadata(db, receipt);
    if (!data) continue;
    const publication = publicId(receipt);
    const views = data.artifacts
      .map((a, index) => ({ slot: a.slot, role: a.role, label: a.label, mediaType: a.mediaType, index }))
      .filter((v) => !SUPPORTING_ROLES.has(v.role));
    if (per === "publications" && views.length) {
      const [first] = views;
      items.push({ id: publication.slice(0, 16), publication, record: data.record, type: data.type, title: data.title, slot: first.slot, role: first.role, label: data.title, mediaType: first.mediaType, index: first.index, views });
    } else
      for (const v of views)
        items.push({ id: publication.slice(0, 16) + ":" + v.slot, publication, record: data.record, type: data.type, title: data.title, ...v, views: [v] });
  }
  return items;
}

export interface Judgement {
  id: string;
  verdict: string;
  comment?: string;
}

/** Check that the person judged every item with a verdict this kind allows. */
export function judgements(items: ReviewItem[], kind: ReviewKind, input: unknown): Judgement[] {
  requireThat(fields(input) && Array.isArray(input.items), "Give a verdict for each item.");
  const given = new Map<string, Judgement>();
  for (const j of input.items as unknown[]) {
    requireThat(fields(j) && typeof j.id === "string" && typeof j.verdict === "string", "Give a verdict for each item.");
    requireThat(kind.verdicts.some((v) => v.name === j.verdict), "Use one of these verdicts: " + kind.verdicts.map((v) => v.name).join(", "));
    const comment = typeof j.comment === "string" ? j.comment.trim() : "";
    requireThat(comment.length <= COMMENT_LIMIT, "Keep each comment under " + COMMENT_LIMIT + " characters.");
    given.set(j.id, { id: j.id, verdict: j.verdict as string, ...(comment && { comment }) });
  }
  requireThat(items.length > 0, "There is nothing published on this step to review.");
  // Name each item by id, so a caller holding ids from before the items changed can correct them.
  const listed = items.map((i) => i.id + " (" + i.label + ")").join(", ");
  requireThat([...given.keys()].every((id) => items.some((i) => i.id === id)), "Judge only the items on this step: " + listed + ".");
  const missing = items.filter((i) => !given.has(i.id));
  requireThat(!missing.length, "Give a verdict for " + missing.map((i) => i.label).join(", ") + ".");
  return items.map((i) => given.get(i.id)!);
}

export interface AnswerInput {
  outcome: string;
  words?: string;
  /** The verdicts of a review kind's answer; the outcome came from its extension. */
  review?: Answer["review"];
  /** The result the extension reported with the outcome. */
  result?: Json;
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
    if (
      prior?.answer &&
      prior.answer.words === words &&
      (input.review
        ? JSON.stringify(prior.answer.review) === JSON.stringify(input.review)
        : prior.answer.outcome === input.outcome)
    )
      return false;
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
  requireThat(
    (wait.review ?? null) === (input.review?.kind ?? null),
    wait.review ? "This step asks for a review of each item." : "This step asks for one answer, not a review.",
  );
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
    ...(input.review && { review: input.review }),
    at,
  };
  const reported = fields(input.result) ? input.result : {};
  report(session, visit.id, input.outcome, words ? { ...reported, words } : reported);
  visit.leftUnclaimed = true;
  return true;
}
