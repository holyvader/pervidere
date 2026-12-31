import { hasControlChar } from "@pervidere/schema/plugins";
import { realpathSync } from "node:fs";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";

/* A project's file as its repository names it. */

/**
 * A project-relative path → the repo-relative `/` path git is given, lexically contained in the
 * repository (A4: the project folder's real path joined with the file; the file itself isn't
 * resolved, a historical path may not exist). Undefined: outside.
 */
export function repoPath(projectDir: string, repoRoot: string, file: string): string | undefined {
  if (!file || hasControlChar(file) || isAbsolute(file)) return undefined;
  let dir: string;
  try {
    dir = realpathSync(projectDir);
  } catch {
    return undefined;
  }
  const rel = relative(repoRoot, resolve(dir, file));
  if (rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return rel.split(sep).join("/") || ".";
}

/** The other way: a repo-relative path as the project in the folder `sub` ("" for the root) names it, `../…` when it's elsewhere in the repository. */
export const fromRepo = (sub: string, path: string): string => (sub ? posix.relative(sub, path) : path);

/** Elsewhere in the repository than the project's folder (a path as `fromRepo` gives it). */
export const isOutside = (path: string): boolean => path.startsWith("../");
