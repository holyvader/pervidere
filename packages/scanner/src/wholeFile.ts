import { randomUUID } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";

/** Writes a file so that whoever reads it meanwhile (another thread, the window) gets the old one or the new one, never a part. */
export function writeWhole(path: string, text: string): void {
  const tmp = `${path}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
