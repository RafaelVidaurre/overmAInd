// overmAInd viewer. Read-only: it fetches the local server's DTOs for the
// project's workflow definitions and runs, and listens for change events.
// All text is inserted with textContent.
//
// Every page answers one question first and keeps the rest one interaction
// away:
//   home      What needs me, and what is running?
//   workflow  What does this workflow do, and how does it start?
//   run       Where is this run now, and does it need me?
//   visit     What did this attempt produce? (visit.js)

import { END, isStart, kindLabel, layoutWorkflow, pathOf, THUMB } from "/assets/graph.js";
import { $, STATUS_LABEL, ago, chip, disclose, h, icon, narrow, plainCode, plural, reducedMotion, s, shortId, span, time, viewTransition } from "/assets/ui.js";
import { createVisits, visitHref } from "/assets/visit.js";

// ---------- state ----------

const state = {
  runs: null,
  runsError: null,
  workflows: null,
  workflowsError: null,
  definition: null,
  definitionError: null,
  session: null,
  sessionError: null,
  /** Live run trees for the home page, by root ID. */
  trees: new Map(),
  focus: null,
  tab: "map",
  selected: null,
  showSuperseded: false,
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
    if (mounted?.kind === "visit") renderDetail();
    else if (mounted?.kind === "run" || mounted?.kind === "workflow") {
      renderSide();
      if (diagram) drawDiagram();
      if (mounted.kind === "run") renderNow();
    } else if (mounted?.kind === "home") renderHome();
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
  backToRun: (run, step, n) => backToRun(run, step, n),
  rerender: () => lightRender(false),
  thumbChanged: () => lightRender(true),
});

function parseRoute() {
  const run = /^#\/run\/([0-9a-fA-F-]{36})$/.exec(location.hash);
  if (run) return { kind: "run", id: run[1].toLowerCase() };
  const visit = /^#\/run\/([0-9a-fA-F-]{36})\/visit\/([1-9][0-9]{0,8})$/.exec(location.hash);
  if (visit) return { kind: "visit", id: visit[1].toLowerCase(), n: Number(visit[2]) };
  const wf = /^#\/workflow\/(.+)$/.exec(location.hash);
  if (wf)
    try {
      return { kind: "workflow", file: decodeURIComponent(wf[1]) };
    } catch {}
  return { kind: "home" };
}

const routeKey = (r = parseRoute()) => (r.kind === "run" ? r.id : r.kind === "visit" ? r.id + "/visit/" + r.n : r.kind === "workflow" ? "wf:" + r.file : "home");
const isRunRoute = (r) => r.kind === "run" || r.kind === "visit";
const workflowHref = (file) => "#/workflow/" + encodeURIComponent(file);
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
      const [runs, workflows, session, definition] = await Promise.all([
        settle(getJSON("/api/runs")),
        settle(getJSON("/api/workflows")),
        isRunRoute(r) ? settle(getJSON("/api/runs/" + r.id)) : null,
        r.kind === "workflow" ? settle(getJSON("/api/workflows/" + encodeURIComponent(r.file))) : null,
      ]);
      const failures = [runs, workflows, session, definition].filter((x) => x?.error).map((x) => x.error.message);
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
      if (r.kind === "home" && state.runs) await loadTrees();
      if (failures.length === 4 - [session, definition].filter((x) => x === null).length) setLive("offline", "Offline");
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

/** The workflow asked for an approval, or gave a link to decide at. */
const isDecision = (wait) => Boolean(wait?.approval || wait?.action);
const decisionLabel = (wait) => (wait.approval ? "Approval requested" : "Decision requested");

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
      default:
        return null;
    }
  });
}

function blockNodes(list) {
  return list.map((b) => {
    switch (b.t) {
      case "p":
        return h("p", {}, inlineNodes(b.c));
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
  const canvas = h("div", { class: "canvas" });
  const locate = h("button", { type: "button", class: "locate", hidden: true, onclick: () => scrollToNow(true) }, icon("next", "dir"), h("span"));
  const board = h("section", { class: "board", "aria-label": "Workflow diagram" }, canvas, locate);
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
    now: kind === "run" ? h("section", { class: "now", "aria-label": "Now" }) : null,
    canvas,
    board,
    locate,
    side,
    tabs,
    history: kind === "run" ? h("section", { class: "history-pane", "aria-label": "History" }) : null,
  };
  detail.replaceChildren(
    h(
      "div",
      { class: "page " + kind + "-page" },
      mounted.head,
      ...(mounted.now ? [mounted.now] : []),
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
  if (state.sessionError === "missing") {
    mounted = null;
    detail.replaceChildren(notice("Run not found", "This project has no run with that ID. It may have been pruned.", h("a", { class: "btn", href: "#/", text: "Go home" })));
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
    detail.replaceChildren(notice("Run not found", "This run is not part of the loaded run tree.", h("a", { class: "btn", href: "#/", text: "Go home" })));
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
  document.title = "overmAInd";
  const body = mounted.body;
  if (state.runs === null && state.workflows === null) {
    if (state.runsError || state.workflowsError) body.replaceChildren(notice("Nothing to show yet", storageHint(state.runsError)));
    else body.replaceChildren(skeletonPage());
    return;
  }
  const runs = state.runs ?? [];
  const live = runs.filter(isLive);
  const done = runs.filter((r) => !isLive(r));
  const attention = [];
  for (const r of live) {
    const sess = state.trees.get(r.id)?.session;
    if (!sess) {
      if (r.status === "blocked") attention.push({ kind: "blocked", summary: r });
      continue;
    }
    const root = runIn(sess, sess.root);
    for (const f of frontier(sess, root)) if (ATTENTION.has(f.status)) attention.push({ kind: f.status, summary: r, sess, ...f });
  }
  attention.sort((a, b) => WORK_RANK[a.kind] - WORK_RANK[b.kind]);
  const sections = [];
  sections.push(h("div", { class: "home-head" }, h("h1", { text: $("#project").textContent || "Workflows" }), h("p", { class: "home-sub", text: homeLine(attention, live) })));
  if (state.runsError) sections.push(h("p", { class: "banner blocked", text: storageHint(state.runsError) }));
  if (attention.length)
    sections.push(section("Needs attention", h("div", { class: "attn-list" }, attention.map(attnCard)), "attention"));
  if (live.length) sections.push(section("Open runs", h("div", { class: "run-grid" }, live.map(runCard))));
  sections.push(workflowSection());
  if (done.length)
    sections.push(
      disclose("home:earlier", "Earlier runs · " + done.length, h("ul", { class: "rows" }, done.map(earlierRow)), { cls: "earlier" }),
    );
  body.replaceChildren(...sections.filter(Boolean));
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
  return state.runs?.length ? "No runs are open." : "No runs yet. Start a workflow from your agent.";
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
    h("div", { class: "attn-act" }, action ?? h("a", { class: "btn", href }, h("span", { text: w.key === "blocked" ? "See why" : "Open" }), icon("next")), workTime(w)),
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
    h("span", { class: "rc-thumb" }, thumb ? thumbImg(thumb.url) : h("span", { class: "thumb ph", "aria-hidden": "true" }, icon("doc"))),
    h(
      "span",
      { class: "rc-body" },
      h("span", { class: "rc-top" }, h("b", { text: summaryName(r) })),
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
  return h("li", {}, h("a", { class: "row-link", href: "#/run/" + r.id }, h("span", { class: "row-title" }, h("span", { class: "row-name", text: summaryName(r) }), summaryWorkflow(r) ? h("span", { class: "run-wf", text: summaryWorkflow(r) }) : null), chip(r.status), h("span", { class: "row-meta" }, time(r.finished ?? r.updated))));
}

function workflowSection() {
  if (state.workflows === null)
    return section("Workflows", state.workflowsError ? h("p", { class: "hint", text: "The workflow definitions could not be read." }) : h("div", { class: "wf-grid" }, h("div", { class: "sk sk-card" }), h("div", { class: "sk sk-card" })));
  if (!state.workflows.length)
    return section(
      "Workflows",
      h("div", { class: "empty" }, h("p", {}, "Add Markdown workflows under ", h("code", { text: ".overmaind/workflows" }), " or run ", h("code", { text: "overmaind new NAME" }), ".")),
    );
  const calledByOthers = new Set(state.workflows.flatMap((w) => w.calls));
  const card = (w) => {
    const live = runsOf(w.file).filter(isLive).length;
    return h(
      "a",
      { class: "wf-card" + (w.problem ? " invalid" : ""), href: workflowHref(w.file) },
      h("span", { class: "wf-top" }, h("b", { text: w.title ?? w.name ?? w.file }), w.problem ? chip("blocked", "Invalid") : live ? h("span", { class: "wf-live", text: plural(live, "open run") }) : null),
      w.summary && !w.problem ? h("span", { class: "wf-sum", text: w.summary }) : null,
      w.problem ? h("span", { class: "wf-problem", text: w.problem }) : null,
    );
  };
  const main = state.workflows.filter((w) => !calledByOthers.has(w.file));
  const blocks = state.workflows.filter((w) => calledByOthers.has(w.file));
  return section(
    "Workflows",
    h(
      "div",
      {},
      h("div", { class: "wf-grid" }, main.map(card)),
      blocks.length ? disclose("home:blocks", "Used inside other workflows · " + blocks.length, h("div", { class: "wf-grid" }, blocks.map(card)), { cls: "blocks" }) : null,
    ),
  );
}

// ---------- workflow page ----------

function renderWorkflow(file) {
  const detail = $("#detail");
  if (state.definitionError === "missing") {
    mounted = null;
    detail.replaceChildren(notice("Workflow not found", ["No discoverable workflow in this project has the path ", h("code", { text: file }), "."], h("a", { class: "btn", href: "#/", text: "Go home" })));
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
    h("nav", { class: "crumbs", "aria-label": "Breadcrumb" }, h("a", { href: "#/", text: "Home" }), h("span", { class: "sep", "aria-hidden": "true", text: "/" }), h("span", { text: "Workflow" })),
    h(
      "div",
      { class: "title-row" },
      h("h1", { text: def.title }),
      def.problems.length ? chip("blocked", "Invalid") : null,
      live.length ? h("a", { class: "quiet-link", href: "#/run/" + live[0].id, text: plural(live.length, "open run") }) : null,
      h("button", { type: "button", class: "icon-button head-more", "aria-label": "Workflow details and how to start", title: "Details", onclick: () => selectOverview() }, icon("info")),
    ),
    firstPara ? h("p", { class: "lede" }, inlineNodes(firstPara.c)) : null,
    ...def.problems.map((p) => h("p", { class: "banner blocked" }, h("b", { text: "Validation · " }), p)),
  ].filter(Boolean));
  renderSide();
  drawDiagram();
}

function workflowLink(file, label) {
  return h("a", { class: "pill-link", href: workflowHref(file), onclick: (e) => e.stopPropagation() }, icon("call"), h("span", { text: label ?? calledTitle(file) }));
}

function startCommand(def, start) {
  const input = start.inputs.length ? " --input '{" + start.inputs.map((i) => '"' + i.name + '":…').join(",") + "}'" : "";
  return "overmaind start " + (def.name ?? def.file) + (start.name ? " --start " + start.name : "") + input;
}

function startCard(def, start, open) {
  const key = "start:" + def.file + ":" + start.name;
  const selected = state.selected === (start.name === null ? "@start" : "@start:" + start.name);
  return h(
    "article",
    { class: "start-card" + (selected ? " selected" : "") },
    h(
      "button",
      { type: "button", class: "start-head", onclick: () => select(start.name === null ? "@start" : "@start:" + start.name), "aria-description": "Locate this entry point on the diagram" },
      h("span", { class: "start-icon", "aria-hidden": "true" }, icon("start")),
      h("span", { class: "start-text" }, h("b", { text: start.description ?? (start.name ? start.name : "Start") }), h("span", { class: "hint", text: "Begins at " + stepTitle(def, start.at) })),
    ),
    start.inputs.length ? h("div", { class: "needs" }, h("span", { class: "hint", text: "Needs" }), start.inputs.map((i) => h("code", { class: "tag", text: i.name }))) : h("div", { class: "needs" }, h("span", { class: "hint", text: "Needs no input" })),
    start.inputs.some((i) => i.description) || def.name
      ? disclose(
          key,
          "Inputs and command",
          [
            start.inputs.length ? h("dl", { class: "inputs" }, start.inputs.map((i) => [h("dt", {}, h("code", { text: i.name })), h("dd", {}, ...plainCode(i.description ?? ""))])) : null,
            def.name ? copyable(startCommand(def, start)) : h("p", { class: "hint", text: "Started by the workflows that call it." }),
          ],
          { open },
        )
      : null,
  );
}

function copyable(text) {
  const btn = h("button", { type: "button", class: "copy", "aria-label": "Copy command" }, icon("copy"));
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text);
      btn.classList.add("done");
      btn.setAttribute("aria-label", "Copied");
      setTimeout(() => (btn.classList.remove("done"), btn.setAttribute("aria-label", "Copy command")), 1400);
    } catch {}
  });
  return h("div", { class: "command" }, h("pre", {}, h("code", { text })), btn);
}

function workflowOverview(def) {
  const runs = runsOf(def.file);
  const rest = def.description.filter((b, i) => !(b.t === "p" && def.description.findIndex((x) => x.t === "p") === i));
  return [
    h("h2", { class: "label", text: def.starts.length > 1 ? plural(def.starts.length, "way") + " to start" : "How it starts" }),
    h("div", { class: "starts" }, def.starts.map((st) => startCard(def, st, false))),
    runs.length
      ? [
          h("h2", { class: "label", text: "Runs" }),
          h(
            "ul",
            { class: "rows" },
            // Every run here shares this workflow, so a named run shows only its name.
            runs.slice(0, 6).map((r) =>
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
        ]
      : null,
    rest.length ? disclose("about:" + def.file, "About this workflow", prose(rest)) : null,
    def.outputs.length || def.callers.length
      ? disclose("uses:" + def.file, def.callers.length ? "Returns and callers" : "Returns", [
          def.outputs.length ? [h("h3", { class: "label", text: "Returns" }), h("div", { class: "tags" }, def.outputs.map((o) => h("code", { class: "tag", text: o })))] : null,
          def.callers.length ? [h("h3", { class: "label", text: "Used by" }), h("div", { class: "links" }, def.callers.map((c) => workflowLink(c.file, (c.title ?? c.file) + " → " + c.stepTitle)))] : null,
        ])
      : null,
    disclose("file:" + def.file, "File", [h("p", { class: "mono", text: def.file }), def.revision ? h("p", { class: "mono faint", text: "revision " + def.revision.slice(0, 12) }) : null], { cls: "tech" }),
  ];
}

// ---------- run page ----------

function renderRunHead(run, wf) {
  const previousInfo = mounted.head.querySelector(".run-info");
  const sameRun = previousInfo?.dataset.run === run.id;
  const restoreInfoFocus = sameRun && previousInfo.contains(document.activeElement);
  const path = chain(run);
  const status = statusOf(run);
  const crumbs = h("nav", { class: "crumbs", "aria-label": "Breadcrumb" }, h("a", { href: "#/", text: "Home" }));
  path.slice(0, -1).forEach((r) => crumbs.append(h("span", { class: "sep", "aria-hidden": "true", text: "/" }), h("a", { href: "#/run/" + r.id, text: runName(r) })));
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
    ...[crumbs,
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
        !caller && runWorkflowNote(run) ? h("a", { class: "run-wf head-wf", href: workflowHref(run.workflow), title: "Open the definition of " + runWorkflowNote(run) }, icon("doc"), h("span", { text: runWorkflowNote(run) })) : null,
      ),
      // Open work is described by the Now card; the header names only ends and problems.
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
          caller || runWorkflowNote(run) ? null : h("a", { href: workflowHref(run.workflow), class: "quiet-link", title: "Open the definition of " + (wf?.title ?? run.workflow) }, icon("doc"), h("span", { class: "label-text", text: "Definition" })),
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
  if (!mounted?.now) return;
  const sess = state.session;
  const run = runById(sess.focus);
  const status = statusOf(run);
  const items = frontier(sess, run);
  const el = mounted.now;
  const slot = mounted.head.querySelector(".head-result-slot");
  // Nothing open: the Now band gives its space to the diagram, and the result
  // becomes one link beside the run's status in the header.
  if (!items.length) {
    el.hidden = true;
    el.replaceChildren();
    slot?.replaceChildren(...[headResult(sess, run, status)].filter(Boolean));
    return;
  }
  slot?.replaceChildren();
  el.hidden = false;
  const [first, ...rest] = items;
  el.className = "now w-" + first.status;
  el.replaceChildren(...[nowCard(first, run, true), rest.length ? disclose("now-more:" + run.id, "Also open · " + rest.length, h("div", { class: "now-rest" }, rest.map((f) => nowCard(f, run, false))), { cls: "now-more" }) : null].filter(Boolean));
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

function nowCard(f, focus, big) {
  const sess = state.session;
  // A called run is named by its caller; its own step names are often generic.
  const title = f.run.id === focus.id ? f.visit.title : runName(f.run);
  const sub = f.run.id !== focus.id && f.visit.title !== title ? f.visit.title : null;
  const href = visitHref(f.run.id, f.visit.n);
  const thumb = f.visit.thumbnail?.url ? { url: f.visit.thumbnail.url, label: f.visit.thumbnail.label } : big ? latestThumb(sess, f.run) : null;
  const w = f.work;
  const action = w.action ? visitView.actionButton(w.action) : null;
  const when = workTime(w);
  return h(
    "div",
    { class: "now-card w-" + w.key + (big ? " big" : "") },
    big && thumb ? h("a", { class: "now-thumb", href, tabindex: "-1", "aria-hidden": "true" }, thumbImg(thumb.url, thumb.label ?? "")) : null,
    h(
      "div",
      { class: "now-body" },
      h("p", { class: "now-state" }, dot(w.key), h("span", { text: w.label }), when ? h("span", { class: "now-time" }, " · ", when) : null),
      h("h2", {}, h("a", { href, text: title }), sub ? h("span", { class: "now-sub", text: " · " + sub }) : null),
      w.detail ? h("p", { class: "now-why", text: w.detail }) : null,
    ),
    h("div", { class: "now-act" }, action, h("a", { class: action ? "btn ghost" : "btn", href }, h("span", { text: action ? "Details" : "Open" }), icon("next"))),
    w.key === "processing" ? activityBar() : null,
  );
}

// "for 3m" reads better than "for 3m ago".
function forTime(iso) {
  return h("time", { datetime: iso, title: new Date(iso).toLocaleString(), text: span(iso) });
}

function historyRows(run, wf, limit) {
  const visits = [...run.visits].reverse().filter((v) => state.showSuperseded || !v.superseded);
  const shown = limit ? visits.slice(0, limit) : visits;
  const open = openVisit(run);
  return h(
    "ol",
    { class: "timeline" },
    shown.map((v) => {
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
            v.superseded ? h("span", { class: "tl-att", text: "replaced" }) : null,
            h("span", { class: "grow" }),
            v.attachmentCount ? h("span", { class: "tl-clip", title: plural(v.attachmentCount, "attachment") }, icon("clip"), String(v.attachmentCount)) : null,
            time(v.started),
          ),
          v.ended
            ? h("div", { class: "tl-route" }, outcome ? h("span", { class: "tl-out", text: outcome }) : null, h("span", { class: "arrow", text: "→ " + stepTitle(wf, v.next) }))
            : w
              ? h("div", { class: "tl-route is-live" }, h("b", { class: "w-label", text: w.label }), w.detail && !w.many && w.key !== "blocked" ? " · " + w.detail : "")
              : null,
          // A lone child is the visit itself; only branches and items need names.
          kids.length > 1 ? h("div", { class: "tl-kids" }, kids.map((k) => kidChip(k, v))) : null,
        ),
      );
    }),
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
  renderSide("forward");
  drawDiagram();
  if (narrow()) openSheet();
}

function select(id) {
  const was = state.selected;
  state.selected = id;
  renderSide(was === id ? null : "forward");
  drawDiagram();
  if (narrow()) openSheet();
}

function clearSelection() {
  if (mounted) mounted.overview = false;
  const was = state.selected;
  state.selected = null;
  closeSheet();
  renderSide("back");
  drawDiagram();
  if (was && !narrow()) mounted?.canvas.querySelector('[data-node="' + CSS.escape(was) + '"]')?.focus({ preventScroll: true });
}

function subject() {
  if (!mounted || mounted.kind === "visit" || mounted.kind === "home") return null;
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
  const fallback =
    step.kind === "check"
      ? "The CLI runs a project command here and follows the outcome it reports. Read the command in the Markdown or with overmaind show."
      : step.kind === "call"
        ? "The called workflow runs as its own run. Its outputs become this step's result."
        : step.kind === "fork"
          ? "Each branch runs its workflow as its own run. Their outputs are joined by branch name."
          : null;
  const target = thumbV ? (thumbV.thumbnail.from && typeof thumbV.thumbnail.from.run === "string" ? thumbV.thumbnail.from : { run: run.id, n: thumbV.n }) : null;
  return [
    h("div", { class: "panel-head" }, h("p", { class: "kind k-" + step.kind }, icon(step.kind), h("span", { text: kindLabel(step) })), h("h2", { text: step.title })),
    thumbV ? h("a", { class: "panel-preview", href: visitHref(target.run, target.n), "aria-label": "Open " + (thumbV.thumbnail.label || "attachment") }, thumbImg(thumbV.thumbnail.url), h("span", { class: "pp-cap", text: thumbV.thumbnail.label || "Latest result" })) : null,
    latest ? h("a", { class: "btn primary wide", href: visitHref(run.id, latest.n) }, h("span", { text: seen.filter((v) => !v.superseded).length > 1 ? "Open latest attempt" : latest.ended ? "Open this step's result" : "Open the current attempt" }), icon("next")) : null,
    step.summary ? h("p", { class: "panel-sum" }, ...plainCode(step.summary)) : fallback ? h("p", { class: "panel-sum hint", text: fallback }) : null,
    h("h3", { class: "label", text: routes.length > 1 ? "Outcomes" : "Then" }),
    h(
      "ul",
      { class: "route-list" },
      routes.map((r) =>
        h(
          "li",
          {},
          h(
            "div",
            { class: "route-row" },
            r.outcomes.length ? h("span", { class: "outcome", text: r.outcomes.join(", ") }) : null,
            h("span", { class: "arrow", "aria-hidden": "true" }, icon(r.loop ? "loop" : "arrow")),
            r.to === END ? h("span", { class: "dest end", text: "End" }) : h("button", { type: "button", class: "dest link-button", text: stepTitle(wf, r.to), onclick: () => select(r.to) }),
          ),
          r.note ? h("p", { class: "note" }, ...plainCode(r.note)) : null,
        ),
      ),
    ),
    calls.length ? [h("h3", { class: "label", text: step.kind === "fork" ? "Branches" : "Runs" }), h("div", { class: "links" }, calls.map((c) => workflowLink(c.call, (c.name ? c.name + " · " : "") + calledTitle(c.call) + (step.start ? " · " + step.start : ""))))] : null,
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
              isStart(e.from)
                ? h("span", { class: "pill-link static", text: "Start" + (e.from.includes(":") ? " · " + e.from.split(":")[1] : "") })
                : h("button", { type: "button", class: "pill-link", text: stepTitle(wf, e.from) + (e.outcomes.length ? " · " + e.outcomes.join(", ") : ""), onclick: () => select(e.from) }),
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

function startPanel(wf, id) {
  const name = id.includes(":") ? id.split(":")[1] : null;
  const start = wf.starts.find((x) => x.name === name);
  if (!start) return null;
  const def = mounted.kind === "workflow" ? state.definition : { ...wf, name: null };
  return [h("div", { class: "panel-head" }, h("p", { class: "kind k-start" }, icon("start"), h("span", { text: "Start" })), h("h2", { text: start.description ?? start.name ?? "Start" })), startCard(def, start, true)];
}

function sideContent() {
  const subj = subject();
  if (!subj) return [];
  const { wf, run } = subj;
  if (!wf) return [h("p", { class: "hint", text: "This run's workflow definition is unavailable." })];
  if (state.selected) {
    const body = isStart(state.selected) ? startPanel(wf, state.selected) : state.selected === END ? null : stepPanel(wf, state.selected, run);
    if (body) return [h("button", { type: "button", class: "back-link", onclick: clearSelection }, icon("back"), h("span", { text: run ? "History" : "Overview" })), ...body.flat(Infinity).filter(Boolean)];
  }
  if (run) return historyBlock(run, wf, { compact: true }).flat().filter(Boolean);
  return workflowOverview(state.definition).flat(Infinity).filter(Boolean);
}

/** Render the inspector; `dir` animates a change of subject. */
function renderSide(dir = null) {
  if (!mounted || mounted.kind === "visit" || mounted.kind === "home") return;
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
      ["base", "hot", "taken", "latest"].map((k) =>
        s(
          "marker",
          { id: "arrow-" + k, viewBox: "0 0 10 10", refX: 8.5, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse", markerUnits: "userSpaceOnUse" },
          s("path", { d: "M1,1.5 L8.5,5 L1,8.5", class: "arrowhead " + k }),
        ),
      ),
    ),
  );

  const routeLayer = s("g", { class: "routes" });
  const labelLayer = s("g", { class: "labels" });
  // A label that repeats on many routes says nothing about any one of them:
  // name it once, and again only on the routes in focus.
  const byText = new Map();
  for (const e of L.edges) if (e.label) byText.set(e.label.text, [...(byText.get(e.label.text) ?? []), e]);
  const quiet = new Set();
  for (const list of byText.values()) if (list.length > 2) list.sort((a, b) => a.label.y - b.label.y).slice(1).forEach((e) => quiet.add(e));
  for (const e of L.edges) {
    const count = facts.edgeCounts.get(e.id) ?? 0;
    const latest = facts.latest === e.id;
    const hot = sel && (e.from === sel || e.to === sel);
    const cls = ["route", "r-" + e.cls, e.loop ? "loop" : "", count ? "taken" : "", latest ? "latest" : "", hot ? "hot" : ""].join(" ");
    const marker = latest ? "latest" : hot ? "hot" : count ? "taken" : "base";
    const g = s("g", { class: cls });
    g.append(s("path", { d: pathOf(e.points, 9), "marker-end": "url(#arrow-" + marker + ")" }));
    if (latest) g.append(s("path", { class: "flow", d: pathOf(e.points, 9) }));
    if (e.dot) g.append(s("circle", { class: "joint", cx: e.dot.x, cy: e.dot.y, r: 2.4 }));
    const fromTitle = isStart(e.from) ? "Start" : stepTitle(wf, e.from);
    const taken = facts.edgeOutcomes.get(e.id);
    g.append(s("title", { text: fromTitle + " → " + stepTitle(wf, e.to) + (e.outcomes.length ? " when " + e.outcomes.join(" or ") : "") + (count ? " · taken " + plural(count, "time") + (taken?.size ? " (" + [...taken].map(([o, n]) => o + (n > 1 ? " ×" + n : "")).join(", ") + ")" : "") : "") }));
    routeLayer.append(g);
    if (e.label && (!quiet.has(e) || hot || latest)) {
      const text = routeText(e, count, taken);
      labelLayer.append(s("text", { class: "route-label " + cls, x: e.label.x, y: e.label.y, "text-anchor": e.label.anchor, text }));
    }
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
          s("g", { class: "start implicit" + (dim ? " dim" : ""), transform: "translate(" + n.x + "," + n.y + ")" }, s("circle", { cx: n.w / 2, cy: n.h / 2, r: 5 }), s("text", { class: "start-text", x: n.w + 7, y: n.h / 2 + 4, text: "Start" })),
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
        "aria-description": "Start " + n.name + (reached ? ", used by this run" : ""),
        onclick: () => select(n.id),
        onkeydown: (ev) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), select(n.id)),
      });
      g.style.setProperty("--d", delay + "ms");
      g.append(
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
          { class: "end" + (reached ? " reached" : "") + (dim ? " dim" : ""), transform: "translate(" + n.x + "," + n.y + ")" },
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
      s("svg", { x: 14, y: (n.h - (n.title.length * 19 + (n.status ? n.status.length * 17 + 1 : 0))) / 2 + 1, width: 16, height: 16, viewBox: "0 0 24 24", class: "kind-icon" }, s("path", { d: iconPath(step.kind) })),
    );
    // A confirmed external job: a light travels the card's edge.
    if (isCurrent && current.get(step.id)?.key === "processing") g.append(s("rect", { class: "orbit", width: n.w, height: n.h, rx: 12, pathLength: 100 }));
    // Text block centred in the card: title lines, then the status line.
    const block = n.title.length * 19 + (n.status ? n.status.length * 17 + 1 : 0);
    const ty = (n.h - block) / 2 + 14;
    g.append(...textLines(n.title, 40, ty, 19, "title"));
    if (n.status) g.append(...textLines(n.status, 40, ty + n.title.length * 19 - 1, 17, "status-line"));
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
  if (run && state.fitted !== subj.key && facts.open) {
    state.fitted = subj.key;
    const n = L.nodes.find((x) => x.id === facts.open.step);
    if (n && n.y + n.h + 40 > mounted.board.clientHeight) requestAnimationFrame(() => scrollToNow(false));
  }
  syncLocate();
}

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
}

const depth = (r) => (r.kind === "home" ? 0 : r.kind === "workflow" ? 1 : r.kind === "run" ? 1 + chain(runById(r.id) ?? { parent: null }).length : 9);

let lastRoute = parseRoute();
function navigate() {
  const r = parseRoute();
  const key = routeKey(r);
  const dir = depth(r) >= depth(lastRoute) ? "forward" : "back";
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
    }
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

function goUp() {
  const r = parseRoute();
  if (r.kind === "visit") {
    const v = runById(r.id)?.visits.find((x) => x.n === r.n);
    return backToRun(r.id, v?.step ?? null, r.n);
  }
  const run = r.kind === "run" && state.session && runById(state.session.focus);
  location.hash = run?.parent ? "#/run/" + run.parent : "#/";
}

$("#back").addEventListener("click", goUp);
window.addEventListener("hashchange", navigate);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  if (sheet.classList.contains("open") || state.selected || mounted?.overview) return clearSelection();
  if (parseRoute().kind === "visit") goUp();
});
let resizeTimer = 0;
let wasNarrow = narrow();
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (narrow() !== wasNarrow) {
      wasNarrow = narrow();
      closeSheet();
      if (mounted && mounted.kind !== "visit" && mounted.kind !== "home") mounted = null;
      renderDetail();
      if (wasNarrow && mounted && mounted.kind !== "visit" && mounted.kind !== "home" && (state.selected || mounted.overview)) openSheet();
    } else if (mounted?.kind === "visit") renderDetail();
    else if (mounted?.kind === "run" || mounted?.kind === "workflow") drawDiagram();
  }, 120);
});
setInterval(() => {
  for (const t of document.querySelectorAll("time[datetime]")) if (t.dataset.ago !== undefined) t.textContent = t.dataset.ago + ago(t.getAttribute("datetime"));
}, 10000);

getJSON("/api/project")
  .then((r) => {
    if (r.value?.name) {
      $("#project").textContent = r.value.name;
      if (mounted?.kind === "home") renderHome();
    }
  })
  .catch(() => {});
navigate();
connect();
