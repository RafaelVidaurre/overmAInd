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
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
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

/** A way of reviewing published items that an extension adds. */
export interface ReviewKind {
  label: string;
  /** From the most to the least favourable; a note says what choosing one does. */
  verdicts: { name: string; label: string; note?: string }[];
  /** Run in the project with the person's judgements; reports the step's outcome. */
  decide: string[];
  /** What one verdict covers: each published file, or each publication with its files as views of one item. */
  items: "files" | "publications";
}

export const REVIEWS = "reviews/v1";
export const SUPPORTED_CAPABILITIES = ["visit-results/v1", REVIEWS];

/**
 * Read one review kind from a manifest, or explain what is wrong with it.
 * Decide arguments that start with ./ or ../ name files beside the manifest,
 * so a tool can ship its manifest wherever the project keeps the tool.
 */
export function reviewKind(name: string, def: unknown, root: string, manifest: string): ReviewKind {
  requireThat(identifier(name) && fields(def), "Invalid review kind " + name + ".");
  const verdicts = def.verdicts;
  requireThat(
    Array.isArray(verdicts) && verdicts.length >= 2 && verdicts.length <= 6,
    "Review kind " + name + " needs two to six verdicts.",
  );
  const list = verdicts.map((v) => {
    requireThat(fields(v) && identifier(v.name), "Each verdict of " + name + " needs a name.");
    const label = shortText(v.label ?? v.name, "verdict label", 40);
    return v.note === undefined ? { name: v.name as string, label } : { name: v.name as string, label, note: shortText(v.note, "verdict note", 160) };
  });
  requireThat(new Set(list.map((v) => v.name)).size === list.length, "Verdicts of " + name + " repeat a name.");
  const decide = def.decide;
  requireThat(
    Array.isArray(decide) && decide.length > 0 && decide.length <= 32 && decide.every((a) => typeof a === "string" && a.length > 0 && a.length <= 1024),
    "Review kind " + name + " needs a decide command.",
  );
  const command = (decide as string[]).map((arg) => {
    if (!arg.startsWith("./") && !arg.startsWith("../")) return arg;
    const path = resolve(dirname(manifest), arg);
    requireThat(isWithin(root, path), "The decide command of " + name + " names a file outside the project.");
    return path;
  });
  requireThat(
    def.items === undefined || def.items === "files" || def.items === "publications",
    "The items of " + name + " are files or publications.",
  );
  return { label: shortText(def.label, "label", 80), verdicts: list, decide: command, items: def.items === "publications" ? "publications" : "files" };
}

export function registry(root: string) {
  const config = readConfig(root);
  const types = new Map<string, { label: string; presentations: string[] }>();
  const reviews = new Map<string, ReviewKind>();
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
      if (cap === REVIEWS) {
        requireThat(fields(contribution) && fields(contribution.kinds), "Expected review kinds in " + file);
        for (const [name, def] of Object.entries(contribution.kinds))
          reviews.set(doc.id + "/" + name, reviewKind(name, def, root, projectPath(root, file)));
        continue;
      }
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
  return { ...config, extensions, types, reviews, diagnostics };
}

/** A capability as a person reads it, with what this extension contributes. */
export interface CapabilityView {
  name: string;
  supported: boolean;
  types: { id: string; label: string; presentations: string[] }[];
  reviews?: { id: string; label: string; verdicts: string[] }[];
}

/** One enabled extension as a person reads it. Problems never hide the others. */
export interface ExtensionView {
  file: string;
  id: string | null;
  title: string | null;
  description: string | null;
  capabilities: CapabilityView[];
  problems: string[];
}

export interface ExtensionsView {
  extensions: ExtensionView[];
  toolOrigins: { origin: string; scope: "project" | "machine" }[];
  exportRoots: string[];
  problems: string[];
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const optionalText = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() && value.length <= max && !/[\x00-\x09\x0b-\x1f\x7f]/.test(value)
    ? value.trim()
    : null;

/**
 * What the project has enabled, read for display. Unlike `registry`, which
 * refuses an invalid setup outright, this reports each problem beside the
 * extension it belongs to so the rest stay visible.
 */
export function describeExtensions(root: string): ExtensionsView {
  const view: ExtensionsView = { extensions: [], toolOrigins: [], exportRoots: [], problems: [] };
  let doc: Record<string, unknown>, local: Record<string, unknown>;
  try {
    doc = configDocument(root, configFile);
  } catch (error) {
    view.problems.push(configFile + ": " + message(error));
    doc = {};
  }
  try {
    local = configDocument(root, ".overmaind/extensions.local.json");
  } catch (error) {
    view.problems.push(".overmaind/extensions.local.json: " + message(error));
    local = {};
  }
  const list = (value: unknown, name: string) => {
    try {
      return strings(value ?? [], name);
    } catch (error) {
      view.problems.push(message(error));
      return [];
    }
  };
  for (const origin of list(doc.toolOrigins, "toolOrigins")) view.toolOrigins.push({ origin, scope: "project" });
  for (const origin of list(local.toolOrigins, "toolOrigins")) view.toolOrigins.push({ origin, scope: "machine" });
  for (const dir of list(doc.exportRoots, "exportRoots")) {
    try {
      projectPath(root, dir);
      view.exportRoots.push(dir);
    } catch (error) {
      view.problems.push(dir + ": " + message(error));
    }
  }
  const seen = new Set<string>();
  for (const file of list(doc.enabled, "enabled")) {
    const ext: ExtensionView = { file, id: null, title: null, description: null, capabilities: [], problems: [] };
    view.extensions.push(ext);
    let manifest: unknown;
    try {
      manifest = JSON.parse(readContained(root, projectPath(root, file), configLimit).toString("utf8"));
    } catch (error) {
      const code = (error as { code?: string }).code;
      ext.problems.push(
        error instanceof SyntaxError
          ? "The manifest is not valid JSON."
          : code === "ENOENT"
            ? "The manifest file does not exist."
            : code
              ? "The manifest file cannot be read (" + code + ")."
              : message(error),
      );
      continue;
    }
    if (!fields(manifest)) {
      ext.problems.push("The manifest is not a JSON object.");
      continue;
    }
    if (!identifier(manifest.id)) ext.problems.push("The manifest has no valid id.");
    else if (seen.has(manifest.id as string)) ext.problems.push("Another enabled extension already uses the id " + manifest.id + ".");
    else {
      ext.id = manifest.id as string;
      seen.add(ext.id);
    }
    ext.title = optionalText(manifest.title, 80);
    ext.description = optionalText(manifest.description, 600);
    if (manifest.version !== 1) {
      ext.problems.push("This overmaind does not support manifest version " + String(manifest.version) + ".");
      continue;
    }
    if (!fields(manifest.capabilities)) {
      ext.problems.push("The manifest declares no capabilities.");
      continue;
    }
    for (const [name, contribution] of Object.entries(manifest.capabilities)) {
      const cap: CapabilityView = { name, supported: SUPPORTED_CAPABILITIES.includes(name), types: [] };
      ext.capabilities.push(cap);
      if (!cap.supported) {
        ext.problems.push("This overmaind does not support the capability " + name + ".");
        continue;
      }
      if (name === REVIEWS) {
        cap.reviews = [];
        if (!fields(contribution) || !fields(contribution.kinds)) {
          ext.problems.push(name + " lists no review kinds.");
          continue;
        }
        for (const [kind, def] of Object.entries(contribution.kinds)) {
          try {
            const k = reviewKind(kind, def, root, projectPath(root, file));
            cap.reviews.push({ id: (ext.id ?? "?") + "/" + kind, label: k.label, verdicts: k.verdicts.map((v) => v.label) });
          } catch (error) {
            ext.problems.push(message(error));
          }
        }
        continue;
      }
      if (!fields(contribution) || !fields(contribution.types)) {
        ext.problems.push(name + " lists no result types.");
        continue;
      }
      for (const [type, def] of Object.entries(contribution.types)) {
        try {
          requireThat(identifier(type) && fields(def), "Invalid result type " + type + ".");
          cap.types.push({
            id: (ext.id ?? "?") + "/" + type,
            label: shortText(def.label, "label"),
            presentations: strings(def.presentations, "presentations"),
          });
        } catch (error) {
          ext.problems.push(message(error));
        }
      }
    }
  }
  return view;
}
