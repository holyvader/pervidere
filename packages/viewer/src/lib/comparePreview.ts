import type { Snapshot } from "@pervidere/schema";
import { changeOf } from "./diff.ts";
import type { RunView } from "./scripts.ts";
import { readSetting } from "./settings.ts";

/* All changes → Live preview (components/git/ComparePreview.tsx): which servers, pages and marks. Pure but for settings. */

const originOf = (u: string) => {
  try {
    return new URL(u).origin;
  } catch {
    return u;
  }
};

/** Your own app's dev server: the address typed in the main Live preview, or the first a running script printed. */
export function ownDevServer(root: string, runs: Record<string, RunView>, not?: string): string | undefined {
  const typed = readSetting<string>(`pervidere.previewTarget:${root}`, "");
  if (typed) return typed;
  for (const r of Object.values(runs)) {
    if (r.summary.status !== "running") continue;
    for (const u of r.summary.urls ?? (r.summary.url ? [r.summary.url] : [])) if (!not || originOf(u) !== originOf(not)) return u;
  }
  return undefined;
}

/** The page route a file serves when its URL has no parameters (a pick in the list goes there). */
export function staticPageOf(snapshot: Snapshot, filePath: string): string | undefined {
  for (const n of Object.values(snapshot.nodes)) {
    const r = n.route;
    if (n.kind !== "route" || r?.kind !== "page" || r.params.length) continue;
    const page = r.files.page;
    if (page && snapshot.nodes[page]?.filePath === filePath) return r.url || "/";
  }
  return undefined;
}

/** The elements a comparison changed that your app has too (marked M on the Before side). */
export function beforeChanges(head: Snapshot, own: Snapshot): Map<string, "changed"> {
  const out = new Map<string, "changed">();
  for (const id of Object.keys(head.diff?.nodes ?? {})) {
    const c = changeOf(head, id);
    if ((c === "changed" || c === "removed") && own.nodes[id]) out.set(id, "changed");
  }
  return out;
}

