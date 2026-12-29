import type { Connector, ConnectorList, Snapshot } from "@pervidere/schema";
import { create } from "zustand";
import { connectorKey, setConnectors } from "../graph/connectors.ts";

/*
 * The project's backend connectors (`.pervidere/connectors.json`, both servers' /api/backends/connectors): what
 * a request is where the code can't tell, set by hand or told by an assistant. Read with the project; the
 * call tree and a route's endpoints use them through the snapshot (graph/connectors.ts).
 */

interface ConnectorsState {
  /** What each project's file lists, by its folder. */
  lists: Record<string, ConnectorList | undefined>;
  /** The dialog that sets one by hand: the request it's for (components/backends/ConnectorDialog.tsx). */
  dialog?: ConnectorAsk;
}
/** A request to connect: where it's sent, the way there, and what's known of it already. */
export interface ConnectorAsk {
  root: string;
  /** The functions gone through, the sender last: where the connector can hang. */
  way: { file: string; name: string; callers: number }[];
  /** The one it hangs on now, when it's being changed. */
  was?: Connector;
}

export const useConnectors = create<ConnectorsState>(() => ({ lists: {} }));
const NONE: readonly Connector[] = [];
/** A project's connectors; the same list until it changes. */
export const connectorsIn = (s: ConnectorsState, root: string | undefined): readonly Connector[] => (root ? s.lists[root]?.connectors : undefined) ?? NONE;

const NO_KEYS: readonly string[] = [];
/** The connectors whose quoted lines aren't in the code as quoted any more, by their key. */
export const movedIn = (s: ConnectorsState, root: string | undefined): readonly string[] => (root ? s.lists[root]?.moved : undefined) ?? NO_KEYS;

async function ask<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/backends/connectors${path}`, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Pervidere's server didn't answer (${res.status})`);
  return data;
}

const loading = new Map<string, Promise<void>>();
/** Reads the project's connectors again; what's shown stays until the answer. `snapshot`: the project as read, which then uses them. */
export function loadConnectors(root: string, snapshot?: Snapshot): Promise<void> {
  const now = loading.get(root);
  if (now) return now.then(() => use(root, snapshot));
  const job = ask<ConnectorList>(`?path=${encodeURIComponent(root)}`)
    .then((l) => l, (e: Error): ConnectorList => ({ connectors: [], error: e.message }))
    .then((l) => {
      const was = useConnectors.getState().lists[root];
      // (the same list: nothing that reads it is worked out again)
      if (!was || JSON.stringify(was) !== JSON.stringify(l)) useConnectors.setState((s) => ({ lists: { ...s.lists, [root]: l } }));
      use(root, snapshot);
    })
    .finally(() => loading.delete(root));
  loading.set(root, job);
  return job;
}
function use(root: string, snapshot: Snapshot | undefined) {
  if (snapshot && snapshot.rootDir === root) setConnectors(snapshot, connectorsIn(useConnectors.getState(), root));
}

/** Saves the project's connectors as `change` makes them; what went wrong, if anything. */
export async function saveConnectors(root: string, change: (list: Connector[]) => Connector[], snapshot?: Snapshot): Promise<string | undefined> {
  const was = [...connectorsIn(useConnectors.getState(), root)];
  try {
    await ask("/save", { path: root, connectors: change(was), was });
    return undefined;
  } catch (e) {
    return (e as Error).message;
  } finally {
    await loadConnectors(root, snapshot);
  }
}

/** Puts a connector in the list, in place of the one that hangs on the same function for the same sender. */
export const withConnector = (list: Connector[], c: Connector, was?: Connector): Connector[] => [...list.filter((x) => connectorKey(x) !== connectorKey(c) && (!was || connectorKey(x) !== connectorKey(was))), c];
export const withoutConnector = (list: Connector[], c: Connector): Connector[] => list.filter((x) => connectorKey(x) !== connectorKey(c));

export const openConnector = (ask: ConnectorAsk) => useConnectors.setState({ dialog: ask });
export const closeConnector = () => useConnectors.setState({ dialog: undefined });
/** Another project is opened: what was read for the last one goes. */
export const forgetConnectors = () => useConnectors.setState({ lists: {}, dialog: undefined });
