import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, join, relative } from "node:path";

/** One checkout (git worktree) of the project's repository. */
export interface Checkout {
  /** The project directory inside this checkout. */
  path: string;
  /** The checkout's folder name, for a branchless (detached) checkout. */
  folder: string;
  branch: string | null;
  /** The checkout the viewer was started in. */
  current: boolean;
}

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

const git = (cwd: string, args: string[]) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 2000 });
  return r.status === 0 ? r.stdout : null;
};

/**
 * Every checkout of the project's repository, the current one first. Runs
 * are stored per checkout, so a run started in a linked worktree is found
 * through that worktree's project directory. A project outside git, or one
 * whose git cannot be asked, is its only checkout.
 */
export function checkouts(project: string): Checkout[] {
  const own: Checkout = { path: project, folder: basename(project), branch: null, current: true };
  const top = git(project, ["rev-parse", "--show-toplevel"])?.trim();
  const listing = git(project, ["worktree", "list", "--porcelain"]);
  const root = top ? real(top) : null;
  if (!root || listing === null) return [own];
  // A project in a subdirectory of its repository sits at the same
  // subdirectory of every other checkout.
  const inside = relative(root, project);
  const found: Checkout[] = [];
  for (const block of listing.split(/\n\n+/)) {
    const lines = block.split("\n");
    const tree = lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
    if (!tree || lines.includes("bare")) continue;
    const top = real(tree);
    const path = top && real(join(top, inside));
    if (!top || !path || !existsSync(path)) continue;
    const ref = lines.find((l) => l.startsWith("branch "))?.slice("branch ".length);
    found.push({
      path,
      folder: basename(top),
      branch: ref ? ref.replace(/^refs\/heads\//, "") : null,
      current: path === project,
    });
  }
  const current = found.find((c) => c.current);
  if (!current) return [own];
  return [current, ...found.filter((c) => !c.current)];
}
