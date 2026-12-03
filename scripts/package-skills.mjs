import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const release = join(root, "release");
const temp = mkdtempSync(join(tmpdir(), "overmaind-skills-"));
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const names = ["overmaind-author", "overmaind-run"];

function pack(directory, destination) {
  const result = execFileSync(
    process.execPath,
    [
      process.env.npm_execpath,
      "pack",
      "--ignore-scripts",
      "--json",
      "--pack-destination",
      destination,
    ],
    { cwd: directory, encoding: "utf8" },
  );
  return join(destination, JSON.parse(result)[0].filename);
}

try {
  // Stage just the executable and its resources so the embedded package can
  // never contain a copy of itself, even when rebuilding an existing release.
  const runtime = join(temp, "runtime");
  for (const dir of ["bin", "dist", "assets"])
    cpSync(join(root, dir), join(runtime, dir), { recursive: true });
  for (const name of names) {
    const dir = join(runtime, "skills", name);
    mkdirSync(dir, { recursive: true });
    const source = join(root, "skills", name, "SKILL.md");
    const text = readFileSync(source, "utf8");
    const reference = /SKILL_DIR\/assets\/overmaind(?:-[\w.-]+)?\.tgz/g;
    if (!text.match(reference))
      throw new Error(`Missing runtime reference in ${name}`);
    const instructions = text.replace(
      reference,
      `SKILL_DIR/assets/overmaind-${manifest.version}.tgz`,
    );
    if (instructions !== text) writeFileSync(source, instructions);
    writeFileSync(join(dir, "SKILL.md"), instructions);
  }
  const { name, version, type, bin, engines, dependencies } = manifest;
  writeFileSync(
    join(runtime, "package.json"),
    JSON.stringify({ name, version, type, bin, engines, dependencies }),
  );
  // npm ships shrinkwraps inside tarballs and honors them on installation.
  // Keep the runtime dependency tree from the same lock used by npm ci.
  const lock = JSON.parse(
    readFileSync(join(root, "npm-shrinkwrap.json"), "utf8"),
  );
  if (lock.version !== version)
    throw new Error("The manifest and shrinkwrap versions differ.");
  delete lock.packages[""].devDependencies;
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (entry.dev) delete lock.packages[path];
  }
  writeFileSync(
    join(runtime, "npm-shrinkwrap.json"),
    JSON.stringify(lock, null, 2) + "\n",
  );
  const cli = pack(runtime, temp);
  const collection = join(temp, "collection");
  for (const name of names) {
    const skill = join(root, "skills", name);
    const assets = join(skill, "assets");
    mkdirSync(assets, { recursive: true });
    const filename = basename(cli);
    for (const old of readdirSync(assets)) {
      if (/^overmaind-\d+\.\d+\.\d+[\w.-]*\.tgz$/.test(old) && old !== filename)
        rmSync(join(assets, old));
    }
    copyFileSync(cli, join(assets, filename));
    const output = join(collection, "skills", name);
    mkdirSync(join(output, "assets"), { recursive: true });
    copyFileSync(join(skill, "SKILL.md"), join(output, "SKILL.md"));
    copyFileSync(cli, join(output, "assets", filename));
  }
  // Preserve the standalone download URL documented in the first public release.
  copyFileSync(
    cli,
    join(root, "skills", "overmaind-run", "assets", "overmaind.tgz"),
  );
  writeFileSync(
    join(collection, "package.json"),
    JSON.stringify({
      name: "overmaind-skills",
      version,
      private: true,
      files: ["skills"],
    }),
  );
  mkdirSync(release, { recursive: true });
  const artifacts = [pack(collection, release), pack(root, release)];
  const checksums = artifacts.map((file) => {
    const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
    return hash + "  " + basename(file);
  });
  writeFileSync(join(release, "SHA256SUMS"), checksums.join("\n") + "\n");
  console.log(artifacts.join("\n"));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
