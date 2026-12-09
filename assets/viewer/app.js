// overmAInd viewer. Read-only: it fetches the local server's DTOs for the
// project's workflow definitions and runs, and listens for change events.
// All text is inserted with textContent.
//
// Every page answers one question first and keeps the rest one interaction
// away:
//   runs      What needs me, what is running, and what ran before?
//   workflows What can this project run?
//   workflow  What does this workflow do, and how does it start?
//   steps     Which reusable steps can a workflow share?
//   step      What does this reusable step do, and which workflows use it?
//   run       Where is this run now, and does it need me?
//   visit     What did this attempt produce? (visit.js)

import { END, isStart, kindLabel, layoutWorkflow, pathOf, THUMB, visibleLabels } from "/assets/graph.js";
import { $, NO_FOLDER, OTHER, STATUS_LABEL, WORKFLOW_COLORS, WORKFLOW_ICONS, ago, authoredGlyph, browseSteps, browseWorkflows, categoriesOf, chip, disclose, folderOf, h, icon, isInternal, narrow, plainCode, plural, reducedMotion, s, shortId, span, startCommand, stepIcon, time, useSnippet, viewTransition, workflowIcon } from "/assets/ui.js";
import { createVisits, visitHref } from "/assets/visit.js";

// ---------- state ----------

const state = {
  runs: null,
  runsError: null,
  workflows: null,
  workflowsError: null,
  definition: null,
  definitionError: null,
  /** Reusable steps: the list, and the one a step page shows. */
  steps: null,
  stepsError: null,
  stepDef: null,
  stepDefError: null,
  /** What the project's extensions add, read when their page is open. */
  extensions: null,
  extensionsError: null,
  /** A step named by a workflow page's address, selected once its definition loads. */
  pendingStep: undefined,
  session: null,
  sessionError: null,
  /** Live run trees for the home page, by root ID. */
  trees: new Map(),
  focus: null,
  tab: "map",
  selected: null,
  // Replaced visits are history too: a live edit should not erase earlier rounds.
  showSuperseded: true,
  historyAll: false,
  counts: new Map(),
};

const app = $("#app");

// Visit pages, attachments and thumbnails. Their loads finish asynchronously
// and ask for a light re-render of whatever is on screen.
let lightTimer = 0;
const lightRender = (diagram) => {
  clearTimeout(lightTimer);
  lightTimer = setTimeout(() => {
    if (mounted?.kind === "visit" || mounted?.kind === "step") renderDetail();
    else if (mounted?.kind === "run" || mounted?.kind === "workflow") {
      renderSide();
      if (diagram) drawDiagram();
      if (mounted.kind === "run") renderNow();
    } else if (mounted?.kind === "home") renderHome();
    syncNav();
  }, 16);
};
const visitView = createVisits({
  state,
  runById: (id) => runById(id),
  chain: (run) => chain(run),
  runName: (run) => runName(run),
  stepTitle: (wf, id) => stepTitle(wf, id),
  statusOf: (run) => statusOf(run),
  visitWork: (run, v) => visitWork(run, v),
  runWork: (run) => runWork(run),
  frontier: (run) => frontier(state.session, run),
  workTime: (w) => workTime(w),
  activityBar: () => activityBar(),
  chosenOutcome: (wf, v) => chosenOutcome(wf, v),
  isDecision: (wait) => isDecision(wait),
  decisionLabel: (wait) => decisionLabel(wait),
  prose: (blocks) => prose(blocks),
  lightbox: (src, alt) => lightbox(src, alt),
  refresh: () => refresh(),
  backToRun: (run, step, n) => backToRun(run, step, n),
  backLink: (crumbs) => backLink(crumbs),
  rerender: () => lightRender(false),
  thumbChanged: () => lightRender(true),
});

function parseRoute() {
  const run = /^#\/run\/([0-9a-fA-F-]{36})$/.exec(location.hash);
  if (run) return { kind: "run", id: run[1].toLowerCase() };
  const visit = /^#\/run\/([0-9a-fA-F-]{36})\/visit\/([1-9][0-9]{0,8})$/.exec(location.hash);
  if (visit) return { kind: "visit", id: visit[1].toLowerCase(), n: Number(visit[2]) };
  // A workflow page's address may name its selected step, so a use of a
  // reusable step can link to that exact node.
  const wf = /^#\/workflow\/([^?]+)(?:\?step=(.+))?$/.exec(location.hash);
  if (wf)
    try {
      return { kind: "workflow", file: decodeURIComponent(wf[1]), step: wf[2] ? decodeURIComponent(wf[2]) : null };
    } catch {}
  const step = /^#\/step\/(.+)$/.exec(location.hash);
  if (step)
    try {
      return { kind: "step", file: decodeURIComponent(step[1]) };
    } catch {}
  // The two top-level destinations. The bare root shows Runs once there are
  // any, and Workflows before that.
  if (/^#\/runs\/?$/.test(location.hash)) return { kind: "home", page: "runs" };
  if (/^#\/workflows\/?$/.test(location.hash)) return { kind: "home", page: "workflows" };
  if (/^#\/steps\/?$/.test(location.hash)) return { kind: "home", page: "steps" };
  if (/^#\/extensions\/?$/.test(location.hash)) return { kind: "home", page: "extensions" };
  const folder = /^#\/steps\/folder\/(.+)$/.exec(location.hash);
  if (folder)
    try {
      return { kind: "home", page: "steps", folder: decodeURIComponent(folder[1]) };
    } catch {}
  const category = /^#\/workflows\/category\/(.+)$/.exec(location.hash);
  if (category)
    try {
      return { kind: "home", page: "workflows", category: decodeURIComponent(category[1]) };
    } catch {}
  return { kind: "home", page: null };
}

// A workflow page is one page whatever step is selected on it.
const routeKey = (r = parseRoute()) =>
  r.kind === "run" ? r.id : r.kind === "visit" ? r.id + "/visit/" + r.n : r.kind === "workflow" ? "wf:" + r.file : r.kind === "step" ? "step:" + r.file : "home:" + (r.page ?? "") + (r.category ? ":" + r.category : "") + (r.folder ? ":" + r.folder : "");
const categoryHref = (name) => "#/workflows/category/" + encodeURIComponent(name);
const folderHref = (name) => "#/steps/folder/" + encodeURIComponent(name);
/** Which top-level destination a route shows or belongs to. */
function destination(r = parseRoute()) {
  if (r.kind === "workflow") return "workflows";
  if (r.kind === "step") return "steps";
  if (r.kind !== "home") return "runs";
  return r.page ?? (state.runs === null ? null : state.runs.length ? "runs" : "workflows");
}
const isRunRoute = (r) => r.kind === "run" || r.kind === "visit";
const workflowHref = (file) => "#/workflow/" + encodeURIComponent(file);
/** A workflow page with one of its steps selected. */
const workflowStepHref = (file, step) => workflowHref(file) + "?step=" + encodeURIComponent(step);
const stepHref = (file) => "#/step/" + encodeURIComponent(file);
const stepEntry = (file) => state.steps?.find((x) => x.file === file);
/** Reusable steps live in the library beside workflows; the list feeds the step page and a workflow's step panel. */
const wantsSteps = (r) => r.kind === "step" || r.kind === "workflow" || (r.kind === "home" && r.page === "steps");
const workflowEntry = (file) => state.workflows?.find((w) => w.file === file);
const isLive = (r) => r.status !== "finished" && r.status !== "cancelled" && r.status !== "superseded";

// ---------- data ----------

async function getJSON(path) {
  const res = await fetch(path, { cache: "no-store", headers: { Accept: "application/json" } });
  if (res.status === 404) return { missing: true };
  if (res.status === 409) {
    const { error } = await res.json();
    throw new Error(error === "STORAGE_MIGRATION_REQUIRED" ? "Run overmaind migrate" : "Update viewer");
  }
  if (!res.ok) throw new Error("HTTP " + res.status);
  return { value: await res.json() };
}

const STORAGE_ERRORS = ["Update viewer", "Run overmaind migrate"];
const settle = (promise) => promise.then((value) => value, (error) => ({ error }));

// The home page names current work and offers reviews, which needs each live
// run's tree. Trees are refetched only when their run changed.
async function loadTrees() {
  const live = (state.runs ?? []).filter(isLive);
  const keep = new Set(live.map((r) => r.id));
  for (const id of state.trees.keys()) if (!keep.has(id)) state.trees.delete(id);
  const changed = live.filter((r) => state.trees.get(r.id)?.updated !== r.updated);
  for (let i = 0; i < changed.length; i += 8) {
    await Promise.all(changed.slice(i, i + 8).map(async (r) => {
      const res = await settle(getJSON("/api/runs/" + r.id));
      if (res.value) state.trees.set(r.id, { updated: r.updated, session: res.value });
    }));
  }
}

let inflight = null;
let again = false;
async function refresh() {
  if (inflight) {
    again = true;
    return inflight;
  }
  inflight = (async () => {
    try {
      const r = parseRoute();
      const key = routeKey(r);
      const wantsExtensions = r.kind === "home" && r.page === "extensions";
      const [runs, workflows, session, definition, steps, stepDef, extensions] = await Promise.all([
        settle(getJSON("/api/runs")),
        settle(getJSON("/api/workflows")),
        isRunRoute(r) ? settle(getJSON("/api/runs/" + r.id)) : null,
        r.kind === "workflow" ? settle(getJSON("/api/workflows/" + encodeURIComponent(r.file))) : null,
        wantsSteps(r) ? settle(getJSON("/api/steps")) : null,
        r.kind === "step" ? settle(getJSON("/api/steps/" + encodeURIComponent(r.file))) : null,
        wantsExtensions ? settle(getJSON("/api/extensions")) : null,
      ]);
      const fetched = [runs, workflows, session, definition, steps, stepDef, extensions].filter((x) => x !== null);
      const failures = fetched.filter((x) => x.error).map((x) => x.error.message);
      if (runs.error) state.runsError = runs.error.message;
      else {
        state.runs = runs.value ?? [];
        state.runsError = null;
      }
      if (workflows.error) state.workflowsError = workflows.error.message;
      else {
        state.workflows = workflows.value ?? [];
        state.workflowsError = null;
      }
      // Live run trees name what needs a person, on the Runs page and in the nav.
      if (state.runs) await loadTrees();
      if (steps && !steps.error) {
        state.steps = steps.value ?? [];
        state.stepsError = null;
      } else if (steps) state.stepsError = steps.error.message;
      if (extensions && !extensions.error) {
        state.extensions = extensions.value ?? null;
        state.extensionsError = null;
      } else if (extensions) state.extensionsError = extensions.error.message;
      if (failures.length === fetched.length) setLive("offline", "Offline");
      else if (failures.some((m) => STORAGE_ERRORS.includes(m))) setLive("offline", failures.find((m) => STORAGE_ERRORS.includes(m)));
      else if (!failures.length && streamOpen) setLive("live", "Live");
      if (key !== routeKey()) return;
      if (isRunRoute(r) && !session.error) {
        state.session = session.value ?? null;
        state.sessionError = session.missing ? "missing" : null;
        if (state.session) state.session.focus = r.id;
      } else if (!isRunRoute(r)) state.session = null;
      if (r.kind === "workflow" && !definition.error) {
        state.definition = definition.value ?? null;
        state.definitionError = definition.missing ? "missing" : null;
      } else if (r.kind === "workflow") {
        if (state.definition?.file !== r.file) state.definitionError = "unavailable";
      } else state.definition = null;
      if (r.kind === "step" && !stepDef.error) {
        state.stepDef = stepDef.value ?? null;
        state.stepDefError = stepDef.missing ? "missing" : null;
      } else if (r.kind === "step") {
        if (state.stepDef?.file !== r.file) state.stepDefError = "unavailable";
      } else state.stepDef = null;
      render();
    } catch (error) {
      console.error(error);
      setLive("offline", "Offline");
    } finally {
      inflight = null;
      if (again) {
        again = false;
        refresh();
      }
    }
  })();
  return inflight;
}

let pending = 0;
function scheduleRefresh() {
  clearTimeout(pending);
  pending = setTimeout(refresh, 120);
}

function setLive(stateName, label) {
  const el = $("#live");
  el.dataset.state = stateName;
  el.title = label;
  el.lastElementChild.textContent = label;
}

let streamOpen = false;
function connect() {
  if (!("EventSource" in window)) {
    setInterval(refresh, 3000);
    setLive("live", "Polling");
    return;
  }
  const es = new EventSource("/api/events");
  es.addEventListener("open", () => {
    streamOpen = true;
    setLive("live", "Live");
    visitView.retryOffline();
  });
  es.addEventListener("change", scheduleRefresh);
  es.addEventListener("error", () => {
    streamOpen = false;
    setLive("offline", "Reconnecting");
  });
}

function storageHint(message) {
  if (message === "Run overmaind migrate") return "This project's run storage needs an upgrade. Run overmaind migrate in the project.";
  if (message === "Update viewer") return "The run storage is newer than this viewer. Update overmaind and restart the viewer.";
  return "The run database could not be read.";
}

const runsOf = (file) => (state.runs ?? []).filter((r) => r.workflow === file);

// ---------- run trees ----------

const runIn = (sess, id) => sess?.runs.find((r) => r.id === id);
function runById(id) {
  return runIn(state.session, id);
}
function chain(run, sess = state.session) {
  const out = [];
  for (let r = run; r; r = r.parent ? runIn(sess, r.parent) : null) out.unshift(r);
  return out;
}
const liveVisits = (run) => run.visits.filter((v) => !v.superseded);
function openVisit(run) {
  const v = liveVisits(run).at(-1);
  return v && !v.ended ? v : null;
}
const statusIn = (sess, run) => (run.id === sess.root ? sess.status : run.status);
const statusOf = (run) => statusIn(state.session, run);

/** A child run is named by the step that called it; a root by its workflow. */
// A run's own name, when an agent gave it one, comes first everywhere; the
// workflow it runs is the quieter second label. Unnamed runs keep the caller's
// title or the workflow title, as before.
const ownName = (r) => (typeof r?.name === "string" && r.name.trim() ? r.name.trim() : null);
function runName(run, sess = state.session) {
  if (!run) return "";
  return ownName(run) ?? run.callTitle ?? runWorkflowTitle(run, sess);
}
const runWorkflowTitle = (run, sess = state.session) => sess?.workflows[run.workflow]?.title ?? fileTitle(run.workflow);
/** The workflow title to show under a named run, or null when it would repeat. */
function runWorkflowNote(run, sess = state.session) {
  const name = ownName(run);
  if (!name) return null;
  const wf = runWorkflowTitle(run, sess);
  return wf && wf !== name ? wf : null;
}
// Run summaries carry `title` (the workflow's) and an optional `name`.
const summaryName = (r) => ownName(r) ?? r.title;
const summaryWorkflow = (r) => (ownName(r) && r.title && r.title !== ownName(r) ? r.title : null);
const fileTitle = (file) => workflowEntry(file)?.title ?? file.split("/").pop().replace(/\.md$/, "");

// ---------- open work ----------
//
// What an open step needs, read only from what the run records. A claim says
// who holds a step, not that anyone is working on it, so no state here says
// "working" or animates as if something were computing. An approval the
// workflow asked for, or a wait with a review link, is a decision; other
// waits may be on anything, including other software.

const WORK_RANK = { blocked: 0, decision: 1, released: 2, waiting: 3, unclaimed: 4, processing: 5, claimed: 6, automatic: 7 };
const WORK_COUNT = { blocked: "blocked", decision: "decision requested|decisions requested", released: "released", waiting: "waiting", unclaimed: "unclaimed", processing: "processing", claimed: "claimed", automatic: "automatic" };

function stepOf(sess, run, id) {
  return sess.workflows[run.workflow]?.steps.find((x) => x.id === id) ?? null;
}

/** The workflow asked a person to decide, here or at a tool's link. */
const isDecision = (wait) => Boolean(wait?.approval || wait?.action);
const decisionLabel = () => "Decision requested";

/** The state of one open leaf visit. */
function workOf(sess, run, v) {
  if (v.waiting) {
    if (isDecision(v.waiting)) return { key: "decision", label: decisionLabel(v.waiting), detail: v.waiting.reason, since: v.waiting.since, action: v.waiting.action };
    // The agent reported an external job it confirmed is executing. That is
    // the one wait shown as activity; it asks nothing of anyone.
    if (v.waiting.processing) return { key: "processing", label: "Processing", detail: v.waiting.reason, since: v.waiting.since, open: true, openWord: "for " };
    return { key: "waiting", label: "Waiting", detail: v.waiting.reason, since: v.waiting.since };
  }
  if (statusIn(sess, run) === "blocked") return { key: "blocked", label: "Blocked", detail: blockedText(sess.blocked), since: null };
  if (stepOf(sess, run, v.step)?.kind === "check") return { key: "automatic", label: "Automatic check", detail: "Runs when the workflow next advances.", since: null };
  if (v.owner) return { key: "claimed", label: "Claimed by " + v.owner, short: "Claimed", detail: v.attachmentCount ? null : "Nothing published yet.", since: v.claimedSince ?? null, sinceWord: "claimed " };
  if (v.released) return { key: "released", label: "Released by " + v.released.from, short: "Released", detail: "No one holds this step now.", since: v.released.at, sinceWord: "released " };
  return { key: "unclaimed", label: "Unclaimed", detail: "No agent has claimed this step.", since: v.started, open: true };
}

/** The open work in a run's subtree, deepest first, most urgent first. */
function frontier(sess, from) {
  const out = [];
  const walk = (run) => {
    const open = openVisit(run);
    const kids = sess.runs.filter((k) => k.parent === run.id && isLive(k) && (!open || open.children.includes(k.id)));
    if (kids.length) for (const k of kids) walk(k);
    else if (open) {
      const work = workOf(sess, run, open);
      out.push({ run, visit: open, work, status: work.key });
    }
  };
  if (from) walk(from);
  return out.sort((a, b) => WORK_RANK[a.status] - WORK_RANK[b.status]);
}

/**
 * One state for several open steps: the most urgent one names it, and a
 * mixed set reads as counts ("1 decision requested · 2 claimed").
 */
function summarizeWork(items) {
  if (!items.length) return null;
  if (items.length === 1) return items[0].work;
  const counts = new Map();
  for (const f of items) counts.set(f.status, (counts.get(f.status) ?? 0) + 1);
  const label = [...counts].map(([k, n]) => {
    const [one, many] = WORK_COUNT[k].split("|");
    return n + " " + (n > 1 && many ? many : one);
  }).join(" · ");
  const top = items[0].work;
  return { key: top.key, label, detail: null, since: null, many: true };
}

/** "3m ago", "claimed 3m ago" or "open 58m" for a state. */
function workTime(w) {
  if (!w?.since) return null;
  if (w.open) return h("span", { class: "w-time" }, w.openWord ?? "open ", forTime(w.since));
  return time(w.since, w.sinceWord ?? "");
}

/** A thin indeterminate bar along a card's bottom edge; still when motion is reduced. */
const activityBar = () => h("span", { class: "activity", "aria-hidden": "true" });

const dot = (key) => h("span", { class: "now-dot w-" + key, "aria-hidden": "true" });

/** The outcome is news only when the step had more than one to choose from. */
function chosenOutcome(wf, v) {
  if (!v.outcome) return null;
  const step = wf?.steps.find((x) => x.id === v.step);
  return step && step.outcomes.length > 1 ? v.outcome : null;
}

/** The step of the parent run that called this run, with its authored purpose. */
function callerOf(run, sess = state.session) {
  if (!run?.parent) return null;
  const parent = runIn(sess, run.parent);
  if (!parent) return null;
  const visit = parent.visits.find((v) => v.n === run.parentVisit) ?? parent.visits.find((v) => v.children.includes(run.id)) ?? null;
  const step = visit ? sess.workflows[parent.workflow]?.steps.find((x) => x.id === visit.step) ?? null : null;
  return { parent, visit, step, href: visit ? visitHref(parent.id, visit.n) : "#/run/" + parent.id };
}

/** How the calling step ended: the outcome it took and where the caller went next. */
function callerReturn(caller, sess = state.session) {
  const v = caller.visit;
  if (!v?.ended) return null;
  const pwf = sess.workflows[caller.parent.workflow];
  const outcome = v.outcome ?? null;
  const nextVisit = v.next && v.next !== END ? caller.parent.visits.find((x) => x.n > v.n && x.step === v.next) : null;
  const where = !v.next || v.next === END ? h("span", { text: "End" }) : nextVisit ? h("a", { href: visitHref(caller.parent.id, nextVisit.n), text: stepTitle(pwf, v.next) }) : h("span", { text: stepTitle(pwf, v.next) });
  return [h("span", { class: "sep", "aria-hidden": "true", text: " · " }), h("span", { text: "returned " }), outcome ? h("b", { class: "caller-outcome", text: outcome }) : null, h("span", { class: "arrow", text: outcome ? " → " : "→ " }), where];
}

/** What the called workflow is given, as its author names and describes it. */
function callerInputs(run, wf) {
  const start = wf?.starts.find((x) => x.name === run.start) ?? (wf?.starts.length === 1 ? wf.starts[0] : null);
  const inputs = start?.inputs ?? [];
  if (!inputs.length) return null;
  return disclose(
    "caller-inputs:" + run.workflow + ":" + (run.start ?? ""),
    "Given " + inputs.map((i) => i.name).join(", "),
    h("dl", { class: "facts" }, inputs.map((i) => [h("dt", { class: "mono", text: i.name }), h("dd", { text: i.description ?? "No description" })])),
    { cls: "caller-inputs" },
  );
}

function stepTitle(wf, id) {
  if (id === null || id === undefined || id === END) return "End";
  return wf?.steps.find((x) => x.id === id)?.title ?? id;
}

function calledTitle(file) {
  const entry = workflowEntry(file);
  if (entry?.title) return entry.title;
  const known = state.definition?.called?.[file] ?? Object.values(state.session?.workflows ?? {}).find((w) => w.file === file)?.title;
  return known ?? file.split("/").pop().replace(/\.md$/, "");
}

/** A start of a called workflow, by its description when this page knows it. */
function calledStartTitle(file, name) {
  const wf = state.session?.workflows[file] ?? (state.definition?.file === file ? state.definition : null);
  return wf?.starts.find((x) => x.name === name)?.description ?? name;
}

/** "Start" for a single start; otherwise the start, as its author describes it. */
function startLabel(wf, id) {
  const name = id.includes(":") ? id.slice(id.indexOf(":") + 1) : null;
  const start = wf.starts.find((x) => x.name === name);
  return start && wf.starts.length > 1 ? "Start · " + startTitle(wf, start) : "Start";
}

/** The newest thumbnail in a run's subtree, with the visit it opens. */
function latestThumb(sess, run) {
  let best = null;
  const walk = (r) => {
    for (const v of liveVisits(r)) if (v.thumbnail?.url && (!best || Date.parse(v.started) >= Date.parse(best.v.started))) best = { run: r, v };
    for (const k of sess.runs.filter((k) => k.parent === r.id)) walk(k);
  };
  walk(run);
  if (!best) return null;
  const from = best.v.thumbnail.from && typeof best.v.thumbnail.from.run === "string" ? best.v.thumbnail.from : { run: best.run.id, n: best.v.n };
  return { url: best.v.thumbnail.url, label: best.v.thumbnail.label || "Attachment", href: visitHref(from.run, from.n), at: best.v.ended ?? best.v.started, step: ownerVisit(sess, run, best.run, best.v) };
}

/** The visit of `run` that a nested visit belongs to: the step a reader would name. */
function ownerVisit(sess, run, inner, v) {
  let r = inner;
  while (r && r.parent && r.parent !== run.id) r = sess.runs.find((x) => x.id === r.parent);
  if (r === run) return v;
  return r ? liveVisits(run).findLast((x) => x.children.includes(r.id)) ?? null : null;
}

function thumbImg(url, alt = "", cls = "thumb") {
  const t = visitView.thumb(url);
  if (t.status === "ok") return h("img", { class: cls, src: t.data, alt, draggable: "false" });
  return h("span", { class: cls + " ph" + (t.status === "loading" ? " loading" : ""), "aria-hidden": "true" });
}

const SAFE_HREF = /^(https?:|mailto:)/i;

function inlineNodes(list) {
  return list.map((n) => {
    switch (n.t) {
      case "text":
        return n.v;
      case "code":
        return h("code", { text: n.v });
      case "strong":
        return h("strong", {}, inlineNodes(n.c));
      case "em":
        return h("em", {}, inlineNodes(n.c));
      case "del":
        return h("del", {}, inlineNodes(n.c));
      case "link":
        return n.href && SAFE_HREF.test(n.href)
          ? h("a", { href: n.href, target: "_blank", rel: "noopener noreferrer" }, inlineNodes(n.c))
          : h("span", { class: "link" }, inlineNodes(n.c));
      case "br":
        return h("br");
      case "img":
        return figureOf(n);
      default:
        return null;
    }
  });
}

/** A file a question shows: an image to enlarge, a 3D model to turn, or a sound or clip to play. */
function figureOf(n) {
  return n.kind === "model" || n.kind === "audio" || n.kind === "video" ? visitView.questionMedia(n) : figureButton(n);
}

/** An image a question shows: opens full size over the page. */
function figureButton(n) {
  return h("button", { type: "button", class: "figure-open", "aria-label": "Enlarge " + n.alt, onclick: () => lightbox(n.src, n.alt) }, h("img", { src: n.src, alt: n.alt, loading: "lazy", decoding: "async" }));
}

function lightbox(src, alt) {
  const close = () => {
    box.remove();
    document.removeEventListener("keydown", onKey, true);
    opener?.focus({ preventScroll: true });
  };
  // Escape closes the picture only; the page behind keeps its place.
  const onKey = (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  const opener = document.activeElement;
  const shut = h("button", { type: "button", class: "lightbox-close", "aria-label": "Close", onclick: close }, icon("close"));
  const box = h(
    "div",
    { class: "lightbox", role: "dialog", "aria-modal": "true", "aria-label": alt, onclick: (e) => e.target === box && close() },
    h("figure", {}, h("img", { src, alt }), alt ? h("figcaption", { text: alt }) : null),
    shut,
  );
  document.addEventListener("keydown", onKey, true);
  document.body.append(box);
  shut.focus();
}

function blockNodes(list) {
  return list.map((b) => {
    switch (b.t) {
      case "p":
      {
        // A line of images is a figure, or a gallery when there are several,
        // each captioned with its alt text.
        const shown = b.c.filter((n) => n.t === "img");
        if (shown.length && b.c.every((n) => n.t === "img" || n.t === "br" || (n.t === "text" && !n.v.trim()))) {
          const one = (n) => h("figure", { class: "prose-figure" + (n.kind && n.kind !== "image" ? " wide " + n.kind : "") }, figureOf(n), n.alt ? h("figcaption", { text: n.alt }) : null);
          // Pictures side by side make a gallery; a model or a sound takes the full width.
          if (shown.length === 1) return one(shown[0]);
          if (shown.every((n) => !n.kind || n.kind === "image")) return h("div", { class: "prose-gallery" }, shown.map(one));
          return h("div", { class: "prose-stack" }, shown.map(one));
        }
        return h("p", {}, inlineNodes(b.c));
      }
      case "h":
        return h("h" + Math.min(6, b.depth + 3), {}, inlineNodes(b.c));
      case "pre":
        return h("pre", { "data-lang": b.lang ?? undefined }, h("code", { text: b.v }));
      case "quote":
        return h("blockquote", {}, blockNodes(b.c));
      case "list":
        return h(
          b.ordered ? "ol" : "ul",
          { start: b.ordered && b.start !== null && b.start !== 1 ? b.start : undefined },
          b.items.map((item) =>
            h("li", { class: item.checked === null ? undefined : "task" }, item.checked === null ? null : h("span", { class: "check", text: item.checked ? "☑ " : "☐ " }), blockNodes(item.c)),
          ),
        );
      case "table": {
        const [head, ...rows] = b.rows;
        return h(
          "div",
          { class: "table-wrap" },
          h(
            "table",
            {},
            head ? h("thead", {}, h("tr", {}, head.map((c) => h("th", {}, inlineNodes(c))))) : null,
            h("tbody", {}, rows.map((r) => h("tr", {}, r.map((c) => h("td", {}, inlineNodes(c)))))),
          ),
        );
      }
      case "hr":
        return h("hr");
      default:
        return null;
    }
  });
}
const prose = (blocks) => h("div", { class: "prose" }, blockNodes(blocks));

// ---------- page frame ----------

let mounted = null;

function mount(kind) {
  mountInner(kind);
  // Entrance animations run once per page, not on every live refresh.
  const page = $("#detail").firstElementChild;
  page?.classList.add("intro");
  setTimeout(() => page?.classList.remove("intro"), 900);
}

function mountInner(kind) {
  const detail = $("#detail");
  if (kind === "visit") {
    mounted = { kind, head: h("header", { class: "page-head" }), main: h("section", { class: "stagecol", "aria-label": "Attempt" }), side: h("aside", { class: "inspector", "aria-label": "Attempt details" }) };
    detail.replaceChildren(h("div", { class: "page visit-page" }, mounted.head, h("div", { class: "workspace visit-view" }, mounted.main, mounted.side)));
    return;
  }
  if (kind === "home") {
    mounted = { kind, body: h("div", { class: "home" }) };
    detail.replaceChildren(h("div", { class: "page home-page intro-host" }, mounted.body));
    return;
  }
  if (kind === "step") {
    mounted = { kind, body: h("article", { class: "home step-doc" }) };
    detail.replaceChildren(h("div", { class: "page home-page step-page intro-host" }, mounted.body));
    return;
  }
  const canvas = h("div", { class: "canvas" });
  const locate = h("button", { type: "button", class: "locate", hidden: true, onclick: () => scrollToNow(true) }, icon("next", "dir"), h("span"));
  const key = h("details", { class: "graph-key" }, h("summary", {}, icon("info"), h("span", { text: "Key" })), h("div", { class: "key-body" }));
  const board = h("section", { class: "board", "aria-label": "Workflow diagram" }, h("div", { class: "key-dock" }, key), canvas, locate);
  board.addEventListener("scroll", () => syncLocate(), { passive: true });
  const side = h("aside", { class: "inspector", "aria-label": "Details" });
  const tabs = kind === "run" ? h("div", { class: "tabs", role: "tablist", "aria-label": "Run views" }) : null;
  if (tabs)
    for (const [id, label] of [
      ["map", "Map"],
      ["history", "History"],
    ])
      tabs.append(
        h("button", {
          type: "button",
          role: "tab",
          "data-tab": id,
          text: label,
          onclick: () => {
            state.tab = id;
            syncTabs();
            if (id === "map") drawDiagram();
            else renderHistory();
          },
        }),
      );
  mounted = {
    kind,
    head: h("header", { class: "page-head" }),
    canvas,
    board,
    locate,
    key,
    side,
    tabs,
    history: kind === "run" ? h("section", { class: "history-pane", "aria-label": "History" }) : null,
  };
  detail.replaceChildren(
    h(
      "div",
      { class: "page " + kind + "-page" },
      mounted.head,
      ...(tabs ? [tabs] : []),
      h("div", { class: "workspace" }, board, ...(mounted.history ? [mounted.history] : []), side),
    ),
  );
  syncTabs();
}

function syncTabs() {
  if (!mounted?.tabs) return;
  for (const b of mounted.tabs.querySelectorAll("button")) b.setAttribute("aria-selected", String(b.dataset.tab === state.tab));
  app.dataset.tab = state.tab;
}

function notice(title, body, link) {
  return h("div", { class: "notice" }, h("div", { class: "notice-mark", "aria-hidden": "true" }, icon("info")), h("h2", { text: title }), body ? h("p", {}, body) : null, link ?? null);
}

function renderDetail() {
  const detail = $("#detail");
  const r = parseRoute();
  if (r.kind === "home") {
    if (mounted?.kind !== "home" || !detail.contains(mounted.body)) mount("home");
    renderHome();
    return;
  }
  if (r.kind === "workflow") return renderWorkflow(r.file);
  if (r.kind === "step") return renderStep(r.file);
  if (state.sessionError === "missing") {
    mounted = null;
    detail.replaceChildren(notice("Run not found", "This project has no run with that ID. It may have been pruned.", h("a", { class: "btn", href: "#/runs", text: "All runs" })));
    return;
  }
  if (!state.session) {
    mounted = null;
    detail.replaceChildren(skeletonPage());
    return;
  }
  if (r.kind === "visit") {
    const fresh = !mounted || mounted.kind !== "visit" || !detail.contains(mounted.head);
    if (fresh) mount("visit");
    visitView.render(mounted, r.id, r.n);
    if (fresh || mounted.shown !== r.n) {
      mounted.shown = r.n;
      const title = mounted.head.querySelector("h1");
      if (title && !mounted.main.contains(document.activeElement)) {
        title.tabIndex = -1;
        title.focus({ preventScroll: true });
      }
    }
    return;
  }
  if (!mounted || mounted.kind !== "run" || !detail.contains(mounted.head)) mount("run");
  const run = runById(state.session.focus);
  if (!run) {
    detail.replaceChildren(notice("Run not found", "This run is not part of the loaded run tree.", h("a", { class: "btn", href: "#/runs", text: "All runs" })));
    mounted = null;
    return;
  }
  const wf = state.session.workflows[run.workflow];
  renderRunHead(run, wf);
  renderNow();
  drawDiagram();
  renderSide();
  if (state.tab === "history") renderHistory();
  if (state.focusVisit) {
    const n = state.focusVisit;
    state.focusVisit = null;
    requestAnimationFrame(() => (narrow() ? sheetBody : mounted.side).querySelector('[data-visit="' + n + '"]')?.focus());
  }
}

function skeletonPage() {
  return h("div", { class: "page skeleton-page", "aria-busy": "true", "aria-label": "Loading" }, h("div", { class: "sk sk-title" }), h("div", { class: "sk sk-line" }), h("div", { class: "sk sk-block" }));
}

// ---------- home ----------

function renderHome() {
  const page = destination();
  document.title = (page === "workflows" ? "Workflows" : page === "steps" ? "Reusable steps" : page === "extensions" ? "Extensions" : page === "runs" ? "Runs" : "overmAInd") + ($("#project").textContent ? " · " + $("#project").textContent : "") + (page ? " · overmAInd" : "");
  const body = mounted.body;
  body.dataset.page = page ?? "";
  if (state.runs === null && state.workflows === null) {
    if (state.runsError || state.workflowsError) body.replaceChildren(notice("Nothing to show yet", storageHint(state.runsError)));
    else body.replaceChildren(skeletonPage());
    return;
  }
  const search = page === "steps" ? stepSearch : wfSearch;
  const typing = document.activeElement === search ? [search.selectionStart, search.selectionEnd] : null;
  body.replaceChildren(...(page === "workflows" ? workflowsPage() : page === "steps" ? stepsPage() : page === "extensions" ? extensionsPage() : runsPage()).flat().filter(Boolean));
  if (typing && search.isConnected) {
    search.focus({ preventScroll: true });
    search.setSelectionRange(...typing);
  }
}

/** Work a person can act on across every live run, most urgent first. */
function attentionItems() {
  const attention = [];
  for (const r of (state.runs ?? []).filter(isLive)) {
    const sess = state.trees.get(r.id)?.session;
    if (!sess) {
      if (r.status === "blocked") attention.push({ kind: "blocked", summary: r });
      continue;
    }
    const root = runIn(sess, sess.root);
    for (const f of frontier(sess, root)) if (ATTENTION.has(f.status)) attention.push({ kind: f.status, summary: r, sess, ...f });
  }
  return attention.sort((a, b) => WORK_RANK[a.kind] - WORK_RANK[b.kind]);
}

function pageHead(title, sub) {
  return h("div", { class: "home-head" }, h("h1", { text: title }), sub ? h("p", { class: "home-sub" }, sub) : null);
}

function runsPage() {
  const runs = state.runs ?? [];
  const live = runs.filter(isLive);
  const done = runs.filter((r) => !isLive(r));
  const attention = attentionItems();
  if (!runs.length && !state.runsError)
    return [
      pageHead("Runs"),
      h("div", { class: "empty" }, h("p", {}, "No runs yet. Ask your agent to start one of this project's ", h("a", { href: "#/workflows", text: "workflows" }), ".")),
    ];
  // A run asking for a person is shown once, in Needs you.
  const asking = new Set(attention.map((a) => a.summary.id));
  const open = live.filter((r) => !asking.has(r.id));
  const current = [
    attention.length ? section("Needs you", h("div", { class: "attn-list" }, attention.map(attnCard)), "attention") : null,
    open.length ? section(attention.length ? "Also open" : "Open", h("div", { class: "run-grid" }, open.map(runCard))) : null,
  ].filter(Boolean);
  const list = [
    h("ul", { class: "rows run-rows" }, done.slice(0, state.runsAll ? done.length : 12).map(earlierRow)),
    done.length > 12 && !state.runsAll ? h("button", { type: "button", class: "link-button more-rows", text: "Show all " + done.length, onclick: () => ((state.runsAll = true), renderHome()) }) : null,
  ];
  // Only beside open work do earlier runs need their own heading.
  const finished = !done.length ? null : current.length ? section("Earlier", list, "earlier") : h("section", { class: "home-section earlier" }, list);
  return [
    pageHead("Runs", homeLine(attention, live)),
    state.runsError ? h("p", { class: "banner blocked", text: storageHint(state.runsError) }) : null,
    // Open work leads; with both, earlier runs take a column beside it on a
    // wide screen rather than trailing below.
    current.length && finished ? h("div", { class: "runs-split" }, h("div", { class: "runs-main" }, current), finished) : [...current, finished],
  ].flat();
}

// Decisions the workflow asked for, work an agent handed back, and runs that
// cannot advance. Waits without a review link and unclaimed steps stay on
// their run cards: nothing says a person must act on them.
const ATTENTION = new Set(["decision", "released", "blocked"]);

function homeLine(attention, live) {
  const parts = [];
  for (const key of ["decision", "released", "blocked"]) {
    const n = attention.filter((a) => a.kind === key).length;
    if (n) parts.push(key === "decision" ? plural(n, "decision") + " requested" : key === "released" ? plural(n, "step") + " released" : plural(n, "run") + " blocked");
  }
  if (parts.length) return parts.join(" · ");
  if (live.length) {
    const jobs = [...state.trees.values()].flatMap((t) => frontier(t.session, runIn(t.session, t.session.root))).filter((f) => f.status === "processing").length;
    return plural(live.length, "open run") + (jobs ? " · " + plural(jobs, "job") + " processing" : "") + ". Nothing is asking for you.";
  }
  return null;
}

function section(title, content, cls = "") {
  return h("section", { class: "home-section " + cls }, h("h2", { class: "section-title", text: title }), content);
}

function attnCard(a) {
  const sess = a.sess;
  const where = sess ? chain(a.run, sess).map((r) => runName(r, sess)) : [summaryName(a.summary)];
  const title = a.visit ? (a.run.parent ? runName(a.run, sess) : a.visit.title) : summaryName(a.summary);
  const href = a.visit ? visitHref(a.run.id, a.visit.n) : "#/run/" + a.summary.id;
  const thumb = a.visit?.thumbnail?.url ?? (sess ? latestThumb(sess, a.run)?.url : null);
  const w = a.work ?? { key: "blocked", label: "Blocked", detail: blockedText(sess?.blocked ?? null) };
  const action = w.action ? visitView.actionButton(w.action) : null;
  return h(
    "article",
    { class: "attn w-" + w.key },
    thumb ? h("a", { class: "attn-thumb", href, tabindex: "-1", "aria-hidden": "true" }, thumbImg(thumb)) : h("span", { class: "attn-icon", "aria-hidden": "true" }, icon(w.key === "decision" ? "hand" : w.key === "released" ? "release" : "alert")),
    h(
      "div",
      { class: "attn-body" },
      h("p", { class: "where", text: (sess && a.run.parent ? where.slice(0, -1) : where).join(" › ") }),
      h("h3", {}, h("a", { href, text: title })),
      h("p", { class: "why" }, h("b", { class: "w-label", text: w.label }), w.detail ? " · " + w.detail : ""),
    ),
    h("div", { class: "attn-act" }, action ?? h("a", { class: "btn" + (w.key === "decision" ? " action" : ""), href }, h("span", { text: w.key === "blocked" ? "See why" : w.key === "decision" ? "Decide" : "Open" }), icon("next")), workTime(w)),
  );
}

function blockedText(kind) {
  return kind === "check"
    ? "An automatic check could not report an outcome. The next advance retries it."
    : kind === "limit"
      ? "Automatic advance paused at its work limit. The next advance continues."
      : kind === "handoff"
        ? "A workflow edit replaced assigned work. The previous worker must check in or hand it off."
        : "The run could not advance automatically.";
}

/**
 * Names the other checkout (git worktree) a run was started in. Runs of the
 * checkout the viewer serves carry no tag.
 */
function checkoutTag(c) {
  if (!c || c.current) return null;
  return h("span", { class: "checkout-tag", title: "Started in " + c.folder + (c.branch ? " on branch " + c.branch : ""), text: c.branch ?? c.folder });
}

function runCard(r) {
  const sess = state.trees.get(r.id)?.session;
  const root = sess ? runIn(sess, sess.root) : null;
  const now = sess ? frontier(sess, root) : [];
  const thumb = sess ? latestThumb(sess, root) : null;
  const w = summarizeWork(now);
  const where = now.length ? [...new Set(now.map((f) => (f.run.parent ? runName(f.run, sess) : f.visit.title)))] : r.current.map((c) => c.callTitle ?? c.title);
  const whereText = compactNames(where);
  const key = w?.key ?? (r.status === "blocked" ? "blocked" : "unclaimed");
  return h(
    "a",
    { class: "run-card", href: "#/run/" + r.id },
    h("span", { class: "rc-thumb" + (thumb ? "" : " no-thumb") }, thumb ? thumbImg(thumb.url) : workflowIcon(workflowEntry(r.workflow))),
    h(
      "span",
      { class: "rc-body" },
      h("span", { class: "rc-top" }, h("b", { text: summaryName(r) }), checkoutTag(r.checkout)),
      // A named run's workflow leads the line that says where it is.
      whereText || summaryWorkflow(r) ? h("span", { class: "rc-where" }, summaryWorkflow(r) ? h("span", { class: "rc-wf", text: summaryWorkflow(r) + (whereText ? " › " : "") }) : null, whereText) : null,
      h("span", { class: "rc-now w-" + key }, dot(key), h("span", { text: w ? w.label + (w.detail && !w.many && (key === "waiting" || key === "processing") ? " · " + w.detail : "") : STATUS_LABEL[r.status] })),
    ),
  );
}

/** "Make the variants · bronze, silver" rather than repeating the caller. */
function compactNames(names) {
  const prefix = names.length > 1 ? names[0].split(" · ")[0] + " · " : null;
  const list = prefix && names.every((n) => n.startsWith(prefix)) ? names.map((n, i) => (i ? n.slice(prefix.length) : n)) : names;
  return list.slice(0, 3).join(", ") + (list.length > 3 ? " +" + (list.length - 3) : "");
}

function earlierRow(r) {
  const entry = workflowEntry(r.workflow);
  return h(
    "li",
    {},
    h(
      "a",
      { class: "row-link", href: "#/run/" + r.id },
      workflowIcon(entry, "sm"),
      h("span", { class: "row-title" }, h("span", { class: "row-name", text: summaryName(r) }), summaryWorkflow(r) ? h("span", { class: "run-wf", text: summaryWorkflow(r) }) : null),
      checkoutTag(r.checkout),
      r.status === "finished" ? null : chip(r.status),
      h("span", { class: "row-meta" }, time(r.finished ?? r.updated)),
    ),
  );
}

// The search box survives live refreshes, so typing is never interrupted.
const wfSearch = h("input", { type: "search", class: "wf-search", placeholder: "Search workflows", "aria-label": "Search workflows", autocomplete: "off", spellcheck: "false" });
wfSearch.addEventListener("input", () => renderHome());

function workflowsPage() {
  const head = h(
    "div",
    { class: "home-head wf-head" },
    h("h1", { text: "Workflows" }),
    disclose("wf:customize", "Customize icons and categories", customizeGuide(null), { cls: "customize" }),
  );
  if (state.workflows === null)
    return [head, state.workflowsError ? h("p", { class: "hint", text: "The workflow definitions could not be read." }) : h("div", { class: "wf-grid" }, h("div", { class: "sk sk-card" }), h("div", { class: "sk sk-card" }))];
  if (!state.workflows.length)
    return [pageHead("Workflows"), h("div", { class: "empty" }, h("p", {}, "Add Markdown workflows under ", h("code", { text: ".overmaind/workflows" }), " or run ", h("code", { text: "overmaind new NAME" }), "."))];
  const r = parseRoute();
  const view = browseWorkflows(state.workflows, { category: r.category ?? null, query: wfSearch.value });
  const callers = new Map();
  for (const w of state.workflows) for (const c of w.calls) callers.set(c, [...(callers.get(c) ?? []), w]);
  const card = (w) => {
    const runs = runsOf(w.file);
    const live = runs.filter(isLive).length;
    const last = runs.reduce((a, x) => (!a || x.updated > a ? x.updated : a), null);
    const usedBy = callers.get(w.file) ?? [];
    const cats = categoriesOf(w);
    return h(
      "a",
      { class: "wf-card" + (w.problem ? " invalid" : "") + (isInternal(w) ? " internal" : ""), href: workflowHref(w.file) },
      workflowIcon(w),
      h(
        "span",
        { class: "wf-text" },
        h("span", { class: "wf-top" }, h("b", { text: w.title ?? w.name ?? w.file }), w.problem ? chip("blocked", "Invalid") : null),
        w.summary && !w.problem ? h("span", { class: "wf-sum", text: w.summary }) : null,
        w.problem ? h("span", { class: "wf-problem", text: w.problem }) : null,
        cats.length ? h("span", { class: "wf-cats" }, cats.map((c) => h("span", { class: "cat-tag", text: c }))) : null,
        h(
          "span",
          { class: "wf-meta" },
          plural(w.steps, "step"),
          live ? h("b", { class: "wf-live", text: " · " + plural(live, "open run") }) : null,
          usedBy.length ? " · used by " + compactNames(usedBy.map((u) => u.title ?? u.name ?? u.file)) : null,
          last ? [" · ", time(last, "last run ")] : null,
        ),
      ),
    );
  };
  // Categories are links, so a filtered list can be shared and reloaded.
  const chips = view.categories.length
    ? h(
        "nav",
        { class: "cat-bar", "aria-label": "Categories" },
        h("a", { class: "cat-chip", href: "#/workflows", "aria-current": view.active === null ? "page" : undefined }, h("span", { text: "All" }), h("span", { class: "n", text: String(view.total) })),
        view.categories.map((c) => h("a", { class: "cat-chip", href: categoryHref(c.name), "aria-current": view.active === c.name ? "page" : undefined }, h("span", { text: c.name }), h("span", { class: "n", text: String(c.count) }))),
        view.other ? h("a", { class: "cat-chip other", href: categoryHref(OTHER), "aria-current": view.active === OTHER ? "page" : undefined }, h("span", { text: "No category" }), h("span", { class: "n", text: String(view.other) })) : null,
      )
    : null;
  const tools = view.total > 4 || chips ? h("div", { class: "wf-tools" }, chips, view.total > 4 ? wfSearch : null) : null;
  const results = view.items.length
    ? [h("div", { class: "wf-grid" }, view.items.map(card))]
    : [h("p", { class: "hint", text: wfSearch.value.trim() ? "No workflow matches “" + wfSearch.value.trim() + "”." : "No workflows in this category." })];
  return [
    r.category ? backLink() : null,
    head,
    tools,
    ...results,
    // Helpers an author marked internal: still browsable, set apart, with their callers.
    view.internal.length
      ? disclose(
          "wf:internal",
          "Internal workflows · " + view.internal.length,
          [h("p", { class: "hint", text: "Their authors marked them internal: other workflows run them as a part. Open one to see what calls it." }), h("div", { class: "wf-grid" }, view.internal.map(card))],
          { cls: "internal-list" },
        )
      : null,
    // A phone's top bar has no room for Extensions; this is its way in.
    h("a", { class: "phone-only ext-way", href: "#/extensions" }, h("span", { text: "Extensions" }), h("span", { class: "hint", text: "What tools add to this project" })),
  ];
}

/**
 * Where an author sets a workflow's icon, color and categories. The viewer is
 * read-only, so this names the file and the exact lines to write.
 */
function customizeGuide(def) {
  const icon_ = def?.icon ?? "cube";
  const color = def?.iconColor ?? "teal";
  const cats = categoriesOf(def);
  const lines = ["icon: " + icon_, "iconColor: " + color, "categories: [" + (cats.length ? cats.join(", ") : "Art, Props") + "]"];
  return [
    h(
      "p",
      {},
      "Add these lines to the opening ",
      h("code", { text: "```flow" }),
      " block of ",
      def ? h("code", { text: def.file }) : "the workflow's Markdown file",
      ". The viewer updates when the file is saved.",
    ),
    copyable(lines.join("\n")),
    h("p", { class: "hint" }, "A workflow can be in several categories. Add ", h("code", { text: "internal: true" }), " only to a helper that other workflows run as a part; it moves to Internal workflows."),
    h("p", { class: "label", text: "Icons" }),
    h("ul", { class: "icon-gallery" }, Object.keys(WORKFLOW_ICONS).map((name) => h("li", {}, workflowIcon({ icon: name, iconColor: def?.iconColor }, "sm"), h("code", { text: name })))),
    h("p", { class: "label", text: "Colors" }),
    h("ul", { class: "icon-gallery colors" }, WORKFLOW_COLORS.map((c) => h("li", {}, workflowIcon({ icon: def?.icon ?? "workflow", iconColor: c }, "sm"), h("code", { text: c })))),
  ];
}

// ---------- reusable steps ----------
// A reusable step is one visit's instructions and outcomes in its own file.
// Workflows use it and choose its routes; it never routes itself, so it is
// listed apart from workflows, child workflows included.

const STEP_KIND = { agent: "Agent step", check: "Automatic check" };

const stepName = (x) => x.title ?? x.name ?? x.file.split("/").pop().replace(/\.md$/, "");

// The search box survives live refreshes, so typing is never interrupted.
const stepSearch = h("input", { type: "search", class: "wf-search", placeholder: "Search reusable steps", "aria-label": "Search reusable steps", autocomplete: "off", spellcheck: "false" });
stepSearch.addEventListener("input", () => renderHome());

function stepsPage() {
  const intro = h(
    "p",
    { class: "home-sub steps-intro" },
    "Single steps that several workflows share. Each workflow supplies the inputs and decides where every outcome leads. Work with its own routes is a workflow, listed under ",
    h("a", { href: "#/workflows", text: "Workflows" }),
    ".",
  );
  const head = (sub) => h("div", { class: "home-head" }, h("h1", { text: "Reusable steps" }), sub);
  if (state.steps === null)
    return [head(intro), state.stepsError ? h("p", { class: "hint", text: "The reusable steps could not be read." }) : h("div", { class: "wf-grid" }, h("div", { class: "sk sk-card" }), h("div", { class: "sk sk-card" }))];
  if (!state.steps.length)
    return [
      head(intro),
      h(
        "div",
        { class: "empty" },
        h("p", {}, "No reusable steps yet. Put a step's title, instructions, inputs and outcomes in a Markdown file under ", h("code", { text: ".overmaind/steps" }), ", then name it with ", h("code", { text: "use" }), " in a workflow step."),
      ),
    ];
  const r = parseRoute();
  const view = browseSteps(state.steps, { folder: r.folder ?? null, query: stepSearch.value });
  // Folders under .overmaind/steps group the library, the way categories group workflows.
  const chips =
    view.folders.length > 1 || view.none
      ? h(
          "nav",
          { class: "cat-bar", "aria-label": "Folders" },
          h("a", { class: "cat-chip", href: "#/steps", "aria-current": view.active === null ? "page" : undefined }, h("span", { text: "All" }), h("span", { class: "n", text: String(view.total) })),
          view.folders.map((f) => h("a", { class: "cat-chip", href: folderHref(f.name), "aria-current": view.active === f.name ? "page" : undefined }, h("span", { text: f.name }), h("span", { class: "n", text: String(f.count) }))),
          view.none ? h("a", { class: "cat-chip other", href: folderHref(NO_FOLDER), "aria-current": view.active === NO_FOLDER ? "page" : undefined }, h("span", { text: "No folder" }), h("span", { class: "n", text: String(view.none) })) : null,
        )
      : null;
  const tools = view.total > 4 || chips ? h("div", { class: "wf-tools" }, chips, view.total > 4 ? stepSearch : null) : null;
  const q = stepSearch.value.trim();
  return [
    r.folder ? backLink() : null,
    head(intro),
    tools,
    view.items.length
      ? h("div", { class: "wf-grid step-grid", role: "list" }, view.items.map(stepCard))
      : h("p", { class: "hint", text: q ? "No reusable step matches “" + q + "”." : "No reusable steps in this folder." }),
  ];
}

// ---------- extensions ----------

const CAPABILITY_TEXT = {
  "visit-results/v1": { name: "Results on steps", what: "Kinds of result people can open on a step" },
  "reviews/v1": { name: "Reviews", what: "Ways a person can judge each published item when a step asks" },
};
const PRESENTATION_TEXT = { image: "image", images: "images", model: "3D model", text: "text", file: "file" };
const extensionName = (x) => x.title ?? (x.id ? x.id.charAt(0).toUpperCase() + x.id.slice(1) : x.file);

function extensionsPage() {
  const intro = h(
    "p",
    { class: "home-sub" },
    "Tools that add to overmAInd in this project. Workflows run the same without them. The project chooses which to enable in ",
    h("code", { text: ".overmaind/extensions.json" }),
    ".",
  );
  const head = h("div", { class: "home-head" }, h("h1", { text: "Extensions" }), intro);
  const view = state.extensions;
  if (!view) return [head, state.extensionsError ? h("p", { class: "hint", text: "The project's extensions could not be read." }) : h("div", { class: "wf-grid" }, h("div", { class: "sk sk-card" }))];
  const problems = view.problems.length
    ? h("div", { class: "ext-problems", role: "alert" }, h("b", { text: "The extension settings have problems" }), h("ul", {}, view.problems.map((p) => h("li", { text: p }))))
    : null;
  const list = view.extensions.length
    ? h("div", { class: "ext-list", role: "list" }, view.extensions.map(extensionCard))
    : h("div", { class: "empty" }, h("p", {}, "No extensions are enabled. Workflows work fully without them. A tool that offers one adds it to ", h("code", { text: ".overmaind/extensions.json" }), " when you set the tool up in this project."));
  const origin = (o) => h("li", {}, h("code", { text: o.origin }), h("span", { class: "ext-scope", text: o.scope === "machine" ? "this machine only" : "this project" }));
  const settings =
    view.toolOrigins.length || view.exportRoots.length
      ? h(
          "section",
          { class: "ext-settings" },
          h("h2", { text: "Project settings" }),
          view.toolOrigins.length ? h("div", {}, h("h3", { text: "Waiting steps may link to" }), h("ul", { class: "ext-rows" }, view.toolOrigins.map(origin))) : null,
          view.exportRoots.length ? h("div", {}, h("h3", { text: "Tools may publish files from" }), h("ul", { class: "ext-rows" }, view.exportRoots.map((d) => h("li", {}, h("code", { text: d + "/" }))))) : null,
        )
      : null;
  return [head, problems, list, settings];
}

function extensionCard(x) {
  const bad = x.problems.length > 0;
  return h(
    "article",
    { class: "ext-card" + (bad ? " invalid" : ""), role: "listitem" },
    h(
      "div",
      { class: "ext-top" },
      h("h2", { text: extensionName(x) }),
      bad ? chip("blocked", x.capabilities.some((c) => c.supported && c.types.length) ? "Partly working" : "Not working") : null,
    ),
    h("div", { class: "ext-meta" }, x.id ? h("code", { text: x.id }) : null, h("span", { text: x.file })),
    x.description ? h("p", { class: "ext-desc", text: x.description }) : null,
    x.capabilities
      .filter((c) => c.supported)
      .map((c) => {
        const text = CAPABILITY_TEXT[c.name] ?? { name: c.name, what: "" };
        return h(
          "section",
          { class: "ext-cap" },
          h("h3", {}, h("span", { text: text.name }), h("code", { class: "ext-cap-id", text: c.name })),
          text.what ? h("p", { class: "hint", text: text.what + ":" }) : null,
          h(
            "ul",
            { class: "ext-rows" },
            c.types.map((t) => h("li", {}, h("b", { text: t.label }), h("span", { class: "ext-shows", text: "shown as " + t.presentations.map((p) => PRESENTATION_TEXT[p] ?? p).join(", ") }), h("code", { text: t.id }))),
            (c.reviews ?? []).map((k) => h("li", {}, h("b", { text: k.label }), h("span", { class: "ext-shows", text: k.verdicts.join(" · ") }), h("code", { text: k.id }))),
          ),
        );
      }),
    bad ? h("ul", { class: "ext-issues" }, x.problems.map((p) => h("li", { text: p }))) : null,
  );
}

function stepCard(x) {
  const used = x.workflowCount ? "Used in " + plural(x.workflowCount, "workflow") : "Not used yet";
  return h(
    "a",
    { class: "wf-card step-card" + (x.problem ? " invalid" : ""), href: stepHref(x.file), role: "listitem" },
    stepIcon(x),
    h(
      "span",
      { class: "wf-text" },
      h("span", { class: "wf-top" }, h("b", { text: stepName(x) }), x.problem ? chip("blocked", "Invalid") : null),
      x.summary && !x.problem ? h("span", { class: "wf-sum" }, ...plainCode(x.summary)) : null,
      x.problem ? h("span", { class: "wf-problem", text: x.problem }) : null,
      h("span", { class: "wf-meta" }, x.kind ? STEP_KIND[x.kind] + " · " : null, h("span", { class: x.workflowCount ? "" : "unused", text: used })),
    ),
  );
}

function renderStep(file) {
  const detail = $("#detail");
  if (state.stepDefError === "missing") {
    mounted = null;
    detail.replaceChildren(notice("Reusable step not found", ["No reusable step in this project has the path ", h("code", { text: file }), "."], h("a", { class: "btn", href: "#/steps", text: "All reusable steps" })));
    document.title = "Reusable step not found · overmAInd";
    return;
  }
  const def = state.stepDef;
  if (!def || def.file !== file) {
    mounted = null;
    detail.replaceChildren(state.stepDefError === "unavailable" ? notice("Reusable step unavailable", "The reusable steps could not be read. This page retries on the next change.") : skeletonPage());
    return;
  }
  const fresh = !mounted || mounted.kind !== "step" || !detail.contains(mounted.body);
  if (fresh) mount("step");
  document.title = stepName(def) + " · Reusable step · overmAInd";
  const top = $("#detail .page")?.scrollTop ?? 0;
  const focused = mounted.body.contains(document.activeElement) ? document.activeElement.dataset.keep : null;
  mounted.body.replaceChildren(...stepPage(def).flat(Infinity).filter(Boolean));
  if (!fresh) $("#detail .page").scrollTop = top;
  if (focused) mounted.body.querySelector('[data-keep="' + CSS.escape(focused) + '"]')?.focus({ preventScroll: true });
  if (fresh) {
    const title = mounted.body.querySelector("h1");
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }
}

/**
 * A reusable step, purpose first: what it does, what it reads and what it
 * reports. Beside that, every workflow step that uses it and where each of
 * its outcomes leads there. Raw bindings, paths and commands stay one click away.
 */
function stepPage(def) {
  const uses = def.uses;
  // How many steps use it and how many workflows they are in are different counts.
  const usedLine = uses.length ? plural(uses.length, "step") + " in " + plural(def.workflowCount, "workflow") : null;
  const lede = def.problem ? null : def.instructions.find((b) => b.t === "p");
  const terms = (list, term) => h("dl", { class: "step-terms" }, list.map((x) => [h("dt", {}, term(x.name)), h("dd", {}, x.description ? plainCode(x.description) : h("span", { class: "hint", text: "No description." }))]));
  const head = h(
    "header",
    { class: "step-head" },
    backLink(),
    h("div", { class: "title-row" }, stepIcon(def, "head"), h("h1", { text: stepName(def) }), def.problem ? chip("blocked", "Invalid") : null),
    h("p", { class: "step-meta" }, def.kind ? STEP_KIND[def.kind] + " · " : "Reusable step · ", usedLine ? "used by " + usedLine : h("span", { class: "unused", text: "not used yet" })),
    // The opening paragraph as authored, code spans included; the summary drops them.
    lede ? h("p", { class: "step-lede" }, inlineNodes(lede.c)) : def.summary && !def.problem ? h("p", { class: "step-lede", text: def.summary }) : null,
    def.problem ? h("p", { class: "banner blocked" }, h("b", { text: "This file cannot be read as a reusable step. " }), def.problem) : null,
  );
  const contract = def.problem
    ? null
    : h(
        "section",
        { class: "step-sec step-contract", "aria-label": "Inputs and outcomes" },
        h("div", { class: "step-block" }, h("h2", { class: "section-title", text: "Inputs" }), def.inputs === null ? h("p", { class: "hint", text: "This step doesn't list its inputs." }) : def.inputs.length ? terms(def.inputs, (n) => h("code", { text: n })) : h("p", { class: "hint", text: "It reads no inputs." })),
        h("div", { class: "step-block" }, h("h2", { class: "section-title", text: def.outcomes.length > 1 ? "Outcomes" : "Outcome" }), terms(def.outcomes, (n) => h("span", { class: "outcome", text: n }))),
      );
  // Instructions of one paragraph are the lede already, shown in full.
  const instructions = def.problem || (lede && def.instructions.length === 1)
    ? null
    : h(
        "section",
        { class: "step-sec step-instructions" },
        h("h2", { class: "section-title", text: "Instructions" }),
        def.instructions.length
          ? h("div", { class: "step-prose" }, prose(def.instructions))
          : h("p", { class: "hint", text: def.kind === "check" ? "A project command reports the outcome. It is under Technical details." : "This step has no instructions." }),
      );
  const unreadable = (state.workflows ?? []).filter((w) => w.problem).length;
  const usedIn = h(
    "section",
    { class: "step-sec step-uses" },
    h("div", { class: "sec-head" }, h("h2", { class: "section-title", text: "Used in" }), usedLine ? h("span", { class: "hint", text: usedLine }) : null),
    uses.length ? useGroups(def) : h("p", { class: "hint", text: "Not used by any workflow yet." }),
    unreadable ? h("p", { class: "hint", text: "Some workflows couldn't be read, so this list may be incomplete." }) : null,
  );
  const extras = h(
    "section",
    { class: "step-sec step-extras", "aria-label": "Using this step" },
    def.problem ? null : useItGuide(def),
    disclose(
      "steptech:" + def.file,
      "Technical details",
      h(
        "dl",
        { class: "facts" },
        def.name ? [h("dt", { text: "Name" }), h("dd", { class: "mono", text: def.name })] : null,
        h("dt", { text: "File" }),
        h("dd", { class: "mono", text: def.file }),
        def.check ? [h("dt", { text: "Command" }), h("dd", { class: "mono", text: def.check.join(" ") })] : null,
        def.outcomes.length ? [h("dt", { text: "Outcomes" }), h("dd", { class: "mono", text: def.outcomes.map((o) => o.name).join(", ") })] : null,
        h("dt", { text: "Inspect" }),
        h("dd", {}, copyable("overmaind steps " + (def.name ?? def.file))),
      ),
      { cls: "tech" },
    ),
  );
  return [head, h("div", { class: "step-cols" + (def.problem ? " solo" : "") }, h("div", { class: "step-main" }, contract, instructions), h("div", { class: "step-side" }, usedIn, extras))];
}

/** Every use, grouped by its workflow: the exact step, where each outcome leads there, and what it supplies. */
function useGroups(def) {
  const groups = new Map();
  for (const u of def.uses) groups.set(u.file, [...(groups.get(u.file) ?? []), u]);
  const ordered = [...groups].sort(([a, x], [b, y]) => (x[0].title ?? fileTitle(a)).localeCompare(y[0].title ?? fileTitle(b)));
  return h(
    "ul",
    { class: "use-groups" },
    ordered.map(([file, list]) => {
      const wfTitle = list[0].title ?? fileTitle(file);
      return h(
        "li",
        { class: "use-group" },
        h("a", { class: "use-wf", href: workflowHref(file) }, workflowIcon(workflowEntry(file), "xs"), h("span", { text: wfTitle })),
        h(
          "ul",
          { class: "use-list" },
          list.map((u) =>
            h(
              "li",
              { class: "use" },
              h(
                "a",
                { class: "use-step", href: workflowStepHref(file, u.step), "data-keep": "use:" + file + "#" + u.step, "aria-label": u.stepTitle + ", in " + wfTitle + ". Open the step in its workflow" },
                h("span", { class: "use-title", text: u.stepTitle }),
                h("span", { class: "use-open", "aria-hidden": "true" }, h("span", { text: "Open" }), icon("next")),
              ),
              u.routes.length
                ? h(
                    "ul",
                    { class: "use-routes", "aria-label": "Routes" },
                    u.routes.map((x) => h("li", {}, def.outcomes.length > 1 || u.routes.length > 1 ? h("span", { class: "outcome", text: x.outcome }) : null, icon("arrow"), h("span", { class: x.to ? "" : "end", text: x.to ? (x.toTitle ?? x.to) : "End" }))),
                  )
                : null,
              u.with.length
                ? disclose(
                    "with:" + def.file + ":" + file + "#" + u.step,
                    "Supplies " + plural(u.with.length, "input"),
                    h("dl", { class: "facts" }, u.with.map((w) => [h("dt", {}, h("code", { text: w.name })), h("dd", { class: "mono", text: w.value })])),
                    { cls: "caller-inputs" },
                  )
                : null,
            ),
          ),
        ),
      );
    }),
  );
}

/**
 * A step to paste into a workflow. `use` paths are relative to the workflow's
 * own file, so the snippet is written for a chosen workflow folder.
 */
function useItGuide(def) {
  const folders = [...new Set((state.workflows ?? []).map((w) => folderOf(w.file)))].sort();
  if (!folders.length) folders.push(".overmaind/workflows");
  const usual = def.uses[0] ? folderOf(def.uses[0].file) : folders.includes(".overmaind/workflows") ? ".overmaind/workflows" : folders[0];
  const chosen = folders.includes(state.snippetFolder) ? state.snippetFolder : usual;
  const block = copyable(useSnippet(def, chosen), "snippet");
  const select = h(
    "select",
    {
      class: "snippet-folder",
      "data-keep": "snippet-folder",
      onchange: (e) => {
        state.snippetFolder = e.target.value;
        block.querySelector("code").textContent = useSnippet(def, e.target.value);
      },
    },
    folders.map((f) => h("option", { value: f, selected: f === chosen, text: f || "(project root)" })),
  );
  return disclose("snippet:" + def.file, "Use it in a workflow", [
    h("label", { class: "snippet-where" }, h("span", { text: "Workflow folder" }), select),
    block,
    def.inputs === null
      ? h("p", { class: "hint" }, "This step doesn't list its inputs. Without ", h("code", { text: "with" }), ", it receives the run's inputs.")
      : h("p", { class: "hint", text: def.outcomes.length > 1 ? "Fill in each input, and point each outcome at a step of the workflow." : "Fill in each input." }),
  ]);
}

/** The nav names where things stand: what needs a person, and how much there is. */
function syncNav() {
  syncBack();
  const nav = $("#topnav");
  if (!nav) return;
  const here = destination();
  const attention = state.runs ? attentionItems().length : 0;
  const live = (state.runs ?? []).filter(isLive).length;
  for (const a of nav.querySelectorAll("a[data-nav]")) {
    const key = a.dataset.nav;
    if (key === here) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
    const badge = a.querySelector(".nav-count");
    const n = key === "runs" ? attention || live : 0;
    if (badge) {
      badge.textContent = n ? String(n) : "";
      badge.className = "nav-count" + (key === "runs" && attention ? " hot" : "");
    }
    a.setAttribute("aria-label", key === "runs" ? "Runs" + (attention ? ", " + attention + " need you" : live ? ", " + live + " open" : "") : key === "steps" ? "Reusable steps" : key === "extensions" ? "Extensions" : "Workflows");
  }
}

// ---------- workflow page ----------

function renderWorkflow(file) {
  const detail = $("#detail");
  if (state.definitionError === "missing") {
    mounted = null;
    detail.replaceChildren(notice("Workflow not found", ["No discoverable workflow in this project has the path ", h("code", { text: file }), "."], h("a", { class: "btn", href: "#/workflows", text: "All workflows" })));
    document.title = "Workflow not found · overmAInd";
    return;
  }
  const def = state.definition;
  if (!def || def.file !== file) {
    mounted = null;
    detail.replaceChildren(state.definitionError === "unavailable" ? notice("Workflow unavailable", "The workflow definitions could not be read. This page retries on the next change.") : skeletonPage());
    return;
  }
  document.title = (def.title ?? file) + " · overmAInd";
  if (def.error) {
    mounted = null;
    detail.replaceChildren(
      h(
        "div",
        { class: "page definition-error" },
        backLink(),
        h("h1", { text: def.name ?? def.file }),
        h("p", { class: "banner blocked" }, h("b", { text: "This definition cannot be read. " }), def.error),
        h("p", { class: "hint", text: "Other workflows are unaffected. This page updates when the file is saved." }),
        def.callers.length ? [h("h2", { class: "label", text: "Called by" }), h("div", { class: "links" }, def.callers.map((c) => workflowLink(c.file, (c.title ?? c.file) + " · " + c.stepTitle)))] : null,
      ),
    );
    return;
  }
  if (!mounted || mounted.kind !== "workflow" || !detail.contains(mounted.head)) mount("workflow");
  const firstPara = def.description.find((b) => b.t === "p");
  const live = runsOf(def.file).filter(isLive);
  mounted.head.replaceChildren(...[
    backLink(),
    h(
      "div",
      { class: "title-row" },
      workflowIcon(def, "head"),
      h("h1", { text: def.title }),
      def.problems.length ? chip("blocked", "Invalid") : null,
      live.length ? h("a", { class: "quiet-link", href: "#/run/" + live[0].id, text: plural(live.length, "open run") }) : null,
      isInternal(def) ? h("span", { class: "chip idle", text: "Internal", title: "Its author marked it as a part other workflows run" }) : null,
      h("button", { type: "button", class: "icon-button head-more", "aria-label": "Workflow details", title: "Details", onclick: () => selectOverview() }, icon("info")),
    ),
    firstPara ? h("p", { class: "lede" }, inlineNodes(firstPara.c)) : null,
    categoriesOf(def).length ? h("p", { class: "head-cats", "aria-label": "Categories" }, categoriesOf(def).map((c) => h("a", { href: categoryHref(c), title: "Browse " + c }, h("span", { class: "cat-tag", text: c })))) : null,
    ...def.problems.map((p) => h("p", { class: "banner blocked" }, h("b", { text: "Validation · " }), p)),
  ].filter(Boolean));
  // The address names a step to select once the definition is here: a link
  // from a reusable step's use, Back from one, or a shared address.
  let reveal = false;
  if (state.pendingStep !== undefined) {
    const want = state.pendingStep;
    state.pendingStep = undefined;
    if (want !== null && def.steps.some((x) => x.id === want)) {
      reveal = state.selected !== want;
      state.selected = want;
    } else if (want !== null) syncSelectionHash();
    // An address that names no step clears a step selected before it.
    else if (state.selected && !isStart(state.selected) && state.selected !== END) {
      state.selected = null;
      closeSheet();
    }
  }
  renderSide(reveal ? "forward" : null);
  drawDiagram();
  if (reveal) {
    if (narrow()) openSheet();
    revealNode(state.selected);
  }
}

/** Bring a selected node into view on the map, as an arriving link expects. */
function revealNode(id) {
  requestAnimationFrame(() => {
    const n = mounted?.layout?.nodes.find((x) => x.id === id);
    const board = mounted?.board;
    if (!n || !board) return;
    const inY = n.y >= board.scrollTop && n.y + n.h <= board.scrollTop + board.clientHeight;
    const inX = n.x >= board.scrollLeft && n.x + n.w <= board.scrollLeft + board.clientWidth;
    if (inY && inX) return;
    // Not smooth: a live redraw keeps the board's scroll position and would cut it short.
    board.scrollTo({ top: inY ? board.scrollTop : Math.max(0, n.y - board.clientHeight / 3), left: inX ? board.scrollLeft : Math.max(0, n.x - board.clientWidth / 4) });
  });
}

/**
 * A workflow page's address names its selected step, without adding history:
 * the address can be shared, and Back from a page opened here returns to the
 * same selection.
 */
function syncSelectionHash() {
  const r = parseRoute();
  if (r.kind !== "workflow" || mounted?.kind !== "workflow") return;
  const id = state.selected && !isStart(state.selected) && state.selected !== END ? state.selected : null;
  const hash = id ? workflowStepHref(r.file, id) : workflowHref(r.file);
  if (hash === location.hash) return;
  history.replaceState(history.state, "", hash);
  lastHash = hash;
  lastRoute = parseRoute();
}

/** The reusable steps a workflow uses, each once, linked to its page. */
function reusedSteps(def) {
  const files = [...new Set(def.steps.map((x) => x.shared).filter(Boolean))];
  if (!files.length) return null;
  return [
    h("h2", { class: "label", text: "Reusable steps it uses" }),
    h("div", { class: "links" }, files.map((file) => h("a", { class: "pill-link reuse", href: stepHref(file) }, stepIcon(stepEntry(file) ?? { kind: def.steps.find((x) => x.shared === file).kind }, "xs"), h("span", { text: stepEntry(file)?.title ?? def.steps.find((x) => x.shared === file).title })))),
  ];
}

/**
 * The way from a step on a workflow's map to the reusable step it uses. Its
 * file path stays under Technical details.
 */
function reuseLink(file, kind) {
  const entry = stepEntry(file);
  const n = entry?.workflowCount ?? 0;
  return h(
    "a",
    { class: "reuse-link", href: stepHref(file), title: "Open the reusable step " + (entry?.title ?? file) },
    stepIcon(entry ?? { kind }, "xs"),
    h("span", { class: "rl-text" }, h("b", { text: "Reusable step" }), n > 1 ? h("span", { text: " · used in " + plural(n, "workflow") }) : n === 1 ? h("span", { text: " · used only here" }) : null),
    icon("next", "rl-go"),
  );
}

function workflowLink(file, label) {
  return h("a", { class: "pill-link", href: workflowHref(file), onclick: (e) => e.stopPropagation() }, icon("call"), h("span", { text: label ?? calledTitle(file) }));
}


const startId = (start) => (start.name === null ? "@start" : "@start:" + start.name);
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const sameWords = (a, b) => a.toLowerCase().replace(/\W+/g, " ").trim() === b.toLowerCase().replace(/\W+/g, " ").trim();

/** What a person reads first about a start: the author's description, or where it begins. */
function startTitle(wf, start) {
  if (start.description) return start.description;
  if (start.name) return capital(start.name.replace(/[-_]+/g, " "));
  return "Starts at " + stepTitle(wf, start.at);
}

/** The opening sentence of an input's description: what to supply, in words. */
function firstSentence(text) {
  const t = text.trim();
  return (/^[\s\S]*?[.!?](?=\s|$)/.exec(t)?.[0] ?? t).trim();
}

/**
 * What a start asks of a person and what it sets going. The diagram already
 * shows where it leads, so the panel never restates the route: the first
 * step's own summary, what to supply, and the command behind a disclosure.
 */
function startBody(wf, start) {
  const first = wf.steps.find((x) => x.id === start.at);
  return [
    first?.summary ? [h("h3", { class: "label", text: "What happens" }), h("p", { class: "start-what" }, ...plainCode(first.summary))] : null,
    h("h3", { class: "label", text: "You supply" }),
    start.inputs.length
      ? h("ul", { class: "start-supply" }, start.inputs.map((i) => h("li", {}, i.description ? plainCode(firstSentence(i.description)) : h("code", { text: i.name }))))
      : h("p", { class: "start-supply none", text: "Nothing. It can start as it is." }),
    disclose(
      "start:" + wf.file + ":" + start.name,
      "Start from the command line",
      [
        start.inputs.length ? h("dl", { class: "inputs" }, start.inputs.map((i) => [h("dt", {}, h("code", { text: i.name })), h("dd", {}, ...plainCode(i.description ?? "No description."))])) : null,
        // Any discoverable workflow starts this way, by its discovery name or
        // its project-relative path, whether or not other workflows call it.
        copyable(startCommand(workflowEntry(wf.file)?.name ?? wf.file, start)),
      ],
      { cls: "start-cli tech" },
    ),
  ];
}

/** Whether, and by whom, the run on screen began at this start. */
function startUse(run, start) {
  const began = run.visits[0]?.started;
  // The same rule the diagram uses to mark the start a run took.
  if (startId(start) !== (run.start ? "@start:" + run.start : "@start"))
    return h("p", { class: "start-use other", text: "This run used another start." });
  const caller = callerOf(run);
  if (caller)
    return h("p", { class: "start-use" }, icon("call", "call-mark"), h("span", {}, "Started here by ", h("a", { href: caller.href, text: caller.step?.title ?? runName(caller.parent) }), began ? [" ", time(began)] : null, "."));
  return h("p", { class: "start-use" }, h("span", {}, "This run started here", began ? [" ", time(began)] : null, "."));
}

function copyable(text, what = "command") {
  const code = h("code", { text });
  const label = "Copy " + what;
  const btn = h("button", { type: "button", class: "copy", "aria-label": label }, icon("copy"));
  // It copies what is shown, so the text can change under the button.
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code.textContent);
      btn.classList.add("done");
      btn.setAttribute("aria-label", "Copied");
      setTimeout(() => (btn.classList.remove("done"), btn.setAttribute("aria-label", label)), 1400);
    } catch {}
  });
  return h("div", { class: "command" }, h("pre", {}, code), btn);
}

/**
 * The inspector with nothing selected on a workflow page. The diagram is the
 * source of choices, so this says what the map cannot: how the workflow has
 * been used, the author's notes, who calls it, and its machine facts.
 */
function workflowOverview(def) {
  const runs = runsOf(def.file);
  const rest = def.description.filter((b, i) => !(b.t === "p" && def.description.findIndex((x) => x.t === "p") === i));
  const shown = state.wfRunsAll ? runs : runs.slice(0, 6);
  const parts = [
    runs.length
      ? [
          h("h2", { class: "label", text: "Runs" }),
          h(
            "ul",
            { class: "rows" },
            // Every run here shares this workflow, so a named run shows only its name.
            shown.map((r) =>
              h(
                "li",
                {},
                h(
                  "a",
                  { class: "row-link", href: "#/run/" + r.id, title: "Run " + r.id },
                  chip(r.status),
                  ownName(r) ? h("span", { class: "row-title row-name", text: ownName(r) }) : h("span", { class: "row-title" }, time(r.created, "began ")),
                  h("span", { class: "row-meta" }, ownName(r) ? time(r.created, "began ") : null, ownName(r) && isLive(r) ? " · " : null, isLive(r) ? time(r.updated, "updated ") : null),
                ),
              ),
            ),
          ),
          runs.length > shown.length ? h("button", { type: "button", class: "link-button more-rows", text: "Show all " + runs.length, onclick: () => ((state.wfRunsAll = true), renderSide()) }) : null,
        ]
      : null,
    rest.length ? [h("h2", { class: "label", text: "About" }), prose(rest)] : null,
    def.callers.length ? [h("h2", { class: "label", text: "Used by" }), h("div", { class: "links" }, def.callers.map((c) => workflowLink(c.file, (c.title ?? c.file) + " · " + c.stepTitle)))] : null,
    reusedSteps(def),
  ].filter(Boolean);
  return [
    ...parts,
    // With nothing else to say, point at the map instead of leaving a void.
    parts.length ? null : h("p", { class: "hint map-hint", text: "Select a start or a step on the map to see what it needs and what it does." }),
    disclose("customize:" + def.file, "Icon, color and categories", customizeGuide(def), { cls: "customize-one" }),
    disclose(
      "file:" + def.file,
      "Technical details",
      h(
        "dl",
        { class: "facts" },
        def.name ? [h("dt", { text: "Command name" }), h("dd", { class: "mono", text: def.name })] : null,
        h("dt", { text: "File" }),
        h("dd", { class: "mono", text: def.file }),
        def.revision ? [h("dt", { text: "Revision" }), h("dd", { class: "mono", text: def.revision.slice(0, 12) })] : null,
        def.outputs.length ? [h("dt", { text: "Returns" }), h("dd", {}, h("div", { class: "tags" }, def.outputs.map((o) => h("code", { class: "tag", text: o }))))] : null,
      ),
      { cls: "tech" },
    ),
  ];
}

// ---------- run page ----------

function renderRunHead(run, wf) {
  const previousInfo = mounted.head.querySelector(".run-info");
  const sameRun = previousInfo?.dataset.run === run.id;
  const restoreInfoFocus = sameRun && previousInfo.contains(document.activeElement);
  const path = chain(run);
  const status = statusOf(run);
  // A called run names the runs above it; the nav already says this is Runs.
  const crumbs = path.length > 1 ? h("nav", { class: "crumbs", "aria-label": "Breadcrumb" }) : null;
  path.slice(0, -1).forEach((r, i) => crumbs.append(...(i ? [h("span", { class: "sep", "aria-hidden": "true", text: "/" })] : []), h("a", { href: "#/run/" + r.id, text: runName(r) })));
  const start = run.start ? wf?.starts.find((x) => x.name === run.start) : null;
  // A called run keeps its caller in front: what the calling step is for, and
  // where it sits. The reusable workflow's own name comes second.
  const caller = callerOf(run);
  const subtitle = caller
    ? [
        caller.step?.summary ? h("p", { class: "subtitle caller-why", text: caller.step.summary }) : null,
        h(
          "p",
          { class: "caller-line" },
          icon("call"),
          h("span", { text: "Called by " }),
          h("a", { href: caller.href, text: runName(caller.parent) + (caller.visit && caller.step && caller.step.title !== runName(run) ? " › " + caller.step.title : "") }),
          h("span", { class: "sep", "aria-hidden": "true", text: " · " }),
          h("span", { text: "uses " }),
          h("a", { href: workflowHref(run.workflow), text: wf?.title ?? fileTitle(run.workflow) }),
          callerReturn(caller),
        ),
        callerInputs(run, wf),
      ]
    : null;
  mounted.head.replaceChildren(
    ...[backLink(crumbs),
    h(
      "div",
      { class: "title-row" },
      // A named run shows the workflow it runs beside its name, quieter; a
      // called run says it in its caller line instead. On a phone the pair
      // shares one line, the workflow giving up width before the name.
      h(
        "span",
        { class: "head-name" },
        h("h1", { text: runName(run) }),
        !caller && runWorkflowNote(run) ? h("a", { class: "run-wf head-wf", href: workflowHref(run.workflow), title: "Open the definition of " + runWorkflowNote(run) }, workflowIcon(wf, "xs"), h("span", { text: runWorkflowNote(run) })) : null,
      ),
      checkoutTag(state.session?.checkout),
      // Open work is described by the line beside the name; the chip names only ends and problems.
      status === "active" || status === "waiting" ? null : chip(status),
      // The result link and the run's icons wrap together, never apart.
      h(
        "span",
        { class: "head-tail" },
        // A run with nothing open links its result here; renderNow fills it.
        h("span", { class: "head-result-slot" }),
        h("span", { class: "grow" }),
        h(
          "span",
          { class: "head-meta" },
          runInfo(run, wf, start, status, sameRun && previousInfo.open),
          caller || runWorkflowNote(run) ? null : h("a", { href: workflowHref(run.workflow), class: "quiet-link", title: "Open the definition of " + (wf?.title ?? run.workflow) }, workflowIcon(wf, "xs"), h("span", { class: "label-text", text: "Definition" })),
        ),
      ),
    ),
    subtitle].flat().filter(Boolean),
  );
  if (restoreInfoFocus) mounted.head.querySelector(".run-info > summary")?.focus({ preventScroll: true });
  document.title = runName(run) + (status === "active" || status === "waiting" ? "" : " · " + STATUS_LABEL[status]) + " · overmAInd";
}

/** The focal card of a run page: where the work is and what it needs. */
function renderNow() {
  if (mounted?.kind !== "run") return;
  const sess = state.session;
  const run = runById(sess.focus);
  const status = statusOf(run);
  const items = frontier(sess, run);
  const slot = mounted.head.querySelector(".head-result-slot");
  // Open work is one line in the header; a run with nothing open links its
  // result there instead. The diagram marks the step, so no band repeats it.
  slot?.replaceChildren(...[items.length ? nowLine(items, run) : headResult(sess, run, status)].filter(Boolean));
}

/** Another open step, as a row in the "+N" list. */
function nowRow(f, run) {
  const w = f.work;
  const href = visitHref(f.run.id, f.visit.n);
  const title = f.run.id === run.id ? f.visit.title : runName(f.run) + " · " + f.visit.title;
  const action = w.action ? visitView.actionButton(w.action) : null;
  action?.classList.add("small");
  const when = workTime(w);
  return h(
    "li",
    { class: "now-row w-" + w.key },
    h(
      "div",
      { class: "now-row-main" },
      h("a", { class: "now-row-step", href, text: title }),
      h("span", { class: "now-row-state" }, dot(w.key), h("span", { text: w.label }), when ? h("span", { class: "now-line-time" }, " · ", when) : null),
      w.detail ? h("span", { class: "now-row-why", text: w.detail }) : null,
    ),
    action ?? (w.key === "decision" ? h("a", { class: "btn small action", href }, h("span", { text: "Decide" }), icon("next")) : h("a", { class: "btn small ghost", href, "aria-label": "Open " + title }, h("span", { text: "Open" }), icon("next"))),
  );
}

/**
 * The run's open work as one line: its state, the step, how long, and the
 * one action it asks for. Other open steps sit behind "+N".
 */
function nowLine(items, run) {
  const [f, ...rest] = items;
  const w = f.work;
  const href = visitHref(f.run.id, f.visit.n);
  const title = f.run.id === run.id ? f.visit.title : runName(f.run);
  const action = w.action ? visitView.actionButton(w.action) : null;
  action?.classList.add("small");
  const when = workTime(w);
  const more = rest.length
    ? h(
        "details",
        { class: "now-others run-info", "data-run": run.id + ":now" },
        h("summary", { title: plural(rest.length, "other open step"), "aria-label": plural(rest.length, "other open step") }, h("span", { text: "+" + rest.length })),
        h("div", { class: "run-info-panel now-others-panel", role: "group", "aria-label": "Also open" }, h("ul", { class: "now-rows" }, rest.map((x) => nowRow(x, run)))),
      )
    : null;
  return h(
    "span",
    { class: "now-line w-" + w.key, title: w.detail ?? "" },
    h("span", { class: "now-line-state" }, dot(w.key), h("span", { text: w.label })),
    h("a", { class: "now-line-step", href, text: title }),
    when ? h("span", { class: "now-line-time" }, when) : null,
    more,
    action ?? (w.key === "decision" ? h("a", { class: "btn small action now-line-open", href }, h("span", { text: "Decide" }), icon("next")) : h("a", { class: "btn small ghost now-line-open", href, "aria-label": "Open " + title }, h("span", { text: "Open" }), icon("next"))),
    w.key === "processing" ? activityBar() : null,
  );
}

/**
 * A run with nothing open links what it produced: one compact link to the
 * exact attempt that published it. The status chip beside it already says the
 * run ended; with nothing published there is no link, and the run details say
 * which step came last.
 */
function headResult(sess, run, status) {
  const res = latestThumb(sess, run);
  if (!res) return null;
  const from = res.step?.title;
  // A short action, not the publication's title: that title often repeats the
  // run's own identity and reads as another run. The title stays in the
  // tooltip and the accessible name.
  const action = status === "finished" ? "Open result" : "Latest result";
  const full = res.label + (from ? ", from " + from : "");
  return h(
    "a",
    { class: "head-result", href: res.href, title: full + " · opens the attempt that published it", "aria-label": action + ": " + full },
    h("span", { class: "head-result-thumb" }, thumbImg(res.url, "")),
    h("span", { class: "head-result-name", text: action }),
    icon("next"),
  );
}

/** When and how the run began and ended, on demand. */
function runInfo(run, wf, start, status, isOpen) {
  const first = run.visits[0];
  if (!first) return null;
  const last = liveVisits(run).at(-1);
  const sess = state.session;
  const ended = status === "finished" || status === "cancelled" ? (run.id === sess.root ? sess.finished : null) ?? last?.ended ?? null : null;
  const startText = start?.description ?? start?.name ?? (wf?.starts?.length > 1 && run.start ? run.start : null);
  const rows = [
    startText ? ["Started", h("span", { text: startText })] : null,
    ["Began", h("span", {}, time(first.started), " · " + new Date(first.started).toLocaleString())],
    ended ? [status === "finished" ? "Finished" : "Ended", h("span", {}, time(ended), " · took " + span(first.started, ended))] : null,
    last && !openVisit(run) ? [status === "finished" ? "Last step" : "Stopped after", h("span", { text: last.title })] : null,
    ["Visits", h("span", { text: String(liveVisits(run).length) })],
  ].filter(Boolean);
  const d = h(
    "details",
    { class: "run-info", "data-run": run.id, open: isOpen || undefined },
    h("summary", { "aria-label": "Run details" }, icon("clock"), h("span", { class: "label-text" }, time(first.started, "began ")), icon("next", "chev")),
    h("div", { class: "run-info-panel", role: "group", "aria-label": "Run details" }, h("dl", { class: "facts" }, rows.map(([k, v]) => [h("dt", { text: k }), h("dd", {}, v)]))),
  );
  d.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && d.open) {
      d.open = false;
      d.querySelector("summary").focus();
    }
  });
  return d;
}

// A run-details panel closes when the reader clicks elsewhere.
document.addEventListener("click", (e) => {
  for (const d of document.querySelectorAll("details.run-info[open]")) if (!d.contains(e.target)) d.open = false;
});

// "for 3m" reads better than "for 3m ago".
function forTime(iso) {
  return h("time", { datetime: iso, title: new Date(iso).toLocaleString(), text: span(iso) });
}

function historyRows(run, wf, limit, depth = 0) {
  const visits = [...run.visits].reverse().filter((v) => state.showSuperseded || !v.superseded);
  const shown = limit ? visits.slice(0, limit) : visits;
  // A call's own steps show under it, so rounds inside a called workflow,
  // such as a person sending a painting back, are part of this story.
  const inner = (kid) => {
    const kidVisits = kid.visits.filter((x) => state.showSuperseded || !x.superseded).length;
    if (!kidVisits) return null;
    const cap = depth ? 4 : 6;
    return [
      historyRows(kid, state.session.workflows[kid.workflow], cap, depth + 1),
      kidVisits > cap ? h("a", { class: "tl-sub-more", href: "#/run/" + kid.id, text: "All " + kidVisits + " steps in " + (state.session.workflows[kid.workflow]?.title ?? fileTitle(kid.workflow)) }) : null,
    ];
  };
  const open = openVisit(run);
  // A live edit to the workflow sets earlier visits aside. Mark where that
  // happened once, between rounds, instead of tagging every replaced row.
  const brokeAfter = (v) => {
    const i = run.visits.indexOf(v);
    const later = run.visits[i + 1];
    return v.superseded && later && (!later.superseded || !v.ended);
  };
  const edited = h("li", { class: "tl-break", "aria-label": "The workflow was edited here; the steps below it no longer count" }, h("span", { text: "Workflow edited · earlier steps set aside" }));
  return h(
    "ol",
    { class: "timeline" + (depth ? " sub" : "") },
    shown.flatMap((v, i) => [i > 0 && brokeAfter(v) ? edited.cloneNode(true) : null, (() => {
      const current = v === open;
      const attempt = visitView.attemptNumber(run, v);
      const kids = v.children.map(runById).filter(Boolean);
      const w = current ? visitWork(run, v) : null;
      const st = w ? "w-" + w.key : v.superseded ? "superseded" : "done";
      const outcome = chosenOutcome(wf, v);
      // The title link stretches over the row; child chips sit above it.
      return h(
        "li",
        { class: "tl " + st, "data-visit": v.n },
        h("span", { class: "tl-dot", "aria-hidden": "true" }),
        h(
          "div",
          { class: "tl-main" },
          h(
            "div",
            { class: "tl-top" },
            h("a", { class: "tl-link", href: visitHref(run.id, v.n), "aria-label": v.title + (attempt > 1 ? ", attempt " + attempt : "") + (outcome ? ", " + outcome : "") + (w ? ", " + w.label : "") }, h("b", { text: v.title })),
            attempt > 1 ? h("span", { class: "tl-att", text: "×" + attempt }) : null,

            h("span", { class: "grow" }),
            v.attachmentCount ? h("span", { class: "tl-clip", title: plural(v.attachmentCount, "attachment") }, icon("clip"), String(v.attachmentCount)) : null,
            time(v.started),
          ),
          v.superseded && !v.ended
            ? h("div", { class: "tl-route" }, h("span", { text: "Set aside by a workflow edit" }))
            : v.ended
            ? h("div", { class: "tl-route" }, outcome ? h("span", { class: "tl-out", text: outcome }) : null, h("span", { class: "arrow", text: "→ " + stepTitle(wf, v.next) }))
            : w
              ? h("div", { class: "tl-route is-live" }, h("b", { class: "w-label", text: w.label }), w.detail && !w.many && w.key !== "blocked" ? " · " + w.detail : "")
              : null,
          // A lone child is the visit itself; only branches and items need names.
          kids.length > 1 ? h("div", { class: "tl-kids" }, kids.map((k) => kidChip(k, v))) : null,
          kids.length === 1 && depth < 2 ? h("div", { class: "tl-sub" }, inner(kids[0])) : null,
        ),
      );
    })()]).filter(Boolean),
  );
}

/** Inside its calling visit, a branch or item needs only its own name. */
function shortChildName(kid, v) {
  const name = runName(kid);
  return name.startsWith(v.title + " · ") ? name.slice(v.title.length + 3) : name;
}

/** The state of a child run: its open work, or how it ended. */
function runWork(run, sess = state.session) {
  if (!isLive(run)) return { key: run.status === "finished" ? "finished" : "idle", label: STATUS_LABEL[run.status] ?? run.status };
  return summarizeWork(frontier(sess, run)) ?? { key: "idle", label: STATUS_LABEL[run.status] ?? run.status };
}

function kidChip(k, v) {
  const w = runWork(k);
  return h("a", { class: "kid-chip w-" + w.key, href: "#/run/" + k.id, title: runName(k) + " · " + w.label }, dot(w.key), h("span", { text: shortChildName(k, v) }));
}

/** An open visit's state; a call or fork visit takes its children's. */
function visitWork(run, v, sess = state.session) {
  const kids = v.children.map((id) => runIn(sess, id)).filter(Boolean);
  if (!kids.length) return workOf(sess, run, v);
  const open = kids.filter(isLive).flatMap((k) => frontier(sess, k)).sort((a, b) => WORK_RANK[a.status] - WORK_RANK[b.status]);
  const w = summarizeWork(open) ?? workOf(sess, run, v);
  if (kids.length < 2) return w;
  const done = kids.filter((k) => k.status === "finished").length;
  return { ...w, label: w.label + " · " + done + " of " + kids.length + " returned", many: true };
}

function historyBlock(run, wf, { compact }) {
  const total = run.visits.filter((v) => state.showSuperseded || !v.superseded).length;
  const hidden = run.visits.filter((v) => v.superseded).length;
  const limit = compact && !state.historyAll ? 6 : 0;
  return [
    h("h2", { class: "label", text: "History" }),
    total ? historyRows(run, wf, limit) : h("p", { class: "hint", text: "No steps yet." }),
    h(
      "div",
      { class: "tl-foot" },
      limit && total > limit ? h("button", { type: "button", class: "link-button", text: "Show all " + total, onclick: () => ((state.historyAll = true), renderSide(), renderHistory()) }) : null,
      hidden
        ? h("button", {
            type: "button",
            class: "link-button quiet",
            text: state.showSuperseded ? "Hide replaced" : "Show " + plural(hidden, "replaced visit"),
            onclick: () => {
              state.showSuperseded = !state.showSuperseded;
              render();
            },
          })
        : null,
    ),
  ];
}

function renderHistory() {
  if (!mounted?.history || !narrow()) return;
  const run = runById(state.session.focus);
  mounted.history.replaceChildren(...historyBlock(run, state.session.workflows[run.workflow], { compact: false }).flat().filter(Boolean));
}

// ---------- side panel (inspector) ----------

function selectOverview() {
  state.selected = null;
  if (mounted) mounted.overview = true;
  syncSelectionHash();
  renderSide("forward");
  drawDiagram();
  if (narrow()) openSheet();
}

function select(id) {
  state.pinnedEdge = null;
  const was = state.selected;
  state.selected = id;
  syncSelectionHash();
  renderSide(was === id ? null : "forward");
  drawDiagram();
  if (narrow()) openSheet();
}

function clearSelection() {
  state.pinnedEdge = null;
  if (mounted) mounted.overview = false;
  const was = state.selected;
  state.selected = null;
  syncSelectionHash();
  closeSheet();
  renderSide("back");
  drawDiagram();
  if (was && !narrow()) mounted?.canvas.querySelector('[data-node="' + CSS.escape(was) + '"]')?.focus({ preventScroll: true });
}

function subject() {
  if (!mounted || mounted.kind === "visit" || mounted.kind === "home" || mounted.kind === "step") return null;
  if (mounted.kind === "workflow") {
    const wf = state.definition;
    return wf && !wf.error ? { key: "wf:" + wf.file, wf, run: null } : null;
  }
  if (!state.session) return null;
  const run = runById(state.session.focus);
  return run ? { key: run.id, wf: state.session.workflows[run.workflow], run } : null;
}

function routesOf(wf, id) {
  const step = wf.steps.find((x) => x.id === id);
  const out = wf.edges.filter((e) => e.from === id);
  if (!step) return [];
  if (step.outcomes.length === 1) {
    const e = out[0];
    return [{ outcomes: [], note: step.outcomeNotes?.[step.outcomes[0]] ?? null, to: e?.to ?? END, loop: e?.loop }];
  }
  return step.outcomes.map((o) => {
    const e = out.find((x) => x.outcomes.includes(o));
    return { outcomes: [o], note: step.outcomeNotes?.[o] ?? null, to: e?.to ?? END, loop: e?.loop };
  });
}

/** Hovering or focusing a row in the inspector lights the route it names. */
const routeHover = (edgeId) => ({
  "data-edge": edgeId,
  onmouseenter: () => emphasize(edgeId),
  onmouseleave: () => emphasize(null),
  onfocusin: () => emphasize(edgeId),
  onfocusout: () => emphasize(null),
});

/**
 * A selected step, purpose first: what it does and what it runs, where each
 * outcome goes and what it means, then what this run did there. Instructions,
 * arrivals and machine facts stay one click away.
 */
function stepPanel(wf, id, run) {
  const step = wf.steps.find((x) => x.id === id);
  if (!step) return null;
  const def = mounted.kind === "workflow" ? state.definition : null;
  const full = def?.steps.find((x) => x.id === id);
  const routes = routesOf(wf, id);
  const from = wf.edges.filter((e) => e.to === id);
  const calls = step.kind === "call" && step.call ? [{ name: null, call: step.call }] : step.forks.filter((f) => f.call);
  const seen = run ? run.visits.filter((v) => v.step === id && (!v.superseded || state.showSuperseded)) : [];
  const latest = run ? liveVisits(run).filter((v) => v.step === id).at(-1) : null;
  const thumbV = run ? [...liveVisits(run)].reverse().find((v) => v.step === id && v.thumbnail?.url) : null;
  const instructions = full?.instructions?.length ? prose(full.instructions) : null;
  const target = thumbV ? (thumbV.thumbnail.from && typeof thumbV.thumbnail.from.run === "string" ? thumbV.thumbnail.from : { run: run.id, n: thumbV.n }) : null;
  return [
    h("div", { class: "panel-head" }, h("p", { class: "kind k-" + step.kind }, icon(step.kind), h("span", { text: kindLabel(step) })), h("h2", { text: step.title })),
    full?.shared ? reuseLink(full.shared, step.kind) : null,
    thumbV ? h("a", { class: "panel-preview", href: visitHref(target.run, target.n), "aria-label": "Open " + (thumbV.thumbnail.label || "attachment") }, thumbImg(thumbV.thumbnail.url), h("span", { class: "pp-cap", text: thumbV.thumbnail.label || "Latest result" })) : null,
    latest ? h("a", { class: "btn primary wide", href: visitHref(run.id, latest.n) }, h("span", { text: seen.filter((v) => !v.superseded).length > 1 ? "Open latest attempt" : latest.ended ? "Open this step's result" : "Open the current attempt" }), icon("next")) : null,
    step.summary
      ? h("p", { class: "panel-sum" }, ...plainCode(step.summary))
      : step.kind === "check"
        ? h("p", { class: "panel-sum hint", text: "A project command runs here and its outcome picks the route. Read the command in the Markdown or with overmaind show." })
        : null,
    // What a call or fork runs is its purpose; it leads, right under the summary.
    calls.length
      ? h(
          "div",
          { class: "step-runs" },
          h("span", { class: "label", text: step.kind === "fork" ? "Runs in parallel" : step.each ? "Runs, once per item" : "Runs" }),
          h("div", { class: "links" }, calls.map((c) => workflowLink(c.call, (c.name ? c.name + " · " : "") + calledTitle(c.call) + (step.start ? " · " + calledStartTitle(c.call, step.start) : "")))),
        )
      : null,
    h("h3", { class: "label", text: routes.length > 1 ? "Outcomes" : "Then" }),
    h(
      "ul",
      { class: "route-list" },
      routes.map((r) => {
        // In a run, say which routes it took; an untaken one stays readable.
        const taken = run ? liveVisits(run).filter((v) => v.step === id && v.ended && (v.next ?? END) === r.to && (!r.outcomes.length || r.outcomes.includes(v.outcome))).length : 0;
        const dest = r.to === END ? h("span", { class: "dest end", text: "End" }) : h("button", { type: "button", class: "dest link-button", text: stepTitle(wf, r.to), onclick: () => select(r.to) });
        return h(
          "li",
          // A row without a step to open still takes focus, so the keyboard can light its route.
          { class: [run ? (taken ? "taken" : "untaken") : "", r.loop ? "role-back" : r.to === END ? "role-end" : "role-fwd"].join(" "), tabindex: r.to === END || (r.loop && r.to === id) ? "0" : undefined, ...routeHover(id + "→" + r.to) },
          h(
            "div",
            { class: "route-row" },
            r.outcomes.length ? h("span", { class: "outcome", text: r.outcomes.join(", ") }) : null,
            h("span", { class: "arrow", "aria-hidden": "true" }, icon(r.loop ? "loop" : "arrow")),
            r.loop ? h("span", { class: "dest-pre", text: r.to === id ? "repeats this step" : "back to" }) : null,
            r.loop && r.to === id ? null : dest,
            run && taken ? h("span", { class: "route-taken", text: taken > 1 ? "taken " + taken + "×" : "taken" }) : null,
          ),
          r.note ? h("p", { class: "note" }, ...plainCode(r.note)) : null,
        );
      }),
    ),
    run && seen.length > 0
      ? [h("h3", { class: "label", text: seen.length > 1 ? plural(seen.length, "attempt") : "Attempt" }), historyRows({ ...run, visits: seen }, wf, 0)]
      : run
        ? h("p", { class: "hint", text: "Not reached in this run." })
        : null,
    instructions ? disclose("instr:" + id, "Instructions", instructions, { open: false }) : null,
    from.length
      ? disclose(
          "from:" + id,
          "Arrives from",
          h(
            "div",
            { class: "links" },
            from.map((e) =>
              h("button", {
                type: "button",
                class: "pill-link",
                text: isStart(e.from) ? startLabel(wf, e.from) : stepTitle(wf, e.from) + (e.outcomes.length ? " · " + e.outcomes.join(", ") : ""),
                onclick: () => select(e.from),
                ...routeHover(e.id),
              }),
            ),
          ),
        )
      : null,
    disclose(
      "tech:" + id,
      "Technical details",
      h(
        "dl",
        { class: "facts" },
        h("dt", { text: "Step ID" }),
        h("dd", { class: "mono", text: step.id }),
        full?.shared ? [h("dt", { text: "Reusable step" }), h("dd", { class: "mono", text: full.shared })] : null,
        full?.items ? [h("dt", { text: "For each" }), h("dd", { class: "mono", text: full.items })] : null,
        step.parallel ? [h("dt", { text: "Parallel" }), h("dd", { text: "Up to " + plural(step.parallel, "run") + " at once" })] : null,
        full?.select ? [h("dt", { text: "Routes on" }), h("dd", {}, "called output ", h("code", { text: full.select }))] : null,
        full?.with?.length ? [h("dt", { text: "Inputs" }), h("dd", {}, full.with.map((w) => h("div", { class: "mono", text: w.name + ": " + w.value })))] : null,
        h("dt", { text: "Outcomes" }),
        h("dd", { class: "mono", text: step.outcomes.join(", ") }),
      ),
      { cls: "tech" },
    ),
  ];
}

function startPanel(wf, id, run) {
  const name = id.includes(":") ? id.slice(id.indexOf(":") + 1) : null;
  const start = wf.starts.find((x) => x.name === name);
  if (!start) return null;
  return [
    h("div", { class: "panel-head" }, h("p", { class: "kind k-start" }, icon("start"), h("span", { text: "Start" })), h("h2", { text: startTitle(wf, start) })),
    run ? startUse(run, start) : null,
    startBody(wf, start),
  ];
}

function sideContent() {
  const subj = subject();
  if (!subj) return [];
  const { wf, run } = subj;
  if (!wf) return [h("p", { class: "hint", text: "This run's workflow definition is unavailable." })];
  if (state.selected) {
    const body = isStart(state.selected) ? startPanel(wf, state.selected, run) : state.selected === END ? null : stepPanel(wf, state.selected, run);
    if (body) return [h("button", { type: "button", class: "back-link", onclick: clearSelection }, icon("back"), h("span", { text: run ? "History" : "Overview" })), ...body.flat(Infinity).filter(Boolean)];
  }
  if (run) return historyBlock(run, wf, { compact: true }).flat().filter(Boolean);
  return workflowOverview(state.definition).flat(Infinity).filter(Boolean);
}

/** Render the inspector; `dir` animates a change of subject. */
function renderSide(dir = null) {
  if (!mounted || mounted.kind === "visit" || mounted.kind === "home" || mounted.kind === "step") return;
  const exposed = !!(state.selected || mounted.overview);
  const content = sideContent();
  const panel = h("div", { class: "panel" + (dir ? " enter-" + dir : "") }, ...content);
  if (narrow()) {
    mounted.side.replaceChildren();
    if (exposed) {
      const row = sheetBody.contains(document.activeElement) ? document.activeElement.dataset?.visit : null;
      const top = sheetBody.scrollTop;
      sheetBody.replaceChildren(panel);
      if (!dir) sheetBody.scrollTop = top;
      sheetTitle.textContent = state.selected ? "Step" : mounted.kind === "run" ? "History" : "Overview";
      if (row) sheetBody.querySelector('[data-visit="' + row + '"]')?.focus({ preventScroll: true });
    }
    return;
  }
  const top = mounted.side.scrollTop;
  const row = mounted.side.contains(document.activeElement) ? document.activeElement.dataset?.visit : null;
  mounted.side.replaceChildren(panel);
  if (!dir) mounted.side.scrollTop = top;
  else mounted.side.scrollTop = 0;
  if (row) mounted.side.querySelector('[data-visit="' + row + '"]')?.focus({ preventScroll: true });
  if (state.pinnedEdge) emphasize(hovered);
}

// Bottom sheet on narrow screens. Closed, it is inert: nothing inside can
// take focus or be read.
const sheetBody = h("div", { class: "sheet-body" });
const sheetTitle = h("h2", { class: "sr-only", id: "sheet-title" });
const scrim = h("div", { class: "scrim", onclick: () => clearSelection() });
const sheet = h(
  "div",
  { class: "sheet", role: "dialog", "aria-modal": "false", "aria-labelledby": "sheet-title", inert: true },
  h("div", { class: "sheet-bar" }, h("span", { class: "grab", "aria-hidden": "true" }), sheetTitle, h("button", { type: "button", class: "icon-button", "aria-label": "Close", onclick: () => clearSelection() }, icon("close"))),
  sheetBody,
);
document.body.append(scrim, sheet);
let sheetReturn = null;
function openSheet() {
  const wasOpen = sheet.classList.contains("open");
  sheet.classList.add("open");
  scrim.classList.add("open");
  sheet.inert = false;
  if (!wasOpen) {
    sheetReturn = document.activeElement;
    sheetBody.scrollTop = 0;
    requestAnimationFrame(() => sheet.querySelector(".sheet-body h2, .sheet-body button, .sheet-body a")?.focus({ preventScroll: true }));
  }
}
function closeSheet() {
  if (!sheet.classList.contains("open")) return;
  sheet.classList.remove("open");
  scrim.classList.remove("open");
  sheet.inert = true;
  if (sheetReturn?.isConnected) sheetReturn.focus({ preventScroll: true });
  sheetReturn = null;
}
// Drag the grab bar down to dismiss.
{
  let y0 = null;
  const bar = sheet.querySelector(".sheet-bar");
  bar.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return;
    y0 = e.clientY;
    bar.setPointerCapture(e.pointerId);
  });
  bar.addEventListener("pointermove", (e) => {
    if (y0 === null) return;
    sheet.style.translate = "0 " + Math.max(0, e.clientY - y0) + "px";
  });
  const end = (e) => {
    if (y0 === null) return;
    const dy = e.clientY - y0;
    y0 = null;
    sheet.style.translate = "";
    if (dy > 80) clearSelection();
  };
  bar.addEventListener("pointerup", end);
  bar.addEventListener("pointercancel", end);
}

// ---------- diagram ----------

function runFacts(run) {
  const visits = liveVisits(run);
  const perStep = new Map();
  for (const v of visits) perStep.set(v.step, (perStep.get(v.step) ?? 0) + 1);
  const edgeCounts = new Map();
  const bump = (id) => edgeCounts.set(id, (edgeCounts.get(id) ?? 0) + 1);
  const startNode = run.start ? "@start:" + run.start : "@start";
  if (visits.length) bump(startNode + "→" + visits[0].step);
  let latest = null;
  // Which of a route's outcomes the run actually reported, and how often.
  const edgeOutcomes = new Map();
  for (const v of visits)
    if (v.ended) {
      latest = v.step + "→" + (v.next ?? END);
      bump(latest);
      if (v.outcome) {
        const m = edgeOutcomes.get(latest) ?? new Map();
        m.set(v.outcome, (m.get(v.outcome) ?? 0) + 1);
        edgeOutcomes.set(latest, m);
      }
    }
  return { perStep, edgeCounts, edgeOutcomes, latest, open: openVisit(run), visits, startNode };
}

const NO_FACTS = { perStep: new Map(), edgeCounts: new Map(), edgeOutcomes: new Map(), latest: null, open: null, visits: [], startNode: null };

/**
 * A taken route names what was reported, not every outcome that leads there:
 * "settled ×2, recheck" rather than "settled +1". Untaken routes keep the
 * authored summary.
 */
function routeText(e, count, taken) {
  const known = taken ? [...taken].filter(([o]) => e.outcomes.includes(o)) : [];
  if (!count || e.outcomes.length < 2 || !known.length) return e.label.text + (count > 1 ? " ×" + count : "");
  return known.map(([o, n]) => o + (n > 1 ? " ×" + n : "")).join(", ");
}

function textLines(lines, x, y, lh, cls) {
  return lines.map((line, i) => s("text", { class: cls, x, y: y + i * lh, text: line + " " }));
}

/** One line on the current card: the state of its open work. */
function nodeStatus(run, facts) {
  const map = new Map();
  if (!run || !facts.open) return map;
  const w = visitWork(run, facts.open);
  map.set(facts.open.step, { key: w.key, text: (w.key === "waiting" || w.key === "decision" || w.key === "processing") && w.detail && !w.many ? w.label + " · " + w.detail : w.label });
  return map;
}

function drawDiagram() {
  const subj = subject();
  if (!subj) return;
  const { run, wf } = subj;
  const canvas = mounted.canvas;
  if (!wf) {
    canvas.replaceChildren(notice("Definition unavailable", "This run's workflow definition is unavailable."));
    return;
  }
  const width = mounted.board.clientWidth || window.innerWidth;
  const compact = width < 560;
  const facts = run ? runFacts(run) : NO_FACTS;
  // Per step: the newest published thumbnail with the visit it opens.
  const thumbOf = new Map();
  for (const v of facts.visits) if (v.thumbnail?.url) thumbOf.set(v.step, v);
  const current = nodeStatus(run, facts);
  const status = new Map([...current].map(([k, v]) => [k, v.text]));
  const L = layoutWorkflow(wf, { width: Math.max(300, width - 16), compact, media: new Set(thumbOf.keys()), status });
  const runStatus = run ? statusOf(run) : null;
  const previous = (run && state.counts.get(run.id)) ?? null;
  if (run) state.counts.set(run.id, facts.perStep);
  const first = !canvas.firstChild;
  const sel = state.selected;
  const related = new Set();
  if (sel) {
    related.add(sel);
    for (const e of wf.edges)
      if (e.from === sel || e.to === sel) {
        related.add(e.from);
        related.add(e.to);
      }
  }

  const svg = s("svg", {
    width: L.width,
    height: L.height,
    viewBox: "0 0 " + L.width + " " + L.height,
    role: "group",
    "aria-label": wf.title + " diagram",
    class: "graph" + (sel ? " has-selection" : "") + (run ? " run-mode" : " def-mode") + (first ? " intro" : ""),
  });
  svg.append(
    s(
      "defs",
      {},
      ["base", "back", "hot", "hot-back", "taken", "latest", "lit-fwd", "lit-back", "lit-end"].map((k) =>
        s(
          "marker",
          // A lit route is drawn three wide and its landing mark sits on the
          // tip, so its head is larger to stay visible beside the mark.
          { id: "arrow-" + k, viewBox: "0 0 10 10", refX: 8.5, refY: 5, markerWidth: k.startsWith("lit-") ? 12 : 7, markerHeight: k.startsWith("lit-") ? 12 : 7, orient: "auto-start-reverse", markerUnits: "userSpaceOnUse" },
          s("path", { d: "M1,1.5 L8.5,5 L1,8.5", class: "arrowhead " + k }),
        ),
      ),
    ),
  );

  const routeLayer = s("g", { class: "routes" });
  const labelLayer = s("g", { class: "labels" });
  // A label repeated on many routes says little about any one of them; the
  // routes this run took and the routes in focus keep theirs.
  const labelled = visibleLabels(L.edges, {
    taken: (e) => facts.edgeCounts.get(e.id) ?? 0,
    focus: (e) => (sel && (e.from === sel || e.to === sel)) || facts.latest === e.id,
  });
  for (const e of L.edges) {
    const count = facts.edgeCounts.get(e.id) ?? 0;
    const latest = facts.latest === e.id;
    const hot = sel && (e.from === sel || e.to === sel);
    // What a route means comes from the graph and the run, never from the
    // words an author chose for an outcome: it moves on, it goes back, or it ends.
    const role = routeRole(e);
    const cls = ["route", "r-" + e.cls, "role-" + role, e.loop ? "loop" : "", count ? "taken" : "", latest ? "latest" : "", hot ? "hot" : ""].join(" ");
    const marker = latest ? "latest" : hot ? (role === "back" ? "hot-back" : "hot") : count ? "taken" : role === "back" ? "back" : "base";
    // Pointing at a route, or its label, lights it with both ends and says
    // what it means; clicking selects the step it leaves, whose inspector
    // lists the same routes for keyboard and touch.
    const pointer = {
      "data-edge": e.id,
      onpointerenter: (ev) => ev.pointerType === "mouse" && emphasize(e.id, ev),
      onpointermove: (ev) => ev.pointerType === "mouse" && placeTip(ev),
      onpointerleave: () => emphasize(null),
      onclick: () => {
        select(e.from);
        state.pinnedEdge = e.id;
        emphasize(null);
      },
    };
    const g = s("g", { class: cls, ...pointer });
    g.append(s("path", { class: "hit", d: pathOf(e.points, 9) }));
    g.append(s("path", { class: "line", d: pathOf(e.points, 9), "marker-end": "url(#arrow-" + marker + ")" }));
    if (latest) g.append(s("path", { class: "flow", d: pathOf(e.points, 9) }));
    if (e.dot) g.append(s("circle", { class: "joint", cx: e.dot.x, cy: e.dot.y, r: 2.4 }));
    const taken = facts.edgeOutcomes.get(e.id);
    routeLayer.append(g);
    if (labelled.has(e)) labelLayer.append(s("text", { class: "route-label " + cls, x: e.label.x, y: e.label.y, "text-anchor": e.label.anchor, ...pointer }, routeText(e, count, taken)));
  }

  const nodeLayer = s("g", { class: "nodes" });
  let order = 0;
  for (const n of L.nodes) {
    const dim = sel && !related.has(n.id);
    const delay = Math.min(order++, 14) * 24;
    if (n.role === "start") {
      const reached = run && facts.startNode === n.id;
      const notTaken = run && !reached;
      if (n.name === null) {
        nodeLayer.append(
          s("g", { class: "start implicit" + (dim ? " dim" : ""), "data-node": n.id, transform: "translate(" + n.x + "," + n.y + ")" }, s("circle", { cx: n.w / 2, cy: n.h / 2, r: 5 }), s("text", { class: "start-text", x: n.w + 7, y: n.h / 2 + 4, text: "Start" })),
        );
        continue;
      }
      const g = s("g", {
        class: "start cell" + (reached ? " reached" : "") + (notTaken ? " not-taken" : "") + (sel === n.id ? " selected" : "") + (dim ? " dim" : ""),
        transform: "translate(" + n.x + "," + n.y + ")",
        tabindex: "0",
        role: "button",
        "data-node": n.id,
        "aria-label": n.title.join(" "),
        "aria-description": "Start" + (reached ? ", used by this run" : notTaken ? ", not used by this run" : ""),
        onclick: () => select(n.id),
        onkeydown: (ev) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), select(n.id)),
      });
      g.style.setProperty("--d", delay + "ms");
      g.append(
        s("rect", { class: "halo", x: -5, y: -5, width: n.w + 10, height: n.h + 10, rx: (n.h / 2 > 16 ? 14 : n.h / 2) + 5 }),
        s("rect", { class: "box", width: n.w, height: n.h, rx: n.h / 2 > 16 ? 14 : n.h / 2 }),
        s("svg", { x: 12, y: n.h / 2 - 7, width: 14, height: 14, viewBox: "0 0 24 24", class: "kind-icon" }, s("path", { d: "M8 5.5v13l10.5-6.5z" })),
        ...textLines(n.title, 32, n.h / 2 + 5 - ((n.title.length - 1) * 17) / 2, 17, "start-title"),
      );
      nodeLayer.append(g);
      continue;
    }
    if (n.role === "end") {
      const reached = run && runStatus === "finished";
      nodeLayer.append(
        s(
          "g",
          { class: "end" + (reached ? " reached" : "") + (dim ? " dim" : ""), "data-node": END, transform: "translate(" + n.x + "," + n.y + ")" },
          s("rect", { width: n.w, height: n.h, rx: n.h / 2 }),
          s("text", { x: n.w / 2, y: n.h / 2 + 4, "text-anchor": "middle", text: reached ? "Finished" : "End" }),
        ),
      );
      continue;
    }
    const step = n.step;
    const count = facts.perStep.get(step.id) ?? 0;
    const isCurrent = facts.open?.step === step.id;
    const nodeStatusName = isCurrent ? "w-" + (current.get(step.id)?.key ?? "unclaimed") : "";
    const flash = previous && count > (previous.get(step.id) ?? 0);
    const cls = ["node", "cell", "k-" + step.kind, n.role, run ? (count ? "visited" : "unvisited") : "", isCurrent ? "current " + nodeStatusName : "", sel === step.id ? "selected" : "", dim ? "dim" : "", flash ? "flash" : ""].join(" ");
    // A cell holds the step's button and, beside it, its thumbnail link, so
    // the two never nest.
    const cell = s("g", { class: "cell-wrap", transform: "translate(" + n.x + "," + n.y + ")" });
    const g = s("g", {
      class: cls,
      tabindex: "0",
      role: "button",
      "data-node": step.id,
      "aria-label": [...n.title, ...(n.status ?? []), ...(count > 1 && !isCurrent ? ["×" + count] : [])].join(" "),
      "aria-description": step.title + ", " + kindLabel(step) + (run ? ", " + (isCurrent ? "current step, " : "") + plural(count, "visit") : ""),
      onclick: () => select(step.id),
      onkeydown: (ev) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), select(step.id)),
    });
    g.style.setProperty("--d", delay + "ms");
    g.append(
      s("rect", { class: "halo", x: -5, y: -5, width: n.w + 10, height: n.h + 10, rx: 16 }),
      s("rect", { class: "box", width: n.w, height: n.h, rx: 12 }),
      n.tight ? null : s("svg", { x: 14, y: (n.h - (n.title.length * 19 + (n.status ? n.status.length * 17 + 1 : 0))) / 2 + 1, width: 16, height: 16, viewBox: "0 0 24 24", class: "kind-icon" }, s("path", { d: nodeGlyph(step) })),
    );
    // A confirmed external job: a light travels the card's edge.
    if (isCurrent && current.get(step.id)?.key === "processing") g.append(s("rect", { class: "orbit", width: n.w, height: n.h, rx: 12, pathLength: 100 }));
    // Text block centred in the card: title lines, then the status line.
    const block = n.title.length * 19 + (n.status ? n.status.length * 17 + 1 : 0);
    const ty = (n.h - block) / 2 + 14;
    const tx = n.tight ? 14 : 40;
    g.append(...textLines(n.title, tx, ty, 19, "title"));
    if (n.status) g.append(...textLines(n.status, tx, ty + n.title.length * 19 - 1, 17, "status-line"));
    if (count > 1 && !isCurrent) {
      const bx = n.w - (n.thumb ? THUMB.w + THUMB.pad * 2 : 10);
      g.append(s("text", { class: "count", x: bx, y: 24, "text-anchor": "end", text: "×" + count }));
    }
    cell.append(g);
    if (n.thumb) cell.append(nodeThumb(n, thumbOf.get(step.id), run));
    nodeLayer.append(cell);
  }
  svg.append(routeLayer, nodeLayer, labelLayer);
  const top = mounted.board.scrollTop;
  canvas.replaceChildren(svg);
  mounted.board.scrollTop = top;
  mounted.layout = L;
  mounted.facts = facts;
  renderKey(!!run);
  emphasize(hovered);
  if (run && state.fitted !== subj.key && facts.open) {
    state.fitted = subj.key;
    const n = L.nodes.find((x) => x.id === facts.open.step);
    if (n && n.y + n.h + 40 > mounted.board.clientHeight) requestAnimationFrame(() => scrollToNow(false));
  }
  syncLocate();
}

// ---------- key ----------

/** A small sample of a diagram mark, drawn with the diagram's own classes. */
function keySample(kind) {
  const svg = s("svg", { viewBox: "0 0 40 18", width: 40, height: 18, class: "graph key-sample" + (kind === "selected" ? "" : ""), "aria-hidden": "true" });
  const line = (cls, marker) => s("g", { class: "route " + cls }, s("path", { class: "line", d: "M3 9 H33", "marker-end": "url(#key-arrow-" + marker + ")" }));
  const defs = s("defs", {}, ["base", "back", "taken", "latest"].map((k) => s("marker", { id: "key-arrow-" + k, viewBox: "0 0 10 10", refX: 8.5, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto", markerUnits: "userSpaceOnUse" }, s("path", { d: "M1,1.5 L8.5,5 L1,8.5", class: "arrowhead " + k }))));
  svg.append(defs);
  if (kind === "fwd") svg.append(line("role-fwd", "base"));
  else if (kind === "back") svg.append(line("role-back r-back loop", "back"));
  else if (kind === "taken") svg.append(line("role-fwd taken", "taken"));
  else if (kind === "latest") svg.append(line("role-fwd taken latest", "latest"));
  else {
    const g = s("g", { class: kind === "start" ? "start cell" : "node cell " + kind });
    g.append(s("rect", { class: "halo", x: 1.5, y: 1.5, width: 37, height: 15, rx: 6 }), s("rect", { class: "box", x: 4.5, y: 4.5, width: 31, height: 9, rx: 3.5 }));
    svg.append(g);
  }
  return svg;
}

/**
 * What the diagram's marks mean. Every mark differs by more than color: a
 * ring, a dash, a weight or an icon.
 */
function renderKey(isRun) {
  const body = mounted?.key?.querySelector(".key-body");
  if (!body || body.dataset.mode === String(isRun)) return;
  body.dataset.mode = String(isRun);
  const row = (sample, text) => h("li", {}, sample, h("span", { text }));
  const kind = (k, text) => h("li", {}, h("span", { class: "key-kind k-" + k }, icon(k)), h("span", { text }));
  body.replaceChildren(
    h(
      "ul",
      { class: "key-list" },
      row(keySample("selected"), "Selected step: a heavy ring"),
      row(keySample("focus-sample"), "Keyboard focus: a thin outer ring"),
      row(keySample("fwd"), "Moves on to a later step"),
      row(keySample("back"), "Goes back to an earlier step: dashed"),
      isRun ? row(keySample("taken"), "Taken by this run: heavier, labelled ×2 when repeated") : null,
      isRun ? row(keySample("latest"), "This run's latest move") : null,
      isRun ? row(keySample("node unvisited"), "Not reached in this run: dashed outline") : null,
      isRun ? row(keySample("node current w-waiting"), "Current step: its line says what it waits on") : null,
    ),
    h("p", { class: "key-note", text: "Point at a route, or focus an outcome in the step panel, to light it: the step it leaves gets a dashed outline and the step it reaches is filled." }),
    h("ul", { class: "key-list kinds" }, kind("agent", "Agent step"), kind("check", "Automatic check"), kind("call", "Runs a workflow"), kind("fork", "Runs branches")),
    isRun ? null : h("p", { class: "key-note", text: "A step that uses a reusable step may show the icon its author chose, in its kind's color." }),
  );
}

// ---------- route emphasis ----------

let hovered = null;
const routeRole = (e) => (e.loop ? "back" : e.to === END ? "end" : "fwd");
const routeTip = h("div", { class: "route-tip", role: "tooltip", hidden: true });
document.body.append(routeTip);

function endName(wf, id) {
  return id === END ? "End" : isStart(id) ? startLabel(wf, id) : stepTitle(wf, id);
}

/**
 * Light one route: the line, the card it leaves, the card it reaches and a
 * mark where it lands, with the matching rows in the inspector. A pointer
 * also gets the route's meaning beside it. With nothing hovered, the route
 * last clicked stays lit until the selection changes.
 */
function emphasize(edgeId, ev = null) {
  hovered = edgeId;
  const id = edgeId ?? state.pinnedEdge ?? null;
  const svg = mounted?.canvas?.querySelector("svg.graph");
  for (const el of document.querySelectorAll(".lit-route, .lit-from, .lit-to")) el.classList.remove("lit-route", "lit-from", "lit-to");
  svg?.querySelector(".landing")?.remove();
  for (const path of svg?.querySelectorAll("path.line[data-marker]") ?? []) {
    path.setAttribute("marker-end", path.dataset.marker);
    delete path.dataset.marker;
  }
  const e = id && mounted?.layout?.edges.find((x) => x.id === id);
  svg?.classList.toggle("has-hover", !!e);
  if (svg) svg.dataset.lit = e ? routeRole(e) : "";
  if (!e || !svg) {
    routeTip.hidden = true;
    return;
  }
  for (const el of document.querySelectorAll('[data-edge="' + CSS.escape(e.id) + '"]')) el.classList.add("lit-route");
  const line = svg.querySelector('g.route[data-edge="' + CSS.escape(e.id) + '"] path.line');
  if (line) {
    line.dataset.marker = line.getAttribute("marker-end");
    line.setAttribute("marker-end", "url(#arrow-lit-" + routeRole(e) + ")");
  }
  svg.querySelector('[data-node="' + CSS.escape(e.from) + '"]')?.classList.add("lit-from");
  svg.querySelector('[data-node="' + CSS.escape(e.to) + '"]')?.classList.add("lit-to");
  const p = e.points.at(-1);
  svg.append(s("g", { class: "landing", transform: "translate(" + p.x + "," + p.y + ")", "aria-hidden": "true" }, s("circle", { class: "ring", r: 10 }), s("circle", { class: "core", r: 3.5 })));
  if (!ev || !edgeId) {
    routeTip.hidden = true;
    return;
  }
  const wf = subject()?.wf;
  const step = wf?.steps.find((x) => x.id === e.from);
  const count = mounted.facts?.edgeCounts.get(e.id) ?? 0;
  const said = mounted.facts?.edgeOutcomes.get(e.id);
  routeTip.replaceChildren(
    ...[h("p", { class: "rt-path" }, h("span", { text: endName(wf, e.from) }), h("span", { class: "rt-arrow", text: e.loop ? " ↺ back to " : " → " }), h("b", { text: endName(wf, e.to) })),
    ...e.outcomes.map((o) =>
      h("p", { class: "rt-outcome" }, h("code", { text: o }), step?.outcomeNotes?.[o] ? h("span", {}, ...plainCode(step.outcomeNotes[o])) : null, said?.get(o) ? h("span", { class: "rt-taken", text: said.get(o) > 1 ? "taken " + said.get(o) + "×" : "taken" }) : null),
    ),
    count && !said?.size ? h("p", { class: "rt-taken", text: count > 1 ? "Taken " + count + " times in this run" : "Taken in this run" }) : null,
    ].filter(Boolean),
  );
  routeTip.dataset.role = routeRole(e);
  routeTip.hidden = false;
  tipFor = e;
  placeTip(ev);
}

// The explanation sits level with the card the route reaches, beside the
// diagram or the card, so the landing stays in view. Without room on either side it follows the pointer.
let tipFor = null;
function placeTip(ev) {
  if (routeTip.hidden) return;
  const pad = 14;
  const r = routeTip.getBoundingClientRect();
  const box = mounted?.canvas?.querySelector("svg.graph")?.getBoundingClientRect();
  const n = tipFor && mounted?.layout?.nodes.find((x) => x.id === tipFor.to);
  let x = null;
  let y = null;
  if (box && n) {
    // Beside the whole diagram when there is room, so no card is covered.
    const right = box.right + pad + r.width <= innerWidth - 8 ? box.right + pad : box.left + n.x + n.w + pad;
    const left = box.left + n.x - pad - r.width;
    x = right + r.width <= innerWidth - 8 ? right : left >= 8 ? left : null;
    y = Math.min(Math.max(8, box.top + n.y + n.h / 2 - r.height / 2), innerHeight - 8 - r.height);
  }
  if (x === null) {
    x = ev.clientX + pad + r.width > innerWidth - 8 ? ev.clientX - pad - r.width : ev.clientX + pad;
    y = ev.clientY + pad + r.height > innerHeight - 8 ? ev.clientY - pad - r.height : ev.clientY + pad;
  }
  routeTip.style.left = Math.max(8, x) + "px";
  routeTip.style.top = Math.max(8, y) + "px";
}

/**
 * A node's mark is its kind. On a workflow page, a step that uses a reusable
 * step shows the glyph that step's author chose instead, in its kind's color.
 */
const nodeGlyph = (step) => (step.shared && authoredGlyph(stepEntry(step.shared))) || iconPath(step.kind);
const iconPath = (kind) => ({ agent: "M12 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM5 20a7 7 0 0 1 14 0", check: "M5 12.5l4.5 4.5L19 7.5", call: "M4 4h11v11H4zM9 9v11h11V9", fork: "M7 4v5a4 4 0 0 0 4 4h2a4 4 0 0 1 4 4v3M7 20V9" })[kind] ?? "";

// The newest published thumbnail at the right of a step card: its own link to
// the visit that made it, separate from selecting the step.
function nodeThumb(n, v, run) {
  const target = v.thumbnail.from && typeof v.thumbnail.from.run === "string" ? v.thumbnail.from : { run: run.id, n: v.n };
  const t = visitView.thumb(v.thumbnail.url);
  const x0 = n.w - THUMB.w - THUMB.pad;
  const y0 = (n.h - THUMB.h) / 2;
  const label = v.thumbnail.label || "Attachment";
  const open = (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    location.hash = visitHref(target.run, target.n);
  };
  const g = s("g", {
    class: "thumb",
    role: "link",
    tabindex: "0",
    "aria-label": "Open " + label,
    onclick: open,
    onkeydown: (ev) => (ev.key === "Enter" || ev.key === " ") && open(ev),
  });
  g.append(s("title", { text: label }));
  g.append(s("rect", { class: "thumb-bg" + (t.status === "loading" ? " loading" : ""), x: x0, y: y0, width: THUMB.w, height: THUMB.h, rx: 7 }));
  if (t.status === "ok") {
    const clip = "clip-" + n.id.replace(/[^a-z0-9_-]/gi, "_");
    g.append(s("clipPath", { id: clip }, s("rect", { x: x0, y: y0, width: THUMB.w, height: THUMB.h, rx: 7 })));
    g.append(s("image", { href: t.data, x: x0, y: y0, width: THUMB.w, height: THUMB.h, preserveAspectRatio: "xMidYMid slice", "clip-path": "url(#" + clip + ")" }));
  }
  g.append(s("rect", { class: "thumb-frame", x: x0, y: y0, width: THUMB.w, height: THUMB.h, rx: 7 }));
  return g;
}

/** Bring the open step into view. */
function scrollToNow(smooth) {
  const subj = subject();
  if (!subj?.run || !mounted?.layout) return;
  const open = openVisit(subj.run);
  const n = open && mounted.layout.nodes.find((x) => x.id === open.step);
  if (!n) return;
  const board = mounted.board;
  board.scrollTo({ top: Math.max(0, n.y - board.clientHeight / 3), behavior: smooth && !reducedMotion() ? "smooth" : "auto" });
  if (smooth) mounted.canvas.querySelector('[data-node="' + CSS.escape(n.id) + '"]')?.focus({ preventScroll: true });
}

/** Offer a way back to the open step when it is scrolled out of view. */
function syncLocate() {
  const btn = mounted?.locate;
  if (!btn) return;
  const subj = subject();
  const open = subj?.run && openVisit(subj.run);
  const n = open && mounted.layout?.nodes.find((x) => x.id === open.step);
  if (!n) return void (btn.hidden = true);
  const board = mounted.board;
  const top = n.y + 8;
  const above = top + n.h < board.scrollTop + 8;
  const below = top > board.scrollTop + board.clientHeight - 24;
  btn.hidden = !(above || below);
  btn.classList.toggle("up", above);
  btn.lastElementChild.textContent = "Now · " + open.title;
}

// ---------- shell ----------

function render() {
  app.dataset.view = parseRoute().kind;
  renderDetail();
  syncNav();
}

const depth = (r) => (r.kind === "home" ? 0 : r.kind === "workflow" || r.kind === "step" ? 1 : r.kind === "run" ? 1 + chain(runById(r.id) ?? { parent: null }).length : 9);

let lastRoute = parseRoute();
let lastHash = location.hash;
let booted = false;
function navigate() {
  const r = parseRoute();
  const key = routeKey(r);
  const dir = depth(r) >= depth(lastRoute) ? "forward" : "back";
  // A new history entry remembers the page that led to it, named while that
  // page is still on screen. Entries met again through Back or Forward keep
  // what they recorded; a page opened directly records nothing.
  if (!history.state?.ovm) {
    const lastKey = routeKey(lastRoute);
    const from = booted && !goingUp && lastKey !== key ? { key: lastKey, hash: lastHash || "#/", label: pageLabel(lastRoute), home: lastRoute.kind === "home" } : null;
    history.replaceState({ ...(history.state ?? {}), ovm: true, ovmFrom: from }, "");
  }
  goingUp = false;
  booted = true;
  lastHash = location.hash;
  lastRoute = r;
  const apply = () => {
    if (key !== state.focus) {
      const sameTree = isRunRoute(r) && state.session?.runs.some((x) => x.id === r.id);
      if (mounted) mounted.overview = false;
      const back = state.returnTo && r.kind === "run" && state.returnTo.run === r.id ? state.returnTo : null;
      state.returnTo = null;
      state.focus = key;
      state.selected = back?.step ?? null;
      state.focusVisit = back?.n ?? null;
      state.fitted = back ? (state.fitted ?? null) : null;
      state.historyAll = false;
      closeSheet();
      if (r.kind !== "visit") visitView.leave();
      if (!sameTree) {
        visitView.forget();
        state.session = null;
        state.sessionError = null;
        state.tab = "map";
      } else state.session.focus = r.id;
      if (r.kind !== "workflow" || state.definition?.file !== r.file) {
        state.definition = null;
        state.definitionError = null;
      }
      if (r.kind !== "step" || state.stepDef?.file !== r.file) {
        state.stepDef = null;
        state.stepDefError = null;
      }
    }
    // Selected when the workflow's definition is on screen, including after
    // Back to a page whose address named its selection.
    state.pendingStep = r.kind === "workflow" ? (r.step ?? null) : undefined;
    render();
    if (state.selected && narrow() && mounted?.kind === "run") openSheet();
  };
  viewTransition(apply, dir);
  window.scrollTo(0, 0);
  refresh();
}

/** Leave a visit page for its run, with the step selected and the row focused. */
function backToRun(runId, step, n) {
  state.returnTo = { run: runId, step, n };
  location.hash = "#/run/" + runId;
}

// ---------- back ----------
// Every page below Runs and Workflows offers one way back. It returns to the
// page a person came from, as the previous history entry, so the browser's own
// Back and Forward stay in step with it. A page opened directly goes up a
// level instead: an attempt to its run, a called run to its caller, a run to
// Runs, a workflow to Workflows.

/** What a page is called where a way back names it. */
function pageLabel(r) {
  if (r.kind === "home") {
    if (r.category) return "Workflows · " + (r.category === OTHER ? "No category" : r.category);
    if (r.folder) return "Reusable steps · " + (r.folder === NO_FOLDER ? "No folder" : r.folder);
    const page = destination(r);
    return page === "workflows" ? "Workflows" : page === "steps" ? "Reusable steps" : page === "extensions" ? "Extensions" : "Runs";
  }
  const title = $("#detail h1")?.textContent.trim();
  // A workflow page names the step selected on it, which Back restores.
  const selected = r.kind === "workflow" && state.selected && !isStart(state.selected) && state.selected !== END ? state.definition?.steps.find((x) => x.id === state.selected)?.title : null;
  if (title && selected) return title + " · " + selected;
  return title || (r.kind === "workflow" ? "Workflow" : r.kind === "step" ? "Reusable step" : r.kind === "run" ? "Run" : "Attempt");
}

/** One level up from a page, for a page opened directly. */
function upTarget(r) {
  if (r.kind === "visit") {
    const run = runById(r.id);
    return { hash: "#/run/" + r.id, label: run ? runName(run) : "Run" };
  }
  if (r.kind === "run") {
    const run = state.session && runById(r.id);
    const parent = run?.parent && runById(run.parent);
    return run?.parent ? { hash: "#/run/" + run.parent, label: parent ? runName(parent) : "Calling run" } : { hash: "#/runs", label: "Runs" };
  }
  if (r.kind === "workflow") return { hash: "#/workflows", label: "Workflows" };
  if (r.kind === "step") return { hash: "#/steps", label: "Reusable steps" };
  return null;
}

/**
 * Where Back leads from this page. Runs and Workflows have none of their own;
 * a category offers one only when a page below them led to it.
 */
function backTarget(r = parseRoute()) {
  const from = history.state?.ovmFrom;
  if (from && from.key !== routeKey(r) && (r.kind !== "home" || !from.home)) return { ...from, origin: true };
  return r.kind === "home" ? null : upTarget(r);
}

// Set just before going up a level, so the page above does not offer a way
// back down to where the person just left.
let goingUp = false;

function goBack() {
  const r = parseRoute();
  const t = backTarget(r);
  if (!t) return;
  if (r.kind === "visit" && t.hash === "#/run/" + r.id) {
    const v = runById(r.id)?.visits.find((x) => x.n === r.n);
    state.returnTo = { run: r.id, step: v?.step ?? null, n: r.n };
  }
  if (t.origin) return history.back();
  goingUp = true;
  location.hash = t.hash;
}

/**
 * The page head's way back, named for where it leads. Beside breadcrumbs that
 * already link that page it says only "Back", and the trail says where.
 */
function backLink(crumbs = null) {
  const t = backTarget();
  if (!t) return crumbs;
  const named = crumbs && [...crumbs.querySelectorAll("a")].some((a) => a.getAttribute("href") === t.hash);
  const link = h(
    "a",
    {
      class: "back-link page-back",
      href: t.hash || "#/",
      title: "Back to " + t.label,
      "aria-label": "Back to " + t.label,
      onclick: (e) => {
        if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        goBack();
      },
    },
    icon("back"),
    h("span", { text: named ? "Back" : t.label }),
  );
  return h("div", { class: "head-nav" + (crumbs ? " with-crumbs" : " back-only") }, link, crumbs);
}

/** The top bar's Back, shown on narrow screens, goes where the page head's does. */
function syncBack() {
  const t = backTarget();
  const btn = $("#back");
  if (t) app.dataset.back = "";
  else delete app.dataset.back;
  btn.setAttribute("aria-label", t ? "Back to " + t.label : "Back");
  btn.title = t ? "Back to " + t.label : "";
}

$("#back").addEventListener("click", goBack);
window.addEventListener("hashchange", navigate);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  // Escape in a field or an open overlay belongs to them, never to leaving the page.
  const t = e.target;
  if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return t.blur();
  if (document.querySelector(".lightbox, [aria-modal='true']")) return;
  if (sheet.classList.contains("open") || state.selected || mounted?.overview) return clearSelection();
  if (parseRoute().kind === "visit") goBack();
});
let resizeTimer = 0;
let wasNarrow = narrow();
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (narrow() !== wasNarrow) {
      wasNarrow = narrow();
      closeSheet();
      if (mounted && (mounted.kind === "run" || mounted.kind === "workflow")) mounted = null;
      renderDetail();
      if (wasNarrow && mounted && (mounted.kind === "run" || mounted.kind === "workflow") && (state.selected || mounted.overview)) openSheet();
    } else if (mounted?.kind === "visit") renderDetail();
    else if (mounted?.kind === "run" || mounted?.kind === "workflow") drawDiagram();
  }, 120);
});
setInterval(() => {
  for (const t of document.querySelectorAll("time[datetime]")) if (t.dataset.ago !== undefined) t.textContent = t.dataset.ago + ago(t.getAttribute("datetime"));
}, 10000);

// The project's name, and the branch at the right, read again on return to
// the tab because someone may have switched branches meanwhile.
function loadProject() {
  return getJSON("/api/project")
    .then((r) => {
      const p = r.value;
      if (!p?.name) return;
      const el = $("#project");
      const renamed = el.textContent !== p.name;
      el.textContent = p.name;
      el.title = p.folder && p.folder !== p.name ? "Folder: " + p.folder : "";
      const b = $("#branch");
      const label = p.branch ?? (p.detached ? p.detached : "");
      b.hidden = !label;
      b.querySelector(".branch-name").textContent = label;
      b.classList.toggle("detached", !p.branch && !!p.detached);
      b.title = p.branch ? "Branch " + p.branch : p.detached ? "No branch: detached at " + p.detached : "";
      b.setAttribute("aria-label", b.title);
      if (renamed && mounted?.kind === "home") renderHome();
    })
    .catch(() => {});
}
loadProject();
window.addEventListener("focus", loadProject);
navigate();
connect();
