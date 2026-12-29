import { randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, lstatSync, openSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const protectedNames = new Set([".git", ".ssh", ".gnupg", ".aws"]);
export const allowedName = (name: string) => !!name && !name.includes("\0") && !name.split(/[\\/]/).some(s => protectedNames.has(s.toLowerCase()));

export function under(root: string, file: string): boolean {
  const part = relative(root, file);
  return !!part && !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep) && allowedName(part);
}

/** Use the canonical target. A write never replaces a link or follows an absent parent. */
export function projectFile(root: string, name: string, write = false): string {
  const base = realpathSync(root);
  const target = resolve(base, name);
  const refuse = () => { throw new Error("Not a regular file inside the project"); };
  if (!allowedName(name) || isAbsolute(name) || name.split(/[\\/]/).includes("..") || !under(base, target)) return refuse();
  const parent = realpathSync(dirname(target));
  const path = join(parent, relative(dirname(target), target));
  if (!under(base, path)) return refuse();
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (write && !st) return path;
  if (!st || (write && st.isSymbolicLink())) return refuse();
  const real = realpathSync(path);
  if (!under(base, real) || !lstatSync(real).isFile()) return refuse();
  return real;
}

export function atomicText(path: string, text: string) {
  const old = lstatSync(path, { throwIfNoEntry: false });
  if (old && !old.isFile()) throw new Error("Cannot replace this file");
  const temp = join(dirname(path), ".pv-" + randomUUID());
  const fd = openSync(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    try {
      writeFileSync(fd, text);
      if (old) fchmodSync(fd, old.mode & 0o777);
    } finally { closeSync(fd); }
    const now = lstatSync(path, { throwIfNoEntry: false });
    if (now?.ino !== old?.ino || now?.ctimeMs !== old?.ctimeMs) throw new Error("The file changed on disk");
    renameSync(temp, path);
  } catch (error) {
    try { unlinkSync(temp); } catch { /* already removed */ }
    throw error;
  }
}
