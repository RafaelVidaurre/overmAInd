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
  agent: "M12 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM5 20a7 7 0 0 1 14 0",
  check: "M8.5 12.5l2.5 2.5 4.5-5M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z",
  call: "M4 4h11v11H4zM9 9v11h11V9",
  fork: "M7 4v5a4 4 0 0 0 4 4h2a4 4 0 0 1 4 4v3M7 20V9",
  start: "M8 5.5v13l10.5-6.5z",
  back: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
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
};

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
