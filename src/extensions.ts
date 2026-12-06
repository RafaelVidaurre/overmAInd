import {
  constants,
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fields, requireThat } from "./model.js";

const configFile = ".overmaind/extensions.json";
const configLimit = 256 * 1024;

export function projectPath(root: string, value: unknown): string {
  requireThat(
    typeof value === "string" &&
      value.length > 0 &&
      !isAbsolute(value) &&
      !value.includes("\\") &&
      !value.split("/").includes(".."),
    "Expected a project-relative path.",
  );
  const path = resolve(root, value);
  requireThat(
    path !== root && isWithin(root, path),
    "Path must be inside the project.",
  );
  return path;
}

export function isWithin(root: string, path: string) {
  const part = relative(root, path);
  return (
    part !== "" &&
    part !== ".." &&
    !part.startsWith(".." + sep) &&
    !isAbsolute(part)
  );
}

// Compare the opened descriptor to the contained path before reading. Opening
// in nonblocking mode also avoids hanging on FIFOs before we can fstat them.
export function readContained(root: string, path: string, limit: number) {
  requireThat(
    isWithin(root, path) && realpathSync(path) === path,
    "File must be inside its root without symlinks.",
  );
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    const resolved = realpathSync(path);
    const current = statSync(resolved);
    requireThat(
      resolved === path &&
        stat.dev === current.dev &&
        stat.ino === current.ino &&
        stat.isFile() &&
        stat.size <= limit,
      "Expected a contained regular file within the size budget.",
    );
    const bytes = Buffer.alloc(stat.size);
    for (let offset = 0; offset < bytes.length; ) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, offset);
      requireThat(n > 0, "File changed during import.");
      offset += n;
    }
    const after = fstatSync(fd);
    requireThat(
      stat.size === after.size && stat.ctimeMs === after.ctimeMs,
      "File changed during import.",
    );
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function strings(value: unknown, name: string) {
  requireThat(
    Array.isArray(value) &&
      value.length <= 128 &&
      value.every((x) => typeof x === "string"),
    "Expected a string list for " + name + ".",
  );
  return value as string[];
}

function configDocument(root: string, file: string) {
  const path = join(root, file);
  if (!existsSync(path)) return {};
  const doc: unknown = JSON.parse(
    readContained(root, path, configLimit).toString("utf8"),
  );
  requireThat(
    fields(doc) && doc.version === 1,
    "Unsupported extension registry version.",
  );
  return doc;
}

function readConfig(root: string) {
  const doc = configDocument(root, configFile);
  const local = configDocument(root, ".overmaind/extensions.local.json");
  return {
    enabled: strings(doc.enabled ?? [], "enabled"),
    exportRoots: strings(doc.exportRoots ?? [], "exportRoots").map((p) =>
      projectPath(root, p),
    ),
    toolOrigins: [
      ...strings(doc.toolOrigins ?? [], "toolOrigins"),
      ...strings(local.toolOrigins ?? [], "toolOrigins"),
    ],
  };
}

function toolUrl(origins: readonly string[], value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    /[\s\x00-\x1f]/.test(value)
  )
    return;
  const url = URL.parse(value);
  if (
    url &&
    ["https:", "http:"].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    origins.includes(url.origin)
  )
    return url.href;
}

export function allowedToolUrl(
  root: string,
  value: unknown,
): string | undefined {
  try {
    return toolUrl(readConfig(root).toolOrigins, value);
  } catch {
    return undefined;
  }
}

export function shortText(value: unknown, field: string, max = 200): string {
  requireThat(
    typeof value === "string" &&
      value.trim().length > 0 &&
      value.length <= max &&
      !/[\x00-\x1f\x7f]/.test(value),
    "Expected bounded text for " + field + ".",
  );
  return value;
}

function identifier(value: unknown) {
  return typeof value === "string" && /^[a-z][a-z0-9-]{0,62}$/.test(value);
}

export function registry(root: string) {
  const config = readConfig(root);
  const types = new Map<string, { label: string; presentations: string[] }>();
  const extensions: string[] = [];
  const diagnostics: string[] = [];
  for (const file of config.enabled) {
    const doc: unknown = JSON.parse(
      readContained(root, projectPath(root, file), configLimit).toString(
        "utf8",
      ),
    );
    requireThat(
      fields(doc) && typeof doc.id === "string" && identifier(doc.id),
      "Invalid extension ID in " + file,
    );
    requireThat(
      !extensions.includes(doc.id),
      "Duplicate extension ID: " + doc.id,
    );
    extensions.push(doc.id);
    if (doc.version !== 1) {
      diagnostics.push("Unsupported manifest version in " + file);
      continue;
    }
    requireThat(
      fields(doc.capabilities),
      "Expected extension capabilities in " + file,
    );
    for (const [cap, contribution] of Object.entries(doc.capabilities)) {
      if (cap !== "visit-results/v1") {
        diagnostics.push("Unsupported capability " + cap + " in " + file);
        continue;
      }
      requireThat(
        fields(contribution) && fields(contribution.types),
        "Expected visit result types in " + file,
      );
      for (const [name, def] of Object.entries(contribution.types)) {
        requireThat(
          identifier(name) && fields(def),
          "Invalid result type in " + file,
        );
        const label = shortText(def.label, "label");
        const presentations = strings(def.presentations, "presentations");
        types.set(doc.id + "/" + name, { label, presentations });
      }
    }
  }
  return { ...config, extensions, types, diagnostics };
}
