import type { ApiCall, Backend, Connector, Snapshot } from "@pervidere/schema";
import { useEffect, useMemo } from "react";
import { addressOf, type Answering, backendFor, connectorBackend, connectorEndpoint, type Match, matchEndpoint } from "../../graph/backendMatch.ts";
import { type ConnectorIndex, indexConnectors, setConnectors } from "../../graph/connectors.ts";
import type { GraphIndex } from "../../graph/relations.ts";
import { useExplorer } from "../../store.ts";
import { folderOf, loadBackends, readBackend, readDirOf, type RepoState, useBackends } from "../../lib/backends.ts";
import { connectorsIn, loadConnectors, useConnectors } from "../../lib/connectors.ts";

/** A repository on the way from the project to where a row is. */
export interface Hop {
  name: string;
  dir: string;
  branch?: string;
  /** The endpoint gone into, and where it's written. */
  endpoint: string;
  file?: string;
  line?: number;
}
/** Where a request is written: the project itself (no `chain`), or a backend gone into. */
export interface At {
  root: string;
  snapshot: Snapshot;
  index: GraphIndex;
  chain: readonly Hop[];
}

/** The repositories gone through: `shop-web › shop-api › billing-api`. */
export const trailText = (at: At, project = projectOf(at)) => [project, ...at.chain.map((h) => h.name)].join(" › ");
const projectOf = (at: At) => (at.chain.length ? useExplorer.getState().snapshot?.rootDir : at.root)?.split(/[\\/]/).filter(Boolean).at(-1) ?? "project";

export interface Answer extends Answering {
  address: string;
  /** Its copy on this computer. */
  dir?: string;
  repo?: RepoState;
  match?: Match;
}

/** The project's backends, read again with it. */
export function useBackendsOf(root: string | undefined, version: unknown): readonly Backend[] {
  useEffect(() => {
    if (root) void loadBackends(root);
  }, [root, version]);
  return useBackends((s) => (root ? s.lists[root]?.backends : undefined)) ?? NONE;
}
const NONE: readonly Backend[] = [];

/** The project's connectors, read again with it, as the call tree takes them. */
export function useConnectorsOf(snapshot: Snapshot | null | undefined): ConnectorIndex | undefined {
  const root = snapshot?.rootDir;
  useEffect(() => {
    if (root && snapshot) void loadConnectors(root, snapshot);
  }, [root, snapshot]);
  const list = useConnectors((s) => connectorsIn(s, root));
  return useMemo(() => {
    if (snapshot) setConnectors(snapshot, list);
    return indexConnectors(list);
  }, [list, snapshot]);
}

/** The backend a request goes to, and once it's read (`open`: read it now) the endpoint that answers. */
export function useAnswer(at: At, call: Pick<ApiCall, "base" | "path" | "via" | "method">, path: string | undefined, open: boolean, connector?: Connector): Answer | undefined {
  const list = useBackends((s) => s.lists[at.root]);
  const folders = useBackends((s) => s.folders);
  const address = addressOf(call, path);
  // a connector that names its backend goes there, whatever its address starts with
  const named = connector && list ? connectorBackend(list.backends, connector) : undefined;
  const to = named ?? (list?.backends.length ? backendFor(list.backends, call, address) : undefined);
  const dir = to && folderOf(at.root, to.backend, { folders, lists: { [at.root]: list } });
  const repo = useBackends((s) => (to && dir ? s.repos[readDirOf(dir, to.backend)] : undefined));
  const backend = to?.backend;
  useEffect(() => {
    if (open && dir && backend) void readBackend(dir, backend);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when it opens, or its copy or its entry changes
  }, [open, dir, backend?.git, backend?.folder]);
  if (!to) return undefined;
  // (the endpoint it names, when it names one: gone from the backend, none answers)
  const match = repo?.snapshot ? ((named && connector ? connectorEndpoint(repo.snapshot, connector) : undefined) ?? matchEndpoint(repo.snapshot, call, to, address)) : undefined;
  return { ...to, address, ...(dir ? { dir } : {}), ...(repo ? { repo } : {}), ...(match ? { match } : {}) };
}
