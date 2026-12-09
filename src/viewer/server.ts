import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { isIP } from "node:net";
import { Problem } from "../model.js";
import { WorkflowCatalog } from "./catalog.js";
import { ProjectRuns } from "./reader.js";
import { projectInfo } from "./project-info.js";
import { describeExtensions } from "../extensions.js";

const ASSETS = new URL("../../assets/viewer/", import.meta.url);
const TYPES: Record<string, string> = {
  "index.html": "text/html; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
  "graph.js": "text/javascript; charset=utf-8",
  "ui.js": "text/javascript; charset=utf-8",
  "visit.js": "text/javascript; charset=utf-8",
  "model.js": "text/javascript; charset=utf-8",
  "app.css": "text/css; charset=utf-8",
  "icon.svg": "image/svg+xml",
};
const ATTACHMENT_ROUTE = /^\/api\/runs\/([a-f0-9-]+)\/visits\/([1-9]\d*)\/attachments(?:\/([a-f0-9]{64})\/(thumbnail|(?:0|[1-9]\d*)\/content))?$/;
const ANSWER_ROUTE = /^\/api\/runs\/([a-f0-9-]+)\/visits\/([1-9]\d*)\/answer$/;
const ANSWER_BODY_LIMIT = 16 * 1024;
const CLI = fileURLToPath(new URL("../cli.js", import.meta.url));
const MAX_STREAMS = 32;
const POLL_MS = 400;
const HEARTBEAT_MS = 15000;

const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
};

export const isLoopback = (host: string) =>
  host === "localhost" ||
  host === "::1" ||
  (isIP(host) === 4 && host.startsWith("127."));

export interface ViewerOptions {
  project: string;
  /** The run database of a checkout of the project's repository. */
  databaseFor: (checkout: string) => string;
  host: string;
  port: number;
  allowHosts?: string[];
}

function hostname(header: string | undefined) {
  if (!header) return undefined;
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(header);
  if (bracket) return bracket[1].toLowerCase();
  return header.replace(/:\d+$/, "").toLowerCase();
}

export function startViewer(options: ViewerOptions) {
  const reader = new ProjectRuns(options.project, options.databaseFor);
  const catalog = new WorkflowCatalog(options.project);
  const assets = new Map<string, Buffer>();
  for (const name of Object.keys(TYPES))
    assets.set(name, readFileSync(new URL(name, ASSETS)));
  // A person answers decisions from the page this server sent. The page
  // carries a token minted at start; another site can neither read the page
  // nor send the token, so it cannot answer for them.
  const token = randomBytes(24).toString("base64url");
  const page = Buffer.from(assets.get("index.html")!.toString("utf8").replace("__OVERMAIND_TOKEN__", token));

  // Requests must name this server, so a page on another origin cannot read
  // the API through DNS rebinding.
  const allowed = new Set(
    ["localhost", "127.0.0.1", "::1", options.host, ...(options.allowHosts ?? [])]
      .map((h) => h.toLowerCase().replace(/^\[|\]$/g, "")),
  );

  const streams = new Set<ServerResponse>();
  let version = "";
  let timer: NodeJS.Timeout | undefined;
  let beat: NodeJS.Timeout | undefined;

  // The version covers both run state and workflow sources, so an edited
  // definition reaches open pages like a committed run change.
  const poll = () => {
    let runs: string;
    let definitions: string;
    try {
      runs = reader.version();
    } catch {
      runs = "error";
    }
    try {
      definitions = catalog.fingerprint();
    } catch {
      definitions = "error";
    }
    const next = runs + "." + definitions;
    if (next === version) return;
    version = next;
    for (const res of streams)
      res.write("event: change\ndata: " + JSON.stringify({ version }) + "\n\n");
  };

  const watch = () => {
    if (timer) return;
    timer = setInterval(poll, POLL_MS);
    beat = setInterval(() => {
      for (const res of streams) res.write(": keepalive\n\n");
    }, HEARTBEAT_MS);
  };
  const unwatch = () => {
    if (streams.size) return;
    clearInterval(timer);
    clearInterval(beat);
    timer = beat = undefined;
  };

  const send = (
    res: ServerResponse,
    status: number,
    body: string | Buffer,
    type: string,
    extra: Record<string, string> = {},
  ) => {
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      "Content-Type": type,
      "Cache-Control": "no-store",
      ...extra,
    });
    res.end(body);
  };
  const json = (res: ServerResponse, status: number, value: unknown) =>
    send(res, status, JSON.stringify(value), "application/json; charset=utf-8");

  // Definitions are read separately from run storage: a project without
  // runs, or with a database this build cannot read, still lists them.
  const workflows = (res: ServerResponse, path: string) => {
    try {
      if (path === "/api/workflows") return json(res, 200, catalog.list());
      let file: string;
      try {
        file = decodeURIComponent(path.slice("/api/workflows/".length));
      } catch {
        file = "";
      }
      const definition = file ? catalog.definition(file) : undefined;
      if (!definition)
        return json(res, 404, {
          error: "NOT_FOUND",
          message: "No discoverable workflow in this project has that path.",
        });
      return json(res, 200, definition);
    } catch {
      return json(res, 500, {
        error: "UNAVAILABLE",
        message: "The workflow definitions could not be read.",
      });
    }
  };

  const serveAttachment = (req: IncomingMessage, res: ServerResponse, visit: RegExpExecArray) => {
    const [, run, ordinal, id, file] = visit;
    const n = Number(ordinal);
    if (!id) {
      const data = reader.attachments(run, n);
      return data ? json(res, 200, data) : json(res, 404, { error: "NOT_FOUND" });
    }
    const content = reader.content(run, n, id, file === "thumbnail" ? file : parseInt(file, 10), req.method === "HEAD", req.headers.range);
    if (!content) return json(res, 404, { error: "NOT_FOUND" });
    const { mediaType, size, bytes, range } = content;
    if (content.unsatisfied) return send(res, 416, "", "text/plain", { "Content-Range": "bytes */" + size });
    const inline = /^(image\/(png|jpeg|webp|gif)|audio\/(wav|mpeg|ogg)|video\/(mp4|webm)|model\/gltf-binary|text\/plain)$/.test(mediaType);
    const headers: Record<string, string> = {
      "Content-Length": String(range ? range.end - range.start + 1 : size),
      "Content-Disposition": inline ? "inline" : "attachment",
    };
    if (file !== "thumbnail") headers["Accept-Ranges"] = "bytes";
    if (range) headers["Content-Range"] = `bytes ${range.start}-${range.end}/${size}`;
    return send(res, range ? 206 : 200, bytes ?? "", inline ? mediaType : "application/octet-stream", headers);
  };

  const sameToken = (value: string | string[] | undefined) => {
    const given = Buffer.from(typeof value === "string" ? value : "");
    const expected = Buffer.from(token);
    return given.length === expected.length && timingSafeEqual(given, expected);
  };

  // The CLI stays the only writer: the viewer passes the person's answer to
  // it, in the checkout that owns the run, and reports what it said.
  const answer = (req: IncomingMessage, res: ServerResponse, match: RegExpExecArray) => {
    const origin = req.headers.origin;
    if (
      !sameToken(req.headers["x-overmaind-token"]) ||
      (origin !== undefined && hostname(URL.parse(origin)?.host) !== hostname(req.headers.host)) ||
      !/^application\/json\b/.test(req.headers["content-type"] ?? "")
    )
      return json(res, 403, { error: "FORBIDDEN", message: "Reload the page and answer again." });
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= ANSWER_BODY_LIMIT) chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > ANSWER_BODY_LIMIT) return json(res, 413, { error: "TOO_LARGE", message: "Shorten your words." });
      let body: { outcome?: unknown; review?: unknown; words?: unknown; asked?: unknown; change?: unknown };
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return json(res, 400, { error: "INVALID", message: "Expected a JSON answer." });
      }
      const { outcome, review, words, asked, change } = body ?? {};
      if (
        (typeof outcome !== "string") === (review === undefined) ||
        typeof asked !== "string" ||
        (change !== undefined && (change !== true || typeof outcome !== "string")) ||
        (words !== undefined && typeof words !== "string")
      )
        return json(res, 400, { error: "INVALID", message: "Choose an answer." });
      let found;
      try {
        found = reader.locate(match[1], parseInt(match[2], 10));
      } catch {
        found = undefined;
      }
      if (!found) return json(res, 404, { error: "NOT_FOUND", message: "Unknown visit in this project." });
      const args = [CLI, "answer", found.root, found.visit, review === undefined ? "--outcome=" + outcome : "--verdicts=" + JSON.stringify(review), "--asked=" + asked, "--project=" + found.checkout, "--json"];
      if (words?.trim()) args.push("--words=" + words);
      if (change === true) args.push("--change");
      execFile(
        process.execPath,
        args,
        { env: { ...process.env, OVERMAIND_ANSWERED_IN: "viewer" }, timeout: 60000, maxBuffer: 1024 * 1024 },
        (error, stdout, stderr) => {
          let out: { error?: string; message?: string; answered?: boolean } = {};
          try {
            out = JSON.parse(stdout || stderr);
          } catch {
            out = { error: "ERROR", message: error?.message ?? "The answer could not be recorded." };
          }
          poll();
          if (out.error)
            return json(res, out.error === "INVALID" ? 400 : 409, { error: out.error, message: out.message });
          return json(res, 200, { answered: out.answered === true });
        },
      );
    });
  };

  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const host = hostname(req.headers.host);
    if (!host || !allowed.has(host))
      return json(res, 421, { error: "MISDIRECTED", message: "Unknown host." });
    if (req.method === "POST") {
      const path = new URL(req.url ?? "/", "http://viewer.invalid").pathname;
      const match = ANSWER_ROUTE.exec(path);
      if (match) return answer(req, res, match);
      return send(res, 405, "", "text/plain", { Allow: "GET, HEAD" });
    }
    if (req.method !== "GET" && req.method !== "HEAD")
      return send(res, 405, "", "text/plain", { Allow: "GET, HEAD" });
    try {
      const path = new URL(req.url ?? "/", "http://viewer.invalid").pathname;
      if (path === "/" || path === "/index.html")
        return send(res, 200, page, TYPES["index.html"]);
      if (path.startsWith("/assets/")) {
        const name = path.slice("/assets/".length);
        const body = assets.get(name);
        if (!body || name === "index.html")
          return json(res, 404, { error: "NOT_FOUND" });
        return send(res, 200, body, TYPES[name]);
      }
      if (path === "/api/project")
        return json(res, 200, projectInfo(options.project));
      if (path === "/api/extensions")
        return json(res, 200, describeExtensions(options.project));
      if (path === "/api/workflows" || path.startsWith("/api/workflows/"))
        return workflows(res, path);
      if (path === "/api/steps") return json(res, 200, catalog.listSteps());
      if (path.startsWith("/api/steps/")) {
        let file: string;
        try {
          file = decodeURIComponent(path.slice("/api/steps/".length));
        } catch {
          file = "";
        }
        const definition = catalog.stepDefinition(file);
        return definition
          ? json(res, 200, definition)
          : json(res, 404, { error: "NOT_FOUND", message: "No reusable step in this project has that path." });
      }
      if (path === "/api/runs") return json(res, 200, reader.list());
      const attachment = ATTACHMENT_ROUTE.exec(path);
      if (attachment) return serveAttachment(req, res, attachment);
      if (path.startsWith("/api/runs/")) {
        const session = reader.session(
          decodeURIComponent(path.slice("/api/runs/".length)),
        );
        if (!session)
          return json(res, 404, {
            error: "NOT_FOUND",
            message: "Unknown run in this project.",
          });
        return json(res, 200, session);
      }
      if (path === "/api/events") {
        if (streams.size >= MAX_STREAMS)
          return json(res, 503, { error: "BUSY" });
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
        });
        res.write("retry: 2000\n\n");
        // Deliver pending changes to current subscribers before this reader joins.
        poll();
        res.write("event: change\ndata: " + JSON.stringify({ version }) + "\n\n");
        streams.add(res);
        watch();
        req.on("close", () => {
          streams.delete(res);
          unwatch();
        });
        return;
      }
      return json(res, 404, { error: "NOT_FOUND" });
    } catch (error) {
      if (error instanceof Problem && (error.code === "UNSUPPORTED_STORAGE_FORMAT" || error.code === "STORAGE_MIGRATION_REQUIRED" || error.code === "DAMAGED_PUBLICATION"))
        return json(res, 409, {error: error.code, message: error.message});
      // Internal details such as paths and SQL errors stay on this machine.
      return json(res, 500, {
        error: "UNAVAILABLE",
        message: "The run database could not be read.",
      });
    }
  };

  const server = createServer(handle);
  server.on("close", () => {
    clearInterval(timer);
    clearInterval(beat);
    reader.close();
  });
  const close = () =>
    new Promise<void>((resolve) => {
      for (const res of streams) res.end();
      streams.clear();
      server.close(() => resolve());
      server.closeAllConnections();
    });
  const listening = new Promise<{ url: string }>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      const address = server.address();
      const port =
        address && typeof address === "object" ? address.port : options.port;
      const shown = options.host.includes(":")
        ? "[" + options.host + "]"
        : options.host;
      resolve({ url: "http://" + shown + ":" + port + "/" });
    });
  });
  return { server, listening, close };
}
