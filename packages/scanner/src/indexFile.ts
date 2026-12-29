import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Snapshot, SnapshotIndexEntry } from "@pervidere/schema";
import { writeWhole } from "./wholeFile.ts";

/** Puts a snapshot in `<out>/index.json`, first (same file → replaced). */
export function indexSnapshot(outDir: string, entry: SnapshotIndexEntry): void {
  const indexPath = join(outDir, "index.json");
  let index: SnapshotIndexEntry[] = [];
  if (existsSync(indexPath)) {
    try {
      index = JSON.parse(readFileSync(indexPath, "utf8"));
    } catch {
      index = [];
    }
  }
  index = index.filter((e) => e.file !== entry.file); // a typed snapshot replaces its structure-only version
  index.unshift(entry);
  writeWhole(indexPath, JSON.stringify(index, null, 2));
}

/** What an index entry records of a snapshot's view: which one it is, its branch or comparison. */
export function indexViewOf(snapshot: Pick<Snapshot, "diff" | "commit">): Pick<SnapshotIndexEntry, "kind" | "diff" | "commit"> {
  const d = snapshot.diff;
  if (d)
    return {
      kind: "diff",
      diff: { base: refLabel(d.base.ref, d.compared), head: refLabel(d.head.ref, d.head.sha), changes: Object.keys(d.nodes).length, ...(d.head.worktree ? { worktree: true } : {}), against: d.against },
    };
  if (snapshot.commit) return { kind: "branch", commit: { ref: snapshot.commit.ref, sha: snapshot.commit.sha } };
  return { kind: "worktree" };
}

/** `main 1a2b3c4`; a ref that is a sha (or its start) just as the short sha. */
const refLabel = (ref: string, sha: string) => (sha.startsWith(ref) ? sha.slice(0, 7) : `${ref} ${sha.slice(0, 7)}`);
