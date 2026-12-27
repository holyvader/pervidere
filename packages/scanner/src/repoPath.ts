import { hasControlChar } from "@pervidere/schema/plugins";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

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
