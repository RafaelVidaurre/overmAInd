// overmAInd viewer. Read-only: it fetches the local server's DTOs for the
// project's workflow definitions and runs, and listens for change events.
// All text is inserted with textContent.

import { END, isStart, kindLabel, layoutWorkflow, pathOf, THUMB } from "/assets/graph.js";
import { $, ICONS, STATUS_LABEL, ago, chip, clip, h, icon, narrow, plainCode, plural, s, shortId, span, time } from "/assets/ui.js";
import { createVisits, visitHref } from "/assets/visit.js";

// ---------- state ----------

const stored = localStorage.getItem("overmaind.list");
const state = {
  list: stored === "runs" || stored === "workflows" ? stored : null,
  runs: null,
  runsError: null,
  workflows: null,
  workflowsError: null,
  definition: null,
  definitionError: null,
  session: null,
  sessionError: null,
  focus: null,
  tab: "diagram",
  selected: null,
  showSuperseded: false,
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
    else if (mounted?.kind === "run") {
      renderInspector();
      if (diagram) drawDiagram();
    }
  }, 16);
};
const visitView = createVisits({
  state,
  runById: (id) => runById(id),
  chain: (run) => chain(run),
  stepTitle: (wf, id) => stepTitle(wf, id),
  statusOf: (run) => statusOf(run),
  kidLinks: (ids) => kidLinks(ids),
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
  return { kind: "list" };
}

const routeKey = (r = parseRoute()) => (r.kind === "run" ? r.id : r.kind === "visit" ? r.id + "/visit/" + r.n : r.kind === "workflow" ? "wf:" + r.file : null);
const isRunRoute = (r) => r.kind === "run" || r.kind === "visit";
const workflowHref = (file) => "#/workflow/" + encodeURIComponent(file);
const workflowEntry = (file) => state.workflows?.find((w) => w.file === file);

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
      if (state.list === null && state.runs !== null) state.list = state.runs.some(isLive) ? "runs" : "workflows";
      if (failures.length === 4 - [session, definition].filter((x) => x === null).length) setLive("offline", "Offline");
      else if (failures.some((m) => STORAGE_ERRORS.includes(m))) setLive("offline", failures.find((m) => STORAGE_ERRORS.includes(m)));
      else if (!failures.length && streamOpen) setLive("live", "Live");
      if (key !== routeKey()) return;
      if (isRunRoute(r) && !session.error) {
        state.session = session.value ?? null;
        state.sessionError = session.missing ? "missing" : null;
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

// ---------- list ----------

const isLive = (r) => r.status !== "finished" && r.status !== "cancelled";

function storageHint(message) {
  if (message === "Run overmaind migrate") return "This project's run storage needs an upgrade. Run overmaind migrate in the project.";
  if (message === "Update viewer") return "The run storage is newer than this viewer. Update overmaind and restart the viewer.";
  return "The run database could not be read.";
}

const runsOf = (file) => (state.runs ?? []).filter((r) => r.workflow === file);

function renderList() {
  const list = $("#runs");
  const mode = state.list ?? "workflows";
  for (const b of $("#filters").querySelectorAll("button")) {
    b.setAttribute("aria-pressed", String(b.dataset.filter === mode));
    const n = b.dataset.filter === "workflows" ? state.workflows?.length : state.runs?.filter(isLive).length;
    b.querySelector(".count").textContent = n ? String(n) : "";
  }
  list.setAttribute("aria-label", mode === "workflows" ? "Workflows" : "Runs");
  if (mode === "workflows") return renderWorkflowList(list);
  renderRunList(list);
}

function renderRunList(list) {
  if (state.runs === null) {
    list.replaceChildren(
      ...(state.runsError
        ? [h("li", { class: "empty" }, h("h2", { text: "Run history unavailable" }), h("p", { text: storageHint(state.runsError) }))]
        : [h("li", { class: "skeleton" }), h("li", { class: "skeleton" })]),
    );
    return;
  }
  const focusRoot = state.session?.root;
  const card = (r) => {
    const now = r.current[0];
    return h(
      "li",
      {},
      h(
        "a",
        { class: "card run-card", href: "#/run/" + r.id, "aria-current": String(r.id === focusRoot) },
        h("div", { class: "row" }, h("span", { class: "title", text: r.title }), chip(r.status)),
        now ? h("div", { class: "now" }, now.run === r.id ? "At " : "In a called workflow at ", h("b", { text: now.title })) : null,
        h("div", { class: "meta" }, time(r.updated, "updated "), r.runs > 1 ? h("span", { text: plural(r.runs - 1, "called run") }) : null, clip(r.attachmentCount ?? 0, plural(r.attachmentCount ?? 0, "attachment") + " in this run")),
      ),
    );
  };
  const live = state.runs.filter(isLive);
  const done = state.runs.filter((r) => !isLive(r));
  const items = [];
  if (state.runsError) items.push(h("li", { class: "list-note", text: "Showing the last readable runs. " + storageHint(state.runsError) }));
  if (!state.runs.length)
    items.push(
      h(
        "li",
        { class: "empty" },
        h("h2", { text: "No runs yet" }),
        h("p", { text: "A run appears here as soon as someone starts a workflow." }),
        state.workflows?.length ? h("button", { type: "button", class: "link-button", text: "Browse workflows", onclick: () => setList("workflows") }) : null,
      ),
    );
  else if (!live.length) items.push(h("li", { class: "list-note", text: "Nothing is running." }));
  items.push(...live.map(card));
  if (done.length)
    items.push(
      h(
        "li",
        { class: "group" },
        h("details", { open: !live.length || state.session?.status === "finished" ? true : undefined }, h("summary", { text: "Finished and cancelled · " + done.length }), h("ul", { class: "cards" }, done.map(card))),
      ),
    );
  list.replaceChildren(...items);
}

function renderWorkflowList(list) {
  if (state.workflows === null) {
    list.replaceChildren(
      ...(state.workflowsError
        ? [h("li", { class: "empty" }, h("h2", { text: "Workflows unavailable" }), h("p", { text: "The workflow definitions could not be read." }))]
        : [h("li", { class: "skeleton" }), h("li", { class: "skeleton" })]),
    );
    return;
  }
  if (!state.workflows.length) {
    list.replaceChildren(
      h(
        "li",
        { class: "empty" },
        h("h2", { text: "No workflows yet" }),
        h("p", {}, "Add Markdown workflows under ", h("code", { text: ".overmaind/workflows" }), " or run ", h("code", { text: "overmaind new NAME" }), "."),
      ),
    );
    return;
  }
  const r = parseRoute();
  const focus = r.kind === "workflow" ? r.file : null;
  const calledByOthers = new Set(state.workflows.flatMap((w) => w.calls));
  const card = (w) => {
    const live = runsOf(w.file).filter(isLive).length;
    const ways = w.starts.length > 1 ? plural(w.starts.length, "way") + " to start" : w.inputs.length ? "needs " + w.inputs.join(", ") : "no inputs";
    return h(
      "li",
      {},
      h(
        "a",
        { class: "card workflow-card" + (w.problem ? " invalid" : ""), href: workflowHref(w.file), "aria-current": String(w.file === focus), title: w.file },
        h("div", { class: "row" }, h("span", { class: "title", text: w.title ?? w.name ?? w.file }), w.problem ? chip("blocked", "Invalid") : live ? chip("active", live + " running") : null),
        w.summary ? h("p", { class: "summary", text: w.summary }) : null,
        w.problem ? h("p", { class: "problem", text: w.problem }) : h("div", { class: "meta" }, h("span", { text: plural(w.steps, "step") }), h("span", { text: ways })),
      ),
    );
  };
  const main = state.workflows.filter((w) => !calledByOthers.has(w.file));
  const blocks = state.workflows.filter((w) => calledByOthers.has(w.file));
  list.replaceChildren(
    ...main.map(card),
    ...(blocks.length
      ? [
          h(
            "li",
            { class: "group" },
            h(
              "details",
              { open: blocks.some((w) => w.file === focus) ? true : undefined },
              h("summary", { text: "Used inside other workflows · " + blocks.length }),
              h("ul", { class: "cards" }, blocks.map(card)),
            ),
          ),
        ]
      : []),
  );
}

function setList(mode) {
  state.list = mode;
  localStorage.setItem("overmaind.list", mode);
  renderList();
}

// ---------- shared detail parts ----------

function runById(id) {
  return state.session?.runs.find((r) => r.id === id);
}
function chain(run) {
  const out = [];
  for (let r = run; r; r = r.parent ? runById(r.parent) : null) out.unshift(r);
  return out;
}
const liveVisits = (run) => run.visits.filter((v) => !v.superseded);
function openVisit(run) {
  const v = liveVisits(run).at(-1);
  return v && !v.ended ? v : null;
}
const statusOf = (run) => (run.id === state.session.root ? state.session.status : run.status);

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

function workflowLink(file, label) {
  return h("a", { class: "wf-link", href: workflowHref(file), onclick: (e) => e.stopPropagation() }, icon("call"), h("span", { text: label ?? calledTitle(file) }));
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

// One frame for both pages: a header, then the diagram beside an inspector.
// On a narrow screen the inspector becomes a bottom sheet and the run page
// gets tabs for its activity.
function mount(kind) {
  const detail = $("#detail");
  if (kind === "visit") {
    mounted = { kind, head: h("header", { class: "page-head" }), main: h("section", { class: "stagecol", "aria-label": "Visit" }), side: h("aside", { class: "inspector", "aria-label": "Visit details" }) };
    detail.replaceChildren(mounted.head, h("div", { class: "workspace visit-view" }, mounted.main, mounted.side));
    return;
  }
  const canvas = h("div", { class: "canvas", "aria-label": "Workflow diagram" });
  const inspector = h("aside", { class: "inspector", "aria-label": "Details" });
  const tabs = kind === "run" ? h("div", { class: "tabs", role: "tablist", "aria-label": "Run views" }) : null;
  if (tabs)
    for (const [id, label] of [
      ["diagram", "Diagram"],
      ["activity", "Activity"],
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
            if (id === "diagram") drawDiagram();
          },
        }),
      );
  mounted = {
    kind,
    head: h("header", { class: "page-head" }),
    canvas,
    inspector,
    tabs,
    activity: kind === "run" ? h("section", { class: "activity", "aria-label": "Activity" }) : null,
  };
  detail.replaceChildren(
    mounted.head,
    ...(tabs ? [tabs] : []),
    h(
      "div",
      { class: "workspace" },
      h("section", { class: "board" }, canvas),
      ...(mounted.activity ? [mounted.activity] : []),
      inspector,
    ),
  );
  syncTabs();
}

function syncTabs() {
  if (!mounted?.tabs) return;
  for (const b of mounted.tabs.querySelectorAll("button")) b.setAttribute("aria-selected", String(b.dataset.tab === state.tab));
  app.dataset.tab = state.tab;
}

function renderDetail() {
  const detail = $("#detail");
  const r = parseRoute();
  if (r.kind === "workflow") return renderWorkflow(r.file);
  if (r.kind === "list") {
    mounted = null;
    const any = state.runs?.length;
    detail.replaceChildren(
      h(
        "div",
        { class: "notice" },
        h("h2", { text: any ? "Pick a workflow or a run" : "Pick a workflow" }),
        h("p", { text: "A workflow shows how it starts, what each step does and where each result goes. A run shows where that work is now." }),
      ),
    );
    return;
  }
  if (state.sessionError === "missing") {
    mounted = null;
    detail.replaceChildren(h("div", { class: "notice" }, h("h2", { text: "Run not found" }), h("p", { text: "This project has no run with that ID. It may have been pruned." }), h("a", { href: "#/", text: "Workflows and runs" })));
    return;
  }
  if (!state.session) {
    mounted = null;
    detail.replaceChildren(h("div", { class: "skeleton page" }));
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
  const wf = state.session.workflows[run.workflow];
  renderRunHead(run, wf);
  renderActivity(run, wf);
  drawDiagram();
  renderInspector();
  if (state.focusVisit) {
    const n = state.focusVisit;
    state.focusVisit = null;
    requestAnimationFrame(() => (narrow() ? sheetBody : mounted.inspector).querySelector('[data-visit="' + n + '"]')?.focus());
  }
}

// ---------- workflow page ----------

function renderWorkflow(file) {
  const detail = $("#detail");
  if (state.definitionError === "missing") {
    mounted = null;
    detail.replaceChildren(
      h("div", { class: "notice" }, h("h2", { text: "Workflow not found" }), h("p", {}, "No discoverable workflow in this project has the path ", h("code", { text: file }), "."), h("a", { href: "#/", text: "Workflows and runs" })),
    );
    document.title = "Workflow not found · overmAInd";
    return;
  }
  const def = state.definition;
  if (!def || def.file !== file) {
    mounted = null;
    detail.replaceChildren(
      state.definitionError === "unavailable"
        ? h("div", { class: "notice" }, h("h2", { text: "Workflow unavailable" }), h("p", { text: "The workflow definitions could not be read. This page retries on the next change." }))
        : h("div", { class: "skeleton page" }),
    );
    return;
  }
  document.title = (def.title ?? file) + " · overmAInd";
  if (def.error) {
    mounted = null;
    detail.replaceChildren(
      h(
        "div",
        { class: "definition-error" },
        h("h2", { text: def.name ?? def.file }),
        h("p", { class: "banner blocked" }, h("b", { text: "This definition cannot be read. " }), def.error),
        h("p", { class: "hint", text: "Other workflows are unaffected. This page updates when the file is saved." }),
        def.callers.length ? [h("h3", { text: "Called by" }), h("div", { class: "links" }, def.callers.map((c) => workflowLink(c.file, (c.title ?? c.file) + " · " + c.stepTitle)))] : null,
      ),
    );
    return;
  }
  if (!mounted || mounted.kind !== "workflow" || !detail.contains(mounted.head)) mount("workflow");
  const firstPara = def.description.find((b) => b.t === "p");
  mounted.head.replaceChildren(
    h("div", { class: "title-row" }, h("h1", { text: def.title }), def.problems.length ? chip("blocked", "Invalid") : null,
      h("button", { type: "button", class: "workflow-details", text: "Workflow details", onclick: selectOverview })),
    firstPara ? h("p", { class: "lede" }, inlineNodes(firstPara.c)) : null,
    ...def.problems.map((p) => h("p", { class: "banner blocked" }, h("b", { text: "Validation · " }), p)),
  );
  renderInspector();
  drawDiagram();
}

function startCommand(def, start) {
  const input = start.inputs.length ? " --input '{" + start.inputs.map((i) => '"' + i.name + '":…').join(",") + "}'" : "";
  return "overmaind start " + (def.name ?? def.file) + (start.name ? " --start " + start.name : "") + input;
}

function startDetails(def, start, open) {
  return h(
    "section",
    { class: "start-card" + (open ? " open" : "") },
    h("div", { class: "start-head" }, icon("start", "k-start"), h("div", {}, h("div", { class: "eyebrow", text: start.name ? "Start · " + start.name : "Start" }), h("h3", { text: start.description ?? (start.name ? start.name : "One way in") }))),
    h(
      "p",
      { class: "begins" },
      "Begins at ",
      h("button", { type: "button", class: "link-button", text: stepTitle(def, start.at), onclick: () => select(start.at) }),
    ),
    start.inputs.length
      ? h(
          "dl",
          { class: "inputs" },
          start.inputs.map((i) => [h("dt", {}, h("code", { text: i.name })), h("dd", {}, ...plainCode(i.description ?? ""))]),
        )
      : h("p", { class: "hint", text: "Needs no input." }),
    def.name ? h("pre", { class: "command" }, h("code", { text: startCommand(def, start) })) : h("p", { class: "hint", text: "Started by the workflows that call it." }),
  );
}

function workflowOverview(def) {
  const runs = runsOf(def.file);
  const rest = def.description.filter((b, i) => !(b.t === "p" && def.description.findIndex((x) => x.t === "p") === i));
  return [
    h("h2", { class: "section-label", text: def.starts.length > 1 ? plural(def.starts.length, "way") + " to start" : "How it starts" }),
    def.starts.map((st) => startDetails(def, st, def.starts.length === 1)),
    def.outputs.length ? [h("h2", { class: "section-label", text: "Returns" }), h("p", { class: "outputs" }, def.outputs.map((o) => h("code", { text: o })))] : null,
    rest.length ? [h("h2", { class: "section-label", text: "About" }), prose(rest)] : null,
    def.callers.length ? [h("h2", { class: "section-label", text: "Used by" }), h("div", { class: "links" }, def.callers.map((c) => workflowLink(c.file, (c.title ?? c.file) + " → " + c.stepTitle)))] : null,
    runs.length
      ? [
          h("h2", { class: "section-label", text: "Runs" }),
          h("div", { class: "links" }, runs.slice(0, 8).map((r) => h("a", { class: "run-link", href: "#/run/" + r.id }, chip(r.status), h("span", { text: shortId(r.id) + " · " + ago(r.updated) })))),
        ]
      : null,
    h("details", { class: "tech" }, h("summary", { text: "File" }), h("p", { class: "mono", text: def.file }), def.revision ? h("p", { class: "mono faint", text: "revision " + def.revision.slice(0, 12) }) : null),
  ];
}

// ---------- run page ----------

function renderRunHead(run, wf) {
  const sess = state.session;
  const path = chain(run);
  const status = statusOf(run);
  const crumbs = path.length > 1 ? h("nav", { class: "crumbs", "aria-label": "Run path" }) : null;
  path.forEach((r, i) => {
    if (!crumbs) return;
    if (i) crumbs.append(h("span", { class: "sep", text: "›" }));
    const label = sess.workflows[r.workflow]?.title ?? r.workflow;
    crumbs.append(r.id === run.id ? h("span", { "aria-current": "page", text: label }) : h("a", { href: "#/run/" + r.id, text: label }));
  });
  const open = openVisit(run);
  const start = run.start ? wf?.starts.find((x) => x.name === run.start) : null;
  const items = [
    crumbs,
    h("div", { class: "title-row" }, h("h1", { text: wf?.title ?? run.workflow }), chip(status)),
    h(
      "p",
      { class: "meta" },
      open ? h("span", {}, "Now at ", h("b", { text: open.title })) : status === "finished" ? h("span", { text: "Finished" }) : null,
      start ? h("span", { text: "started " + (start.description ? "· " + start.description : "at " + start.name) }) : null,
      run.visits[0] ? time(run.visits[0].started, "began ") : null,
      h("a", { href: workflowHref(run.workflow), text: "Read the workflow" }),
      h("span", { class: "mono faint", title: run.id, text: shortId(run.id) }),
    ),
  ];
  if (open?.waiting) items.push(visitView.waitBanner(open));
  // A parent waits on work inside the workflows it called: say where and why,
  // and offer the review action right here so nobody has to find the node.
  else
    for (const { kid, visit } of waitingBelow(run).slice(0, 3))
      items.push(visitView.waitBanner(visit, h("a", { href: visitHref(kid.id, visit.n), text: (sess.workflows[kid.workflow]?.title ?? kid.workflow) + " › " + visit.title })));
  if (sess.blocked && ["active", "blocked"].includes(status) && run.status !== "finished")
    items.push(
      h(
        "p",
        { class: "banner blocked" },
        h("b", { text: "Blocked · " }),
        sess.blocked === "check"
          ? "An automatic check could not report an outcome. The next advance retries it."
          : sess.blocked === "limit"
            ? "Automatic advance paused at its work limit. The next advance continues."
            : sess.blocked === "handoff"
              ? "A workflow edit replaced assigned work. The previous worker must check in or hand it off."
              : "The run could not advance automatically.",
      ),
    );
  mounted.head.replaceChildren(...items.filter(Boolean));
  document.title = (wf?.title ?? "Run") + " · " + STATUS_LABEL[status] + " · overmAInd";
}

function waitingBelow(run) {
  const found = [];
  const visit = (parent) => {
    for (const kid of state.session.runs.filter((r) => r.parent === parent.id)) {
      const open = openVisit(kid);
      if (open?.waiting) found.push({ kid, visit: open });
      else visit(kid);
    }
  };
  visit(run);
  return found;
}

function kidLinks(ids) {
  return ids.map((id, i) => {
    const kid = runById(id);
    if (!kid) return null;
    return h("a", { class: "run-link", href: "#/run/" + id, onclick: (e) => e.stopPropagation() }, chip(kid.status), h("span", { text: (state.session.workflows[kid.workflow]?.title ?? kid.workflow) + (ids.length > 1 ? " #" + (i + 1) : "") }));
  });
}

function visitItem(v, wf, run, compact) {
  const current = v === openVisit(run);
  const open = () => (location.hash = visitHref(run.id, v.n));
  const attempt = visitView.attemptNumber(run, v);
  return h(
    "li",
    {
      class: ["visit", current ? "current" : "", current && v.waiting ? "waiting" : "", v.superseded ? "superseded" : ""].join(" "),
      tabindex: "0",
      role: "link",
      "data-visit": v.n,
      "aria-label": (compact ? "" : v.title + ", ") + (attempt ? "attempt " + attempt : "replaced visit") + ", visit " + v.n + (v.attachmentCount ? ", " + plural(v.attachmentCount, "attachment") : ""),
      onclick: (e) => !e.target.closest("a, button") && open(),
      onkeydown: (e) => e.target === e.currentTarget && e.key === "Enter" && open(),
    },
    h("span", { class: "n", text: "#" + v.n }),
    h(
      "div",
      { class: "what" },
      compact ? null : h("b", { text: v.title }),
      attempt && attempt > 1 ? h("span", { class: "att", text: "attempt " + attempt }) : null,
      current ? chip(v.waiting ? "waiting" : run.status === "blocked" ? "blocked" : "active", v.waiting ? "Waiting" : "Now") : null,
      v.superseded ? chip("superseded") : null,
      h("span", { class: "grow" }),
      clip(v.attachmentCount ?? 0),
    ),
    v.ended
      ? h("div", { class: "route" }, v.outcome ? h("span", { class: "outcome", text: v.outcome }) : null, h("span", { class: "arrow", text: "→" }), h("span", { text: stepTitle(wf, v.next) }))
      : h("div", { class: "route", text: v.children.length ? "Following called runs" : current ? "In progress" : "Open" }),
    h(
      "div",
      { class: "when" },
      time(v.started),
      " · ",
      (v.ended ? "took " : "open ") + span(v.started, v.ended),
      v.owner ? " · " + v.owner : "",
      v.waits && !v.waiting ? " · waited " + plural(v.waits, "time") : "",
      v.checkFailures ? " · check failed " + plural(v.checkFailures, "time") : "",
    ),
    v.waiting ? h("div", { class: "reason" }, h("span", { text: v.waiting.reason }), visitView.actionButton(v.waiting.action)) : null,
    v.children.length ? h("div", { class: "links" }, kidLinks(v.children)) : null,
    compact ? visitView.rowDescriptions(run, v) : null,
  );
}

function activity(run, wf) {
  const visits = [...run.visits].reverse().filter((v) => state.showSuperseded || !v.superseded);
  const hidden = run.visits.filter((v) => v.superseded).length;
  const kids = state.session.runs.filter((r) => r.parent === run.id && (state.showSuperseded || r.status !== "superseded"));
  return [
    h("h2", { class: "section-label", text: "Visits · newest first" }),
    visits.length ? h("ol", { class: "visits" }, visits.map((v) => visitItem(v, wf, run, false))) : h("p", { class: "hint", text: "No visits yet." }),
    hidden
      ? h("button", {
          type: "button",
          class: "link-button",
          text: state.showSuperseded ? "Hide replaced visits" : "Show " + plural(hidden, "replaced visit"),
          onclick: () => {
            state.showSuperseded = !state.showSuperseded;
            render();
          },
        })
      : null,
    kids.length ? [h("h2", { class: "section-label", text: "Called runs" }), h("div", { class: "links column" }, kidLinks(kids.map((k) => k.id)))] : null,
  ];
}

function renderActivity(run, wf) {
  mounted.activity.replaceChildren(...activity(run, wf).flat().filter(Boolean));
}

// ---------- inspector ----------

function selectOverview() {
  state.selected = null;
  mounted.overview = true;
  renderInspector();
  drawDiagram();
  if (narrow()) openSheet();
}

function select(id) {
  state.selected = id;
  renderInspector();
  drawDiagram();
  if (narrow()) openSheet();
}

function clearSelection() {
  if (mounted) mounted.overview = false;
  state.selected = null;
  closeSheet();
  renderInspector();
  drawDiagram();
}

function subject() {
  if (!mounted || mounted.kind === "visit") return null;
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
  const instructions = full?.instructions?.length ? prose(full.instructions) : step.summary ? h("div", { class: "prose" }, h("p", { text: step.summary })) : null;
  const fallback =
    step.kind === "check"
      ? "The CLI runs a project command here and follows the outcome it reports. Read the command in the Markdown or with overmaind show."
      : step.kind === "call"
        ? "The called workflow runs as its own run. Its outputs become this step's result."
        : step.kind === "fork"
          ? "Each branch runs its workflow as its own run. Their outputs are joined by branch name."
          : "No instructions.";
  return [
    h("div", { class: "panel-head" }, h("div", { class: "kind k-" + step.kind }, icon(step.kind), h("span", { text: kindLabel(step) })), h("h2", { text: step.title })),
    run ? visitView.openAttemptButton(run, id) : null,
    calls.length ? h("div", { class: "links" }, calls.map((c) => workflowLink(c.call, (c.name ? c.name + " · " : "") + calledTitle(c.call) + (step.start ? " · start " + step.start : "")))) : null,
    instructions ?? h("p", { class: "hint", text: fallback }),
    h("h3", { class: "section-label", text: routes.length > 1 ? "Where each result goes" : "Then" }),
    h(
      "ul",
      { class: "route-list" },
      routes.map((r) =>
        h(
          "li",
          {},
          r.outcomes.length ? h("span", { class: "outcome", text: r.outcomes.join(", ") }) : null,
          r.note ? h("span", { class: "note" }, ...plainCode(r.note)) : null,
          h(
            "span",
            { class: "dest" },
            h("span", { class: "arrow", text: r.loop ? "↩" : "→" }),
            r.to === END ? h("span", { text: "End" }) : h("button", { type: "button", class: "link-button", text: stepTitle(wf, r.to), onclick: () => select(r.to) }),
          ),
        ),
      ),
    ),
    from.length
      ? [
          h("h3", { class: "section-label", text: "Arrives from" }),
          h(
            "p",
            { class: "arrivals" },
            from.map((e, i) => [
              i ? ", " : null,
              isStart(e.from)
                ? h("span", { text: "start" + (e.from.includes(":") ? " " + e.from.split(":")[1] : "") })
                : h("button", { type: "button", class: "link-button", text: stepTitle(wf, e.from) + (e.outcomes.length ? " (" + e.outcomes.join(", ") + ")" : "") , onclick: () => select(e.from) }),
            ]),
          ),
        ]
      : null,
    run
      ? [
          h("h3", { class: "section-label", text: seen.length ? "Attempts · newest first" : "Not visited in this run" }),
          seen.length ? h("ol", { class: "visits" }, [...seen].reverse().map((v) => visitItem(v, wf, run, true))) : null,
        ]
      : null,
    h(
      "details",
      { class: "tech" },
      h("summary", { text: "Technical details" }),
      h(
        "dl",
        {},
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
    ),
  ];
}

function startPanel(wf, id) {
  const name = id.includes(":") ? id.split(":")[1] : null;
  const start = wf.starts.find((x) => x.name === name);
  if (!start) return null;
  const def = mounted.kind === "workflow" ? state.definition : { ...wf, name: null };
  return [startDetails(def, start, true)];
}

function inspectorContent() {
  const subj = subject();
  if (!subj) return [];
  const { wf, run } = subj;
  if (!wf) return [h("p", { class: "hint", text: "This run's workflow definition is unavailable." })];
  if (state.selected) {
    const body = isStart(state.selected) ? startPanel(wf, state.selected) : state.selected === END ? null : stepPanel(wf, state.selected, run);
    if (body)
      return [
        h("button", { type: "button", class: "back-link", onclick: clearSelection }, icon("back"), h("span", { text: run ? "Run activity" : "Back to workflow" })),
        ...body.flat().filter(Boolean),
      ];
  }
  if (run) return activity(run, wf).flat().filter(Boolean);
  return workflowOverview(state.definition).flat(Infinity).filter(Boolean);
}

function renderInspector() {
  if (!mounted || mounted.kind === "visit") return;
  const exposed = !!(state.selected || mounted.overview);
  mounted.inspector.parentElement.classList.toggle("diagram-only", mounted.kind === "workflow" && !exposed);
  if (mounted.kind === "workflow" && !exposed) {
    mounted.inspector.replaceChildren();
    return;
  }
  const content = inspectorContent();
  if (mounted.kind === "workflow" && !state.selected && !narrow()) {
    content.unshift(h("button", { type: "button", class: "back-link", text: "Back to workflow", onclick: clearSelection }));
  }
  if (narrow()) {
    mounted.inspector.replaceChildren();
    if (exposed) {
      const row = sheetBody.contains(document.activeElement) ? document.activeElement.dataset?.visit : null;
      sheetBody.replaceChildren(...content);
      if (row) sheetBody.querySelector('[data-visit="' + row + '"]')?.focus({ preventScroll: true });
    }
    return;
  }
  const top = mounted.inspector.scrollTop;
  const row = mounted.inspector.contains(document.activeElement) ? document.activeElement.dataset?.visit : null;
  mounted.inspector.replaceChildren(...content);
  if (!state.selected) mounted.inspector.scrollTop = top;
  if (row) mounted.inspector.querySelector('[data-visit="' + row + '"]')?.focus({ preventScroll: true });
}

// Bottom sheet on narrow screens.
const sheetBody = h("div", { class: "sheet-body" });
const sheet = h(
  "aside",
  { class: "sheet", "aria-label": "Details", "aria-hidden": "true" },
  h("div", { class: "sheet-bar" }, h("div", { class: "grab" }), h("button", { type: "button", class: "icon-button", "aria-label": "Close details", onclick: () => clearSelection() }, icon("close"))),
  sheetBody,
);
document.body.append(sheet);
function openSheet() {
  sheet.classList.add("open");
  sheet.setAttribute("aria-hidden", "false");
  sheetBody.scrollTop = 0;
}
function closeSheet() {
  sheet.classList.remove("open");
  sheet.setAttribute("aria-hidden", "true");
}

// ---------- diagram ----------

function runFacts(run, wf) {
  const visits = liveVisits(run);
  const perStep = new Map();
  for (const v of visits) perStep.set(v.step, (perStep.get(v.step) ?? 0) + 1);
  const edgeCounts = new Map();
  const bump = (id) => edgeCounts.set(id, (edgeCounts.get(id) ?? 0) + 1);
  const startNode = run.start ? "@start:" + run.start : "@start";
  if (visits.length) bump(startNode + "→" + visits[0].step);
  let latest = null;
  for (const v of visits)
    if (v.ended) {
      latest = v.step + "→" + (v.next ?? END);
      bump(latest);
    }
  return { perStep, edgeCounts, latest, open: openVisit(run), visits, startNode };
}

const NO_FACTS = { perStep: new Map(), edgeCounts: new Map(), latest: null, open: null, visits: [], startNode: null };

function textLines(lines, x, y, lh, cls) {
  return lines.map((line, i) => s("text", { class: cls, x, y: y + i * lh, text: line }));
}

// The newest published thumbnail at the foot of a step card. It is its own
// link to the visit that made it, separate from selecting the step.
function nodeThumb(n, v, run, wf) {
  const target = v.thumbnail.from && typeof v.thumbnail.from.run === "string" ? v.thumbnail.from : { run: run.id, n: v.n };
  const t = visitView.thumb(v.thumbnail.url);
  const y0 = n.h - 12 - THUMB.h;
  const x0 = 12;
  const attempt = visitView.attemptNumber(run, v);
  const label = v.thumbnail.label || "Attachment";
  const where = target.run === run.id ? "Attempt " + attempt : "From " + (calledRunTitle(target.run) ?? "a called run");
  const open = (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    location.hash = visitHref(target.run, target.n);
  };
  const g = s("g", {
    class: "thumb",
    role: "link",
    tabindex: "0",
    "aria-label": "Open " + label + ", " + where.toLowerCase(),
    onclick: open,
    onkeydown: (ev) => (ev.key === "Enter" || ev.key === " ") && open(ev),
  });
  g.append(s("rect", { class: "thumb-row", x: x0 - 4, y: y0 - 4, width: n.w - 2 * x0 + 8, height: THUMB.h + 8, rx: 9 }));
  g.append(s("rect", { class: "thumb-bg" + (t.status === "loading" ? " loading" : ""), x: x0, y: y0, width: THUMB.w, height: THUMB.h, rx: 6 }));
  if (t.status === "ok") g.append(s("image", { href: t.data, x: x0 + 1, y: y0 + 1, width: THUMB.w - 2, height: THUMB.h - 2, preserveAspectRatio: "xMidYMid meet", class: "thumb-img" }));
  else if (t.status === "error") g.append(s("text", { class: "thumb-missing", x: x0 + THUMB.w / 2, y: y0 + THUMB.h / 2 + 4, "text-anchor": "middle", text: "Unavailable" }));
  g.append(s("rect", { class: "thumb-frame", x: x0, y: y0, width: THUMB.w, height: THUMB.h, rx: 6 }));
  const tx = x0 + THUMB.w + 10;
  const chars = Math.max(8, Math.floor((n.w - tx - 12) / 7));
  const lines = wrapText(label, chars, 2);
  lines.forEach((line, i) => g.append(s("text", { class: "thumb-label", x: tx, y: y0 + 17 + i * 16, text: line })));
  g.append(s("text", { class: "thumb-open", x: tx, y: y0 + 17 + lines.length * 16 + 4, text: where + " · Open ›" }));
  return g;
}

function calledRunTitle(id) {
  const r = runById(id);
  return r ? state.session.workflows[r.workflow]?.title ?? null : null;
}

function wrapText(text, chars, max) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const w of words) {
    if (line && (line + " " + w).length > chars) {
      lines.push(line);
      line = w;
    } else line = line ? line + " " + w : w;
  }
  if (line) lines.push(line);
  if (lines.length > max) {
    lines.length = max;
    lines[max - 1] = lines[max - 1].slice(0, chars - 1) + "…";
  }
  return lines.map((l) => (l.length > chars ? l.slice(0, chars - 1) + "…" : l));
}

function drawDiagram() {
  const subj = subject();
  if (!subj) return;
  const { run, wf } = subj;
  const canvas = mounted.canvas;
  if (!wf) {
    canvas.replaceChildren(h("p", { class: "notice", text: "This run's workflow definition is unavailable." }));
    return;
  }
  const width = canvas.clientWidth || window.innerWidth;
  const compact = width < 560;
  const facts = run ? runFacts(run, wf) : NO_FACTS;
  // Per step: the latest attempt's attachment count, and the newest
  // published thumbnail with the visit it opens.
  const latestOf = new Map();
  const thumbOf = new Map();
  for (const v of facts.visits) {
    latestOf.set(v.step, v);
    if (v.thumbnail?.url) thumbOf.set(v.step, v);
  }
  const L = layoutWorkflow(wf, { width: Math.max(300, width - 8), compact, called: calledTitle, media: new Set(thumbOf.keys()) });
  const status = run ? statusOf(run) : null;
  const previous = (run && state.counts.get(run.id)) ?? new Map();
  if (run) state.counts.set(run.id, facts.perStep);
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
    class: "graph" + (sel ? " has-selection" : ""),
  });
  svg.append(
    s(
      "defs",
      {},
      ["base", "hot", "taken", "latest"].map((k) =>
        s(
          "marker",
          { id: "arrow-" + k, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 6.5, markerHeight: 6.5, orient: "auto-start-reverse", markerUnits: "userSpaceOnUse" },
          s("path", { d: "M0,1 L10,5 L0,9 z", class: "arrowhead " + k }),
        ),
      ),
    ),
  );

  const routeLayer = s("g", { class: "routes" });
  const labelLayer = s("g", { class: "labels" });
  for (const e of L.edges) {
    const count = facts.edgeCounts.get(e.id) ?? 0;
    const latest = facts.latest === e.id;
    const hot = sel && (e.from === sel || e.to === sel);
    const cls = ["route", "r-" + e.cls, e.loop ? "loop" : "", count ? "taken" : "", latest ? "latest" : "", hot ? "hot" : ""].join(" ");
    const marker = latest ? "latest" : hot ? "hot" : count ? "taken" : "base";
    const g = s("g", { class: cls, "data-from": e.from, "data-to": e.to });
    g.append(s("path", { d: pathOf(e.points), "marker-end": "url(#arrow-" + marker + ")" }));
    if (e.dot) g.append(s("circle", { class: "joint", cx: e.dot.x, cy: e.dot.y, r: 2.2 }));
    const fromTitle = isStart(e.from) ? "Start" : stepTitle(wf, e.from);
    g.append(s("title", { text: fromTitle + " → " + stepTitle(wf, e.to) + (e.outcomes.length ? " when " + e.outcomes.join(" or ") : "") + (count ? " · taken " + plural(count, "time") : "") }));
    routeLayer.append(g);
    if (e.label) {
      const text = e.label.text + (count > 1 ? " ×" + count : "");
      labelLayer.append(s("text", { class: "route-label " + cls, x: e.label.x, y: e.label.y, "text-anchor": e.label.anchor, text }));
    }
  }

  const nodeLayer = s("g", { class: "nodes" });
  for (const n of L.nodes) {
    const dim = sel && !related.has(n.id);
    if (n.role === "start") {
      const reached = run && facts.startNode === n.id;
      const notTaken = run && !reached;
      const g = s("g", {
        class: "start" + (n.name === null ? " implicit" : "") + (reached ? " reached" : "") + (notTaken ? " not-taken" : "") + (sel === n.id ? " selected" : "") + (dim ? " dim" : ""),
        transform: "translate(" + n.x + "," + n.y + ")",
        tabindex: n.name === null ? undefined : "0",
        role: n.name === null ? undefined : "button",
        "aria-label": n.name === null ? undefined : "Start " + n.name,
        onclick: n.name === null ? undefined : () => select(n.id),
        onkeydown: n.name === null ? undefined : (ev) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), select(n.id)),
      });
      if (n.name === null) {
        g.append(s("circle", { cx: n.w / 2, cy: n.h / 2, r: 6 }), s("text", { class: "start-text", x: n.w + 6, y: n.h / 2 + 4, text: "Start" + (n.inputs.length ? " · needs " + n.inputs.map((i) => i.name).join(", ") : "") }));
      } else {
        g.append(
          s("rect", { class: "box", width: n.w, height: n.h, rx: 10 }),
          s("svg", { x: 10, y: 9, width: 13, height: 13, viewBox: "0 0 24 24", class: "kind-icon k-start" }, s("path", { d: ICONS.start })),
          s("text", { class: "eyebrow", x: 28, y: 20, text: "START · " + n.name.toUpperCase() }),
          ...textLines(n.title, 12, 40, 17, "start-title"),
          s("text", { class: "needs", x: 12, y: 40 + n.title.length * 17 + 2, text: n.needs[0] }),
        );
        if (reached) g.append(s("text", { class: "taken-tag", x: n.w - 10, y: 20, "text-anchor": "end", text: "this run" }));
      }
      nodeLayer.append(g);
      continue;
    }
    if (n.role === "end") {
      const reached = run && run.status === "finished";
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
    const nodeStatus = isCurrent ? (facts.open.waiting ? "waiting" : status === "blocked" ? "blocked" : "active") : "";
    const flash = previous.size > 0 && count > (previous.get(step.id) ?? 0);
    const cls = [
      "node",
      "k-" + step.kind,
      n.role,
      run ? (count ? "visited" : "unvisited") : "",
      isCurrent ? "current " + nodeStatus : "",
      sel === step.id ? "selected" : "",
      dim ? "dim" : "",
      flash ? "flash" : "",
    ].join(" ");
    const g = s("g", {
      class: cls,
      transform: "translate(" + n.x + "," + n.y + ")",
      tabindex: "0",
      role: "button",
      "aria-label": step.title + ", " + kindLabel(step) + (run ? (isCurrent ? ", current step" : "") + ", " + plural(count, "visit") : ""),
      onclick: () => select(step.id),
      onkeydown: (ev) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), select(step.id)),
    });
    g.append(
      s("rect", { class: "halo", x: -4, y: -4, width: n.w + 8, height: n.h + 8, rx: 14 }),
      s("rect", { class: "box", width: n.w, height: n.h, rx: 10 }),
      s("svg", { x: 12, y: 11, width: 13, height: 13, viewBox: "0 0 24 24", class: "kind-icon" }, s("path", { d: ICONS[step.kind] })),
      s("text", { class: "kind", x: 30, y: 22, text: kindLabel(step).toUpperCase() + (n.role === "side" && n.triggers.length ? "  ·  WHEN " + n.triggers.join(", ").toUpperCase() : "") }),
    );
    let y = 12 + 14 + 5 + 14;
    g.append(...textLines(n.title, 12, y, 19, "title"));
    y += n.title.length * 19 - 19;
    if (n.summary.length) {
      y += 3 + 17;
      g.append(...textLines(n.summary, 12, y, 17, "summary"));
      y += (n.summary.length - 1) * 17;
    }
    if (n.call) {
      y += 6 + 17;
      g.append(s("text", { class: "call", x: 12, y, text: n.call }));
    }
    let badge = count ? "×" + count : "";
    if (step.kind === "call" || step.kind === "fork") {
      const latestVisit = [...facts.visits].reverse().find((v) => v.step === step.id);
      const kids = (latestVisit?.children ?? []).map(runById).filter(Boolean);
      if (kids.length) badge = (count > 1 ? "×" + count + " · " : "") + kids.filter((k) => k.status === "finished").length + "/" + kids.length + " done";
    }
    if (isCurrent) badge = (facts.open.waiting ? "waiting" : status === "blocked" ? "blocked" : "now") + (count > 1 ? " · ×" + count : "");
    let right = n.w - 8;
    if (badge) {
      const w = badge.length * 6.4 + 14;
      g.append(s("rect", { class: "badge", x: n.w - w - 8, y: 9, width: w, height: 18, rx: 9 }), s("text", { class: "badge-text", x: n.w - 8 - w / 2, y: 22, "text-anchor": "middle", text: badge }));
      right -= w + 6;
    }
    const attached = latestOf.get(step.id)?.attachmentCount ?? 0;
    if (attached) {
      const label = String(attached);
      const w = 16 + label.length * 6.6;
      g.append(
        s(
          "g",
          { class: "clip-count", transform: "translate(" + (right - w) + ",10)" },
          s("title", { text: plural(attached, "attachment") + " on the latest attempt" }),
          s("svg", { x: 0, y: 1, width: 13, height: 13, viewBox: "0 0 24 24" }, s("path", { d: ICONS.clip })),
          s("text", { x: 15, y: 12, text: label }),
        ),
      );
    }
    if (n.thumb) g.append(nodeThumb(n, thumbOf.get(step.id), run, wf));
    nodeLayer.append(g);
  }
  svg.append(routeLayer, nodeLayer, labelLayer);
  const top = canvas.scrollTop;
  canvas.replaceChildren(svg);
  canvas.scrollTop = top;
  if (run && state.fitted !== subj.key && facts.open) {
    state.fitted = subj.key;
    const n = L.nodes.find((x) => x.id === facts.open.step);
    if (n) requestAnimationFrame(() => canvas.scrollTo({ top: Math.max(0, n.y - canvas.clientHeight / 3) }));
  }
}

// ---------- shell ----------

function render() {
  app.dataset.view = parseRoute().kind;
  renderList();
  renderDetail();
}

function navigate() {
  const r = parseRoute();
  const key = routeKey(r);
  if (key !== state.focus) {
    const sameTree = isRunRoute(r) && state.session?.runs.some((x) => x.id === r.id);
    if (mounted) mounted.overview = false;
    const back = state.returnTo && r.kind === "run" && state.returnTo.run === r.id ? state.returnTo : null;
    state.returnTo = null;
    state.focus = key;
    state.selected = back?.step ?? null;
    state.focusVisit = back?.n ?? null;
    state.fitted = back ? (state.fitted ?? null) : null;
    closeSheet();
    if (r.kind !== "visit") visitView.leave();
    if (!sameTree) {
      visitView.forget();
      state.session = null;
      state.sessionError = null;
      state.tab = "diagram";
    } else state.session.focus = r.id;
    if (r.kind !== "workflow" || state.definition?.file !== r.file) {
      state.definition = null;
      state.definitionError = null;
    }
  }
  render();
  if (state.selected && narrow() && mounted?.kind === "run") openSheet();
  refresh();
}

/** Leave a visit page for its run, with the step selected and the row focused. */
function backToRun(runId, step, n) {
  state.returnTo = { run: runId, step, n };
  location.hash = "#/run/" + runId;
}

$("#back").addEventListener("click", () => {
  const r = parseRoute();
  if (r.kind === "visit") {
    const v = runById(r.id)?.visits.find((x) => x.n === r.n);
    return backToRun(r.id, v?.step ?? null, r.n);
  }
  const run = r.kind === "run" && state.session && runById(state.session.focus);
  location.hash = run?.parent ? "#/run/" + run.parent : "#/";
});
for (const b of $("#filters").querySelectorAll("button")) b.addEventListener("click", () => setList(b.dataset.filter));
window.addEventListener("hashchange", navigate);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const r = parseRoute();
  if (r.kind === "visit") {
    const v = runById(r.id)?.visits.find((x) => x.n === r.n);
    return backToRun(r.id, v?.step ?? null, r.n);
  }
  if (state.selected || mounted?.overview) clearSelection();
});
let resizeTimer = 0;
let wasNarrow = narrow();
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (narrow() !== wasNarrow) {
      wasNarrow = narrow();
      closeSheet();
      renderDetail();
      if (wasNarrow && mounted?.kind !== "visit" && (state.selected || mounted?.overview)) openSheet();
    } else if (mounted?.kind === "visit") renderDetail();
    else drawDiagram();
  }, 120);
});
setInterval(() => {
  for (const t of document.querySelectorAll("time[datetime]")) t.textContent = (t.dataset.ago ?? "") + ago(t.getAttribute("datetime"));
}, 10000);

getJSON("/api/project")
  .then((r) => {
    if (r.value?.name) $("#project").textContent = r.value.name;
  })
  .catch(() => {});
navigate();
connect();
