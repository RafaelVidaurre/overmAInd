// Small DOM and formatting helpers shared by the viewer's modules.
// All text is inserted with textContent.

const SVG = "http://www.w3.org/2000/svg";
export const $ = (sel, root = document) => root.querySelector(sel);

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) if (c) el.append(c);
  return el;
}

export const ICONS = {
  video: "M3.5 6.5h12v11h-12zM15.5 10.5l5-3v9l-5-3",
  agent: "M12 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM5 20a7 7 0 0 1 14 0",
  check: "M8.5 12.5l2.5 2.5 4.5-5M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z",
  call: "M4 4h11v11H4zM9 9v11h11V9",
  fork: "M7 4v5a4 4 0 0 0 4 4h2a4 4 0 0 1 4 4v3M7 20V9",
  start: "M8 5.5v13l10.5-6.5z",
  back: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  expand: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  sound: "M4.5 9.5h3.5l4.5-4v13l-4.5-4H4.5zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11",
  close: "M6 6l12 12M18 6L6 18",
  end: "M6 6h12v12H6z",
  clip: "M20 11.5l-7.6 7.6a5 5 0 0 1-7.1-7.1l8.1-8.1a3.3 3.3 0 0 1 4.7 4.7l-8.1 8.1a1.7 1.7 0 0 1-2.4-2.4l7.4-7.4",
  external: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
  cube: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5",
  clock: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0",
  release: "M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3",
  hand: "M8 12V6.5a1.5 1.5 0 0 1 3 0V11m0-5.5V5a1.5 1.5 0 0 1 3 0v6m0-4.5a1.5 1.5 0 0 1 3 0V13a7 7 0 0 1-7 7h-.5a6 6 0 0 1-4.8-2.4L3.6 15a1.5 1.5 0 0 1 2.3-1.9L8 15",
  alert: "M12 8v5M12 16.5v.01M10.3 4.2L2.9 17a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z",
  pulse: "M3 12h4l2.5-6 5 12 2.5-6h4",
  doc: "M7 3.5h7l4.5 4.5v12.5H7zM14 3.5V8h4.5M10 13h6M10 16.5h6",
  copy: "M9 9h10v11H9zM5 15V4h10",
  loop: "M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5",
  arrow: "M5 12h14M13 6l6 6-6 6",
  home: "M4 11l8-7 8 7M6 9.5V20h12V9.5",
  info: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 11v5M12 7.8v.01",
  runs: "M4 6.5h3M4 12h3M4 17.5h3M10 6.5h10M10 12h10M10 17.5h10",
  reuse: "M12 3.5l8 4-8 4-8-4zM4 12l8 4 8-4M4 16.5l8 4 8-4",
};

// Workflow icons an author may name in a workflow's `icon`, and the colors
// for `iconColor`. Anything else falls back to the plain workflow mark and a
// neutral tint, so an unknown name never breaks a page.
export const WORKFLOW_ICONS = {
  workflow: "M6.5 4.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM17.5 15.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM6.5 8.5v3a3 3 0 0 0 3 3h5a3 3 0 0 1 3 3M12.5 6.5h5v5",
  image: "M4.5 5h15v14h-15zM4.5 16l4.5-4.5 4 4 2.5-2.5 4 4M15.5 9.5v.01",
  cube: ICONS.cube,
  brush: "M14.5 4.5l5 5-7.5 7.5-5-5zM7 12l-1.5 1.5c-1.5 1.5-1 3-2.5 5.5 2.5-.5 4.5-.5 6-2L10.5 15.5",
  pen: "M15.5 4.5l4 4L9 19H5v-4zM13 7l4 4",
  doc: ICONS.doc,
  code: "M8.5 7l-5 5 5 5M15.5 7l5 5-5 5M13.5 4.5l-3 15",
  bug: "M8 9.5a4 4 0 0 1 8 0v4.5a4 4 0 0 1-8 0zM12 9.5V18M4 12.5h4M16 12.5h4M5 7.5l3 2M19 7.5l-3 2M5 18l3-2M19 18l-3-2M9.5 5.5L8.5 4M14.5 5.5L15.5 4",
  check: "M5 12.5l4.5 4.5L19 7.5",
  review: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  package: "M4 7.5L12 3.5l8 4v9l-8 4-8-4zM4 7.5l8 4 8-4M12 11.5v9M8 5.5l8 4",
  rocket: "M12 15l-3-3c1.5-4.5 4.5-7.5 10.5-8.5-1 6-4 9-8.5 10.5zM9 12l-4.5.5L7 9.5h3.5M12 15l-.5 4.5 3-2.5v-3.5M6 16.5c-1.5 1-2 3-2 3.5.5 0 2.5-.5 3.5-2",
  chart: "M4.5 19.5h15M7 16v-4M11.5 16V7.5M16 16v-6.5",
  data: "M5 6c0-1.4 3.1-2.5 7-2.5s7 1.1 7 2.5-3.1 2.5-7 2.5S5 7.4 5 6zM5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5",
  chat: "M4.5 5.5h15v10H11l-4.5 4v-4h-2z",
  search: "M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l5 5",
  sound: ICONS.sound,
  video: ICONS.video,
  globe: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c-2.5 2.5-3.5 5.5-3.5 8.5s1 6 3.5 8.5M12 3.5c2.5 2.5 3.5 5.5 3.5 8.5s-1 6-3.5 8.5",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8",
};
export const WORKFLOW_COLORS = ["gray", "red", "orange", "amber", "green", "teal", "blue", "indigo", "violet", "pink"];

/** A workflow's icon tile from its optional `icon` and `iconColor`. */
export function workflowIcon(wf, cls = "") {
  const want = (v) => (typeof v === "string" ? v.trim().toLowerCase() : "");
  const name = Object.hasOwn(WORKFLOW_ICONS, want(wf?.icon)) ? want(wf.icon) : "workflow";
  const color = WORKFLOW_COLORS.includes(want(wf?.iconColor)) ? want(wf.iconColor) : "gray";
  return h(
    "span",
    { class: "wf-icon c-" + color + (cls ? " " + cls : ""), "aria-hidden": "true" },
    s("svg", { viewBox: "0 0 24 24", class: "i" }, s("path", { d: WORKFLOW_ICONS[name] })),
  );
}

/**
 * The glyph a reusable step's author chose with `icon`, from the workflow
 * icon names, or null for none or an unknown name.
 */
export function authoredGlyph(entry) {
  const name = typeof entry?.icon === "string" ? entry.icon.trim().toLowerCase() : "";
  return Object.hasOwn(WORKFLOW_ICONS, name) ? WORKFLOW_ICONS[name] : null;
}

/**
 * A reusable step's tile. Its author's `icon` and `iconColor` work as on a
 * workflow card. Without an icon, a neutral mark still tells the kinds
 * apart: stacked layers for a reused agent step, a tick for an automatic
 * check. A file that cannot be read shows a warning.
 */
export function stepIcon(entry, cls = "") {
  const broken = !entry || entry.problem || !entry.kind;
  const color = typeof entry?.iconColor === "string" ? entry.iconColor.trim().toLowerCase() : "";
  const d = broken ? ICONS.alert : (authoredGlyph(entry) ?? (entry.kind === "check" ? ICONS.check : ICONS.reuse));
  return h(
    "span",
    { class: "wf-icon step-icon" + (broken ? " broken" : WORKFLOW_COLORS.includes(color) ? " c-" + color : "") + (cls ? " " + cls : ""), "aria-hidden": "true" },
    s("svg", { viewBox: "0 0 24 24", class: "i" }, s("path", { d })),
  );
}

/** A workflow's authored categories: trimmed, spaces collapsed, first spelling kept. */
export function categoriesOf(wf) {
  const seen = new Map();
  for (const c of Array.isArray(wf?.categories) ? wf.categories : []) {
    if (typeof c !== "string") continue;
    const name = c.trim().replace(/\s+/g, " ");
    if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return [...seen.values()];
}

/** Only an explicit `internal: true` sets a workflow apart from the library. */
export const isInternal = (wf) => wf?.internal === true;

/** The browse filter for workflows with no category. */
export const OTHER = "~other";

/**
 * What the Workflows page lists. Every workflow is a library entry, whether
 * or not another workflow calls it, except those their authors marked
 * internal. The library is one list, each workflow once; a category or a
 * search narrows it. A workflow in several categories is found under each.
 */
export function browseWorkflows(entries, { category = null, query = "" } = {}) {
  const key = (t) => t.toLowerCase();
  const byTitle = (a, b) => (a.title ?? a.name ?? a.file).localeCompare(b.title ?? b.name ?? b.file);
  const library = entries.filter((w) => !isInternal(w)).sort(byTitle);
  const counts = new Map();
  for (const w of library)
    for (const c of categoriesOf(w)) {
      const entry = counts.get(key(c)) ?? { name: c, count: 0 };
      entry.count++;
      counts.set(key(c), entry);
    }
  const categories = [...counts.values()].sort((a, b) => a.name.localeCompare(b.name));
  const other = library.filter((w) => !categoriesOf(w).length).length;
  const active =
    category === null ? null : category === OTHER ? (other && categories.length ? OTHER : null) : (counts.get(key(category))?.name ?? null);
  const q = query.trim().toLowerCase();
  const matches = (w) => !q || [w.title, w.name, w.file, w.summary, ...categoriesOf(w)].some((t) => typeof t === "string" && t.toLowerCase().includes(q));
  const within = (w, c) => (c === OTHER ? !categoriesOf(w).length : categoriesOf(w).some((x) => key(x) === key(c)));
  const shown = library.filter((w) => (active === null || within(w, active)) && matches(w));
  return { categories, other: categories.length ? other : 0, active, items: shown, total: library.length, internal: entries.filter(isInternal).filter(matches).sort(byTitle) };
}

/** The browse filter for reusable steps directly in `.overmaind/steps` or outside it. */
export const NO_FOLDER = "~none";

/** The folder part of a project-relative path, or "" at the project root. */
export const folderOf = (file) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");

/** A reusable step's folder under `.overmaind/steps`, which groups it; null when it has none. */
export const stepFolder = (entry) => (entry.name?.includes("/") ? folderOf(entry.name) : null);

/**
 * What the Reusable steps page lists: every reusable step once, by title.
 * A folder under `.overmaind/steps` or a search narrows it.
 */
export function browseSteps(entries, { folder = null, query = "" } = {}) {
  const title = (e) => e.title ?? e.name ?? e.file;
  const all = [...entries].sort((a, b) => title(a).localeCompare(title(b)));
  const counts = new Map();
  for (const e of all) {
    const f = stepFolder(e);
    if (f !== null) counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  const folders = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
  const none = all.filter((e) => stepFolder(e) === null).length;
  const active = folder === null ? null : folder === NO_FOLDER ? (none && folders.length ? NO_FOLDER : null) : counts.has(folder) ? folder : null;
  const q = query.trim().toLowerCase();
  const matches = (e) => !q || [e.title, e.name, e.file, e.summary].some((t) => typeof t === "string" && t.toLowerCase().includes(q));
  const within = (e) => active === null || (active === NO_FOLDER ? stepFolder(e) === null : stepFolder(e) === active);
  return { folders, none: folders.length ? none : 0, active, items: all.filter((e) => within(e) && matches(e)), total: all.length };
}

/** A project-relative file as a workflow in `fromDir` names it: `use` and `call` paths are relative to their file. */
export function relativePath(fromDir, file) {
  const from = fromDir ? fromDir.split("/") : [];
  const to = file.split("/");
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  return [...from.slice(i).map(() => ".."), ...to.slice(i)].join("/");
}

/**
 * A step heading that uses a reusable step from a workflow in `fromDir`. It
 * binds exactly the declared inputs, each left empty with its description
 * beside it, and routes every outcome of a step with more than one.
 */
export function useSnippet(def, fromDir) {
  const oneLine = (t) => t.replace(/\s+/g, " ").trim();
  const lines = ["## " + (def.title ?? "Step title"), "", "```flow", "use: " + relativePath(fromDir, def.file)];
  if (def.inputs?.length) {
    lines.push("with:");
    for (const i of def.inputs) lines.push("  " + i.name + ":" + (i.description ? "  # " + oneLine(i.description) : ""));
  }
  lines.push("```");
  if (def.outcomes.length > 1) {
    lines.push("", "| Outcome | Next step |", "| --- | --- |");
    for (const o of def.outcomes) lines.push("| " + o.name + " | [Next step](#next-step) |");
  }
  return lines.join("\n");
}

export const icon = (name, cls = "") =>
  s("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", class: "i " + cls }, s("path", { d: ICONS[name] }));

export const STATUS_LABEL = {
  active: "Open",
  waiting: "Waiting",
  blocked: "Blocked",
  finished: "Finished",
  cancelled: "Cancelled",
  superseded: "Replaced",
};

export const chip = (status, label) => h("span", { class: "chip " + status, text: label ?? STATUS_LABEL[status] ?? status });

/** Paperclip and count. Nothing for zero. */
export const clip = (n, title) =>
  n > 0 ? h("span", { class: "clip", title: title ?? plural(n, "attachment"), "aria-label": plural(n, "attachment") }, icon("clip"), h("span", { text: String(n) })) : null;

export function ago(iso) {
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

export function span(fromIso, toIso) {
  const ms = Date.parse(toIso ?? new Date().toISOString()) - Date.parse(fromIso);
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return sec + "s";
  const min = Math.floor(sec / 60);
  if (min < 60) return min + "m " + (sec % 60) + "s";
  const hr = Math.floor(min / 60);
  if (hr < 48) return hr + "h " + (min % 60) + "m";
  return Math.floor(hr / 24) + "d " + (hr % 24) + "h";
}

export const time = (iso, prefix = "") =>
  h("time", { datetime: iso, title: new Date(iso).toLocaleString(), "data-ago": prefix, text: prefix + ago(iso) });

export const shortId = (id) => id.slice(0, 8);
export const plural = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);
export const narrow = () => window.matchMedia("(max-width: 899px)").matches;
export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Swap page content with a directional transition where the browser supports
 * view transitions and the person has not asked for reduced motion.
 */
export function viewTransition(update, dir = "forward") {
  if (!document.startViewTransition || reducedMotion() || document.hidden) return update();
  document.documentElement.dataset.nav = dir;
  const t = document.startViewTransition(update);
  t.finished.finally(() => delete document.documentElement.dataset.nav);
}

export function bytes(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0).replace(/\.0$/, "") + " KB";
  if (n < 1024 ** 3) return (n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0).replace(/\.0$/, "") + " MB";
  return (n / 1024 ** 3).toFixed(1).replace(/\.0$/, "") + " GB";
}

// Short author text is plain text in which `backticks` mark code.
export function plainCode(text) {
  return text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? h("code", { text: part }) : part)).filter((x) => x !== "");
}

/** One POSIX shell word: bare when it is plainly safe, otherwise single-quoted. */
export function shellQuote(word) {
  const text = String(word);
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : "'" + text.replaceAll("'", "'\\''") + "'";
}

/**
 * A copyable `overmaind start` command for one start of a workflow. `target`
 * is its discovery name or project-relative path. Each input gets an editable
 * string placeholder, and the whole command is valid shell and valid JSON.
 */
export function startCommand(target, start) {
  const words = ["overmaind", "start", shellQuote(target)];
  if (start.name) words.push("--start", shellQuote(start.name));
  if (start.inputs.length) words.push("--input", shellQuote(JSON.stringify(Object.fromEntries(start.inputs.map((i) => [i.name, "<" + i.name + ">"])))));
  return words.join(" ");
}

/** A same-origin path the server scoped for this page, or null. */
export function localPath(url) {
  if (typeof url !== "string" || !url.startsWith("/") || url.startsWith("//") || url.includes("\\")) return null;
  try {
    const u = new URL(url, location.origin);
    return u.origin === location.origin ? u.pathname + u.search : null;
  } catch {
    return null;
  }
}

/** An http(s) URL a person may open in a new tab, or null. */
export function externalUrl(url) {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

/** A disclosure whose open state survives live re-renders. */
const disclosures = new Set();
export function disclose(key, summary, body, { open = false, cls = "" } = {}) {
  const isOpen = disclosures.has(key) ? true : disclosures.has("!" + key) ? false : open;
  const d = h("details", { class: "more " + cls, open: isOpen || undefined }, h("summary", {}, h("span", { text: summary }), icon("next", "chev")), h("div", { class: "more-body" }, body));
  d.addEventListener("toggle", () => {
    disclosures.delete(key);
    disclosures.delete("!" + key);
    disclosures.add(d.open ? key : "!" + key);
  });
  return d;
}
