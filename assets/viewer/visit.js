// Visit pages and attachments.
//
// Disclosure follows docs/design/visit-results: the run overview carries
// counts and small thumbnails only; descriptors load when a visit or step is
// opened; raster and text bytes load when a visit page shows them; a model's
// GLB loads when it is on the stage (or both sides of a compare), never for
// side cards or the diagram. Artifact bytes are served no-store,
// so every decoded image, text and model is kept here and reused across live
// refreshes instead of being fetched again.

import { attachOrbitControls, createModelView, createOrbit, LIMITS, ModelError, parseGLB } from "/assets/model.js";
import { bytes, chip, disclose, externalUrl, h, icon, localPath, narrow, plainCode, plural, span, time } from "/assets/ui.js";

export const visitHref = (run, n) => "#/run/" + run + "/visit/" + n;
const named = (run) => typeof run?.name === "string" && run.name.trim() !== "";

const RASTER_LIMIT = 20 * 1024 * 1024;
const TEXT_LIMIT = 64 * 1024;
const MODEL_LIMIT = LIMITS.bytes;
const RELATION = { made: "Made here", supplied: "Supplied", reviewed: "Reviewed here" };
const GROUP_HEADING = { made: "Also made here", supplied: "Supplied", reviewed: "Reviewed here" };

const isImage = (a) => /^image\/(png|jpeg|gif|webp|avif|bmp)$/i.test(a.mediaType ?? "");
const isModel = (a) => /^model\/gltf-binary$/i.test(a.mediaType ?? "") || /\.glb$/i.test(a.name ?? "");
const isAudio = (a) => /^audio\/(wav|mpeg|ogg)$/i.test(a.mediaType ?? "");
const isText = (a) => /^text\/(plain|markdown|csv)\b/i.test(a.mediaType ?? "") || /^application\/json\b/i.test(a.mediaType ?? "");

export function formatOf(a) {
  const t = (a?.mediaType ?? "").toLowerCase().split(";")[0];
  const known = {
    "image/png": "PNG",
    "image/jpeg": "JPEG",
    "image/webp": "WebP",
    "image/gif": "GIF",
    "image/avif": "AVIF",
    "model/gltf-binary": "GLB",
    "audio/wav": "WAV",
    "audio/mpeg": "MP3",
    "audio/ogg": "Ogg",
    "text/plain": "Text",
    "text/markdown": "Markdown",
    "text/csv": "CSV",
    "application/json": "JSON",
    "application/xml": "XML",
    "text/xml": "XML",
    "application/pdf": "PDF",
    "application/zip": "ZIP",
  };
  if (known[t]) return known[t];
  const ext = /\.([a-z0-9]{1,8})$/i.exec(a?.name ?? "")?.[1];
  if (ext) return ext.toUpperCase();
  return t.split("/")[1]?.replace(/^x-/, "").toUpperCase() || "File";
}

/** Validate one attachment from the API and decide how the host presents it. */
function normalize(raw, index) {
  if (!raw || typeof raw !== "object") return null;
  const artifacts = (Array.isArray(raw.artifacts) ? raw.artifacts : [])
    .filter((a) => a && typeof a === "object")
    .map((a, i) => ({
      slot: String(a.slot ?? "artifact-" + i),
      role: String(a.role ?? "primary"),
      label: String(a.label ?? a.name ?? a.slot ?? "File"),
      name: String(a.name ?? a.label ?? a.slot ?? "file"),
      mediaType: String(a.mediaType ?? "application/octet-stream"),
      size: Number.isFinite(a.size) ? a.size : null,
      url: localPath(a.url),
      state: ["pruned", "damaged", "oversize"].includes(a.state) ? a.state : "available",
      digest: typeof a.digest === "string" ? a.digest : null,
    }));
  const att = {
    id: String(raw.id ?? "attachment-" + index),
    type: String(raw.type ?? "attachment"),
    label: String(raw.label ?? "Attachment"),
    title: String(raw.title ?? raw.label ?? "Untitled"),
    relation: ["made", "supplied", "reviewed"].includes(raw.relation) ? raw.relation : "made",
    record: raw.record == null ? null : String(raw.record),
    tool: typeof raw.tool === "string" ? raw.tool : null,
    toolUrl: externalUrl(raw.toolUrl),
    labels: Array.isArray(raw.labels) ? raw.labels.filter((x) => typeof x === "string") : [],
    from: raw.from && typeof raw.from.run === "string" && Number.isInteger(raw.from.n) ? raw.from : null,
    artifacts,
  };
  const used = new Set();
  const take = (a) => (a && used.add(a), a);
  att.note = take(artifacts.find((a) => a.role === "note" && isText(a)));
  const model = artifacts.find((a) => a.role !== "preview" && isModel(a));
  if (model) {
    att.pres = "model";
    att.main = take(model);
    att.preview = take(artifacts.find((a) => a.role === "preview" && isImage(a) && (a.slot === model.slot || true)));
  } else {
    const images = artifacts.filter((a) => isImage(a) && !used.has(a) && a.role !== "thumbnail");
    const body = images.filter((a) => a.role !== "preview");
    const shown = body.length ? body : images;
    if (shown.length > 1) {
      att.pres = "group";
      att.images = shown;
      shown.forEach(take);
      att.main = shown[0];
    } else if (shown.length === 1) {
      att.pres = "image";
      att.main = take(shown[0]);
    } else if (artifacts.some((a) => isAudio(a) && !used.has(a))) {
      // Takes of a sound play one after another, each under its own label.
      att.pres = "audio";
      att.tracks = artifacts.filter((a) => isAudio(a) && !used.has(a));
      att.tracks.forEach(take);
      att.main = att.tracks[0];
    } else {
      const text = artifacts.find((a) => isText(a) && !used.has(a));
      if (text) {
        att.pres = "text";
        att.main = take(text);
      } else {
        att.pres = "file";
        att.main = take(artifacts.find((a) => !used.has(a) && a.role !== "thumbnail") ?? artifacts.find((a) => !used.has(a)));
      }
    }
  }
  for (const a of artifacts) if (a.role === "thumbnail") used.add(a);
  att.files = artifacts.filter((a) => !used.has(a));
  return att;
}

const headlineOf = (list) => list?.find((a) => a.relation === "made") ?? list?.[0] ?? null;

function describe(att) {
  const m = att.main;
  const many = att.pres === "group" ? att.images : att.pres === "audio" && att.tracks.length > 1 ? att.tracks : null;
  const fmt = many ? many.length + " " + formatOf(m) : m ? formatOf(m) : "";
  const size = many ? bytes(many.reduce((n, a) => n + (a.size ?? 0), 0)) : bytes(m?.size);
  return [att.label, fmt, size].filter(Boolean).join(" · ");
}

export function createVisits(ctx) {
  // ---------- caches ----------
  const descriptors = new Map(); // "run/n" -> {count, status, list}
  const texts = new Map(); // url -> {status, text, truncated}
  const images = new Map(); // placement|url -> {el, status}
  const thumbs = new Map(); // url -> {status, data}
  const models = new Map(); // key -> {status, progress, error, view, canvas, orbit, model}
  const players = new Map(); // placement|url -> {el}; kept so a live refresh never stops playback
  const ui = { key: null, compare: false, stage: null, interact: false, filter: "all" };
  let version = 0;
  // Bounded caches for a long-lived viewer: recently used entries win, and
  // anything still on screen is kept.
  const touch = (map, key, e) => (map.delete(key), map.set(key, e), e);
  const onScreen = (e) => e.el?.isConnected;
  function trim(map, max) {
    for (const [k, e] of map) {
      if (map.size <= max) break;
      if (!onScreen(e) && e.status !== "loading") map.delete(k);
    }
  }
  const changed = () => {
    version++;
    ctx.rerender();
  };

  function descriptorsFor(runId, v) {
    const key = runId + "/" + v.n;
    const count = Number.isFinite(v.attachmentCount) ? v.attachmentCount : 0;
    const revision = v.attachmentRevision ?? null;
    let e = descriptors.get(key);
    if (e && e.count === count && e.revision === revision) return touch(descriptors, key, e);
    if (!count) {
      e = { count, revision, status: "ok", list: [] };
      descriptors.set(key, e);
      return e;
    }
    e = { count, revision, status: "loading", list: e?.list ?? null };
    descriptors.set(key, e);
    trim(descriptors, 200);
    fetch("/api/runs/" + runId + "/visits/" + v.n + "/attachments", { cache: "no-store", headers: { Accept: "application/json" } })
      .then((res) => {
        if (!res.ok) throw Object.assign(new Error("HTTP " + res.status), { status: res.status });
        return res.json();
      })
      .then((body) => {
        e.list = (Array.isArray(body?.attachments) ? body.attachments : []).map(normalize).filter(Boolean);
        e.status = "ok";
      })
      .catch((error) => {
        e.status = "error";
        e.offline = !error.status;
      })
      .finally(changed);
    return e;
  }

  const retryDescriptors = (runId, v) => {
    descriptors.delete(runId + "/" + v.n);
    changed();
  };

  async function classify(url, res) {
    if (res) return res.status === 404 || res.status === 410 ? "pruned" : res.status === 409 || res.status === 422 ? "damaged" : "error";
    try {
      const head = await fetch(url, { method: "HEAD", cache: "no-store" });
      if (head.ok) return "undecodable";
      return classify(url, head);
    } catch {
      return "offline";
    }
  }

  function textOf(art) {
    const url = art.url;
    let e = texts.get(url);
    if (e) return touch(texts, url, e);
    e = { status: "loading", text: "", truncated: false };
    texts.set(url, e);
    trim(texts, 24);
    (async () => {
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) {
          e.status = await classify(url, res);
          return;
        }
        const reader = res.body.getReader();
        const parts = [];
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value);
          size += value.byteLength;
          if (size >= TEXT_LIMIT) {
            e.truncated = true;
            reader.cancel().catch(() => {});
            break;
          }
        }
        const all = new Uint8Array(Math.min(size, TEXT_LIMIT));
        let at = 0;
        for (const p of parts) {
          const n = Math.min(p.byteLength, all.length - at);
          all.set(p.subarray(0, n), at);
          at += n;
          if (at >= all.length) break;
        }
        e.text = new TextDecoder("utf-8", { fatal: false }).decode(all);
        if (e.truncated) e.text = e.text.replace(/�$/, "");
        e.status = "ok";
      } catch {
        e.status = "offline";
      } finally {
        changed();
      }
    })();
    return e;
  }

  // One <img> per placement, kept across renders so live refreshes never
  // refetch it.
  function imageEl(art, alt, placement, cls) {
    const key = placement + "|" + art.url;
    let e = images.get(key);
    if (!e) {
      const el = h("img", { alt, loading: "lazy", decoding: "async", draggable: "false", class: cls });
      e = { el, status: "loading" };
      el.addEventListener("load", () => {
        e.status = "ok";
        changed();
      });
      el.addEventListener("error", async () => {
        e.status = await classify(art.url);
        changed();
      });
      el.src = art.url;
      images.set(key, e);
      trim(images, 48);
    } else touch(images, key, e);
    e.el.alt = alt;
    return e;
  }

  /** Thumbnail data URL for the diagram and strips, decoded once. */
  function thumb(url) {
    const path = localPath(url);
    if (!path) return { status: "error" };
    let e = thumbs.get(path);
    if (e) return touch(thumbs, path, e);
    e = { status: "loading", data: null, w: 0, h: 0 };
    thumbs.set(path, e);
    trim(thumbs, 400);
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      try {
        const scale = Math.min(1, 320 / img.naturalWidth, 240 / img.naturalHeight);
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        e.data = c.toDataURL("image/webp", 0.9);
        e.w = c.width;
        e.h = c.height;
        e.status = "ok";
      } catch {
        e.status = "error";
      }
      version++;
      ctx.thumbChanged();
    };
    img.onerror = () => {
      e.status = "error";
      version++;
      ctx.thumbChanged();
    };
    img.src = path;
    return e;
  }

  function retryOffline() {
    let any = false;
    for (const [k, e] of texts) if (e.status === "offline") (texts.delete(k), (any = true));
    for (const [k, e] of images) if (e.status === "offline") (images.delete(k), (any = true));
    for (const [k, e] of descriptors) if (e.status === "error" && e.offline) (descriptors.delete(k), (any = true));
    for (const [k, e] of thumbs) if (e.status === "error") (thumbs.delete(k), (any = true));
    for (const [k, e] of models) if (e.status === "offline") (models.delete(k), (any = true));
    if (any) changed();
  }

  // ---------- models ----------

  async function fetchModel(art, e) {
    const res = await fetch(art.url, { cache: "no-store", signal: e.abort.signal });
    if (!res.ok) throw Object.assign(new ModelError("The stored file couldn't be loaded."), { state: await classify(art.url, res) });
    const total = Number(res.headers.get("content-length")) || art.size || 0;
    if (total > MODEL_LIMIT) throw new ModelError("The file is over the " + bytes(MODEL_LIMIT) + " interactive model limit.", "limit");
    const reader = res.body.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MODEL_LIMIT) {
        reader.cancel().catch(() => {});
        throw new ModelError("The file is over the " + bytes(MODEL_LIMIT) + " interactive model limit.", "limit");
      }
      parts.push(value);
      if (total) {
        e.progress = Math.min(1, size / total);
        changed();
      }
    }
    const buf = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      buf.set(p, at);
      at += p.byteLength;
    }
    return buf.buffer;
  }

  // Parsed models by file, so a compare or a return to the stage reuses the
  // download instead of fetching the same no-store file again.
  const parsedCache = new Map();
  const PARSED_KEEP = 3;
  async function parsedModel(art, e) {
    const hit = parsedCache.get(art.url);
    if (hit) return touch(parsedCache, art.url, hit);
    const model = await parseGLB(await fetchModel(art, e));
    touch(parsedCache, art.url, model);
    while (parsedCache.size > PARSED_KEEP) parsedCache.delete(parsedCache.keys().next().value);
    return model;
  }

  /**
   * Load and draw one or more models into canvases sharing one orbit.
   * `arts` is one artifact, or two for compare.
   */
  function startModels(key, arts) {
    let e = models.get(key);
    if (e && e.status !== "error" && e.status !== "offline") return e;
    const orbit = createOrbit();
    e = { status: "loading", progress: 0, error: null, orbit, canvases: [], views: [], controls: [], parsed: [], abort: new AbortController(), size: arts.reduce((n, a) => n + (a.size ?? 0), 0) };
    models.set(key, e);
    changed();
    (async () => {
      try {
        const parsed = [];
        for (const art of arts) parsed.push(await parsedModel(art, e));
        // Replaced or left while it loaded: draw nothing.
        if (models.get(key) !== e) return;
        const union = unionBounds(parsed.map((m) => m.bounds));
        for (const [i, model] of parsed.entries()) {
          const canvas = h("canvas", { class: "model-canvas", tabindex: "0", role: "img", "aria-label": arts[i].label + ", 3D model. Arrow keys rotate, plus and minus zoom, 0 resets." });
          const view = createModelView(canvas, model, orbit, {
            frame: arts.length > 1 ? () => union : undefined,
            onLost: () => {
              e.status = "error";
              e.error = "The 3D view was interrupted. Open it again.";
              changed();
            },
          });
          e.controls.push(attachOrbitControls(canvas, orbit, { active: () => ui.interact || !matchMedia("(pointer: coarse)").matches }));
          e.canvases.push(canvas);
          e.views.push(view);
        }
        e.parsed = parsed.map((m) => ({ stats: m.stats, warnings: m.warnings }));
        e.status = "ready";
      } catch (error) {
        for (const v of e.views) v.dispose();
        e.views = [];
        e.canvases = [];
        if (e.abort.signal.aborted || models.get(key) !== e) return;
        e.status = error?.state === "offline" || error instanceof TypeError ? "offline" : "error";
        e.state = error?.state ?? null;
        e.kind = error?.kind ?? "render";
        e.error = error instanceof ModelError ? error.message : "The model couldn't be read.";
      } finally {
        changed();
      }
    })();
    return e;
  }

  function dropModel(key) {
    const e = models.get(key);
    if (!e) return;
    e.abort?.abort();
    for (const v of e.views ?? []) v.dispose();
    models.delete(key);
  }

  function disposeModels() {
    for (const key of [...models.keys()]) dropModel(key);
    parsedCache.clear();
  }

  // Models the page shows load by themselves. Each render names the ones it
  // drew; the rest stop downloading, and only the few most recently shown keep
  // their WebGL views so flipping back does not fetch the file again.
  const KEEP_READY = 2;
  let shownModels = new Set();
  function settleModels() {
    const idle = [...models.keys()].filter((k) => !shownModels.has(k));
    let ready = idle.filter((k) => models.get(k).status === "ready").length;
    for (const k of idle) {
      const e = models.get(k);
      if (e.status === "ready" && ready-- > KEEP_READY) dropModel(k);
      else if (e.status !== "ready") dropModel(k);
    }
  }
  /** Start the model for `key` if the page may load it now; else null. */
  function autoModel(key, arts) {
    shownModels.add(key);
    const e = models.get(key);
    if (e) return touch(models, key, e);
    if (document.hidden || navigator.connection?.saveData) return null;
    return startModels(key, arts);
  }
  // A background tab defers its model until it is looked at again.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && ui.key) changed();
  });
  const sizeNote = (n) => (n ? " · " + bytes(n) : "");
  const retryModel = (key, arts) => h("button", { type: "button", class: "btn small", "data-fk": "model-retry", onclick: () => (dropModel(key), startModels(key, arts)) }, h("span", { text: "Try again" }));
  // Save-Data asks the page not to fetch large files unprompted.
  const loadModelButton = (key, arts, label) =>
    h("button", { type: "button", class: "btn primary overlay-btn", "data-fk": "model-load", onclick: () => startModels(key, arts) }, icon("cube"), h("span", { text: label }), h("span", { class: "btn-sub", text: bytes(arts.reduce((n, a) => n + (a.size ?? 0), 0)) }));

  // ---------- run helpers ----------

  const S = () => ctx.state.session;
  const visible = (v) => !v.superseded || ctx.state.showSuperseded;

  function attemptsOf(run, step) {
    return run.visits.filter((v) => v.step === step && visible(v));
  }
  function attemptNumber(run, v) {
    if (v.superseded) return null;
    return run.visits.filter((x) => x.step === v.step && !x.superseded && x.n <= v.n).length;
  }
  const attemptTotal = (run, step) => run.visits.filter((x) => x.step === step && !x.superseded).length;
  const attemptLabel = (run, v) => (v.superseded ? "replaced visit" : "attempt " + attemptNumber(run, v));

  function previousAttempt(run, v) {
    return run.visits.filter((x) => x.step === v.step && !x.superseded && x.n < v.n).at(-1) ?? null;
  }

  // ---------- small pieces ----------

  const relTag = (rel) => h("span", { class: "rel " + rel, text: RELATION[rel] });

  // Where a reviewed or supplied result was made. Within the same step of the
  // same run, the attempt number is all that differs.
  function madeLink(att, here) {
    if (!att.from) return null;
    const run = ctx.runById(att.from.run);
    const v = run?.visits.find((x) => x.n === att.from.n);
    const same = v && here && run.id === here.run.id && v.step === here.v.step && !v.superseded;
    const label = same ? "Made in attempt " + attemptNumber(run, v) : v && run ? "From " + (run.parent ? ctx.runName(run) + " › " : "") + ctx.stepTitle(S().workflows[run.workflow], v.step) + (attemptNumber(run, v) > 1 ? " · " + attemptLabel(run, v) : "") : "From visit #" + att.from.n;
    return h("a", { class: "made-link", href: visitHref(att.from.run, att.from.n), onclick: (e) => e.stopPropagation() }, label + " ›");
  }



  function unavailable(art, state, extra) {
    const name = art ? [art.name, formatOf(art), bytes(art.size)].filter(Boolean).join(" · ") : "";
    if (state === "pruned") return h("div", { class: "unavail" }, h("b", { text: "Stored file no longer kept" }), name ? h("span", { text: name }) : null, h("span", { class: "hint", text: "Removed when older runs were pruned. The description stays." }));
    if (state === "damaged") return h("div", { class: "unavail amber" }, h("b", { text: "Stored file is damaged and is not shown" }), h("span", { class: "hint", text: "Its bytes don't match the recorded digest." }));
    if (state === "offline") return h("div", { class: "unavail" }, h("b", { text: "Reconnect to load" }), h("span", { class: "hint", text: "The viewer is offline. Previews already loaded stay." }));
    if (state === "undecodable") return h("div", { class: "unavail amber" }, h("b", { text: "This file couldn't be displayed" }), name ? h("span", { text: name }) : null, extra);
    if (state === "loading") return h("div", { class: "unavail loading", "aria-busy": "true" }, h("span", { class: "spinner", "aria-hidden": "true" }), h("span", { class: "hint", text: "Loading " + (art?.label ?? "preview") + "…" }));
    return h("div", { class: "unavail" }, h("b", { text: "Stored file unavailable" }), name ? h("span", { text: name }) : null, h("span", { class: "hint", text: "The viewer couldn't read it right now." }));
  }

  function download(art, label = "Download") {
    if (!art?.url || art.state !== "available") return null;
    return h("a", { class: "btn small", href: art.url, download: art.name, rel: "noopener" }, icon("download"), h("span", { text: label + (art.size ? " · " + bytes(art.size) : "") }));
  }

  function fileCard(art, reason) {
    return h(
      "div",
      { class: "filecard" },
      h("div", { class: "ic", text: formatOf(art).slice(0, 5) }),
      h("div", { class: "fc-body" }, h("b", { text: art.name }), h("div", { class: "hint", text: [formatOf(art), bytes(art.size), reason].filter(Boolean).join(" · ") })),
      download(art),
    );
  }

  function preState(art) {
    if (!art) return "missing";
    if (art.state !== "available") return art.state;
    if (!art.url) return "pruned";
    return null;
  }

  // ---------- presentations ----------

  function imageMedia(art, alt, placement) {
    const st = preState(art);
    if (st === "oversize" || (art.size ?? 0) > RASTER_LIMIT) return fileCard(art, "over the " + bytes(RASTER_LIMIT) + " preview limit");
    if (st) return unavailable(art, st);
    const e = imageEl(art, alt, placement);
    if (e.status !== "ok" && e.status !== "loading") return unavailable(art, e.status);
    const wrap = h("div", { class: "img-wrap" + (e.status === "loading" ? " loading" : "") }, e.el);
    return wrap;
  }

  function playerFor(art, label, placement) {
    const key = placement + "|" + art.url;
    const e = players.get(key) ?? { el: h("audio", { controls: true, preload: "metadata", src: art.url }) };
    e.el.setAttribute("aria-label", label);
    touch(players, key, e);
    trim(players, 24);
    return e.el;
  }

  /** A 3D model or a sound shown with a question, drawn as the stage draws results. */
  function questionMedia(n) {
    const art = { url: n.src, size: n.size, label: n.alt, name: n.alt, slot: "figure", mediaType: n.kind === "model" ? "model/gltf-binary" : "audio/*", state: "available" };
    if (n.kind === "audio") return h("div", { class: "q-audio" }, playerFor(art, n.alt, "question"));
    return h("div", { class: "q-model" }, modelMedia({ main: art, preview: null, title: n.alt }, "question"));
  }

  function audioMedia(att, placement = "stage") {
    return h(
      "div",
      { class: "audio-list" },
      att.tracks.map((art) => {
        const st = preState(art);
        return h(
          "figure",
          { class: "audio-take" },
          h("figcaption", {}, h("b", { text: art.label }), h("span", { class: "hint", text: [formatOf(art), bytes(art.size)].filter(Boolean).join(" · ") })),
          st ? unavailable(art, st) : playerFor(art, att.title + " · " + art.label, placement),
        );
      }),
    );
  }

  function textMedia(art) {
    const st = preState(art);
    if (st) return unavailable(art, st);
    const e = textOf(art);
    if (e.status === "loading") return unavailable(art, "loading");
    if (e.status !== "ok") return unavailable(art, e.status);
    return h("div", { class: "text-wrap" }, h("pre", { class: "report", tabindex: "0", "aria-label": art.label, text: e.text }), e.truncated ? h("div", { class: "note-line" }, "Showing the first " + bytes(TEXT_LIMIT) + ". ", download(art, "Download the full file")) : null);
  }

  function modelMedia(att, placement) {
    const art = att.main;
    const st = preState(art);
    const still = att.preview && !preState(att.preview) ? imageMedia(att.preview, att.title + ", preview still", placement + ":still") : null;
    const stillOrCard = still ?? h("div", { class: "no-still" }, icon("cube"), h("span", { class: "hint", text: "No preview still was published." }));
    if (st === "oversize" || (art.size ?? 0) > MODEL_LIMIT)
      return h("div", { class: "media-stack" }, still, fileCard(art, "over the " + bytes(MODEL_LIMIT) + " interactive model limit"));
    if (st) return h("div", { class: "media-stack" }, still, unavailable(art, st));
    const key = "stage|" + art.url;
    const e = autoModel(key, [art]);
    if (!e) {
      return h(
        "div",
        { class: "media model-idle" },
        stillOrCard,
        still ? h("span", { class: "hintbar", text: "Preview still" }) : null,
        document.hidden ? null : loadModelButton(key, [art], "Load 3D model"),
      );
    }
    if (e.status === "loading") return h("div", { class: "media model-idle" }, stillOrCard, modelProgress(e));
    if (e.status === "offline") return h("div", { class: "media-stack" }, still, unavailable(art, "offline"));
    if (e.status === "error") {
      if (e.state === "pruned" || e.state === "damaged") return h("div", { class: "media-stack" }, still, unavailable(art, e.state));
      return h(
        "div",
        { class: "media-stack" },
        still ?? stillOrCard,
        h("div", { class: "note-line amber" }, h("b", { text: "This model couldn't be displayed: " }), e.error, still ? " The preview still is shown instead." : ""),
        h("div", { class: "note-line" }, e.kind !== "limit" ? retryModel(key, [art]) : null, download(art)),
      );
    }
    return modelStage(e, 0, att.title);
  }

  function modelProgress(e) {
    const pct = Math.round(e.progress * 100);
    return h(
      "div",
      { class: "model-progress overlay-btn", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pct), "aria-label": "Loading 3D model" + sizeNote(e.size) },
      progressFill(e.progress),
      h("span", { text: "Loading 3D model" + (e.progress ? " · " + pct + "%" + (e.size ? " of " + bytes(e.size) : "") : e.size ? " · " + bytes(e.size) : "…") }),
    );
  }

  // CSSOM, not a style attribute: the viewer's CSP forbids inline styles.
  function progressFill(p) {
    const el = h("i");
    el.style.width = Math.round(p * 100) + "%";
    return el;
  }

  function modelStage(e, i, title) {
    const canvas = e.canvases[i];
    const coarse = matchMedia("(pointer: coarse)").matches;
    const wrap = h("div", { class: "media model-live" + (ui.interact ? " interacting" : "") }, canvas);
    if (i === 0) {
      wrap.append(
        h("span", { class: "hintbar", text: coarse ? (ui.interact ? "One finger turns · two fingers zoom" : "3D model") : "Drag or ← → to rotate · pinch or +/− to zoom" }),
        h(
          "div",
          { class: "model-tools" },
          h("button", { type: "button", class: "pill", "aria-label": "Zoom in", text: "+", onclick: () => e.orbit.scale(1 / 1.2) }),
          h("button", { type: "button", class: "pill", "aria-label": "Zoom out", text: "−", onclick: () => e.orbit.scale(1.2) }),
          h("button", { type: "button", class: "pill", text: "Reset", onclick: () => e.orbit.reset() }),
          coarse && ui.interact ? h("button", { type: "button", class: "pill dark", text: "Done", onclick: () => ((ui.interact = false), changed()) }) : null,
        ),
      );
      if (coarse && !ui.interact) wrap.append(h("button", { type: "button", class: "btn overlay-btn", text: "Tap to rotate", onclick: () => ((ui.interact = true), changed()) }));
    }
    for (const v of e.views) v.redraw();
    // Leaving rotate mode must hand touch scrolling back to the page.
    for (const c of e.controls) c.sync();
    return wrap;
  }

  function groupMedia(att, placement) {
    return h(
      "div",
      { class: "img-group" },
      att.images.map((img) => h("figure", {}, imageMedia(img, att.title + " · " + img.label, placement + ":" + img.slot), h("figcaption", { text: img.label }))),
    );
  }

  function media(att, placement) {
    if (!att.main) return unavailable(null, "missing");
    if (att.pres === "image") return h("div", { class: "media" }, imageMedia(att.main, att.title, placement));
    if (att.pres === "group") return h("div", { class: "media" }, groupMedia(att, placement));
    if (att.pres === "text") return h("div", { class: "media stretch" }, textMedia(att.main));
    if (att.pres === "audio") return h("div", { class: "media stretch" }, audioMedia(att));
    if (att.pres === "model") return modelMedia(att, placement);
    const st = preState(att.main);
    return h("div", { class: "media stretch" }, st && st !== "oversize" ? unavailable(att.main, st) : fileCard(att.main, "no preview for this format"));
  }

  function extraFiles(att) {
    if (!att.files.length) return null;
    return h("div", { class: "files" }, att.files.map((f) => h("div", { class: "file-row" }, h("span", { text: f.label }), h("span", { class: "hint", text: [formatOf(f), bytes(f.size)].filter(Boolean).join(" · ") }), preState(f) ? h("span", { class: "hint", text: preState(f) === "pruned" ? "no longer kept" : preState(f) }) : download(f, "Download"))));
  }

  function noteText(att) {
    if (!att?.note || preState(att.note)) return null;
    const e = textOf(att.note);
    return e.status === "ok" ? e.text.trim() : null;
  }

  // ---------- compare ----------

  function pairFor(att, prevList) {
    if (!att || !prevList) return null;
    const same = prevList.filter((a) => a.type === att.type);
    return same.find((a) => a.main?.slot === att.main?.slot) ?? (same.length === 1 ? same[0] : null);
  }

  function lineDiff(a, b) {
    const A = a.split("\n").slice(0, 2000);
    const B = b.split("\n").slice(0, 2000);
    const n = A.length;
    const m = B.length;
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out = [];
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[i] === B[j]) (out.push(["same", A[i]]), i++, j++);
      else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) (out.push(["add", B[j]]), j++);
      else (out.push(["del", A[i]]), i++);
    }
    return h(
      "div",
      { class: "diff", role: "table", "aria-label": "Line changes" },
      out.map(([k, l]) => h("div", { class: k, role: "row" }, h("span", { class: "tag", text: k === "del" ? "−" : k === "add" ? "+" : " " }), h("span", { text: l || " " }))),
    );
  }

  function compareView(run, v, att, prev, prevAtt) {
    const label = (x) => "Attempt " + attemptNumber(run, x) + " · " + (x.outcome ?? "in progress");
    if (att.pres === "text") {
      const a = textOf(prevAtt.main);
      const b = textOf(att.main);
      if (a.status !== "ok" || b.status !== "ok") return unavailable(att.main, a.status === "loading" || b.status === "loading" ? "loading" : a.status !== "ok" ? a.status : b.status);
      return h("div", { class: "media stretch" }, h("div", { class: "diff-head" }, h("span", { class: "del", text: "− " + label(prev) }), h("span", { class: "add", text: "+ " + label(v) })), lineDiff(a.text, b.text));
    }
    if (att.pres === "model") {
      const key = "cmp|" + prevAtt.main.url + "|" + att.main.url;
      const pair = [prevAtt.main, att.main];
      const fits = pair.every((a) => !preState(a) && (a.size ?? 0) <= MODEL_LIMIT);
      const e = fits ? autoModel(key, pair) : models.get(key);
      if (e?.status === "ready")
        return h("div", { class: "cmp" }, [prev, v].map((x, i) => h("div", { class: "cmp-side" }, h("span", { class: "side-l", text: label(x) }), modelStage(e, i, ""))));
      const stills = h("div", { class: "cmp" }, [[prev, prevAtt], [v, att]].map(([x, a]) => h("div", { class: "cmp-side" }, h("span", { class: "side-l", text: label(x) }), a.preview ? imageMedia(a.preview, a.title + ", preview still", "cmp:" + x.n) : h("div", { class: "no-still" }, icon("cube")))));
      return h(
        "div",
        {},
        stills,
        h(
          "div",
          { class: "cmp-actions" },
          e?.status === "loading"
            ? h("span", { class: "hint", role: "status", text: "Loading both 3D models" + (e.progress ? " · " + Math.round(e.progress * 100) + "%" + (e.size ? " of " + bytes(e.size) : "") : e.size ? " · " + bytes(e.size) : "…") })
            : !e && fits && !document.hidden
              ? h("button", { type: "button", class: "btn", "data-fk": "model-load", onclick: () => startModels(key, pair) }, icon("cube"), h("span", { text: "Load both 3D models" }), h("span", { class: "btn-sub", text: bytes(pair.reduce((n, a) => n + (a.size ?? 0), 0)) }))
              : null,
          e?.status === "error" || e?.status === "offline" ? [h("span", { class: "hint amber-text", text: e.error ?? "Reconnect to load." }), e.kind !== "limit" ? retryModel(key, pair) : null] : null,
          !fits ? h("span", { class: "hint", text: "One of these models can't be shown in 3D here." }) : null,
        ),
      );
    }
    const sideOf = (x, a) => {
      const body = a.pres === "group" ? groupMedia(a, "cmp:" + x.n) : a.pres === "image" ? imageMedia(a.main, a.title, "cmp:" + x.n) : a.pres === "audio" ? audioMedia(a, "cmp:" + x.n) : fileCard(a.main, "");
      return h("div", { class: "cmp-side" }, h("span", { class: "side-l", text: label(x) }), body);
    };
    return h("div", { class: "cmp" + (att.pres === "group" ? " cmp-group" : "") }, sideOf(prev, prevAtt), sideOf(v, att));
  }

  // ---------- page parts ----------

  function whyLine(run, wf, v) {
    if ((attemptNumber(run, v) ?? 1) < 2) return null;
    // The route that sent the run back: the latest earlier loop, or else the
    // visit that handed over to this one.
    // Only a step that chose among outcomes sent the work back; a step with a
    // single route just continues a cycle, which needs no explanation.
    const earlier = run.visits.filter((x) => x.n < v.n && !x.superseded && x.ended && x.next);
    const isLoop = (x) => wf?.edges.some((e) => e.from === x.step && e.to === x.next && e.loop);
    const sender = earlier.filter(isLoop).at(-1);
    if (!sender || !ctx.chosenOutcome(wf, sender)) return null;
    let note = null;
    if (sender.attachmentCount) {
      const d = descriptorsFor(run.id, sender);
      for (const a of d.list ?? []) {
        note = noteText(a);
        if (note) break;
      }
    }
    const first = note ? (/^.*?[.!?](\s|$)/.exec(note)?.[0] ?? note).trim().slice(0, 240) : null;
    return h(
      "p",
      { class: "why" },
      icon("loop"),
      h("span", {}, h("a", { href: visitHref(run.id, sender.n), text: ctx.stepTitle(wf, sender.step) }), " sent this back with ", h("span", { class: "outcome", text: sender.outcome }), first ? [": ", h("q", { text: first })] : "."),
    );
  }

  function stripTile(run, x, v) {
    const t = x.thumbnail ? thumb(x.thumbnail.url) : null;
    return h(
      "a",
      { class: "tile" + (x.superseded ? " superseded" : ""), "data-fk": "tile-" + x.n, href: visitHref(run.id, x.n), "aria-current": x === v ? "true" : undefined, "data-n": x.n, "aria-description": x.superseded ? "Replaced visit" : "Workflow step attempt" },
      t ? (t.status === "ok" ? h("img", { src: t.data, alt: "" }) : h("span", { class: "thumb-ph" + (t.status === "loading" ? " loading" : "") })) : null,
      h("span", { class: "a", text: x.superseded ? "Replaced" : String(attemptNumber(run, x)) }),
      h("span", { class: "o", text: tileNote(run, x) }),
    );
  }

  /** A tile's word: the outcome it chose, or whether it made or reviewed its result. */
  function tileNote(run, x) {
    const chosen = ctx.chosenOutcome(S().workflows[run.workflow], x);
    if (chosen) return chosen;
    if (!x.ended) return x.waiting?.processing && !ctx.isDecision(x.waiting) ? "processing" : x.waiting ? "waiting" : "open";
    const rel = x.attachmentCount ? headlineOf(descriptorsFor(run.id, x).list)?.relation : null;
    return rel ? { made: "made", reviewed: "reviewed", supplied: "supplied" }[rel] : "";
  }

  function attemptStrip(run, v) {
    const list = attemptsOf(run, v.step);
    if (list.length < 2) return null;
    const strip = h("nav", { class: "strip", "aria-label": "Attempts of " + ctx.stepTitle(S().workflows[run.workflow], v.step) }, h("div", { class: "strip-list" }, list.map((x) => stripTile(run, x, v))));
    strip.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const i = list.indexOf(v) + (e.key === "ArrowLeft" ? -1 : 1);
      if (list[i]) {
        e.preventDefault();
        ui.focusStrip = true;
        location.hash = visitHref(run.id, list[i].n);
      }
    });
    return strip;
  }

  // An approval or a wait with a review link is a decision the workflow asked
  // for. Other waits may be on anything, so they are stated, not addressed.
  function waitBanner(visit, where, run) {
    if (!visit?.waiting) return null;
    if (visit.decision && run) return decisionCard(visit, where, run);
    const decision = ctx.isDecision(visit.waiting);
    const processing = !decision && Boolean(visit.waiting.processing);
    const key = decision ? "decision" : processing ? "processing" : "waiting";
    const label = decision ? ctx.decisionLabel(visit.waiting) : processing ? "Processing" : "Waiting";
    return h(
      "div",
      { class: "wait-banner w-" + key, role: "region", "aria-label": label },
      h("span", { class: "wb-icon", "aria-hidden": "true" }, processing ? h("span", { class: "spinner-ring" }) : icon(decision ? "hand" : "clock")),
      h(
        "div",
        { class: "wait-text" },
        h("b", { text: label }),
        where ? h("span", { class: "hint" }, " in ", where) : null,
        h("p", { text: visit.waiting.reason }),
        processing ? h("span", { class: "w-time" }, "started ", time(visit.waiting.since)) : time(visit.waiting.since, decision ? "requested " : "began waiting "),
        // A decision without a tool of its own is answered here. One that
        // cannot be (the run moved on) goes to whoever holds the step.
        decision && !actionButton(visit.waiting.action) && !visit.decision
          ? h("p", { class: "wb-how" }, "Tell ", visit.owner ? h("b", { text: visit.owner }) : "the agent working on this run", visit.owner ? ", which holds this step," : "", " what you decide.")
          : null,
      ),
      decision ? actionButton(visit.waiting.action) : null,
      processing ? ctx.activityBar() : null,
    );
  }

  /**
   * A decision the person answers here: what is asked, the images it shows,
   * and the answers the step accepts, laid out as one card to read top down.
   */
  function decisionCard(visit, where, run) {
    const d = visit.decision;
    return h(
      "section",
      { class: "decision-card", "aria-label": "Decision needed" },
      h(
        "header",
        { class: "dc-head" },
        h("span", { class: "dc-pill" }, icon("hand"), "Decision needed"),
        h("span", { class: "hint" }, where ? h("span", {}, "in ", where, " · ") : null, time(visit.waiting.since, "asked ")),
      ),
      h("h2", { class: "dc-title", text: visit.waiting.reason }),
      d.question ? h("div", { class: "dc-question" }, ctx.prose(d.question)) : null,
      decisionForm(run, visit),
    );
  }

  /** A person's recorded answer, in their words. */
  function answerLine(v) {
    const a = v.answer;
    if (!a) return null;
    return h(
      "div",
      { class: "answer-line", role: "note" },
      h("span", { class: "wb-icon", "aria-hidden": "true" }, icon("hand")),
      h(
        "div",
        {},
        h("b", { text: "Answered: " + outcomeText(a.outcome) }),
        h("span", { class: "hint" }, " · ", a.via === "viewer" ? "in the viewer" : "passed on from " + (a.relay ?? "elsewhere"), " · ", time(a.at)),
        a.review ? h("ul", { class: "answer-review" }, a.review.items.map((i) => h("li", {}, h("b", { text: i.label }), " · ", h("span", { class: "v-" + i.verdict, text: i.verdictLabel }), i.comment ? h("span", { class: "hint", text: " — " + i.comment }) : null))) : null,
        a.words ? h("blockquote", { class: "answer-words", text: a.words }) : null,
        a.question ? h("details", { class: "answer-asked" }, h("summary", { text: "What was asked" }), h("div", { class: "dec-question" }, ctx.prose(a.question))) : null,
      ),
    );
  }

  // ---------- answering a decision ----------

  /** What a person chose and typed, kept across live refreshes until sent. */
  const drafts = new Map();
  const outcomeText = (name) => name.replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase());

  /** Send an answer for this visit; resolves to an error message, or null when recorded. */
  async function sendAnswer(run, visit, body) {
    try {
      const res = await fetch("/api/runs/" + run.id + "/visits/" + visit.n + "/answer", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Overmaind-Token": document.querySelector('meta[name="overmaind-token"]')?.content ?? "" },
        body: JSON.stringify({ ...body, asked: visit.decision.asked }),
      });
      const out = await res.json().catch(() => ({}));
      return res.ok ? null : out.message || "The answer could not be recorded.";
    } catch {
      return "The viewer could not be reached. Try again.";
    }
  }

  /**
   * An extension's review: the person judges each published item, and the
   * extension turns those verdicts into the step's outcome.
   */
  function reviewForm(run, visit) {
    const d = visit.decision;
    const r = d.review;
    if (r.unavailable)
      return h("p", { class: "dec-error" }, "This step asks for a ", h("b", { text: r.kind }), " review, but no enabled extension offers it here. Enable the extension, or tell ", visit.owner ? h("b", { text: visit.owner }) : "the agent working on this run", " what you decide.");
    const key = run.id + "/" + visit.n + "@" + d.asked;
    const draft = drafts.get(key) ?? { verdicts: {}, comments: {}, words: "", state: "idle", error: null };
    drafts.set(key, draft);
    const groups = [];
    const rows = r.items.map((item) => {
      const group = h(
        "div",
        { class: "dec-choices compact", role: "radiogroup", "aria-label": "Verdict on " + item.label },
        r.verdicts.map((v) => {
          const b = h("button", { type: "button", class: "dec-choice v-" + v.name, role: "radio", "aria-checked": "false" }, h("b", { text: v.label }));
          b.dataset.verdict = v.name;
          b.addEventListener("click", () => {
            draft.verdicts[item.id] = v.name;
            draft.error = null;
            sync();
          });
          return b;
        }),
      );
      group.dataset.item = item.id;
      groups.push(group);
      const comment = h("input", { type: "text", class: "dec-comment", maxlength: "2000", placeholder: "Comment on " + item.label + " (optional)", "aria-label": "Comment on " + item.label });
      comment.value = draft.comments[item.id] ?? "";
      comment.addEventListener("input", () => (draft.comments[item.id] = comment.value));
      const look = /^audio\//.test(item.mediaType ?? "")
        ? h("div", { class: "dec-item-look audio" }, playerFor(item, item.label, "review"))
        : item.preview
        ? h("button", { type: "button", class: "dec-item-look", "aria-label": "Enlarge " + item.label, onclick: () => ctx.lightbox(/^image\//.test(item.mediaType ?? "") ? item.url : item.preview, item.label) }, h("img", { src: item.preview, alt: item.label, loading: "lazy" }))
        : h("a", { class: "dec-item-look file", href: item.url, target: "_blank", rel: "noopener", title: "Open " + item.label }, icon("external"));
      return h("li", { class: "dec-item" + (/^audio\//.test(item.mediaType ?? "") ? " audio" : "") }, look, h("div", { class: "dec-item-body" }, h("b", { text: item.label }), item.title && item.title !== item.label ? h("span", { class: "hint", text: item.title }) : null, group, comment));
    });
    const words = h("textarea", { class: "dec-words", id: "dec-words-" + visit.n, rows: "2", maxlength: "4000", placeholder: "Anything the next step should know" });
    words.value = draft.words;
    words.addEventListener("input", () => (draft.words = words.value));
    const send = h("button", { type: "submit", class: "btn primary dc-send" }, h("span"));
    const error = h("p", { class: "dec-error", role: "alert" });
    const sync = () => {
      const sending = draft.state === "sending";
      for (const g of groups)
        for (const b of g.children) {
          const on = draft.verdicts[g.dataset.item] === b.dataset.verdict;
          b.classList.toggle("on", on);
          b.setAttribute("aria-checked", String(on));
          b.disabled = sending;
        }
      const judged = r.items.filter((i) => draft.verdicts[i.id]).length;
      send.disabled = sending || judged < r.items.length;
      send.firstChild.textContent = sending ? "Sending…" : judged < r.items.length ? "Judge every item · " + judged + " of " + r.items.length : "Send review";
      error.textContent = draft.error ?? "";
      error.hidden = !draft.error;
    };
    const form = h(
      "form",
      { class: "decision review", "aria-label": r.label },
      h("h3", { class: "dc-section" }, r.label, h("span", { class: "hint", text: " · " + (r.items.length === 1 ? "1 item" : r.items.length + " items") })),
      h("ul", { class: "dec-items" }, rows),
      h("label", { class: "dc-label", for: words.id }, "Overall note ", h("span", { class: "hint", text: "optional · the next step receives it" })),
      words,
      error,
      h("div", { class: "dc-actions" }, send),
    );
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (send.disabled) return;
      draft.state = "sending";
      draft.error = null;
      sync();
      const items = r.items.map((i) => ({ id: i.id, verdict: draft.verdicts[i.id], ...(draft.comments[i.id]?.trim() && { comment: draft.comments[i.id].trim() }) }));
      const failed = await sendAnswer(run, visit, { review: { items }, words: draft.words.trim() || undefined });
      if (failed) {
        draft.state = "idle";
        draft.error = failed;
        if (form.isConnected) sync();
      } else drafts.delete(key);
      ctx.refresh();
    });
    sync();
    return form;
  }

  function decisionForm(run, visit) {
    const d = visit.decision;
    if (d.review) return reviewForm(run, visit);
    const key = run.id + "/" + visit.n + "@" + d.asked;
    const draft = drafts.get(key) ?? { sending: null, words: "", error: null, focus: null };
    drafts.set(key, draft);
    const words = h("textarea", { class: "dec-words", id: "dec-words-" + visit.n, rows: "3", maxlength: "4000", placeholder: "Anything the next step should know" });
    words.value = draft.words;
    words.addEventListener("input", () => {
      draft.words = words.value;
      draft.focus = [words.selectionStart, words.selectionEnd];
    });
    words.addEventListener("focus", () => (draft.focus = [words.selectionStart, words.selectionEnd]));
    words.addEventListener("blur", () => setTimeout(() => {
      if (document.activeElement !== words && words.isConnected) draft.focus = null;
    }));
    const error = h("p", { class: "dec-error", role: "alert" });
    // Each answer is its own button: the first the step lists leads, the
    // rest sit beside it, and what each means is written under it.
    const buttons = d.outcomes.map((o, i) => {
      const b = h("button", { type: "button", class: "btn dc-answer " + (i === 0 ? "primary" : "secondary"), "aria-label": "Answer " + outcomeText(o.name) + (o.note ? ". " + o.note : "") }, h("span", { text: outcomeText(o.name) }));
      b.dataset.outcome = o.name;
      b.addEventListener("click", async () => {
        if (draft.sending) return;
        draft.sending = o.name;
        draft.error = null;
        sync();
        const failed = await sendAnswer(run, visit, { outcome: o.name, words: draft.words.trim() || undefined });
        draft.sending = null;
        if (failed) {
          draft.error = failed;
          if (b.isConnected) sync();
        } else drafts.delete(key);
        ctx.refresh();
      });
      return h("div", { class: "dc-option" }, b, o.note ? h("span", { class: "dc-note", text: o.note }) : null);
    });
    // The visit page redraws only when the run changes, so the form keeps
    // itself in step while an answer is on its way.
    const sync = () => {
      for (const wrap of buttons) {
        const b = wrap.firstChild;
        b.disabled = Boolean(draft.sending);
        b.firstChild.textContent = draft.sending === b.dataset.outcome ? "Sending…" : outcomeText(b.dataset.outcome);
      }
      words.disabled = Boolean(draft.sending);
      error.textContent = draft.error ?? "";
      error.hidden = !draft.error;
    };
    const form = h(
      "form",
      { class: "decision", "aria-label": "Answer this decision" },
      h("label", { class: "dc-label", for: words.id }, "Note ", h("span", { class: "hint", text: "optional · the next step receives it" })),
      words,
      error,
      h("div", { class: "dc-actions", role: "group", "aria-label": "Your answer" }, buttons),
    );
    form.addEventListener("submit", (e) => e.preventDefault());
    sync();
    // A live refresh rebuilds this form; put the cursor back where it was.
    if (draft.focus)
      queueMicrotask(() => {
        if (!words.isConnected) return;
        words.focus({ preventScroll: true });
        words.setSelectionRange(...draft.focus);
      });
    return form;
  }

  /** Who holds an open step, or that no one does. Waits have their banner. */
  function claimLine(run, v) {
    if (v.ended || v.superseded || v.waiting) return null;
    const w = ctx.visitWork(run, v);
    if (w.key === "decision" || w.key === "waiting") return null;
    return h(
      "div",
      { class: "claim-line w-" + w.key, role: "status" },
      h("span", { class: "now-dot w-" + w.key, "aria-hidden": "true" }),
      h("div", {}, h("b", { text: w.label }), w.detail && !w.many ? h("span", { class: "hint", text: " · " + w.detail }) : null),
      ctx.workTime(w),
    );
  }

  function actionButton(action) {
    if (!action || typeof action.url !== "string") return null;
    const label = typeof action.label === "string" && action.label.trim() ? action.label.trim() : "Open review";
    if (action.url.startsWith("#/")) return h("a", { class: "btn action", href: action.url }, h("span", { text: label }), icon("next"));
    const url = externalUrl(action.url);
    if (!url) return null;
    return h("a", { class: "btn action", href: url, target: "_blank", rel: "noopener noreferrer", title: "Opens " + new URL(url).host + " in a new tab" }, h("span", { text: label }), icon("external"));
  }

  function toolAction(atts) {
    const withTool = atts.filter((a) => a.toolUrl);
    if (!withTool.length) return null;
    return h(
      "div",
      { class: "actions" },
      withTool.map((a) => h("a", { class: "btn", href: a.toolUrl, target: "_blank", rel: "noopener noreferrer", title: "Opens this record's revision in a new tab" }, h("span", { text: "Open in " + (a.tool ?? new URL(a.toolUrl).host) + (withTool.length > 1 ? " · " + a.title : "") }), icon("external"))),
    );
  }

  function metadataDownload(run, v, atts) {
    const data = {
      run: run.id,
      visit: v.n,
      step: v.step,
      attachments: atts.map((a) => ({
        type: a.type,
        label: a.label,
        title: a.title,
        relation: a.relation,
        record: a.record,
        artifacts: a.artifacts.map((x) => ({ slot: x.slot, role: x.role, label: x.label, name: x.name, mediaType: x.mediaType, size: x.size, digest: x.digest, state: x.state })),
      })),
    };
    const link = h("a", { class: "link-button", download: "visit-" + v.n + "-attachments.json", text: "Download these details (JSON)" });
    link.addEventListener("click", () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      link.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    });
    return link;
  }

  function stage(run, v, d) {
    const list = d.list ?? [];
    const att = list.find((a) => a.id === ui.stage) ?? headlineOf(list);
    if (!att) {
      if (d.status === "loading") return h("section", { class: "stage" }, unavailable(null, "loading"));
      if (d.status === "error")
        return h("section", { class: "stage" }, h("div", { class: "unavail" }, h("b", { text: d.offline ? "Reconnect to load" : "Attachments couldn't be loaded" }), h("button", { type: "button", class: "secondary small", text: "Try again", onclick: () => retryDescriptors(run.id, v) })));
      return null;
    }
    const prev = previousAttempt(run, v);
    let compare = null;
    let reason = null;
    if (prev && !v.superseded) {
      const pd = prev.attachmentCount ? descriptorsFor(run.id, prev) : { status: "ok", list: [] };
      const pa = pd.status === "ok" ? pairFor(att, pd.list) : null;
      const n = attemptNumber(run, prev);
      if (pd.status === "loading") reason = "Loading attempt " + n + "…";
      else if (!pa) reason = "Attempt " + n + " has no " + att.label.toLowerCase() + " to compare.";
      else if (pa.id === att.id) reason = "Attempt " + n + " shows this same result.";
      else if (preState(pa.main) || preState(att.main)) reason = "One side's stored file is unavailable.";
      else if (pa.pres !== att.pres || att.pres === "file") reason = "These attachments can't be shown side by side.";
      else compare = pa;
      const on = ui.compare && compare;
      return h(
        "section",
        { class: "stage", "aria-label": att.title },
        h(
          "div",
          { class: "cap" },
          h("div", { class: "cap-text" }, h("b", { text: att.title }), h("span", { class: "hint", text: describe(att) })),
          att.relation !== "made" ? [relTag(att.relation), madeLink(att, { run, v })] : null,
          h("span", { class: "grow" }),
          compare
            ? h(
                "div",
                { class: "seg", role: "group", "aria-label": "Compare attempts" },
                h("button", { type: "button", "data-fk": "single", "aria-pressed": String(!on), text: "Attempt " + attemptNumber(run, v), onclick: () => ((ui.compare = false), changed()) }),
                h("button", { type: "button", "data-fk": "compare", "aria-pressed": String(Boolean(on)), text: "Compare with " + n, onclick: () => ((ui.compare = true), changed()) }),
              )
            : null,
        ),
        on ? compareView(run, v, att, prev, compare) : media(att, "stage"),
        !on ? stageNote(att) : null,
        !on ? extraFiles(att) : null,
      );
    }
    return h(
      "section",
      { class: "stage", "aria-label": att.title },
      h("div", { class: "cap" }, h("div", { class: "cap-text" }, h("b", { text: att.title }), h("span", { class: "hint", text: describe(att) })), att.relation !== "made" ? [relTag(att.relation), h("span", { class: "grow" }), madeLink(att, { run, v })] : null),
      media(att, "stage"),
      stageNote(att),
      extraFiles(att),
    );
  }

  function stageNote(att) {
    const n = noteText(att);
    return n ? h("div", { class: "note-line" }, h("b", { text: "Note" }), " ", n) : null;
  }

  /** Called runs as a gallery of what each one published. */
  function childGrid(run, v) {
    const kids = (v.children ?? []).map(ctx.runById).filter(Boolean);
    if (!kids.length) return null;
    const work = new Map(kids.map((k) => [k, ctx.runWork(k)]));
    const counts = new Map([["all", kids.length]]);
    for (const w of work.values()) counts.set(w.key, (counts.get(w.key) ?? 0) + 1);
    const shown = kids.filter((k) => ui.filter === "all" || work.get(k).key === ui.filter);
    const kinds = [...counts.keys()].filter((k) => k !== "all");
    const NAMES = { finished: "Finished", decision: "Decision requested", released: "Released", waiting: "Waiting", processing: "Processing", blocked: "Blocked", unclaimed: "Unclaimed", claimed: "Claimed", automatic: "Automatic", idle: "Other" };
    const fb = (id) => h("button", { type: "button", "data-fk": "filter-" + id, "aria-pressed": String(ui.filter === id), onclick: () => ((ui.filter = id), changed()), text: (id === "all" ? "All" : NAMES[id]) + " " + counts.get(id) });
    const tile = (k) => {
      const { src, target } = resultOf(k) ?? {};
      const t = src ? thumb(src.thumbnail.url) : null;
      const w = work.get(k);
      const name = ctx.runName(k);
      const short = name.startsWith(v.title + " · ") ? name.slice(v.title.length + 3) : name;
      return h(
        "a",
        { class: "kid w-" + w.key, href: target ? visitHref(target.run, target.n) : "#/run/" + k.id },
        h("span", { class: "kid-media" }, t ? (t.status === "ok" ? h("img", { src: t.data, alt: src.thumbnail.label ?? "" }) : h("span", { class: "kid-ph" + (t.status === "loading" ? " loading" : "") })) : h("span", { class: "kid-ph none", text: "Nothing published yet" })),
        h("span", { class: "k" }, h("b", { text: short }), h("span", { class: "kid-w" }, h("span", { class: "now-dot w-" + w.key, "aria-hidden": "true" }), h("span", { text: w.key === "finished" ? src?.thumbnail.label ?? "Finished" : w.label }))),
      );
    };
    // One called run is this visit's work itself: show where it is and what
    // it needs, with its action, instead of a one-tile gallery.
    if (kids.length === 1) return soloChild(kids[0], kids[0].visits.some((x) => !x.superseded && x.thumbnail) ? tile(kids[0]) : null, resultOf(kids[0]));
    return h(
      "section",
      { class: "kids-wrap", "aria-label": "Called runs" },
      h(
        "div",
        { class: "toolbar" },
        h("h2", { class: "label", text: (counts.get("finished") ?? 0) + " of " + kids.length + " returned" }),
        h("span", { class: "grow" }),
        kinds.length > 1 ? h("div", { class: "filters", role: "group", "aria-label": "Filter called runs" }, fb("all"), kinds.map(fb)) : null,
      ),
      h("div", { class: "kids" }, shown.map(tile)),
    );
  }

  /** The newest result a called run published, and the visit that holds it. */
  function resultOf(k) {
    const src = [...k.visits].reverse().find((x) => !x.superseded && x.thumbnail);
    if (!src) return null;
    return { src, label: src.thumbnail.label, target: src.thumbnail.from ?? { run: k.id, n: src.n } };
  }

  function soloChild(k, media, res) {
    const open = ctx.frontier(k);
    const w = ctx.runWork(k);
    const f = open[0];
    // A returned call is summed up by what it produced: name it and open it.
    if (!f && res && w.key === "finished") {
      return h(
        "section",
        { class: "solo w-" + w.key, "aria-label": "Called run" },
        media,
        h(
          "div",
          { class: "solo-body" },
          h("p", { class: "solo-state" }, h("span", { class: "now-dot w-" + w.key, "aria-hidden": "true" }), h("b", { text: w.label }), ctx.workTime(w) ? [" · ", ctx.workTime(w)] : null),
          h("p", { class: "solo-where", text: res.label }),
          h(
            "div",
            { class: "solo-act" },
            h("a", { class: "btn", href: visitHref(res.target.run, res.target.n) }, h("span", { text: "Open result" }), icon("next")),
            h("a", { class: "btn ghost", href: "#/run/" + k.id }, h("span", { text: "Open the run" })),
          ),
        ),
      );
    }
    return h(
      "section",
      { class: "solo w-" + w.key + (w.key === "processing" ? " has-activity" : ""), "aria-label": "Called run" },
      media,
      h(
        "div",
        { class: "solo-body" },
        h("p", { class: "solo-state" }, h("span", { class: "now-dot w-" + w.key, "aria-hidden": "true" }), h("b", { text: w.label }), ctx.workTime(w) ? [" · ", ctx.workTime(w)] : null),
        f ? h("p", { class: "solo-where", text: (f.run.id === k.id ? "" : ctx.runName(f.run) + " › ") + f.visit.title }) : null,
        w.detail && !w.many ? h("p", { class: "solo-why", text: w.detail }) : null,
        h("div", { class: "solo-act" }, w.action ? actionButton(w.action) : null, h("a", { class: "btn" + (w.action ? " ghost" : ""), href: f ? visitHref(f.run.id, f.visit.n) : "#/run/" + k.id }, h("span", { text: f ? "Open this step" : "Open the run" }), icon("next"))),
      ),
      w.key === "processing" ? ctx.activityBar() : null,
    );
  }

  function otherAttachments(run, v, list, staged) {
    const others = list.filter((a) => a !== staged);
    if (!others.length) return null;
    const groups = ["made", "supplied", "reviewed"].map((rel) => [rel, others.filter((a) => a.relation === rel)]).filter(([, l]) => l.length);
    return groups.map(([rel, l]) => [
      h("h2", { class: "label", text: GROUP_HEADING[rel] }),
      h(
        "div",
        { class: "att-list" },
        l.map((a) => {
          const still = a.pres === "image" ? a.main : a.pres === "model" ? a.preview : a.pres === "group" ? a.main : null;
          const show = () => ((ui.stage = a.id), (ui.compare = false), changed(), document.querySelector(".stagecol")?.scrollTo({ top: 0, behavior: "smooth" }));
          return h(
            "div",
            { class: "attcard" },
            a.pres !== "file"
              ? h("button", { type: "button", class: "att-show", onclick: show, "aria-label": "Show " + a.title + " on the stage" }, still && !preState(still) ? imageMedia(still, "", "side") : h("span", { class: "att-ic", text: formatOf(a.main) }), h("span", { class: "att-t" }, h("b", { text: a.title }), h("span", { class: "hint", text: describe(a) })))
              : h("div", { class: "att-show static" }, h("span", { class: "att-ic", text: formatOf(a.main) }), h("span", { class: "att-t" }, h("b", { text: a.title }), h("span", { class: "hint", text: describe(a) })), download(a.main)),
            a.relation !== "made" ? madeLink(a, { run, v }) : null,
          );
        }),
      ),
    ]);
  }

  // Where an ended visit led. Its outcome is named only when the step chose
  // among several.
  function outcomeBlock(run, wf, v) {
    if (!v.ended) return null;
    const next = v.next && v.next !== "@end" ? h("button", { type: "button", class: "link-button", text: ctx.stepTitle(wf, v.next), onclick: () => ctx.backToRun(run.id, v.next) }) : h("span", { text: "End" });
    const chosen = ctx.chosenOutcome(wf, v);
    // What the outcome means, as the author describes it.
    const note = chosen ? wf?.steps.find((x) => x.id === v.step)?.outcomeNotes?.[chosen] : null;
    return h(
      "div",
      { class: "outcome-block" },
      h("span", { class: "label", text: chosen ? "Outcome" : "Then" }),
      h("p", {}, chosen ? [h("span", { class: "outcome", text: chosen }), h("span", { class: "arrow", text: " → " })] : null, next),
      note ? h("p", { class: "note" }, ...plainCode(note)) : null,
    );
  }

  function facts(run, wf, v, list) {
    const labels = list.filter((a) => a.labels.length);
    return disclose(
      "visit-facts",
      "Details",
      h(
        "dl",
        { class: "facts" },
        labels.map((a) => [h("dt", { text: a.label }), h("dd", { text: a.labels.join(" · ") })]),
        h("dt", { text: v.ended ? "Took" : "Open for" }),
        h("dd", { text: span(v.started, v.ended) }),
        h("dt", { text: "Began" }),
        h("dd", {}, time(v.started)),
        v.owner ? [h("dt", { text: v.ended ? "Held by" : "Claimed by" }), h("dd", {}, v.owner, v.claimedSince && !v.ended ? [" · ", time(v.claimedSince)] : null)] : null,
        v.released ? [h("dt", { text: "Released by" }), h("dd", {}, v.released.from, " · ", time(v.released.at))] : null,
        v.waits && !v.waiting ? [h("dt", { text: "Waited" }), h("dd", { text: plural(v.waits, "time") })] : null,
        v.checkFailures ? [h("dt", { text: "Check failed" }), h("dd", { text: plural(v.checkFailures, "time") })] : null,
        run.parent ? [h("dt", { text: "Workflow" }), h("dd", { text: S().workflows[run.workflow]?.title ?? run.workflow })] : null,
        h("dt", { text: "Visit" }),
        h("dd", { class: "mono", text: "#" + v.n }),
      ),
    );
  }

  function technical(run, v, list) {
    if (!list.length) return null;
    return disclose(
      "visit-tech",
      "Technical details",
      [
        h(
          "dl",
          { class: "facts" },
          list.map((a) => [
            h("dt", { text: a.title }),
            h(
              "dd",
              {},
              h("div", { class: "mono", text: a.type + (a.record ? " · " + a.record : "") }),
              a.artifacts.map((x) => h("div", { class: "mono faint", text: [x.slot, x.role, x.mediaType, bytes(x.size), x.digest, x.state !== "available" ? x.state : null].filter(Boolean).join(" · ") })),
              !a.toolUrl ? h("div", { class: "faint", text: "No tool link for this record from this viewer." }) : null,
            ),
          ]),
        ),
        metadataDownload(run, v, list),
      ],
      { cls: "tech" },
    );
  }

  function header(run, wf, v, el) {
    const titleFocused = document.activeElement?.tagName === "H1" && el.contains(document.activeElement);
    const path = ctx.chain(run);
    const crumbs = h("nav", { class: "crumbs", "aria-label": "Breadcrumb" }, h("a", { href: "#/runs", text: "Runs" }));
    path.forEach((r) => crumbs.append(h("span", { class: "sep", "aria-hidden": "true", text: "/" }), h("a", { href: "#/run/" + r.id, text: ctx.runName(r) })));
    const list = attemptsOf(run, v.step);
    const i = list.indexOf(v);
    const total = attemptTotal(run, v.step);
    const arrow = (dir) => {
      const to = list[i + dir];
      const label = dir < 0 ? "Previous attempt" : "Next attempt";
      return to ? h("a", { class: "icon-button", href: visitHref(run.id, to.n), "aria-label": label, title: label }, icon(dir < 0 ? "back" : "next")) : h("span", { class: "icon-button disabled", "aria-hidden": "true" }, icon(dir < 0 ? "back" : "next"));
    };
    const statusChip = v.superseded ? chip("superseded") : null;
    // Inside a called run, the caller's title says what this is; the step
    // title says where in that run it is.
    const title = run.parent ? ctx.runName(run) : ctx.stepTitle(wf, v.step);
    const step = wf?.steps.find((x) => x.id === v.step);
    el.replaceChildren(
      ctx.backLink(crumbs),
      h(
        "div",
        { class: "title-row visit-title" },
        h(
          "div",
          { class: "visit-name" },
          h("h1", { text: title }),
          // A reused workflow's step names are its own; say whose they are.
          // A named call keeps its calling stage here, since its name took the title.
          run.parent ? h("p", { class: "visit-step" }, h("span", { class: "visit-wf", text: (named(run) && run.callTitle && run.callTitle !== title ? run.callTitle + " · " : "") + (wf?.title ?? run.workflow) + " › " }), h("span", { text: ctx.stepTitle(wf, v.step) })) : null,
          // A call's page explains what the calling step is for.
          !run.parent && step?.call && step.summary ? h("p", { class: "visit-step", text: step.summary }) : null,
        ),
        statusChip,
        h("span", { class: "grow" }),
        total > 1 || v.superseded
          ? h("div", { class: "attempt-nav" }, arrow(-1), h("span", { class: "att-of", text: v.superseded ? "Replaced" : "Attempt " + attemptNumber(run, v) + " of " + total }), arrow(1))
          : null,
      ),
    );
    if (titleFocused) {
      const t = el.querySelector("h1");
      t.tabIndex = -1;
      t.focus({ preventScroll: true });
    }
    document.title = title + " · " + (v.superseded ? "replaced" : "attempt " + attemptNumber(run, v)) + " · overmAInd";
  }

  let lastSig = null;
  /** Render the visit page into the mounted frame. */
  function render(mounted, runId, n) {
    const sess = S();
    const run = ctx.runById(runId);
    const v = run?.visits.find((x) => x.n === n);
    const key = runId + "/" + n;
    if (ui.key !== key) {
      const sameStep = ui.key && run && ui.key.startsWith(runId + "/") && run.visits.find((x) => x.n === Number(ui.key.split("/")[1]))?.step === v?.step;
      Object.assign(ui, { key, compare: sameStep ? ui.compare : false, stage: null, filter: "all", interact: false });
      lastSig = null;
    }
    if (!run || !v) {
      mounted.head.replaceChildren(ctx.backLink(h("nav", { class: "crumbs", "aria-label": "Breadcrumb" }, h("a", { href: "#/runs", text: "Runs" }), run ? [h("span", { class: "sep", "aria-hidden": "true", text: "/" }), h("a", { href: "#/run/" + run.id, text: ctx.runName(run) })] : null)));
      mounted.main.replaceChildren(h("div", { class: "notice" }, h("h2", { text: "Visit not found" }), h("p", { text: "This run has no visit #" + n + "." }), run ? h("a", { class: "btn", href: "#/run/" + run.id, text: "Back to the run" }) : h("a", { class: "btn", href: "#/runs", text: "All runs" })));
      mounted.side.replaceChildren();
      return;
    }
    const wf = sess.workflows[run.workflow];
    const d = descriptorsFor(run.id, v);
    const sig = JSON.stringify([version, v, attemptsOf(run, v.step).map((x) => [x.n, x.outcome, x.ended, x.attachmentCount, x.thumbnail?.url, x.superseded]), (v.children ?? []).map((id) => { const k = ctx.runById(id); return k && [k.status, k.visits.length, k.visits.at(-1)?.thumbnail?.url, ctx.runWork(k).label]; }), ctx.statusOf(run), ui, narrow(), ctx.state.showSuperseded]);
    if (sig === lastSig && mounted.main.isConnected) return;
    lastSig = sig;
    header(run, wf, v, mounted.head);
    shownModels = new Set();
    const list = d.list ?? [];
    const staged = list.find((a) => a.id === ui.stage) ?? headlineOf(list);
    const main = [waitBanner(v, null, run), answerLine(v), claimLine(run, v), whyLine(run, wf, v), stage(run, v, d), attemptStrip(run, v), childGrid(run, v)];
    const side = [
      outcomeBlock(run, wf, v),
      otherAttachments(run, v, list, staged),
      list.some((a) => a.toolUrl) ? toolAction(list) : null,
      facts(run, wf, v, list),
      technical(run, v, list),
    ];
    const top = mounted.main.scrollTop;
    const sideTop = mounted.side.scrollTop;
    // Live refreshes replace these nodes; keep keyboard focus where it was.
    const active = document.activeElement;
    const fk = active && (mounted.main.contains(active) || mounted.side.contains(active)) ? active.dataset?.fk : null;
    // A visit that published nothing reads like a timeline row: one column.
    const bare = !list.length && d.status === "ok" && !(v.children ?? []).length;
    mounted.main.parentElement.classList.toggle("bare", bare);
    if (narrow() || bare) {
      mounted.main.replaceChildren(...main.flat(Infinity).filter(Boolean), h("div", { class: "side-stack" }, ...side.flat(Infinity).filter(Boolean)));
      mounted.side.replaceChildren();
    } else {
      mounted.main.replaceChildren(...main.flat(Infinity).filter(Boolean));
      mounted.side.replaceChildren(...side.flat(Infinity).filter(Boolean));
    }
    mounted.main.scrollTop = top;
    mounted.side.scrollTop = sideTop;
    settleModels();
    if (fk && !mounted.main.contains(document.activeElement) && !mounted.side.contains(document.activeElement)) (mounted.main.querySelector('[data-fk="' + fk + '"]') ?? mounted.side.querySelector('[data-fk="' + fk + '"]'))?.focus({ preventScroll: true });
    if (ui.focusStrip) {
      ui.focusStrip = false;
      mounted.main.querySelector('.strip [aria-current="true"]')?.focus({ preventScroll: true });
    }
  }

  return {
    render,
    actionButton,
    waitBanner,
    questionMedia,
    thumb,
    attemptNumber,
    retryOffline,
    /** Leaving a visit page: release WebGL contexts and decoded media. */
    leave() {
      disposeModels();
      images.clear();
      texts.clear();
      ui.key = null;
      lastSig = null;
    },
    /** Leaving a run tree: forget everything that belonged to it. */
    forget() {
      disposeModels();
      images.clear();
      texts.clear();
      descriptors.clear();
      thumbs.clear();
      ui.key = null;
      lastSig = null;
    },
  };
}

function unionBounds(list) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const b of list)
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], b.min[i]);
      max[i] = Math.max(max[i], b.max[i]);
    }
  const center = min.map((x, i) => (x + max[i]) / 2);
  return { min, max, center, radius: Math.max(1e-6, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2) };
}
