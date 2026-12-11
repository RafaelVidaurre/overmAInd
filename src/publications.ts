import { createHash } from "node:crypto";
import { resolve as resolvePath } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  allowedToolUrl,
  isWithin,
  projectPath,
  readContained,
  registry,
  shortText,
} from "./extensions.js";
import { createThumbnail } from "./thumbnails.js";
import {
  digest,
  fields,
  Problem,
  requireThat,
  type PublicationRef,
  type Visit,
} from "./model.js";

/** A publication's ID in the viewer: stable, and never the private receipt. */
export const publicId = (receipt: string) =>
  createHash("sha256")
    .update("visit-result:" + receipt)
    .digest("hex");

export function publicationMetadata(db: DatabaseSync, receipt: string): Publication | undefined {
  const row = db
    .prepare("SELECT body FROM publications WHERE receipt = ?")
    .get(receipt);
  return row && JSON.parse(String(row.body));
}

const MiB = 1024 * 1024;
const maximumFile = 50 * MiB;
const maximumTotal = 64 * MiB;

export interface Artifact {
  role: string;
  slot: string;
  label: string;
  mediaType: string;
  sha256: string;
  size: number;
}

export interface Publication {
  type: string;
  record: string;
  title: string;
  label: string;
  toolUrl?: string;
  artifacts: Artifact[];
}

async function publicMediaType(
  type: unknown,
  bytes: Buffer,
  presentations: string[],
) {
  const size = bytes.length;
  const supports = (kind: string) => presentations.includes(kind);
  const isPng = bytes
    .subarray(0, 8)
    .equals(Buffer.from("89504e470d0a1a0a", "hex"));
  const isJpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const isWebp =
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP";
  if (type === "image/png" || type === "image/jpeg" || type === "image/webp") {
    requireThat(
      type === "image/png" ? isPng : type === "image/jpeg" ? isJpeg : isWebp,
      "Image signature does not match the declared format.",
    );
    if (supports("image") && size <= 20 * MiB) {
      try {
        const { default: sharp } = await import("sharp");
        const image = await sharp(bytes, {
          limitInputPixels: 24_000_000,
        }).metadata();
        if (
          image.width &&
          image.height &&
          image.width * image.height * (image.pages ?? 1) <= 24_000_000
        )
          return type;
      } catch {
        // Preserve the immutable source as a download when inline decoding is unsafe.
      }
    }
  }
  if (type === "audio/wav" || type === "audio/mpeg" || type === "audio/ogg") {
    const isWav =
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WAVE";
    const isMpeg =
      bytes.toString("ascii", 0, 3) === "ID3" ||
      (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0);
    const isOgg = bytes.toString("ascii", 0, 4) === "OggS";
    requireThat(
      type === "audio/wav" ? isWav : type === "audio/mpeg" ? isMpeg : isOgg,
      "Audio signature does not match the declared format.",
    );
    // The browser plays these natively; the size keeps playback responsive.
    if (supports("audio") && size <= 25 * MiB) return type;
  }
  if (type === "video/mp4" || type === "video/webm") {
    const isMp4 = bytes.toString("ascii", 4, 8) === "ftyp";
    const isWebm = bytes.subarray(0, 4).equals(Buffer.from("1a45dfa3", "hex"));
    requireThat(
      type === "video/mp4" ? isMp4 : isWebm,
      "Video signature does not match the declared format.",
    );
    // The browser plays these natively, seeking by byte range.
    if (supports("video") && size <= maximumFile) return type;
  }
  if (type === "text/plain" && supports("text") && size <= 64 * 1024) {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return type;
  }
  if (type === "model/gltf-binary" && supports("model")) {
    requireThat(
      bytes.length >= 20 &&
        bytes.toString("ascii", 0, 4) === "glTF" &&
        bytes.readUInt32LE(4) === 2 &&
        bytes.readUInt32LE(8) === size &&
        bytes.readUInt32LE(16) === 0x4e4f534a,
      "Invalid GLB header.",
    );
    const jsonLength = bytes.readUInt32LE(12);
    requireThat(
      jsonLength <= 4 * MiB && jsonLength <= size - 20,
      "Invalid or oversized GLB metadata.",
    );
    const doc: unknown = JSON.parse(
      bytes.toString("utf8", 20, 20 + jsonLength),
    );
    requireThat(
      fields(doc) && fields(doc.asset) && doc.asset.version === "2.0",
      "Expected a glTF 2.0 model.",
    );
    // The host renderer accepts a self-contained model. Models with resource
    // references can still be downloaded explicitly.
    if (
      !["buffers", "images"].some(
        (k) =>
          Array.isArray(doc[k]) &&
          doc[k].some((entry: unknown) => fields(entry) && "uri" in entry),
      )
    )
      return type;
  }
  return "application/octet-stream";
}

export async function preparePublication(root: string, input: unknown) {
  requireThat(fields(input), "Expected a publication manifest.");
  const reg = registry(root);
  const type = shortText(input.type, "type");
  const definition = reg.types.get(type);
  requireThat(
    definition,
    "Enable the extension declaring result type " + type + ".",
  );
  const record = shortText(input.record, "record", 320);
  const title = shortText(input.title, "title");
  const toolUrl =
    input.toolUrl === undefined
      ? undefined
      : allowedToolUrl(root, input.toolUrl);
  requireThat(
    input.toolUrl === undefined || toolUrl,
    "Tool link must use a configured tool origin.",
  );
  requireThat(
    Array.isArray(input.artifacts) &&
      input.artifacts.length > 0 &&
      input.artifacts.length <= 16,
    "A publication needs between one and sixteen artifacts.",
  );
  const artifacts: Artifact[] = [];
  const blobs = new Map<string, Buffer>();
  let total = 0;
  for (const [index, raw] of input.artifacts.entries()) {
    requireThat(fields(raw), "Expected an artifact descriptor.");
    const role = shortText(raw.role, "role", 64);
    const slot = shortText(raw.slot ?? role, "slot", 64);
    requireThat(
      !artifacts.some((a) => a.role === role && a.slot === slot),
      "Duplicate artifact slot and role.",
    );
    const label = shortText(raw.label ?? slot, "label");
    const path = projectPath(root, raw.file);
    requireThat(
      reg.exportRoots.some((base) => isWithin(base, path)),
      "Artifact must be inside a configured export root.",
    );
    const bytes = readContained(
      root,
      path,
      Math.min(maximumFile, maximumTotal - total),
    );
    total += bytes.length;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    requireThat(
      sha256 === raw.sha256,
      "Digest differs for artifact " + (index + 1) + ".",
    );
    if (raw.size !== undefined)
      requireThat(raw.size === bytes.length, "Artifact size differs.");
    const mediaType = await publicMediaType(
      shortText(raw.mediaType, "mediaType", 128),
      bytes,
      definition.presentations,
    );
    artifacts.push({
      slot,
      role,
      label,
      sha256,
      size: bytes.length,
      mediaType,
    });
    blobs.set(sha256, bytes);
  }
  const body: Publication = {
    type,
    record,
    title,
    label: definition.label,
    ...(toolUrl && { toolUrl }),
    artifacts,
  };
  const raster = artifacts.filter((a) => a.mediaType.startsWith("image/"));
  const preview =
    raster.find((a) => a.role === "preview") ??
    raster.find((a) => a.role === "primary") ??
    raster[0];
  const thumbnail = preview
    ? await createThumbnail(blobs.get(preview.sha256)!, preview.mediaType)
    : undefined;
  return { body, receipt: digest(body), blobs, thumbnail };
}

export type Prepared = Awaited<ReturnType<typeof preparePublication>>;

export function savePublication(db: DatabaseSync, p: Prepared) {
  const { receipt, body, blobs, thumbnail } = p;
  const existing = db
    .prepare("SELECT receipt FROM publications WHERE type=? AND record=?")
    .get(body.type, body.record);
  requireThat(
    !existing || existing.receipt === receipt,
    "This record revision already has a different publication.",
  );
  db.prepare(
    `INSERT INTO publications(receipt,type,record,body,thumbnail,staged_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(receipt) DO UPDATE SET staged_at=excluded.staged_at`,
  ).run(
    receipt,
    body.type,
    body.record,
    JSON.stringify(body),
    thumbnail ?? null,
    new Date().toISOString(),
  );
  if (!existing) {
    const blob = db.prepare(
      "INSERT OR IGNORE INTO publication_blobs(sha256,bytes) VALUES(?,?)",
    );
    const file = db.prepare(
      "INSERT INTO publication_files(receipt,sha256) VALUES(?,?)",
    );
    for (const [id, bytes] of blobs) {
      blob.run(id, bytes);
      file.run(receipt, id);
    }
  }
  return { receipt, artifactCount: body.artifacts.length };
}

export function publicationRef(
  receipt: unknown,
  relation: unknown,
): PublicationRef | undefined {
  if (receipt === undefined && relation === undefined) return;
  requireThat(
    typeof receipt === "string" && /^[a-f0-9]{64}$/.test(receipt),
    "Expected a staged publication receipt.",
  );
  requireThat(
    relation === undefined ||
      relation === "made" ||
      relation === "supplied" ||
      relation === "reviewed",
    "Expected relation made, supplied or reviewed.",
  );
  return { receipt, relation: relation ?? "made" };
}

export function verifyPublication(db: DatabaseSync, ref?: PublicationRef) {
  if (
    ref &&
    !db.prepare("SELECT 1 FROM publications WHERE receipt=?").get(ref.receipt)
  )
    throw new Problem(
      "UNKNOWN_PUBLICATION",
      "Stage this publication in the run's project before reporting it.",
    );
}

export function attach(visit: Visit, ref?: PublicationRef): boolean {
  if (!ref) return false;
  const entries = (visit.publications ??= []);
  if (entries.some((r) => r.receipt === ref.receipt && r.relation === ref.relation))
    return false;
  entries.push(ref);
  return true;
}

/** A question's illustrations are attachments, but only the other relations can be reviewed. */
export function reviewPublications(refs: readonly PublicationRef[], selected?: readonly string[]): string[] {
  const attached = new Set(refs.filter(ref => ref.relation !== "shown").map(ref => ref.receipt));
  if (!selected) return [...attached];
  for (const receipt of selected)
    requireThat(attached.has(receipt), "Review publications must be attached to this visit. Attach the staged receipt with --publication.");
  return [...new Set(selected)];
}

export function collectPublications(db: DatabaseSync) {
  const cutoff = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  db.prepare(
    `DELETE FROM publications WHERE staged_at < ? AND receipt NOT IN (
    SELECT DISTINCT json_extract(p.value, '$.receipt') FROM sessions s,
    json_each(s.body,'$.runs') r, json_each(r.value,'$.visits') v, json_each(v.value,'$.publications') p
  )`,
  ).run(cutoff);
  db.exec(
    "DELETE FROM publication_blobs WHERE sha256 NOT IN (SELECT sha256 FROM publication_files)",
  );
}

/** The built-in result type for images shown with a question; no extension is needed. */
export const FIGURE_TYPE = "overmaind/figure";
const FIGURE_LIMIT = 16;
const EXTERNAL = /^([a-z][a-z0-9+.-]*:|\/\/|#)/i;

/**
 * Publish the local files a question's Markdown shows, so the person sees
 * them where they decide. Each `![alt](path)` naming an image (PNG, JPEG,
 * WebP), a self-contained GLB model or audio (WAV, MP3, Ogg) in the project
 * becomes `![alt](figure:ID/fN)`; the files are one publication.
 * Paths are relative to `base`, the folder of the question file.
 */
export async function prepareFigures(root: string, markdown: string, base: string) {
  const { unified } = await import("unified");
  const { default: remarkParse } = await import("remark-parse");
  const { default: remarkGfm } = await import("remark-gfm");
  type Node = { type: string; url?: string; alt?: string | null; children?: Node[]; position?: { start: { offset?: number }; end: { offset?: number } } };
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown) as Node;
  const found: { start: number; end: number; alt: string; path: string }[] = [];
  const walk = (node: Node) => {
    node.children?.forEach(walk);
    if (node.type !== "image" || !node.url || EXTERNAL.test(node.url) || node.position?.start.offset === undefined) return;
    let path: string;
    try {
      path = resolvePath(base, decodeURI(node.url));
    } catch {
      return;
    }
    found.push({ start: node.position.start.offset, end: node.position.end.offset!, alt: node.alt ?? "", path });
  };
  walk(tree);
  if (!found.length) return { markdown };
  const slots = new Map<string, string>();
  const artifacts: Artifact[] = [];
  const blobs = new Map<string, Buffer>();
  let total = 0;
  for (const image of found) {
    if (slots.has(image.path)) continue;
    requireThat(slots.size < FIGURE_LIMIT, "A question can show at most " + FIGURE_LIMIT + " images.");
    requireThat(isWithin(root, image.path), "The question shows an image outside the project: " + image.path);
    const bytes = readContained(root, image.path, Math.min(maximumFile, maximumTotal - total));
    total += bytes.length;
    const ascii = (from: number, to: number) => bytes.toString("ascii", from, to);
    const declared =
      bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ? "image/png"
      : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? "image/jpeg"
      : ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP" ? "image/webp"
      : ascii(0, 4) === "glTF" ? "model/gltf-binary"
      : ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE" ? "audio/wav"
      : ascii(0, 4) === "OggS" ? "audio/ogg"
      : ascii(0, 3) === "ID3" || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0) ? "audio/mpeg"
      : ascii(4, 8) === "ftyp" ? "video/mp4"
      : bytes.subarray(0, 4).equals(Buffer.from("1a45dfa3", "hex")) ? "video/webm"
      : undefined;
    requireThat(declared, "The question shows a file that is not an image (PNG, JPEG, WebP), a GLB model, audio (WAV, MP3, Ogg) or video (MP4, WebM): " + image.path);
    // The same checks as any publication: the viewer must be able to draw it.
    const mediaType = await publicMediaType(declared, bytes, ["image", "model", "audio", "video"]);
    requireThat(mediaType === declared, "The question shows a file the viewer cannot display (too large, or a model that references other files): " + image.path);
    const slot = "f" + (slots.size + 1);
    slots.set(image.path, slot);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const name = image.path.split(/[\\/]/).pop()!;
    artifacts.push({ slot, role: "figure", label: shortText(image.alt.trim() || name, "label"), sha256, size: bytes.length, mediaType });
    blobs.set(sha256, bytes);
  }
  const record = "figures/" + digest({ artifacts }).slice(0, 32);
  const body: Publication = { type: FIGURE_TYPE, record, title: "Shown in the question", label: "Figure", artifacts };
  const receipt = digest(body);
  // A question asked again shows new images, so each reference names its publication.
  const owner = publicId(receipt).slice(0, 16);
  let out = markdown;
  for (const image of [...found].sort((a, b) => b.start - a.start)) {
    const alt = image.alt.replace(/[[\]\\]/g, "\\$&");
    out = out.slice(0, image.start) + "![" + alt + "](figure:" + owner + "/" + slots.get(image.path) + ")" + out.slice(image.end);
  }
  const still = artifacts.find((a) => a.mediaType.startsWith("image/"));
  const thumbnail = still ? await createThumbnail(blobs.get(still.sha256)!, still.mediaType) : undefined;
  return { markdown: out, prepared: { body, receipt, blobs, thumbnail } as Prepared };
}
