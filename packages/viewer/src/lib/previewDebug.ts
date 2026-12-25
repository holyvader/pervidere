import type { LiveInstance, LivePath, LiveValue } from "@pervidere/schema";
import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";
import type { PropShape } from "./liveValues.ts";

/*
 * Debug in the live preview (its bar's bug toggle, `pervidere.previewDebug`): the page counts renders and
 * sends the values of the instances shown in the details (`watched`). PreviewView keeps this store up
 * to date and puts in `bridge` the requests that need the page (expand a value, set props / state);
 * the details' Live values section (components/debug) reads it.
 */

export interface DebugBridge {
  expand(id: number, path: LivePath): Promise<LiveValue | undefined>;
  /** Resolves with an error message, or undefined once React took the new props. */
  setProps(id: number, props: Record<string, unknown>, remove: string[]): Promise<string | undefined>;
  setState(id: number, hook: number | undefined, value: unknown): Promise<string | undefined>;
}

/** An element's instances on the live preview's page: client components can be edited, server ones are read only. */
export type OnPage = "client" | "server";

interface PreviewDebugState {
  on: boolean;
  /** The instances of the element shown in the details that are on the page (their order on the page). */
  watched: number[];
  /** The same, whether Debug is on or not (the details offer to turn it on). */
  onPage: number[];
  /** A page of your app is in the live preview. */
  loaded: boolean;
  /** The elements on the live preview's page now (empty while it's closed); "server" when every instance is a server component. */
  pageNodes: Record<string, OnPage>;
  /** Edit props asked for (a menu, the details' button, the palette): the modal opens once its values are in. */
  editFor?: { id: string; inst?: number; at: number };
  /** The last Save's result, shown under that instance's render count for a few seconds. */
  applied?: { inst: number; text: string };
  /** The page's last values per watched instance. */
  values: Record<number, LiveInstance>;
  /** Renders per element on the page (all its instances together), while Debug is on. */
  rendersByNode: Record<string, number>;
  bridge?: DebugBridge;
  setOn(on: boolean): void;
}

export const usePreviewDebug = create<PreviewDebugState>((set) => ({
  on: readSetting<boolean>("pervidere.previewDebug", false),
  watched: [],
  onPage: [],
  loaded: false,
  pageNodes: {},
  values: {},
  rendersByNode: {},
  setOn: (on) => {
    writeSetting("pervidere.previewDebug", on || undefined);
    set(on ? { on } : { on, values: {}, rendersByNode: {}, editFor: undefined });
  },
}));

let appliedTimer: ReturnType<typeof setTimeout> | undefined;
/** Shows a Save's result under the instance for 5 s. */
export function showApplied(inst: number, text: string) {
  clearTimeout(appliedTimer);
  usePreviewDebug.setState({ applied: { inst, text } });
  appliedTimer = setTimeout(() => usePreviewDebug.setState({ applied: undefined }), 5000);
}

/** Whether two number lists are the same (the page's instance lists, kept stable for the store). */
export function sameIds(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/**
 * The elements on the page and how they can be edited: an element any of whose instances is a client
 * component is "client" (its props and state can be set); one drawn only by server components is "server".
 */
export function pageNodesOf(matched: ReadonlyMap<number, string>, items: readonly { id: number; server?: boolean }[]): Record<string, OnPage> {
  const server = new Set(items.filter((i) => i.server).map((i) => i.id));
  const out: Record<string, OnPage> = {};
  for (const [inst, node] of matched) if (out[node] !== "client") out[node] = server.has(inst) ? "server" : "client";
  return out;
}

/** Whether two `pageNodesOf` results are the same. */
export function samePageNodes(a: Record<string, OnPage>, b: Record<string, OnPage>): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

/** Renders per element: each instance's count added up under the element it matched. */
export function rendersByNode(counts: Map<number, number>, matched: Map<number, string>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [inst, n] of counts) {
    const node = matched.get(inst);
    if (node) out[node] = (out[node] ?? 0) + n;
  }
  return out;
}

/** Whether two render tallies are the same. */
export function sameCounts(a: Record<string, number>, b: Record<string, number>): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

/** Prop shapes per element (file + loc + snapshot), fetched once per snapshot. */
const shapes = new Map<string, Promise<PropShape[] | undefined>>();
export function fetchPropShapes(root: string, file: string, line: number, col: number, rev: string | undefined): Promise<PropShape[] | undefined> {
  const key = `${root}\u0000${file}\u0000${line}:${col}\u0000${rev ?? ""}`;
  let p = shapes.get(key);
  if (!p) {
    const q = new URLSearchParams({ path: root, file, line: String(line), col: String(col), ...(rev ? { rev } : {}) });
    p = fetch(`/api/code/propShapes?${q}`)
      .then((r) => r.json() as Promise<{ props?: PropShape[]; error?: string }>)
      .then((r) => (Array.isArray(r.props) ? r.props : undefined))
      .catch(() => undefined);
    shapes.set(key, p);
    if (shapes.size > 200) shapes.delete(shapes.keys().next().value!);
  }
  return p;
}

/** The instance an edit request is for: the one asked, if on the page, else the first watched one. */
export function editTarget(req: { inst?: number } | undefined, watched: readonly number[]): number | undefined {
  if (!req) return undefined;
  return req.inst !== undefined && watched.includes(req.inst) ? req.inst : watched[0];
}

/** Whether an instance's values can be edited (props or state), else why not. */
export function editableWhy(live: LiveInstance, hooks: { hook: { kind: string } }[]): true | string {
  if (live.readOnly) return live.readOnly;
  const hasProps = live.props?.t === "object" && live.props.entries.length > 0;
  return hasProps || hooks.some((h) => h.hook.kind === "state") || !!live.state ? true : "It has no props or state to edit";
}
