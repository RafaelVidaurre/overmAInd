// Visit pages and attachments.
//
// Disclosure follows docs/design/visit-results: the run overview carries
// counts and small thumbnails only; descriptors load when a visit or step is
// opened; raster and text bytes load when a visit page shows them; a model's
// GLB loads only after "Rotate in 3D". Artifact bytes are served no-store,
// so every decoded image, text and model is kept here and reused across live
// refreshes instead of being fetched again.

import { attachOrbitControls, createModelView, createOrbit, LIMITS, ModelError, parseGLB } from "/assets/model.js";
import { bytes, chip, clip, externalUrl, h, icon, localPath, narrow, plural, span, time } from "/assets/ui.js";

export const visitHref = (run, n) => "#/run/" + run + "/visit/" + n;

const RASTER_LIMIT = 20 * 1024 * 1024;
const TEXT_LIMIT = 64 * 1024;
const MODEL_LIMIT = LIMITS.bytes;
const RELATION = { made: "Made here", supplied: "Supplied", reviewed: "Reviewed here" };
const GROUP_HEADING = { made: "Also made here", supplied: "Supplied to this visit", reviewed: "Reviewed here" };

const isImage = (a) => /^image\/(png|jpeg|gif|webp|avif|bmp)$/i.test(a.mediaType ?? "");
const isModel = (a) => /^model\/gltf-binary$/i.test(a.mediaType ?? "") || /\.glb$/i.test(a.name ?? "");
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
  const fmt = att.pres === "group" ? att.images.length + " " + formatOf(m) : m ? formatOf(m) : "";
  const size = att.pres === "group" ? bytes(att.images.reduce((n, a) => n + (a.size ?? 0), 0)) : bytes(m?.size);
  return [att.label, fmt, size].filter(Boolean).join(" · ");
}

export function createVisits(ctx) {
  // ---------- caches ----------
  const descriptors = new Map(); // "run/n" -> {count, status, list}
  const texts = new Map(); // url -> {status, text, truncated}
  const images = new Map(); // placement|url -> {el, status}
  const thumbs = new Map(); // url -> {status, data}
  const models = new Map(); // key -> {status, progress, error, view, canvas, orbit, model}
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
    const res = await fetch(art.url, { cache: "no-store" });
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

  /**
   * Load and draw one or more models into canvases sharing one orbit.
   * `arts` is one artifact, or two for compare.
   */
  function startModels(key, arts) {
    let e = models.get(key);
    if (e && e.status !== "error" && e.status !== "offline") return e;
    const orbit = createOrbit();
    e = { status: "loading", progress: 0, error: null, orbit, canvases: [], views: [], controls: [], parsed: [] };
    models.set(key, e);
    changed();
    (async () => {
      try {
        const parsed = [];
        for (const art of arts) parsed.push(await parseGLB(await fetchModel(art, e)));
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

  function disposeModels() {
    for (const e of models.values()) for (const v of e.views ?? []) v.dispose();
    models.clear();
  }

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

  function madeLink(att) {
    if (!att.from) return null;
    const run = ctx.runById(att.from.run);
    const v = run?.visits.find((x) => x.n === att.from.n);
    const label = v && run ? "made in " + ctx.stepTitle(S().workflows[run.workflow], v.step) + " · " + attemptLabel(run, v) : "made in visit #" + att.from.n;
    return h("a", { class: "made-link", href: visitHref(att.from.run, att.from.n), onclick: (e) => e.stopPropagation() }, label + " ›");
  }

  function descLine(att) {
    return h("div", { class: "desc-line" }, relTag(att.relation), h("b", { text: att.title }), h("span", { class: "hint", text: describe(att) }), att.relation !== "made" ? madeLink(att) : null);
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
    return h("a", { class: "secondary small", href: art.url, download: art.name, rel: "noopener" }, icon("download"), h("span", { text: label + (art.size ? " · " + bytes(art.size) : "") }));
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
    const e = models.get(key);
    if (!e) {
      return h(
        "div",
        { class: "media model-idle" },
        stillOrCard,
        still ? h("span", { class: "hintbar", text: "Preview still" }) : null,
        h("button", { type: "button", class: "primary overlay-btn", "data-fk": "rotate", onclick: () => ((ui.interact = true), startModels(key, [art])) }, icon("cube"), h("span", { text: "Rotate in 3D · " + (bytes(art.size) || formatOf(art)) })),
      );
    }
    if (e.status === "loading")
      return h(
        "div",
        { class: "media model-idle" },
        stillOrCard,
        h("div", { class: "model-progress overlay-btn", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(Math.round(e.progress * 100)), "aria-label": "Loading model" }, progressFill(e.progress), h("span", { text: e.progress ? "Loading model · " + Math.round(e.progress * 100) + "%" : "Loading model…" })),
      );
    if (e.status === "offline") return h("div", { class: "media-stack" }, still, unavailable(art, "offline"));
    if (e.status === "error") {
      if (e.state === "pruned" || e.state === "damaged") return h("div", { class: "media-stack" }, still, unavailable(art, e.state));
      return h(
        "div",
        { class: "media-stack" },
        still ?? stillOrCard,
        h("div", { class: "note-line amber" }, h("b", { text: "This model couldn't be displayed: " }), e.error, still ? " The preview still is shown instead." : ""),
        h("div", { class: "note-line" }, download(art)),
      );
    }
    return modelStage(e, 0, att.title);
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
      if (coarse && !ui.interact) wrap.append(h("button", { type: "button", class: "secondary overlay-btn", text: "Tap to rotate", onclick: () => ((ui.interact = true), changed()) }));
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
      const e = models.get(key);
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
            ? h("span", { class: "hint", text: "Loading both models…" })
            : h("button", { type: "button", class: "secondary", onclick: () => ((ui.interact = true), startModels(key, [prevAtt.main, att.main])) }, icon("cube"), h("span", { text: "Rotate both in 3D · shared camera · " + bytes(prevAtt.main.size) + " + " + bytes(att.main.size) })),
          e?.status === "error" ? h("span", { class: "hint amber-text", text: e.error }) : null,
        ),
      );
    }
    const sideOf = (x, a) => {
      const body = a.pres === "group" ? groupMedia(a, "cmp:" + x.n) : a.pres === "image" ? imageMedia(a.main, a.title, "cmp:" + x.n) : fileCard(a.main, "");
      return h("div", { class: "cmp-side" }, h("span", { class: "side-l", text: label(x) }), body);
    };
    return h("div", { class: "cmp" + (att.pres === "group" ? " cmp-group" : "") }, sideOf(prev, prevAtt), sideOf(v, att));
  }

  // ---------- page parts ----------

  function whyLine(run, wf, v) {
    if ((attemptNumber(run, v) ?? 1) < 2) return null;
    // The route that sent the run back: the latest earlier loop, or else the
    // visit that handed over to this one.
    const earlier = run.visits.filter((x) => x.n < v.n && !x.superseded && x.ended && x.next);
    const isLoop = (x) => wf?.edges.some((e) => e.from === x.step && e.to === x.next && e.loop);
    const sender = earlier.filter(isLoop).at(-1) ?? earlier.filter((x) => x.next === v.step).at(-1);
    if (!sender) return null;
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
      h("b", { text: "Why this attempt · " }),
      h("a", { href: visitHref(run.id, sender.n), text: ctx.stepTitle(wf, sender.step) + " (" + attemptLabel(run, sender) + ")" }),
      sender.outcome && sender.outcome !== "done" ? [" reported ", h("span", { class: "outcome", text: sender.outcome })] : " looped back here",
      first ? [" — ", h("q", { text: first })] : null,
    );
  }

  function stripTile(run, x, v) {
    const t = x.thumbnail ? thumb(x.thumbnail.url) : null;
    return h(
      "a",
      { class: "tile" + (x.superseded ? " superseded" : ""), "data-fk": "tile-" + x.n, href: visitHref(run.id, x.n), "aria-current": x === v ? "true" : undefined, role: "listitem", "data-n": x.n },
      t ? (t.status === "ok" ? h("img", { src: t.data, alt: "" }) : h("span", { class: "thumb-ph" + (t.status === "loading" ? " loading" : "") })) : null,
      h("span", { class: "a", text: x.superseded ? "Replaced" : "Attempt " + attemptNumber(run, x) }),
      h("span", { class: "o", text: (x.outcome ?? (x.waiting ? "waiting" : x.ended ? "ended" : "in progress")) + " · #" + x.n }),
    );
  }

  function attemptStrip(run, v) {
    const list = attemptsOf(run, v.step);
    if (list.length < 2) return null;
    const strip = h("div", { class: "strip", role: "list", "aria-label": "Attempts of " + ctx.stepTitle(S().workflows[run.workflow], v.step) }, list.map((x) => stripTile(run, x, v)));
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

  function waitBanner(visit, where) {
    if (!visit?.waiting) return null;
    return h(
      "div",
      { class: "banner waiting wait-banner" },
      h("div", { class: "wait-text" }, h("b", { text: where ? "Waiting in " : "Waiting · " }), where ?? null, where ? h("b", { text: " · " }) : null, visit.waiting.reason, " ", time(visit.waiting.since, "since ")),
      actionButton(visit.waiting.action),
    );
  }

  function actionButton(action) {
    if (!action || typeof action.url !== "string") return null;
    const label = typeof action.label === "string" && action.label.trim() ? action.label.trim() : "Open review";
    if (action.url.startsWith("#/")) return h("a", { class: "primary action", href: action.url }, h("span", { text: label }), icon("next"));
    const url = externalUrl(action.url);
    if (!url) return null;
    return h("a", { class: "primary action", href: url, target: "_blank", rel: "noopener noreferrer" }, h("span", { text: label }), icon("external"));
  }

  function toolAction(atts) {
    const withTool = atts.filter((a) => a.toolUrl);
    if (!withTool.length) return null;
    return h(
      "div",
      { class: "actions" },
      withTool.map((a) => h("a", { class: "secondary", href: a.toolUrl, target: "_blank", rel: "noopener noreferrer", title: a.title }, h("span", { text: "Open in " + (a.tool ?? "tool") + (withTool.length > 1 ? " · " + a.title : "") }), icon("external"))),
      h("p", { class: "hint", text: "Opens that record's revision in its tool, in a new tab." }),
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
          relTag(att.relation),
          h("b", { text: att.title }),
          h("span", { class: "hint", text: describe(att) }),
          h("span", { class: "grow" }),
          h("button", {
            type: "button",
            class: "secondary small",
            "data-fk": "compare",
            "aria-pressed": String(Boolean(on)),
            disabled: compare ? undefined : true,
            title: reason ?? undefined,
            text: on ? "Comparing with attempt " + n : "Compare with attempt " + n,
            onclick: () => ((ui.compare = !ui.compare), changed()),
          }),
        ),
        on ? compareView(run, v, att, prev, compare) : media(att, "stage"),
        !compare && reason && !reason.startsWith("Loading") ? h("div", { class: "note-line", text: "Compare unavailable: " + reason }) : null,
        !on ? stageNote(att) : null,
        !on ? extraFiles(att) : null,
      );
    }
    return h(
      "section",
      { class: "stage", "aria-label": att.title },
      h("div", { class: "cap" }, relTag(att.relation), h("b", { text: att.title }), h("span", { class: "hint", text: describe(att) }), att.relation !== "made" ? madeLink(att) : null),
      media(att, "stage"),
      stageNote(att),
      extraFiles(att),
    );
  }

  function stageNote(att) {
    const n = noteText(att);
    return n ? h("div", { class: "note-line" }, h("b", { text: "Note · " }), n) : null;
  }

  function childGrid(run, v) {
    const kids = (v.children ?? []).map(ctx.runById).filter(Boolean);
    if (!kids.length) return null;
    const step = S().workflows[run.workflow]?.steps.find((x) => x.id === v.step);
    const forkNames = step?.kind === "fork" && step.forks.length === kids.length ? step.forks.map((f) => f.name) : null;
    const kstat = (k) => (k.status === "finished" ? "finished" : k.status === "waiting" ? "waiting" : k.status === "blocked" ? "blocked" : k.status === "cancelled" || k.status === "superseded" ? "other" : "active");
    const counts = { all: kids.length, finished: 0, active: 0, waiting: 0, blocked: 0, other: 0 };
    for (const k of kids) counts[kstat(k)]++;
    const shown = kids.filter((k) => ui.filter === "all" || kstat(k) === ui.filter);
    const fb = (id, label) => (counts[id] || id === "all" ? h("button", { type: "button", "data-fk": "filter-" + id, "aria-pressed": String(ui.filter === id), onclick: () => ((ui.filter = id), changed()), text: label + " " + counts[id] }) : null);
    const tile = (k, i) => {
      const visits = k.visits.filter((x) => !x.superseded);
      const src = [...visits].reverse().find((x) => x.thumbnail);
      const target = src?.thumbnail?.from ?? (src ? { run: k.id, n: src.n } : visits.at(-1) ? { run: k.id, n: visits.at(-1).n } : null);
      const t = src ? thumb(src.thumbnail.url) : null;
      const st = kstat(k);
      const live = st === "active";
      const total = visits.reduce((n, x) => n + (x.attachmentCount ?? 0), 0);
      const name = forkNames?.[i] ?? (S().workflows[k.workflow]?.title ?? k.workflow) + (kids.length > 1 && !forkNames ? " #" + (i + 1) : "");
      const srcRun = target ? ctx.runById(target.run) : null;
      const srcVisit = srcRun?.visits.find((x) => x.n === target.n);
      return h(
        "a",
        { class: "kid" + (live ? " kid-live" : ""), href: target ? visitHref(target.run, target.n) : "#/run/" + k.id },
        t ? (t.status === "ok" ? h("img", { src: t.data, alt: src.thumbnail.label ?? "" }) : h("span", { class: "kid-ph" + (t.status === "loading" ? " loading" : ""), text: t.status === "error" ? "Preview unavailable" : "" })) : h("span", { class: "kid-ph", text: "Nothing attached yet" }),
        h(
          "span",
          { class: "k" },
          h("b", { text: name }),
          h("span", { class: "k-row" }, chip(k.status === "finished" ? "finished" : st === "waiting" ? "waiting" : st === "blocked" ? "blocked" : st === "other" ? "superseded" : "active", st === "active" ? "In progress" : undefined), clip(total)),
          src ? h("span", { class: "hint", text: (src.thumbnail.label ? src.thumbnail.label + " · " : "") + (srcVisit && srcRun ? ctx.stepTitle(S().workflows[srcRun.workflow], srcVisit.step) + " " + attemptLabel(srcRun, srcVisit) : "") + (live ? " · in progress" : "") }) : null,
        ),
      );
    };
    return h(
      "section",
      { class: "kids-wrap", "aria-label": "Called runs" },
      h(
        "div",
        { class: "toolbar" },
        h("b", { text: counts.finished + " of " + kids.length + " returned" }),
        h("span", { class: "grow" }),
        h("div", { class: "filters", role: "group", "aria-label": "Filter called runs" }, fb("all", "All"), fb("finished", "Finished"), fb("active", "In progress"), fb("waiting", "Waiting"), fb("blocked", "Blocked")),
      ),
      h("p", { class: "hint", text: "Each tile shows what a called run published. It opens the visit that made it." }),
      h("div", { class: "kids" }, shown.map((k) => tile(k, kids.indexOf(k)))),
    );
  }

  function otherAttachments(run, v, list, staged) {
    const others = list.filter((a) => a !== staged);
    const groups = ["made", "supplied", "reviewed"].map((rel) => [rel, others.filter((a) => a.relation === rel)]).filter(([, l]) => l.length);
    return groups.map(([rel, l]) => [
      h("h3", { class: "section-label", text: GROUP_HEADING[rel] + " · " + l.length }),
      l.map((a) =>
        h(
          "div",
          { class: "attcard" },
          h("div", { class: "top" }, relTag(a.relation), h("b", { text: a.title })),
          h("span", { class: "hint", text: describe(a) }),
          a.pres === "image" ? imageMedia(a.main, a.title, "side") : a.pres === "model" && a.preview ? imageMedia(a.preview, a.title + ", preview still", "side") : a.pres === "group" ? imageMedia(a.main, a.title + " · " + a.main.label, "side") : null,
          h(
            "div",
            { class: "card-actions" },
            a.pres !== "file" ? h("button", { type: "button", class: "link-button", text: a.pres === "model" ? "Show on stage to rotate" : "Show on stage", onclick: () => ((ui.stage = a.id), (ui.compare = false), changed(), document.querySelector(".stagecol")?.scrollTo({ top: 0, behavior: "smooth" })) }) : download(a.main),
            a.relation !== "made" ? madeLink(a) : null,
          ),
        ),
      ),
    ]);
  }

  function facts(run, wf, v, list) {
    const labels = list.filter((a) => a.labels.length);
    const kids = (v.children ?? []).map(ctx.runById).filter(Boolean);
    return [
      h("h3", { class: "section-label", text: "Facts" }),
      h(
        "dl",
        { class: "facts" },
        h("dt", { text: "Outcome" }),
        h("dd", {}, v.ended ? [v.outcome ? h("span", { class: "outcome", text: v.outcome }) : "Done", " → ", v.next && v.next !== "@end" ? h("button", { type: "button", class: "link-button", text: ctx.stepTitle(wf, v.next), onclick: () => ctx.backToRun(run.id, v.next) }) : "End"] : v.waiting ? "Waiting" : v.children?.length ? "Following called runs" : "In progress"),
        labels.map((a) => [h("dt", { text: a.label }), h("dd", { text: a.labels.join(" · ") })]),
        h("dt", { text: v.ended ? "Took" : "Open for" }),
        h("dd", { text: span(v.started, v.ended) }),
        h("dt", { text: "Began" }),
        h("dd", {}, time(v.started)),
        v.owner ? [h("dt", { text: "Owner" }), h("dd", { text: v.owner })] : null,
        v.waits && !v.waiting ? [h("dt", { text: "Waited" }), h("dd", { text: plural(v.waits, "time") })] : null,
        v.checkFailures ? [h("dt", { text: "Check failed" }), h("dd", { text: plural(v.checkFailures, "time") })] : null,
        kids.length ? [h("dt", { text: "Called runs" }), h("dd", {}, h("div", { class: "links" }, ctx.kidLinks(v.children)))] : null,
      ),
    ];
  }

  function technical(run, v, list) {
    if (!list.length) return null;
    return h(
      "details",
      { class: "tech" },
      h("summary", { text: "Technical details" }),
      h(
        "dl",
        {},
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
    );
  }

  function header(run, wf, v, el) {
    const titleFocused = document.activeElement?.tagName === "H1" && el.contains(document.activeElement);
    const sess = S();
    const path = ctx.chain(run);
    const crumbs = h("nav", { class: "crumbs", "aria-label": "Visit path" });
    path.forEach((r, i) => {
      if (i) crumbs.append(h("span", { class: "sep", text: "›" }));
      crumbs.append(h("a", { href: "#/run/" + r.id, text: sess.workflows[r.workflow]?.title ?? r.workflow }));
    });
    crumbs.append(h("span", { class: "sep", text: "›" }), h("span", { "aria-current": "page", text: "visit #" + v.n }));
    const list = attemptsOf(run, v.step);
    const i = list.indexOf(v);
    const total = attemptTotal(run, v.step);
    const arrow = (dir) => {
      const to = list[i + dir];
      const label = dir < 0 ? "Previous attempt" : "Next attempt";
      return to ? h("a", { class: "icon-button", href: visitHref(run.id, to.n), "aria-label": label, title: label }, icon(dir < 0 ? "back" : "next")) : h("span", { class: "icon-button disabled", "aria-hidden": "true" }, icon(dir < 0 ? "back" : "next"));
    };
    const statusChip = v.superseded ? chip("superseded") : v.ended ? chip("plain", v.outcome ?? "done") : v.waiting ? chip("waiting") : chip(ctx.statusOf(run) === "blocked" ? "blocked" : "active", ctx.statusOf(run) === "blocked" ? "Blocked" : "In progress");
    el.replaceChildren(
      ...[
      crumbs,
      h(
        "div",
        { class: "title-row visit-title" },
        arrow(-1),
        h("h1", {}, ctx.stepTitle(wf, v.step), h("span", { class: "attempt", text: v.superseded ? " · replaced visit" : " · attempt " + attemptNumber(run, v) + (total > 1 ? " of " + total : "") })),
        arrow(1),
        statusChip,
      ),
      h(
        "p",
        { class: "meta" },
        h("span", { class: "mono", text: "visit #" + v.n }),
        h("span", { text: (v.ended ? "took " : "open ") + span(v.started, v.ended) }),
        v.owner ? h("span", { text: v.owner }) : null,
        time(v.started, "began "),
        clip(v.attachmentCount ?? 0),
      ),
      waitBanner(v),
      ].filter(Boolean),
    );
    if (titleFocused) {
      const t = el.querySelector("h1");
      t.tabIndex = -1;
      t.focus({ preventScroll: true });
    }
    document.title = ctx.stepTitle(wf, v.step) + " · " + (v.superseded ? "replaced" : "attempt " + attemptNumber(run, v)) + " · overmAInd";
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
      mounted.head.replaceChildren(h("nav", { class: "crumbs" }, run ? h("a", { href: "#/run/" + run.id, text: sess.workflows[run.workflow]?.title ?? "Run" }) : null));
      mounted.main.replaceChildren(h("div", { class: "notice" }, h("h2", { text: "Visit not found" }), h("p", { text: "This run has no visit #" + n + "." }), run ? h("a", { href: "#/run/" + run.id, text: "Back to the run" }) : h("a", { href: "#/", text: "Workflows and runs" })));
      mounted.side.replaceChildren();
      return;
    }
    const wf = sess.workflows[run.workflow];
    const d = descriptorsFor(run.id, v);
    const sig = JSON.stringify([version, v, attemptsOf(run, v.step).map((x) => [x.n, x.outcome, x.ended, x.attachmentCount, x.thumbnail?.url, x.superseded]), (v.children ?? []).map((id) => { const k = ctx.runById(id); return k && [k.status, k.visits.length, k.visits.at(-1)?.thumbnail?.url]; }), ctx.statusOf(run), ui, narrow(), ctx.state.showSuperseded]);
    if (sig === lastSig && mounted.main.isConnected) return;
    lastSig = sig;
    header(run, wf, v, mounted.head);
    const list = d.list ?? [];
    const staged = list.find((a) => a.id === ui.stage) ?? headlineOf(list);
    const main = [whyLine(run, wf, v), childGrid(run, v), stage(run, v, d), attemptStrip(run, v)];
    const side = [
      !narrow() ? h("button", { type: "button", class: "back-link", onclick: () => ctx.backToRun(run.id, v.step, v.n) }, icon("back"), h("span", { text: "Back to diagram" })) : null,
      otherAttachments(run, v, list, staged),
      facts(run, wf, v, list),
      list.some((a) => a.toolUrl) ? [h("h3", { class: "section-label", text: "Open elsewhere" }), toolAction(list)] : null,
      technical(run, v, list),
    ];
    const top = mounted.main.scrollTop;
    const sideTop = mounted.side.scrollTop;
    // Live refreshes replace these nodes; keep keyboard focus where it was.
    const active = document.activeElement;
    const fk = active && (mounted.main.contains(active) || mounted.side.contains(active)) ? active.dataset?.fk : null;
    // A visit that published nothing reads like today's visit row: one column.
    const bare = !list.length && d.status === "ok" && !(v.children ?? []).length;
    mounted.main.parentElement.classList.toggle("bare", bare);
    if (narrow() || bare) {
      mounted.main.replaceChildren(...main.flat(Infinity).filter(Boolean), ...side.flat(Infinity).filter(Boolean));
      mounted.side.replaceChildren();
    } else {
      mounted.main.replaceChildren(...main.flat(Infinity).filter(Boolean));
      mounted.side.replaceChildren(...side.flat(Infinity).filter(Boolean));
    }
    mounted.main.scrollTop = top;
    mounted.side.scrollTop = sideTop;
    if (fk && !mounted.main.contains(document.activeElement) && !mounted.side.contains(document.activeElement)) (mounted.main.querySelector('[data-fk="' + fk + '"]') ?? mounted.side.querySelector('[data-fk="' + fk + '"]'))?.focus({ preventScroll: true });
    if (ui.focusStrip) {
      ui.focusStrip = false;
      mounted.main.querySelector('.strip [aria-current="true"]')?.focus({ preventScroll: true });
    }
  }

  // ---------- step inspector (level 1) ----------

  /** Level-1 descriptions for a visit row: titles, type, size, relation. */
  function rowDescriptions(run, v) {
    if (!v.attachmentCount) return null;
    const d = descriptorsFor(run.id, v);
    if (d.status === "loading" && !d.list) return h("div", { class: "desc" }, h("span", { class: "hint", text: "Loading " + plural(v.attachmentCount, "attachment") + "…" }));
    if (d.status === "error") return h("div", { class: "desc" }, h("span", { class: "hint", text: "Attachments couldn't be loaded." }));
    return h("div", { class: "desc" }, (d.list ?? []).map(descLine));
  }

  function openAttemptButton(run, step) {
    const list = run.visits.filter((v) => v.step === step && !v.superseded);
    const latest = list.at(-1);
    if (!latest) return null;
    return h("a", { class: "primary open-attempt", href: visitHref(run.id, latest.n) }, h("span", { text: "Open attempt " + list.length + (list.length > 1 ? " of " + list.length : "") }), icon("next"));
  }

  return {
    render,
    rowDescriptions,
    openAttemptButton,
    actionButton,
    waitBanner,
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
