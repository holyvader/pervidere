import type { LoopGraph } from "@pervidere/schema";
import { repeatLoop } from "./loopGraph.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { idFrom, savedTitle } from "./shownName.ts";

/*
 * What was saved from "Repeat until a check passes", which flows replaced: shown as the flows they are, in
 * the flows menu, until they are saved as one or removed. No file is written for them by itself.
 */

const KEY = "pervidere.agentLoops";
interface Repeat {
  name: string;
  max: number;
  until: { kind: "script"; script: string } | { kind: "review"; agent: string };
}
const read = () => readSetting<Record<string, Repeat[]>>(KEY, {});

export interface SavedRepeat {
  name: string;
  graph: LoopGraph;
}
export function savedRepeats(root: string): SavedRepeat[] {
  const used = new Set<string>();
  return (read()[root] ?? []).map((r) => {
    const base = idFrom(r.name) || "repeat";
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return { name: r.name, graph: repeatLoop(id, r.until.kind === "script" ? { script: r.until.script } : { reviewer: r.until.agent }, savedTitle(r.name, id) || undefined, r.max) };
  });
}
export function removeRepeat(root: string, name: string): void {
  const all = read();
  const left = (all[root] ?? []).filter((r) => r.name !== name);
  const { [root]: _, ...rest } = all;
  writeSetting(KEY, left.length ? { ...rest, [root]: left } : rest);
}
