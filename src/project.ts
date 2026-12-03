import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

export function projectRoot(explicit?: string) {
  if (explicit) return realpathSync(explicit);
  let dir = process.cwd();
  while (
    !existsSync(join(dir, ".overmaind")) &&
    !existsSync(join(dir, ".git"))
  ) {
    if (dirname(dir) === dir) return realpathSync(process.cwd());
    dir = dirname(dir);
  }
  return realpathSync(dir);
}
