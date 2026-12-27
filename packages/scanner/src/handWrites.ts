import { sep } from "node:path";

/*
 * What you saved, made, moved or renamed in the app's own editor and file tree: absolute path → when. An
 * assistant that runs commands may write any file, so its work is told from yours by this (flowFiles.ts).
 */
const writes: Map<string, number> = ((globalThis as { __pvHandWrites?: Map<string, number> }).__pvHandWrites ??= new Map());
const MAX = 5000;

export function byHand(...paths: string[]) {
  for (const p of paths) {
    writes.delete(p);
    writes.set(p, Date.now());
  }
  while (writes.size > MAX) writes.delete(writes.keys().next().value!);
}
/** Whether you wrote this file, or moved a folder it is in, since then. */
export function wroteSince(abs: string, since: number): boolean {
  for (let p = abs; p; p = p.slice(0, Math.max(0, p.lastIndexOf(sep)))) if ((writes.get(p) ?? 0) >= since) return true;
  return false;
}
