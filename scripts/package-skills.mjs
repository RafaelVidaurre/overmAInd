import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    copyFileSync(join(root, "skills", name, "SKILL.md"), join(dir, "SKILL.md"));
  }
  const { name, version, type, bin, engines, dependencies } = manifest;
  writeFileSync(
    join(runtime, "package.json"),
    JSON.stringify({ name, version, type, bin, engines, dependencies }),
  );
  const cli = pack(runtime, temp);
  const collection = join(temp, "collection");
  for (const name of names) {
    const skill = join(root, "skills", name);
    mkdirSync(join(skill, "assets"), { recursive: true });
    copyFileSync(cli, join(skill, "assets", "overmaind.tgz"));
    cpSync(skill, join(collection, "skills", name), { recursive: true });
  }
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
  console.log(pack(collection, release));
  console.log(pack(root, release));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
