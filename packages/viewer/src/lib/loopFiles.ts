import type { LibraryScope, LoopGraph, LoopList } from "@pervidere/schema";
import { create } from "zustand";
import { loopVersion } from "./loopGraph.ts";

/*
 * The loop files (both servers' /api/agent/loops, scanner/src/agentLoops.ts), the project's and the
 * user's (`~/.claude/loops`, every project): listed by the Library's Loops tab, saved, moved and
 * deleted by the loop editor. Answers are checked, never cast.
 */

export type LoopEntry = LoopList["loops"][number];

/** A failed write: its status (409 exists, 404 gone…) and why. */
export class LoopFileError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isGraph = (v: unknown): v is LoopGraph => isObj(v) && (v.version === 1 || v.version === 2 || v.version === 3 || v.version === 4 || v.version === 5 || v.version === 6) && typeof v.name === "string" && typeof v.start === "string" && typeof v.max === "number" && (v.layout === "LR" || v.layout === "TB") && Array.isArray(v.nodes) && Array.isArray(v.edges);

/** The list's entries that have the expected shape (anything else is dropped). */
export function loopEntries(data: unknown): LoopEntry[] | undefined {
  if (!isObj(data) || !Array.isArray(data.loops)) return undefined;
  return data.loops.flatMap((e): LoopEntry[] => {
    if (!isObj(e) || typeof e.name !== "string") return [];
    // an older server lists only the project's (no scope)
    const scope: LibraryScope = e.scope === "user" ? "user" : "project";
    if (typeof e.invalid === "string") return [{ name: e.name, scope, invalid: e.invalid }];
    return isGraph(e.graph) && typeof e.steps === "number" ? [{ name: e.name, scope, steps: e.steps, graph: e.graph }] : [];
  });
}

interface LoopFilesState {
  root?: string;
  loops?: LoopEntry[];
  error?: string;
  load: (root: string, again?: boolean) => Promise<void>;
  /** `scope`: where it is written; `from`: an edit's current place (a move when it differs). */
  save: (graph: LoopGraph, create: boolean, scope?: LibraryScope, from?: LibraryScope) => Promise<void>;
  remove: (name: string, scope?: LibraryScope) => Promise<void>;
}

const post = async (path: string, body: unknown) => {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) throw new LoopFileError(isObj(data) && typeof data.error === "string" ? data.error : `${path} failed (${res.status})`, res.status);
};

export const useLoopFiles = create<LoopFilesState>((set, get) => ({
  load: async (root, again) => {
    if (!again && get().root === root && get().loops) return;
    set({ root, error: undefined, ...(get().root !== root ? { loops: undefined } : {}) });
    try {
      const data: unknown = await (await fetch(`/api/agent/loops?path=${encodeURIComponent(root)}`)).json();
      if (get().root !== root) return;
      const loops = loopEntries(data);
      set(loops ? { loops } : { error: isObj(data) && typeof data.error === "string" ? data.error : "Unexpected answer" });
    } catch (e) {
      if (get().root === root) set({ error: (e as Error).message });
    }
  },
  save: async (graph, create, scope = "project", from) => {
    const root = get().root;
    if (!root) throw new LoopFileError("No project", 400);
    // the lowest version that holds the graph (A9, as the server writes it)
    await post("/api/agent/loops/save", { path: root, create, scope, ...(!create && from ? { from } : {}), graph: { ...graph, version: loopVersion(graph) } });
    await get().load(root, true);
  },
  remove: async (name, scope = "project") => {
    const root = get().root;
    if (!root) return;
    await post("/api/agent/loops/delete", { path: root, name, scope });
    await get().load(root, true);
  },
}));
