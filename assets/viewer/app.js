// overmAInd viewer. Read-only: it fetches the local server's DTOs for the
// project's workflow definitions and runs, and listens for change events.
// All text is inserted with textContent.

const SVG = "http://www.w3.org/2000/svg";
const $ = (sel, root = document) => root.querySelector(sel);

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) if (c) el.append(c);
  return el;
}

const icon = (d) =>
  s("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, s("path", { d }));

// ---------- formatting ----------

const STATUS_LABEL = {
  active: "Active",
  waiting: "Waiting",
  blocked: "Blocked",
  finished: "Finished",
  cancelled: "Cancelled",
  superseded: "Superseded",
};

const chip = (status, label) =>
  h("span", { class: "chip " + status, text: label ?? STATUS_LABEL[status] ?? status });

function ago(iso) {
  if (!iso) return "";
  const sec = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (sec < 5) return "just now";
  if (sec < 60) return sec + "s ago";
  const min = Math.round(sec / 60);
  if (min < 60) return min + "m ago";
  const hr = Math.round(min / 60);
  if (hr < 48) return hr + "h ago";
  return new Date(iso).toLocaleDateString();
}

function span(fromIso, toIso) {
  const ms = Date.parse(toIso ?? new Date().toISOString()) - Date.parse(fromIso);
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return sec + "s";
  const min = Math.floor(sec / 60);
  if (min < 60) return min + "m " + (sec % 60) + "s";
  const hr = Math.floor(min / 60);
  if (hr < 48) return hr + "h " + (min % 60) + "m";
  return Math.floor(hr / 24) + "d " + (hr % 24) + "h";
}

const time = (iso, prefix = "") =>
  h("time", {
    datetime: iso,
    title: new Date(iso).toLocaleString(),
    "data-ago": prefix,
    text: prefix + ago(iso),
  });

const shortId = (id) => id.slice(0, 8);
const plural = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);

// ---------- state ----------

const FILTERS = ["workflows", "live", "all"];
const stored = localStorage.getItem("overmaind.filter");

const state = {
  filter: FILTERS.includes(stored) ? stored : "live",
  // Until the first load, a project without runs opens on its workflows.
  landing: true,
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
  dir: null,
  zoom: null,
  fitted: null,
  selected: null,
  showSuperseded: false,
  counts: new Map(),
};

const app = $("#app");

function parseRoute() {
  const run = /^#\/run\/([0-9a-fA-F-]{36})$/.exec(location.hash);
  if (run) return { kind: "run", id: run[1].toLowerCase() };
  const wf = /^#\/workflow\/(.+)$/.exec(location.hash);
  if (wf)
    try {
      return { kind: "workflow", file: decodeURIComponent(wf[1]) };
    } catch {}
  return { kind: "list" };
}

const routeKey = (r = parseRoute()) => (r.kind === "run" ? r.id : r.kind === "workflow" ? "wf:" + r.file : null);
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
      // Definitions and runs load independently: either can be shown while
      // the other is unavailable.
      const [runs, workflows, session, definition] = await Promise.all([
        settle(getJSON("/api/runs")),
        settle(getJSON("/api/workflows")),
        r.kind === "run" ? settle(getJSON("/api/runs/" + r.id)) : null,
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
      if (state.landing && state.runs !== null) {
        state.landing = false;
        if (!state.runs.length && !state.runsError) state.filter = "workflows";
      }
      if (failures.length === 4 - [session, definition].filter((x) => x === null).length)
        setLive("offline", "Offline");
      else if (failures.some((m) => STORAGE_ERRORS.includes(m)))
        setLive("offline", failures.find((m) => STORAGE_ERRORS.includes(m)));
      else if (!failures.length && streamOpen) setLive("live", "Live");
      if (key !== routeKey()) return;
      if (r.kind === "run" && !session.error) {
        state.session = session.value ?? null;
        state.sessionError = session.missing ? "missing" : null;
      } else if (r.kind !== "run") state.session = null;
      if (r.kind === "workflow" && !definition.error) {
        state.definition = definition.value ?? null;
        state.definitionError = definition.missing ? "missing" : null;
      } else if (r.kind === "workflow") {
        if (state.definition?.file !== r.file) state.definitionError = "unavailable";
      } else state.definition = null;
      render();
    } catch {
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
  });
  es.addEventListener("change", scheduleRefresh);
  es.addEventListener("error", () => {
    streamOpen = false;
    setLive("offline", "Reconnecting");
  });
}

// ---------- list ----------

const isLive = (r) => r.status !== "finished" && r.status !== "cancelled";

function renderList() {
  const list = $("#runs");
  const filter = state.filter;
  for (const b of $("#filters").querySelectorAll("button")) {
    b.setAttribute("aria-pressed", String(b.dataset.filter === filter));
    const n =
      b.dataset.filter === "workflows"
        ? state.workflows?.length
        : b.dataset.filter === "live"
          ? state.runs?.filter(isLive).length
          : state.runs?.length;
    b.querySelector(".count").textContent = n === undefined ? "" : String(n);
  }
  $("#list-title").textContent = filter === "workflows" ? "Workflows" : "Runs";
  list.setAttribute("aria-label", filter === "workflows" ? "Workflows" : filter === "live" ? "Live runs" : "All runs");
  if (filter === "workflows") return renderWorkflowList(list);
  if (state.runs === null) {
    list.replaceChildren(
      ...(state.runsError
        ? [h("li", { class: "empty" }, h("h2", { text: "Run history unavailable" }), h("p", { text: storageHint(state.runsError) }))]
        : [h("li", { class: "skeleton" }), h("li", { class: "skeleton" })]),
    );
    return;
  }
  const shown = filter === "live" ? state.runs.filter(isLive) : state.runs;
  const browse = state.workflows?.length
    ? h("button", {
        type: "button",
        class: "toggle",
        text: "Browse " + plural(state.workflows.length, "workflow"),
        onclick: () => setFilter("workflows"),
      })
    : null;
  if (!shown.length) {
    list.replaceChildren(
      h(
        "li",
        { class: "empty" },
        state.runs.length
          ? [
              h("h2", { text: "No live runs" }),
              h("p", { text: "Every run in this project has finished or been cancelled." }),
              h("button", {
                type: "button",
                class: "toggle",
                text: "Show all " + plural(state.runs.length, "run"),
                onclick: () => setFilter("all"),
              }),
            ]
          : [
              h("h2", { text: "No runs yet" }),
              h("p", {}, "Start one with ", h("code", { text: "overmaind start WORKFLOW" }), "."),
              browse,
            ],
      ),
    );
    return;
  }
  const focusRoot = state.session?.root;
  list.replaceChildren(
    ...(state.runsError ? [h("li", { class: "list-note", text: "Showing the last readable runs. " + storageHint(state.runsError) })] : []),
    ...shown.map((r) => {
      const now = r.current[0];
      return h(
        "li",
        {},
        h(
          "a",
          {
            class: "run-card",
            href: "#/run/" + r.id,
            "aria-current": String(r.id === focusRoot),
          },
          h("div", { class: "row" }, h("span", { class: "title", text: r.title }), chip(r.status)),
          now
            ? h(
                "div",
                { class: "now" },
                h("span", { text: now.run === r.id ? "At " : "In child · " }),
                now.title,
                r.current.length > 1 ? h("span", { text: "  +" + (r.current.length - 1) + " more" }) : null,
              )
            : null,
          h(
            "div",
            { class: "meta" },
            h("span", { class: "mono", text: r.workflow }),
            h("span", { class: "mono", title: r.id, text: shortId(r.id) }),
            r.runs > 1 ? h("span", { text: plural(r.runs - 1, "child run") }) : null,
            time(r.updated, "updated "),
          ),
        ),
      );
    }),
  );
}

function storageHint(message) {
  if (message === "Run overmaind migrate") return "This project's run storage needs an upgrade. Run overmaind migrate in the project.";
  if (message === "Update viewer") return "The run storage is newer than this viewer. Update overmaind and restart the viewer.";
  return "The run database could not be read.";
}

function runsOf(file) {
  return (state.runs ?? []).filter((r) => r.workflow === file);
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
        state.runs?.length
          ? h("button", { type: "button", class: "toggle", text: "Show " + plural(state.runs.length, "run"), onclick: () => setFilter("all") })
          : null,
      ),
    );
    return;
  }
  const r = parseRoute();
  const focus = r.kind === "workflow" ? r.file : null;
  list.replaceChildren(
    ...state.workflows.map((w) => {
      const runs = runsOf(w.file);
      const live = runs.filter(isLive).length;
      return h(
        "li",
        {},
        h(
          "a",
          { class: "run-card workflow-card" + (w.problem ? " invalid" : ""), href: workflowHref(w.file), "aria-current": String(w.file === focus) },
          h(
            "div",
            { class: "row" },
            h("span", { class: "title", text: w.title ?? w.name ?? w.file }),
            w.problem ? chip("blocked", "Invalid") : live ? chip("active", live + " live") : null,
          ),
          w.summary ? h("p", { class: "summary", text: w.summary }) : null,
          w.problem ? h("p", { class: "problem", text: w.problem }) : null,
          h(
            "div",
            { class: "meta" },
            h("span", { class: "mono", text: w.name ?? w.file }),
            w.title ? h("span", { text: plural(w.steps, "step") }) : null,
            w.inputs.length ? h("span", { text: "inputs: " + w.inputs.join(", ") }) : null,
            w.calls.length ? h("span", { text: "calls " + plural(w.calls.length, "workflow") }) : null,
            runs.length ? h("span", { text: plural(runs.length, "run") }) : null,
          ),
        ),
      );
    }),
  );
}

function setFilter(f) {
  state.filter = f;
  state.landing = false;
  localStorage.setItem("overmaind.filter", f);
  renderList();
}

// ---------- detail ----------

function runById(id) {
  return state.session?.runs.find((r) => r.id === id);
}

function chain(run) {
  const out = [];
  for (let r = run; r; r = r.parent ? runById(r.parent) : null) out.unshift(r);
  return out;
}

function liveVisits(run) {
  return run.visits.filter((v) => !v.superseded);
}

function openVisit(run) {
  const v = liveVisits(run).at(-1);
  return v && !v.ended ? v : null;
}

function statusOf(run) {
  if (run.id === state.session.root) return state.session.status;
  return run.status;
}

let mounted = null;

const TABS = {
  run: [
    ["diagram", "Diagram"],
    ["visits", "Visits"],
    ["runs", "Runs"],
  ],
  workflow: [
    ["diagram", "Diagram"],
    ["steps", "Steps"],
  ],
};

function mountDetail(kind) {
  const detail = $("#detail");
  if (!TABS[kind].some(([id]) => id === state.tab)) state.tab = "diagram";
  const tabs = h("div", { class: "tabs", role: "tablist", "aria-label": kind === "run" ? "Run views" : "Workflow views" });
  for (const [id, label] of TABS[kind])
    tabs.append(
      h(
        "button",
        {
          type: "button",
          role: "tab",
          "data-tab": id,
          "aria-selected": String(state.tab === id),
          onclick: () => {
            state.tab = id;
            syncTabs();
            if (id === "diagram") requestAnimationFrame(() => drawDiagram(false));
          },
        },
        label,
        h("span", { class: "count" }),
      ),
    );
  const canvas = h("div", { class: "canvas", tabindex: "0", "aria-label": "Workflow diagram" });
  const toolbar = h(
    "div",
    { class: "toolbar" },
    h("button", { type: "button", class: "icon-button", "aria-label": "Zoom out", onclick: () => zoomBy(1 / 1.25) }, icon("M5 12h14")),
    h("button", { type: "button", class: "icon-button", "aria-label": "Fit diagram", onclick: () => fit(true) }, icon("M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5")),
    h("button", { type: "button", class: "icon-button", "aria-label": "Zoom in", onclick: () => zoomBy(1.25) }, icon("M5 12h14M12 5v14")),
    h(
      "button",
      { type: "button", class: "icon-button", "aria-label": "Rotate layout", id: "rotate", onclick: rotate },
      icon("M4 12a8 8 0 0 1 14-5.3M20 4v5h-5M20 12a8 8 0 0 1-14 5.3M4 20v-5h5"),
    ),
  );
  const legend = h("div", { class: "legend", "aria-hidden": "true" });
  const panel = (id, label) => h("section", { class: "panel " + id + "-panel", role: "tabpanel", "aria-label": label });
  mounted = {
    kind,
    head: h("div", { class: "run-head" }),
    tabs,
    canvas,
    legend,
    diagram: h("section", { class: "diagram", role: "tabpanel", "aria-label": "Diagram" }, canvas, legend, toolbar),
    panels: {},
  };
  for (const [id, label] of TABS[kind].slice(1)) mounted.panels[id] = mounted[id] = panel(id, label);
  detail.replaceChildren(
    mounted.head,
    tabs,
    h("div", { class: "workspace" + (kind === "workflow" ? " single" : "") }, mounted.diagram, ...Object.values(mounted.panels)),
  );
  installGestures(canvas);
  syncTabs();
}

function syncTabs() {
  if (!mounted) return;
  for (const b of mounted.tabs.querySelectorAll("button"))
    b.setAttribute("aria-selected", String(b.dataset.tab === state.tab));
  mounted.diagram.classList.toggle("shown", state.tab === "diagram");
  for (const [id, el] of Object.entries(mounted.panels)) el.classList.toggle("shown", state.tab === id);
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
        h("h2", { text: any ? "Select a workflow or run" : "Select a workflow" }),
        h("p", {
          text: any
            ? "Read a workflow's steps, instructions and routes, or follow a run's visits and child runs live."
            : "Read a workflow's steps, instructions and routes before starting a run. Runs appear here as soon as one starts.",
        }),
      ),
    );
    return;
  }
  if (state.sessionError === "missing") {
    mounted = null;
    detail.replaceChildren(
      h(
        "div",
        { class: "notice" },
        h("h2", { text: "Run not found" }),
        h("p", { text: "This project has no run with that ID. It may have been pruned." }),
        h("a", { href: "#/", text: "Workflows and runs" }),
      ),
    );
    return;
  }
  if (!state.session) {
    mounted = null;
    detail.replaceChildren(h("div", { class: "skeleton" }));
    return;
  }
  if (!mounted || mounted.kind !== "run" || !detail.contains(mounted.head)) mountDetail("run");
  const run = runById(state.session.focus);
  const wf = state.session.workflows[run.workflow];
  renderHead(run, wf);
  renderVisits(run, wf);
  renderRuns(run);
  drawDiagram(false);
  if (state.selected) openSheet(state.selected, false);
}

function renderHead(run, wf) {
  const sess = state.session;
  const path = chain(run);
  const status = statusOf(run);
  const crumbs = h("nav", { class: "crumbs", "aria-label": "Run path" });
  path.forEach((r, i) => {
    if (i) crumbs.append(h("span", { class: "sep", text: "›" }));
    const label = sess.workflows[r.workflow]?.title ?? r.workflow;
    crumbs.append(
      r.id === run.id
        ? h("span", { "aria-current": "page", text: label })
        : h("a", { href: "#/run/" + r.id, text: label }),
    );
  });
  const children = sess.runs.filter((r) => r.parent === run.id && r.status !== "superseded");
  const activeKids = children.filter((r) => ["active", "waiting", "blocked"].includes(r.status)).length;
  const first = run.visits[0];
  const last = liveVisits(run).at(-1);
  const meta = h(
    "div",
    { class: "run-meta" },
    h("span", { class: "mono", title: run.id, text: "run " + shortId(run.id) }),
    h("a", { class: "mono", href: workflowHref(run.workflow), title: "Read this workflow's current definition", text: run.workflow }),
    first ? time(first.started, "started ") : null,
    run.id === sess.root ? time(sess.updated, "updated ") : last ? time(last.ended ?? last.started, "last change ") : null,
    children.length ? h("span", { text: plural(children.length, "child run") + (activeKids ? " · " + activeKids + " open" : "") }) : null,
  );
  const items = [
    path.length > 1 ? crumbs : null,
    h("div", { class: "run-title" }, h("h2", { text: wf?.title ?? run.workflow }), chip(status)),
    meta,
  ];
  const open = openVisit(run);
  if (open?.waiting)
    items.push(
      h("p", { class: "banner waiting" }, h("b", { text: "Waiting · " }), open.waiting.reason, " ", time(open.waiting.since, "since ")),
    );
  if (sess.blocked && ["active", "blocked"].includes(status) && run.status !== "finished")
    items.push(
      h(
        "p",
        { class: "banner blocked" },
        h("b", { text: "Blocked · " }),
        sess.blocked === "check"
          ? "A mechanical check could not report an outcome. The next advance retries it."
          : sess.blocked === "limit"
            ? "Automatic advance paused at its work limit. The next advance continues."
            : sess.blocked === "handoff"
              ? "A workflow edit replaced assigned work. The previous worker must check in or hand it off."
              : "The run could not advance automatically.",
      ),
    );
  mounted.head.replaceChildren(...items.filter(Boolean));
  const counts = mounted.tabs.querySelectorAll(".count");
  counts[1].textContent = String(liveVisits(run).length);
  counts[2].textContent = String(sess.runs.filter((r) => r.status !== "superseded").length);
  document.title = (wf?.title ?? "Run") + " · " + STATUS_LABEL[status] + " · overmAInd";
}

function stepTitle(wf, id) {
  if (id === null || id === undefined) return "End";
  return wf?.steps.find((x) => x.id === id)?.title ?? id;
}

function kidLinks(ids) {
  return ids.map((id, i) => {
    const kid = runById(id);
    if (!kid) return null;
    return h(
      "a",
      { class: "kid-link", href: "#/run/" + id, onclick: (e) => e.stopPropagation() },
      chip(kid.status, ""),
      (state.session.workflows[kid.workflow]?.title ?? kid.workflow) + (ids.length > 1 ? " #" + (i + 1) : ""),
    );
  });
}

function renderVisits(run, wf) {
  const visits = [...run.visits].reverse().filter((v) => state.showSuperseded || !v.superseded);
  const hidden = run.visits.filter((v) => v.superseded).length;
  const open = openVisit(run);
  const items = visits.map((v) => {
    const current = v === open;
    const cls = ["visit", current ? "current" : "", current && v.waiting ? "waiting" : "", v.superseded ? "superseded" : "", state.selected === v.step ? "highlight" : ""].join(" ");
    return h(
      "li",
      {
        class: cls,
        tabindex: "0",
        onclick: () => openSheet(v.step, true),
        onkeydown: (e) => e.key === "Enter" && openSheet(v.step, true),
      },
      h("span", { class: "n", text: "#" + v.n }),
      h(
        "div",
        { class: "what" },
        h("span", { text: v.title }),
        current ? chip(v.waiting ? "waiting" : run.status === "blocked" ? "blocked" : "active", v.waiting ? "Waiting" : "Now") : null,
        v.superseded ? chip("superseded", "Replaced") : null,
      ),
      v.ended
        ? h(
            "div",
            { class: "route" },
            v.outcome ? h("span", { class: "chip plain", text: v.outcome }) : null,
            h("span", { text: "→" }),
            h("b", { text: stepTitle(wf, v.next) }),
          )
        : h("div", { class: "route", text: v.children.length ? "Following child runs" : current ? "In progress" : "Open" }),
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
      v.waiting ? h("div", { class: "reason", text: v.waiting.reason }) : null,
      v.children.length ? h("div", { class: "kids" }, kidLinks(v.children)) : null,
    );
  });
  mounted.visits.replaceChildren(
    ...[
    h(
      "h3",
      {},
      "Visits ",
      h("span", { class: "hint", text: "· newest first" }),
    ),
    items.length ? h("ol", { class: "visits" }, items) : h("p", { class: "empty", text: "No visits yet." }),
    hidden
      ? h("button", {
          type: "button",
          class: "toggle",
          text: state.showSuperseded ? "Hide replaced visits" : "Show " + plural(hidden, "replaced visit"),
          onclick: () => {
            state.showSuperseded = !state.showSuperseded;
            render();
          },
        })
      : null,
    ].filter(Boolean),
  );
}

function renderRuns(focus) {
  const sess = state.session;
  const byParent = new Map();
  for (const r of sess.runs) {
    if (!r.parent) continue;
    if (!byParent.has(r.parent)) byParent.set(r.parent, []);
    byParent.get(r.parent).push(r);
  }
  let hiddenCount = 0;
  const item = (run, index, total, branch) => {
    const wf = sess.workflows[run.workflow];
    const open = openVisit(run);
    const status = statusOf(run);
    const li = h(
      "li",
      { class: "tree-item" },
      h(
        "a",
        { href: "#/run/" + run.id, "aria-current": String(run.id === focus.id) },
        h(
          "div",
          { class: "row" },
          h("span", { class: "name", text: (branch ? branch + " · " : "") + (wf?.title ?? run.workflow) + (!branch && total > 1 ? " · " + (index + 1) + "/" + total : "") }),
          chip(status),
        ),
        h(
          "div",
          { class: "sub" },
          open ? h("span", { text: "At " + open.title }) : null,
          run.waitReason ? h("span", { text: "“" + run.waitReason + "”" }) : null,
          h("span", { class: "mono", text: shortId(run.id) }),
        ),
      ),
    );
    const kids = (byParent.get(run.id) ?? []).filter((k) => {
      if (k.status === "superseded" && !state.showSuperseded) {
        hiddenCount++;
        return false;
      }
      return true;
    });
    if (kids.length) {
      // Group children by the visit that started them so each/parallel
      // batches read as one fan-out.
      const groups = new Map();
      for (const k of kids) {
        const key = k.parentVisit ?? 0;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(k);
      }
      const ul = h("ul");
      for (const [n, members] of groups) {
        const visit = run.visits[n - 1];
        const step = wf?.steps.find((x) => x.id === visit?.step);
        const running = members.filter((m) => ["active", "waiting", "blocked"].includes(m.status)).length;
        const done = members.filter((m) => m.status === "finished").length;
        ul.append(
          h(
            "li",
            { class: "group-label" },
            h("span", { text: (step?.title ?? "Call") + (visit ? " · visit #" + n : "") }),
            step?.parallel ? h("span", { class: "chip plain active", text: "parallel ≤" + step.parallel }) : null,
            members.length > 1 ? h("span", { text: done + "/" + members.length + " done" + (running ? " · " + running + " running" : "") }) : null,
          ),
        );
        const branches = step?.forks.map((f) => f.name).sort() ?? [];
        members.forEach((m, i) => {
          const at = visit ? visit.children.indexOf(m.id) : i;
          ul.append(item(m, at >= 0 ? at : i, members.length, branches[at]));
        });
      }
      li.append(ul);
    }
    return li;
  };
  const rootRun = runById(sess.root);
  const tree = h("ul", { class: "tree" }, item(rootRun, 0, 1));
  mounted.runs.replaceChildren(
    ...[
    h("h3", {}, "Run tree ", h("span", { class: "hint", text: "· nested and parallel calls" })),
    tree,
    hiddenCount || state.showSuperseded
      ? h("button", {
          type: "button",
          class: "toggle",
          text: state.showSuperseded ? "Hide replaced runs" : "Show " + plural(hiddenCount, "replaced run"),
          onclick: () => {
            state.showSuperseded = !state.showSuperseded;
            render();
          },
        })
      : null,
    ].filter(Boolean),
  );
}

// ---------- workflow definitions ----------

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

// Leading text of a block list, for one-line previews.
function plainText(blocks) {
  const inline = (list) => list.map((n) => (n.t === "text" || n.t === "code" ? n.v : n.c ? inline(n.c) : " ")).join("");
  const block = (b) =>
    b.t === "p" || b.t === "h"
      ? inline(b.c)
      : b.t === "list"
        ? b.items.map((item) => item.c.map(block).join(" ")).join(" · ")
        : b.t === "quote"
          ? b.c.map(block).join(" ")
          : "";
  return blocks.map(block).join(" ").replace(/\s+/g, " ").trim().slice(0, 300);
}

const KIND_LABEL = { agent: "Agent step", check: "Mechanical check", call: "Calls a workflow", fork: "Fork" };

function workflowLabel(file) {
  const entry = workflowEntry(file);
  return entry?.title ?? entry?.name ?? file;
}

function workflowLink(file, label) {
  return h("a", { class: "kid-link", href: workflowHref(file), onclick: (e) => e.stopPropagation() }, h("span", { class: "chip plain", text: "workflow" }), label ?? workflowLabel(file));
}

function stepCalls(step) {
  if (step.kind === "call" && step.call) return [{ name: null, call: step.call }];
  return step.forks.filter((f) => f.call);
}

function routeItems(wf, stepId) {
  return wf.edges
    .filter((e) => e.from === stepId)
    .map((e) =>
      h(
        "li",
        {},
        e.outcomes.length ? e.outcomes.map((o) => h("span", { class: "chip plain", text: o })) : h("span", { class: "chip plain", text: "done" }),
        h("span", { text: "→" }),
        h("b", { text: e.to === "@end" ? "End" : stepTitle(wf, e.to) }),
        e.loop ? chip("loop", "loop") : null,
      ),
    );
}

function renderWorkflow(file) {
  const detail = $("#detail");
  if (state.definitionError === "missing") {
    mounted = null;
    detail.replaceChildren(
      h(
        "div",
        { class: "notice" },
        h("h2", { text: "Workflow not found" }),
        h("p", {}, "No discoverable workflow in this project has the path ", h("code", { text: file }), ". It may have been renamed or removed."),
        h("a", { href: "#/", text: "Workflows and runs" }),
      ),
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
        : h("div", { class: "skeleton" }),
    );
    return;
  }
  document.title = (def.title ?? file) + " · workflow · overmAInd";
  if (def.error) {
    mounted = null;
    detail.replaceChildren(
      h(
        "div",
        { class: "definition-error" },
        h("div", { class: "run-title" }, h("h2", { text: def.name ?? def.file }), chip("blocked", "Invalid")),
        h("div", { class: "run-meta" }, h("span", { class: "mono", text: def.file })),
        h("p", { class: "banner blocked" }, h("b", { text: "Cannot read this definition · " }), def.error),
        h("p", { class: "hint", text: "Other workflows are unaffected. This page updates when the file is saved." }),
        def.callers.length ? [h("h3", { text: "Called by" }), h("div", { class: "kids" }, def.callers.map((c) => workflowLink(c.file, (c.title ?? c.file) + " · " + c.stepTitle)))] : null,
      ),
    );
    return;
  }
  if (!mounted || mounted.kind !== "workflow" || !detail.contains(mounted.head)) mountDetail("workflow");
  renderWorkflowHead(def);
  renderSteps(def);
  drawDiagram(false);
  if (state.selected) openSheet(state.selected, false);
}

function renderWorkflowHead(def) {
  const runs = runsOf(def.file);
  const live = runs.filter(isLive).length;
  const items = [
    h("div", { class: "run-title" }, h("h2", { text: def.title }), def.problems.length ? chip("blocked", "Invalid") : h("span", { class: "chip plain", text: "Workflow" })),
    h(
      "div",
      { class: "run-meta" },
      h("span", { class: "mono", text: def.name ?? def.file }),
      def.name ? h("span", { class: "mono", text: def.file }) : null,
      h("span", { text: plural(def.steps.length, "step") }),
      def.edges.some((e) => e.loop) ? h("span", { text: "loops" }) : null,
      runs.length ? h("span", { text: plural(runs.length, "run") + (live ? " · " + live + " live" : "") }) : h("span", { text: "no runs yet" }),
    ),
  ];
  for (const problem of def.problems)
    items.push(h("p", { class: "banner blocked" }, h("b", { text: "Validation · " }), problem));
  mounted.head.replaceChildren(...items);
  mounted.tabs.querySelectorAll(".count")[1].textContent = String(def.steps.length);
}

function renderSteps(def) {
  const runs = runsOf(def.file);
  const about = [];
  if (def.description.length) about.push(prose(def.description));
  const facts = h("dl", { class: "facts" });
  const fact = (label, ...value) => facts.append(h("dt", { text: label }), h("dd", {}, ...value));
  if (def.name) {
    const input = def.inputs.length ? " --input '{" + def.inputs.map((i) => '"' + i + '":…').join(",") + "}'" : "";
    fact("Start", h("code", { class: "command", text: "overmaind start " + def.name + input }));
  }
  fact("Inputs", def.inputs.length ? def.inputs.map((i) => h("code", { text: i })) : "none");
  fact("Outputs", def.outputs.length ? def.outputs.map((o) => h("code", { text: o })) : "none");
  if (def.callers.length)
    fact("Called by", h("div", { class: "kids" }, def.callers.map((c) => workflowLink(c.file, (c.title ?? c.file) + " · " + c.stepTitle))));
  if (runs.length)
    fact(
      "Runs",
      h(
        "div",
        { class: "kids" },
        runs.slice(0, 6).map((r) => h("a", { class: "kid-link", href: "#/run/" + r.id }, chip(r.status, ""), shortId(r.id) + " · " + ago(r.updated))),
      ),
    );
  about.push(facts);
  const items = def.steps.map((step, i) => {
    const preview = plainText(step.instructions);
    const calls = stepCalls(step);
    return h(
      "li",
      {
        class: "step-card" + (state.selected === step.id ? " highlight" : ""),
        tabindex: "0",
        onclick: () => openSheet(step.id, true),
        onkeydown: (e) => e.key === "Enter" && openSheet(step.id, true),
      },
      h("span", { class: "n", text: String(i + 1) }),
      h("div", { class: "what" }, h("span", { text: step.title }), h("span", { class: "chip plain kind-" + step.kind, text: step.kind + (step.each ? " · each" : "") })),
      preview ? h("p", { class: "preview", text: preview }) : null,
      step.shared ? h("div", { class: "source" }, "Reusable step ", h("span", { class: "mono", text: step.shared })) : null,
      calls.length ? h("div", { class: "kids" }, calls.map((c) => workflowLink(c.call, (c.name ? c.name + " · " : "") + workflowLabel(c.call)))) : null,
      h("ul", { class: "routes compact" }, routeItems(def, step.id)),
    );
  });
  mounted.steps.replaceChildren(
    h("h3", { text: "About" }),
    ...about,
    h("h3", {}, "Steps ", h("span", { class: "hint", text: "· in document order" })),
    h("ol", { class: "step-list" }, items),
  );
}

function openDefinitionSheet(stepId, user) {
  const wf = state.definition;
  const step = wf?.steps.find((x) => x.id === stepId);
  if (!step) return closeSheet();
  const changed = state.selected !== stepId;
  state.selected = stepId;
  const calls = stepCalls(step);
  const fallback =
    step.kind === "check"
      ? "The CLI runs a project check for this step and routes on its result. Read its command in the Markdown or with overmaind show."
      : step.kind === "call"
        ? "The called workflow runs as a child run. Its outputs become this step's result."
        : step.kind === "fork"
          ? "Each branch runs its workflow as a child run. Their outputs are joined by branch name."
          : "No instructions.";
  sheet.replaceChildren(
    h("div", { class: "grab" }),
    h(
      "header",
      {},
      h("div", { class: "grow" }, h("div", { class: "kind", text: KIND_LABEL[step.kind] + (step.each ? " · each item" : "") }), h("h3", { text: step.title })),
      h("button", { type: "button", class: "icon-button", "aria-label": "Close step details", onclick: closeSheet }, icon("M6 6l12 12M18 6L6 18")),
    ),
    h(
      "dl",
      {},
      h("dt", { text: "Step ID" }),
      h("dd", { class: "mono", text: step.id }),
      step.shared ? [h("dt", { text: "Reusable step" }), h("dd", { class: "mono", text: step.shared })] : null,
      step.kind === "call" && step.call ? [h("dt", { text: "Calls" }), h("dd", {}, workflowLink(step.call))] : null,
      step.forks.length ? [h("dt", { text: "Branches" }), h("dd", { class: "kids" }, calls.map((f) => workflowLink(f.call, f.name + " · " + workflowLabel(f.call))))] : null,
      step.items ? [h("dt", { text: "For each" }), h("dd", { class: "mono", text: step.items })] : null,
      step.parallel ? [h("dt", { text: "Parallel" }), h("dd", { text: "Up to " + plural(step.parallel, "child run") + " at once" })] : null,
      step.select ? [h("dt", { text: "Routes on" }), h("dd", {}, "child output ", h("code", { text: step.select }))] : null,
      step.with.length ? [h("dt", { text: "Inputs" }), h("dd", {}, step.with.map((w) => h("div", { class: "mono", text: w.name + ": " + w.value })))] : null,
      h("dt", { text: "Outcomes" }),
      h("dd", {}, step.outcomes.map((o) => h("span", { class: "chip plain", text: o }))),
    ),
    h("h4", { text: "Instructions" }),
    step.instructions.length ? prose(step.instructions) : h("p", { class: "hint", text: fallback }),
    h("h4", { text: "Routes" }),
    h("ul", { class: "routes" }, routeItems(wf, step.id)),
  );
  sheet.classList.add("open");
  sheet.setAttribute("aria-hidden", "false");
  if (user && changed) {
    drawDiagram(false);
    renderSteps(wf);
  }
}

// ---------- diagram ----------

function runFacts(run, wf) {
  const visits = liveVisits(run);
  const perStep = new Map();
  for (const v of visits) perStep.set(v.step, (perStep.get(v.step) ?? 0) + 1);
  const edgeCounts = new Map();
  const bump = (id) => edgeCounts.set(id, (edgeCounts.get(id) ?? 0) + 1);
  if (visits.length && wf.steps[0]) bump("@start→" + wf.steps[0].id);
  let latest = null;
  for (const v of visits)
    if (v.ended) {
      latest = v.step + "→" + (v.next ?? "@end");
      bump(latest);
    }
  return { perStep, edgeCounts, latest, open: openVisit(run), visits };
}

function chooseDir(wf) {
  if (state.dir) return state.dir;
  const c = mounted.canvas;
  const cw = c.clientWidth || window.innerWidth;
  const ch = c.clientHeight || window.innerHeight;
  const score = (l) => Math.min(cw / l.width, ch / l.height);
  return score(wf.layouts.LR) > score(wf.layouts.TB) * 1.15 ? "LR" : "TB";
}

function fitScale(layout) {
  const c = mounted.canvas;
  const cw = Math.max(120, c.clientWidth - 16);
  const ch = Math.max(120, c.clientHeight - 72);
  return Math.min(cw / layout.width, ch / layout.height, 1.4);
}

function smooth(points) {
  if (!points.length) return "";
  let d = "M" + points[0].x + "," + points[0].y;
  if (points.length === 2) return d + "L" + points[1].x + "," + points[1].y;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const q = points[i + 1];
    const end = i === points.length - 2 ? q : { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    d += "Q" + p.x + "," + p.y + " " + end.x + "," + end.y;
  }
  return d;
}

function marker(id, cls) {
  return s(
    "marker",
    { id, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" },
    s("path", { d: "M0,0 L10,5 L0,10 z", class: "arrow " + cls }),
  );
}

let current = null;

const NO_FACTS = { perStep: new Map(), edgeCounts: new Map(), latest: null, open: null, visits: [] };

// The diagram shows either a run over its workflow or a definition alone.
function subject() {
  if (!mounted) return null;
  if (mounted.kind === "workflow") {
    const wf = state.definition;
    return wf?.layouts ? { key: "wf:" + wf.file, wf, run: null } : null;
  }
  if (!state.session) return null;
  const run = runById(state.session.focus);
  return run ? { key: run.id, wf: state.session.workflows[run.workflow], run } : null;
}

function drawDiagram(forceFit) {
  const subj = subject();
  if (!subj) return;
  const { run, wf } = subj;
  const canvas = mounted.canvas;
  if (!wf) {
    canvas.replaceChildren(h("p", { class: "notice", text: "This run's workflow definition is unavailable." }));
    return;
  }
  if (!canvas.clientWidth && state.tab !== "diagram" && window.innerWidth < 760) return;
  const dir = chooseDir(wf);
  const layout = wf.layouts[dir];
  const key = subj.key + "|" + dir;
  if (forceFit || state.fitted !== key || state.zoom === null) {
    state.zoom = fitScale(layout);
    if (layout.height * state.zoom < 40 || state.zoom < 0.55) state.zoom = Math.min(1, Math.max(0.55, state.zoom));
  }
  const firstForRun = state.fitted !== key;
  state.fitted = key;
  const facts = run ? runFacts(run, wf) : NO_FACTS;
  const status = run ? statusOf(run) : null;
  const previous = (run && state.counts.get(run.id)) ?? new Map();
  if (run) state.counts.set(run.id, facts.perStep);

  const nodes = new Map(layout.nodes.map((n) => [n.id, n]));
  const steps = new Map(wf.steps.map((x) => [x.id, x]));
  const svg = s("svg", {
    width: Math.ceil(layout.width * state.zoom),
    height: Math.ceil(layout.height * state.zoom),
    viewBox: "0 0 " + layout.width + " " + layout.height,
    role: "img",
    "aria-label": wf.title + " workflow diagram",
  });
  svg.append(
    s(
      "defs",
      {},
      marker("a-base", ""),
      marker("a-taken", "taken"),
      marker("a-loop", "loop"),
      marker("a-latest", "latest"),
    ),
  );
  const edgeLayer = s("g", {});
  const labelLayer = s("g", {});
  for (const e of wf.edges) {
    const geo = layout.edges.find((x) => x.id === e.id);
    if (!geo) continue;
    const count = facts.edgeCounts.get(e.id) ?? 0;
    const latest = facts.latest === e.id;
    const cls = ["edge", e.loop ? "loop" : "", count ? "taken" : "", latest ? "latest" : ""].join(" ");
    const markerId = latest ? "a-latest" : e.loop ? "a-loop" : count ? "a-taken" : "a-base";
    const g = s("g", { class: cls }, s("path", { d: smooth(geo.points), "marker-end": "url(#" + markerId + ")" }));
    const title = stepTitle(wf, e.from === "@start" ? null : e.from);
    g.append(
      s("title", {
        text:
          (e.from === "@start" ? "Start" : title) +
          " → " +
          (e.to === "@end" ? "End" : stepTitle(wf, e.to)) +
          (e.outcomes.length ? " on " + e.outcomes.join(", ") : "") +
          (count ? " · taken " + plural(count, "time") : ""),
      }),
    );
    edgeLayer.append(g);
    const text = e.outcomes.join(", ") + (count > 1 ? "  ×" + count : "");
    const pos = geo.label ?? (count > 1 ? geo.points[Math.floor(geo.points.length / 2)] : null);
    if (pos && text.trim()) {
      const w = text.length * 6.4 + 14;
      labelLayer.append(
        s(
          "g",
          { class: cls },
          s(
            "g",
            { class: "edge-label", transform: "translate(" + pos.x + "," + pos.y + ")" },
            s("rect", { x: -w / 2, y: -10, width: w, height: 20, rx: 10 }),
            s("text", { x: 0, y: 4, "text-anchor": "middle", text: text.trim() }),
          ),
        ),
      );
    }
  }
  svg.append(edgeLayer);

  const nodeLayer = s("g", {});
  for (const id of ["@start", "@end"]) {
    const n = nodes.get(id);
    if (!n) continue;
    const reached = run && (id === "@end" ? run.status === "finished" : facts.visits.length > 0);
    const g = s(
      "g",
      { class: "terminal " + (id === "@start" ? "start" : "end") + (reached ? " reached" : ""), transform: "translate(" + n.x + "," + n.y + ")" },
      s("title", { text: id === "@start" ? "Start" : run?.status === "finished" ? "Finished" : "End" }),
    );
    if (id === "@start") g.append(s("circle", { r: 8 }));
    else {
      g.append(s("circle", { r: 11 }));
      g.append(s("circle", { r: 5, class: "hole" }));
    }
    nodeLayer.append(g);
  }
  for (const n of layout.nodes) {
    const step = steps.get(n.id);
    if (!step) continue;
    const count = facts.perStep.get(step.id) ?? 0;
    const isCurrent = facts.open?.step === step.id;
    const nodeStatus = isCurrent ? (facts.open.waiting ? "waiting" : status === "blocked" ? "blocked" : "active") : "";
    const flash = previous.size > 0 && count > (previous.get(step.id) ?? 0);
    const cls = [
      "node",
      !run ? "plan" : count ? "visited" : "unvisited",
      !isCurrent && count && run?.status === "finished" ? "done" : "",
      isCurrent ? "current " + nodeStatus : "",
      state.selected === step.id ? "selected" : "",
      flash ? "flash" : "",
    ].join(" ");
    const x = n.x - n.width / 2;
    const y = n.y - n.height / 2;
    const kind =
      step.kind === "call" || step.kind === "fork"
        ? step.kind + (step.each ? " · each" : "") + (step.forks.length ? " · " + step.forks.length : "") + (step.parallel ? " · ≤" + step.parallel : "")
        : step.kind;
    const g = s(
      "g",
      {
        class: cls,
        transform: "translate(" + x + "," + y + ")",
        tabindex: "0",
        role: "button",
        "aria-label": step.title + (run ? (isCurrent ? ", current step" : "") + ", " + plural(count, "visit") : ", " + (KIND_LABEL[step.kind] ?? step.kind)),
        onclick: () => openSheet(step.id, true),
        onkeydown: (ev) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), openSheet(step.id, true)),
      },
      s("rect", { class: "halo", x: -4, y: -4, width: n.width + 8, height: n.height + 8, rx: 15 }),
      s("rect", { class: "box", width: n.width, height: n.height, rx: 12 }),
      s("text", { class: "kind", x: 12, y: 17, text: kind }),
    );
    n.lines.forEach((line, i) => g.append(s("text", { class: "title", x: 12, y: 37 + i * 17, text: line })));
    let badge = count ? "×" + count : "";
    if (step.kind === "call" || step.kind === "fork") {
      const latest = [...facts.visits].reverse().find((v) => v.step === step.id);
      const kids = (latest?.children ?? []).map(runById).filter(Boolean);
      if (kids.length) {
        const done = kids.filter((k) => k.status === "finished").length;
        badge = (count > 1 ? "×" + count + " · " : "") + done + "/" + kids.length;
      }
    }
    if (badge) {
      const w = badge.length * 6.6 + 12;
      g.append(s("rect", { class: "pill", x: n.width - w - 8, y: 5, width: w, height: 17, rx: 8.5 }));
      g.append(s("text", { class: "visits", x: n.width - 8 - w / 2, y: 17.5, "text-anchor": "middle", text: badge }));
    }
    nodeLayer.append(g);
  }
  svg.append(nodeLayer, labelLayer);
  const left = canvas.scrollLeft;
  const top = canvas.scrollTop;
  canvas.replaceChildren(svg);
  current = { layout, svg };
  canvas.scrollLeft = left;
  canvas.scrollTop = top;

  mounted.legend.replaceChildren(
    ...[
      run ? chip(status) : h("span", { class: "chip plain", text: plural(wf.steps.length, "step") }),
      wf.edges.some((e) => e.loop) ? chip("loop", "loop") : null,
      facts.latest ? chip("latest", "last route") : null,
    ].filter(Boolean),
  );
  if (firstForRun && facts.open) {
    const n = nodes.get(facts.open.step);
    if (n)
      requestAnimationFrame(() => {
        const z = state.zoom;
        const off = svg.getBoundingClientRect().left - canvas.getBoundingClientRect().left + canvas.scrollLeft;
        canvas.scrollTo({ left: Math.max(0, off + n.x * z - canvas.clientWidth / 2), top: Math.max(0, n.y * z - canvas.clientHeight / 2.5) });
      });
  }
}

function setZoom(z, fx, fy) {
  if (!current) return;
  const canvas = mounted.canvas;
  const { svg, layout } = current;
  const rect = svg.getBoundingClientRect();
  const cr = canvas.getBoundingClientRect();
  fx ??= cr.left + canvas.clientWidth / 2;
  fy ??= cr.top + canvas.clientHeight / 2;
  const old = state.zoom;
  z = Math.max(0.25, Math.min(3, z));
  const px = (fx - rect.left) / old;
  const py = (fy - rect.top) / old;
  state.zoom = z;
  svg.setAttribute("width", String(Math.ceil(layout.width * z)));
  svg.setAttribute("height", String(Math.ceil(layout.height * z)));
  const after = svg.getBoundingClientRect();
  canvas.scrollLeft += after.left + px * z - fx;
  canvas.scrollTop += after.top + py * z - fy;
}

const zoomBy = (f) => setZoom(state.zoom * f);

function fit() {
  if (!current) return;
  setZoom(fitScale(current.layout));
  mounted.canvas.scrollTo({ left: 0, top: 0 });
}

function rotate() {
  const wf = subject()?.wf;
  if (!wf) return;
  state.dir = chooseDir(wf) === "TB" ? "LR" : "TB";
  state.zoom = null;
  drawDiagram(true);
}

function installGestures(canvas) {
  let pinch = null;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  canvas.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length === 2) pinch = { d: dist(e.touches), z: state.zoom };
    },
    { passive: true },
  );
  canvas.addEventListener(
    "touchmove",
    (e) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const fx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const fy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      setZoom(pinch.z * (dist(e.touches) / pinch.d), fx, fy);
    },
    { passive: false },
  );
  canvas.addEventListener("touchend", (e) => {
    if (e.touches.length < 2) pinch = null;
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom(state.zoom * Math.exp(-e.deltaY / 200), e.clientX, e.clientY);
    },
    { passive: false },
  );
}

// ---------- step sheet ----------

const sheet = h("aside", { class: "sheet", "aria-label": "Step details", "aria-hidden": "true" });
document.body.append(sheet);

function closeSheet() {
  state.selected = null;
  sheet.classList.remove("open");
  sheet.setAttribute("aria-hidden", "true");
  drawDiagram(false);
  if (mounted?.kind === "workflow" && state.definition && !state.definition.error) renderSteps(state.definition);
  else if (mounted?.kind === "run" && state.session) renderVisits(runById(state.session.focus), state.session.workflows[runById(state.session.focus).workflow]);
}

function openSheet(stepId, user) {
  if (mounted?.kind === "workflow") return openDefinitionSheet(stepId, user);
  const run = runById(state.session?.focus);
  const wf = run && state.session.workflows[run.workflow];
  const step = wf?.steps.find((x) => x.id === stepId);
  if (!step) return closeSheet();
  const changed = state.selected !== stepId;
  state.selected = stepId;
  const visits = run.visits.filter((v) => v.step === stepId && (!v.superseded || state.showSuperseded));
  const routes = wf.edges.filter((e) => e.from === stepId);
  sheet.replaceChildren(
    ...[
    h("div", { class: "grab" }),
    h(
      "header",
      {},
      h("div", { class: "grow" }, h("div", { class: "kind", text: step.kind + (step.each ? " · each item" : "") }), h("h3", { text: step.title })),
      h("button", { type: "button", class: "icon-button", "aria-label": "Close step details", onclick: closeSheet }, icon("M6 6l12 12M18 6L6 18")),
    ),
    h(
      "dl",
      {},
      h("dt", { text: "Step ID" }),
      h("dd", { class: "mono", text: step.id }),
      step.call ? [h("dt", { text: "Calls" }), h("dd", {}, workflowLink(step.call))] : null,
      step.forks.length
        ? [h("dt", { text: "Branches" }), h("dd", { class: "kids" }, step.forks.map((f) => workflowLink(f.call, f.name + " · " + workflowLabel(f.call))))]
        : null,
      step.parallel ? [h("dt", { text: "Parallel" }), h("dd", { text: "Up to " + plural(step.parallel, "child run") + " at once" })] : null,
      h("dt", { text: "Visits" }),
      h("dd", { text: String(visits.filter((v) => !v.superseded).length) }),
    ),
    h("h4", { text: "Routes" }),
    h(
      "ul",
      { class: "routes" },
      routes.map((e) =>
        h(
          "li",
          {},
          e.outcomes.length ? e.outcomes.map((o) => h("span", { class: "chip plain", text: o })) : h("span", { class: "chip plain", text: "done" }),
          h("span", { text: "→" }),
          h("b", { text: e.to === "@end" ? "End" : stepTitle(wf, e.to) }),
          e.loop ? chip("loop", "loop") : null,
        ),
      ),
    ),
    visits.length ? h("h4", { text: "Visits in this run" }) : null,
    visits.length
      ? h(
          "ol",
          { class: "visits" },
          [...visits].reverse().map((v) =>
            h(
              "li",
              { class: "visit" + (v.superseded ? " superseded" : "") + (!v.ended && !v.superseded ? " current" : "") },
              h("span", { class: "n", text: "#" + v.n }),
              h("div", { class: "what" }, h("span", { text: v.ended ? (v.outcome ?? "done") + " → " + stepTitle(wf, v.next) : v.waiting ? "Waiting" : "Open" })),
              h("div", { class: "when" }, time(v.started), " · ", (v.ended ? "took " : "open ") + span(v.started, v.ended), v.owner ? " · " + v.owner : ""),
              v.waiting ? h("div", { class: "reason", text: v.waiting.reason }) : null,
              v.children.length ? h("div", { class: "kids" }, kidLinks(v.children)) : null,
            ),
          ),
        )
      : null,
    ].filter(Boolean),
  );
  sheet.classList.add("open");
  sheet.setAttribute("aria-hidden", "false");
  if (user && changed) {
    drawDiagram(false);
    renderVisits(run, wf);
  }
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.selected) closeSheet();
});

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
    const sameTree = r.kind === "run" && state.session?.runs.some((x) => x.id === r.id);
    state.focus = key;
    state.selected = null;
    sheet.classList.remove("open");
    sheet.setAttribute("aria-hidden", "true");
    state.zoom = null;
    if (!sameTree) {
      state.session = null;
      state.sessionError = null;
      state.tab = "diagram";
      state.dir = null;
    } else state.session.focus = r.id;
    if (r.kind !== "workflow" || state.definition?.file !== r.file) {
      state.definition = null;
      state.definitionError = null;
    }
  }
  render();
  refresh();
}

$("#back").addEventListener("click", () => {
  const r = parseRoute();
  const run = r.kind === "run" && state.session && runById(state.session.focus);
  location.hash = run?.parent ? "#/run/" + run.parent : "#/";
});
for (const b of $("#filters").querySelectorAll("button")) b.addEventListener("click", () => setFilter(b.dataset.filter));
window.addEventListener("hashchange", navigate);
let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!state.dir) state.fitted = null;
    drawDiagram(false);
  }, 150);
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
