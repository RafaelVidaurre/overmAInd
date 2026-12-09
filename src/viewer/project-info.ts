import { spawnSync } from "node:child_process";
import { basename, dirname, isAbsolute, resolve } from "node:path";

/** What the viewer header shows about the project it reads. */
export interface ProjectInfo {
  /** The project's name for people: its repository's name where Git knows it. */
  name: string;
  /** The folder the viewer reads, which may be a worktree named after a branch. */
  folder: string;
  /** The checked-out branch, or null when there is none. */
  branch: string | null;
  /** The short commit when HEAD is detached. */
  detached: string | null;
}

function git(cwd: string, args: string[]): string | null {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 2000 });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** "auto-warriors" reads "Auto warriors"; a name with capitals keeps them. */
export function humanName(raw: string): string {
  const words = raw.replace(/\.git$/i, "").replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  if (!words) return raw;
  return /[A-Z]/.test(words) ? words : words[0].toUpperCase() + words.slice(1);
}

/** The repository name in an origin URL: git@host:org/Repo.git gives "Repo". */
function remoteName(url: string): string | null {
  const last = url.replace(/[/\\]+$/, "").split(/[/:\\]/).pop();
  return last ? last.replace(/\.git$/i, "") || null : null;
}

/**
 * Names the project after its repository: the origin remote, else the main
 * checkout's folder (a worktree's own folder is often a branch name), else
 * the project folder. Reads the branch fresh, since it can change while the
 * viewer runs.
 */
export function projectInfo(root: string): ProjectInfo {
  const folder = basename(root);
  let raw = folder;
  const origin = git(root, ["remote", "get-url", "origin"]);
  const common = git(root, ["rev-parse", "--git-common-dir"]);
  if (origin && remoteName(origin)) raw = remoteName(origin)!;
  else if (common) {
    const dir = isAbsolute(common) ? common : resolve(root, common);
    if (basename(dir) === ".git") raw = basename(dirname(dir));
  }
  const branch = common ? git(root, ["branch", "--show-current"]) || null : null;
  const detached = common && !branch ? git(root, ["rev-parse", "--short", "HEAD"]) : null;
  return { name: humanName(raw), folder, branch, detached };
}
