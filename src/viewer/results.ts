import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  Problem,
  type PublicationRef,
  type Session,
  type Visit,
} from "../model.js";
import { allowedToolUrl } from "../extensions.js";
import type { Publication } from "../publications.js";

const publicId = (receipt: string) =>
  createHash("sha256")
    .update("visit-result:" + receipt)
    .digest("hex");
const prefix = (run: string, n: number) =>
  `/api/runs/${run}/visits/${n}/attachments`;

function metadata(db: DatabaseSync, receipt: string): Publication | undefined {
  const row = db
    .prepare("SELECT body FROM publications WHERE receipt = ?")
    .get(receipt);
  return row && JSON.parse(String(row.body));
}

export function previewFor(
  db: DatabaseSync,
  run: string,
  n: number,
  visit: Visit,
) {
  if (!visit.publications?.length) return;
  const query = db.prepare(
    "SELECT json_extract(body, '$.title') AS title FROM publications WHERE receipt = ? AND thumbnail IS NOT NULL",
  );
  for (const { receipt } of [...visit.publications].reverse()) {
    const row = query.get(receipt);
    if (row)
      return {
        url: prefix(run, n) + "/" + publicId(receipt) + "/thumbnail",
        label: String(row.title),
        from: { run, n },
      };
  }
}

export function descriptors(
  db: DatabaseSync,
  project: string,
  run: string,
  n: number,
  refs: PublicationRef[],
  session: Session,
) {
  const sources = new Map<string, { run: string; n: number } | null>();
  for (const child of Object.values(session.runs)) {
    for (const [index, visit] of child.visits.entries()) {
      if (visit.superseded) continue;
      for (const p of visit.publications ?? []) {
        if (p.relation === "made")
          sources.set(
            p.receipt,
            sources.has(p.receipt) ? null : { run: child.id, n: index + 1 },
          );
      }
    }
  }
  return refs.flatMap(({ receipt, relation }) => {
    const data = metadata(db, receipt);
    if (!data) return [];
    const id = publicId(receipt);
    return [
      {
        id,
        type: data.type,
        record: data.record,
        label: data.label,
        title: data.title,
        relation,
        from:
          relation === "made" ? undefined : (sources.get(receipt) ?? undefined),
        toolUrl: data.toolUrl
          ? allowedToolUrl(project, data.toolUrl)
          : undefined,
        artifacts: data.artifacts.map((file, i) => ({
          slot: file.slot,
          role: file.role,
          label: file.label,
          mediaType: file.mediaType,
          size: file.size,
          digest: "sha256:" + file.sha256,
          url: prefix(run, n) + "/" + id + "/" + i + "/content",
        })),
      },
    ];
  });
}

export interface Content {
  mediaType: string;
  size: number;
  bytes?: Buffer;
  range?: { start: number; end: number };
  unsatisfied?: true;
}

function readRange(range: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return;
  const start = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]));
  const end =
    match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start <= end &&
    start < size
  )
    return { start, end };
}

// A range request must also refer to the recorded revision. Remember successful
// checks for this read-only connection until another writer commits.
const verified = new WeakMap<
  DatabaseSync,
  { version: number; digests: Set<string> }
>();
function verifiedBytes(
  db: DatabaseSync,
  digest: string,
  start: number,
  length: number,
) {
  const version = Number(db.prepare("PRAGMA data_version").get()?.data_version);
  let snapshot = verified.get(db);
  if (!snapshot || snapshot.version !== version) {
    snapshot = { version, digests: new Set<string>() };
    verified.set(db, snapshot);
  }
  if (!snapshot.digests.has(digest)) {
    const row = db
      .prepare("SELECT bytes FROM publication_blobs WHERE sha256 = ?")
      .get(digest)!;
    const source = row.bytes as Uint8Array;
    const bytes = Buffer.from(
      source.buffer,
      source.byteOffset,
      source.byteLength,
    );
    if (createHash("sha256").update(bytes).digest("hex") !== digest)
      throw new Problem(
        "DAMAGED_PUBLICATION",
        "These bytes no longer match the recorded file.",
      );
    if (snapshot.digests.size >= 256) snapshot.digests.clear();
    snapshot.digests.add(digest);
    return bytes.subarray(start, start + length);
  }
  const bytes = db
    .prepare(
      "SELECT substr(bytes, ?, ?) AS bytes FROM publication_blobs WHERE sha256 = ?",
    )
    .get(start + 1, length, digest)!.bytes as Uint8Array;
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Resolve membership before looking up bytes. The browser never supplies a digest or local path. */
export function artifactContent(
  db: DatabaseSync,
  refs: PublicationRef[],
  id: string,
  slot: number | "thumbnail",
  head: boolean,
  requested?: string,
): Content | undefined {
  const ref = refs.find(({ receipt }) => publicId(receipt) === id);
  if (!ref) return;
  if (slot === "thumbnail") {
    const row = db
      .prepare(
        "SELECT length(thumbnail) AS size" +
          (head ? "" : ", thumbnail AS bytes") +
          " FROM publications WHERE receipt = ? AND thumbnail IS NOT NULL",
      )
      .get(ref.receipt);
    if (row)
      return {
        mediaType: "image/webp",
        size: Number(row.size),
        bytes: head ? undefined : Buffer.from(row.bytes as Uint8Array),
      };
    return;
  }
  const file = metadata(db, ref.receipt)?.artifacts[slot];
  if (!file) return;
  const row = db
    .prepare(
      "SELECT length(bytes) AS size FROM publication_blobs WHERE sha256 = ?",
    )
    .get(file.sha256);
  if (!row) return;
  if (row.size !== file.size)
    throw new Problem(
      "DAMAGED_PUBLICATION",
      "The stored file size has changed.",
    );
  const { size, mediaType } = file;
  const range = requested ? readRange(requested, size) : undefined;
  if (requested && !range) return { size, mediaType, unsatisfied: true };
  const bytes = head
    ? undefined
    : verifiedBytes(
        db,
        file.sha256,
        range?.start ?? 0,
        range ? range.end - range.start + 1 : size,
      );
  return { size, mediaType, bytes, range };
}
