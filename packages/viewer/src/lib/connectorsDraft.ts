import type { AgentEngine, ConnectorBackendWork, ConnectorsDraft, ConnectorWork } from "@pervidere/schema";
import { create } from "zustand";
import { endpointKey, endpointsOf } from "../graph/backendMatch.ts";
import { connectorKey, seenOf } from "../graph/connectors.ts";
import { useExplorer } from "../store.ts";
import { folderOf, loadBackends, readBackend, readDirOf, useBackends } from "./backends.ts";
import { loadConnectors, saveConnectors } from "./connectors.ts";
import { modelFor } from "./contractsDraft.ts";
import { getJson } from "./tests.ts";

/*
 * "Connect requests": an assistant says what the requests the code doesn't tell are, outside the chat
 * (scanner/src/connectorsDraft.ts holds its proposals and checks them against the code). You tick the ones to
 * keep, and only those go into `.pervidere/connectors.json` (components/backends/ConnectDialog.tsx).
 */

/** The app's own skill, or yours of the same name (scanner connectSkill.ts). */
export const CONNECT_SKILL_NAME = "connect-backend";

interface ConnectStore {
  root?: string;
  /** The dialog is on screen; with no draft it asks whom to ask. */
  open: boolean;
  /** What would be asked: the requests the dialog was opened for. */
  work: readonly ConnectorWork[];
  /** Why they are asked now ("new since the last scan"), over the list. */
  note?: string;
  words: string;
  draft?: ConnectorsDraft;
  /** Proposals unticked: they aren't kept. */
  off: readonly string[];
  busy: boolean;
  problem?: string;
  /** The requests of the open project the code doesn't tell, as counted after it was read last (ConnectDialog's useNewRequests). */
  untold: readonly ConnectorWork[];
  untoldRoot?: string;
}
export const useConnect = create<ConnectStore>(() => ({ open: false, work: [], words: "", off: [], busy: false, untold: [] }));

/**
 * What there is to do about the open project's requests the code doesn't tell, wherever requests are shown:
 * an assistant is at them, its proposals wait for a review, or they can be asked about (CONN-12).
 */
export type ConnectOffer = { kind: "working" | "review" | "connect"; n: number };
export function connectOffer(s: Pick<ConnectStore, "root" | "draft" | "untold" | "untoldRoot">, root: string | undefined): ConnectOffer | undefined {
  if (!root) return undefined;
  const draft = s.root === root ? s.draft : undefined;
  if (draft?.state === "working") return { kind: "working", n: draft.asked };
  if (draft?.state === "ready" && draft.proposals.length) return { kind: "review", n: draft.proposals.length };
  const n = s.untoldRoot === root ? s.untold.length : 0;
  return n ? { kind: "connect", n } : undefined;
}
export const useConnectOffer = (): ConnectOffer | undefined => {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const key = useConnect((s) => {
    const o = connectOffer(s, root);
    return o ? `${o.kind}:${o.n}` : "";
  });
  const [kind, n] = key.split(":");
  return kind ? { kind: kind as ConnectOffer["kind"], n: Number(n) } : undefined;
};
/** `Connect 3 requests…`, `Review 2 proposals…`, `Claude is connecting requests…` */
export const offerLabel = (o: ConnectOffer, ai: string): string => (o.kind === "working" ? `${ai} is connecting requests…` : o.kind === "review" ? `Review ${o.n === 1 ? "1 proposal" : `${o.n} proposals`}…` : `Connect ${o.n === 1 ? "1 request" : `${o.n} requests`}…`);
/** Every request of the open project the code doesn't tell, at once; what an assistant already proposed shows itself instead. */
export function connectAll() {
  const s = useConnect.getState();
  connectRequests(s.untoldRoot === rootNow() ? s.untold : []);
}

const rootNow = () => useExplorer.getState().snapshot?.rootDir;
const post = <T>(sub: string, body: Record<string, unknown> = {}) => getJson<T>(`/api/backends/connectors/draft${sub}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: rootNow(), ...body }) });

const POLL_MS = 700;
/** The proposals this window has told about already. */
const said = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;
/** Follows the proposals being made, here or before the page was loaded again. */
export async function followConnect(): Promise<void> {
  clearTimeout(timer);
  const root = rootNow();
  if (!root) return;
  // (another project's proposals aren't this one's)
  if (useConnect.getState().root !== root) useConnect.setState({ root, draft: undefined, off: [] });
  let working = useConnect.getState().draft?.state === "working";
  try {
    const { draft } = await getJson<{ draft?: ConnectorsDraft }>(`/api/backends/connectors/draft?path=${encodeURIComponent(root)}`);
    if (rootNow() !== root) return;
    const s = useConnect.getState();
    if (s.busy) return;
    // said once for each set of proposals: when the assistant ends, or when the project is opened again and they wait
    if (draft?.state === "ready" && draft.proposals.length && !s.open && !said.has(draft.id)) {
      const n = draft.proposals.length;
      useExplorer.getState().notify(working ? `${n === 1 ? "A request is" : `${n} requests are`} told: nothing is kept until you review them` : `${n === 1 ? "A proposal for a request waits" : `Proposals for ${n} requests wait`} for your review`, "info", { label: "Review", run: () => useConnect.setState({ open: true }) });
    }
    if (draft?.state === "ready") said.add(draft.id);
    working = draft?.state === "working";
    useConnect.setState({ root, draft, ...(draft?.id !== s.draft?.id ? { off: [] } : {}) });
  } catch {
    // the server is away: asked again while something was being told
  }
  if (working) timer = setTimeout(() => void followConnect(), POLL_MS);
}

/** Opens the dialog for these requests; proposals there are show themselves instead. */
export function connectRequests(work: readonly ConnectorWork[], note?: string) {
  const root = rootNow();
  if (!root) return;
  const s = useConnect.getState();
  useConnect.setState({ root, open: true, work, note, problem: undefined, draft: s.root === root ? s.draft : undefined });
  void followConnect();
}
export const closeConnect = () => useConnect.setState({ open: false });


async function acting(run: () => Promise<void>) {
  if (useConnect.getState().busy) return;
  useConnect.setState({ busy: true, problem: undefined });
  try {
    await run();
  } catch (e) {
    useConnect.setState({ problem: (e as Error).message });
  } finally {
    useConnect.setState({ busy: false });
  }
}

/** The project's backends with their endpoints, as far as their code is on this computer. */
export async function backendsWork(root: string): Promise<ConnectorBackendWork[]> {
  await loadBackends(root);
  const out: ConnectorBackendWork[] = [];
  for (const b of useBackends.getState().lists[root]?.backends ?? []) {
    const dir = folderOf(root, b);
    if (dir) await readBackend(dir, b).catch(() => undefined);
    const snapshot = dir ? useBackends.getState().repos[readDirOf(dir, b)]?.snapshot : undefined;
    out.push({ name: b.name, endpoints: snapshot ? endpointsOf(snapshot).map((e) => ({ key: endpointKey(e), ...(snapshot.nodes[e.id]?.filePath ? { file: snapshot.nodes[e.id]!.filePath } : {}) })) : [] });
  }
  return out;
}

/** Asks the assistant about the dialog's requests. */
export const startConnect = (engine: AgentEngine) =>
  acting(async () => {
    const root = rootNow();
    const { work, words } = useConnect.getState();
    if (!root || !work.length) return;
    const backends = await backendsWork(root);
    const { draft } = await post<{ draft: ConnectorsDraft }>("", { engine, work, backends, ...(words.trim() ? { words: words.trim() } : {}), ...(modelFor(engine, root) ? { model: modelFor(engine, root) } : {}) });
    useConnect.setState({ root, draft, off: [] });
    timer = setTimeout(() => void followConnect(), POLL_MS);
  });

export const stopConnect = () =>
  acting(async () => {
    clearTimeout(timer);
    await post("/stop");
    useConnect.setState({ draft: undefined });
  });
/** Drops the proposals: nothing of them is kept. */
export const dropConnect = () =>
  acting(async () => {
    await post("/forget");
    useConnect.setState({ draft: undefined, off: [] });
  });

export const tickProposal = (key: string, on: boolean) => useConnect.setState((s) => ({ off: on ? s.off.filter((k) => k !== key) : [...new Set([...s.off, key])] }));
/** The proposals that would be kept. */
export const tickedOf = (s: Pick<ConnectStore, "draft" | "off">) => (s.draft?.proposals ?? []).filter((c) => !s.off.includes(connectorKey(c)));

/** Keeps the ticked proposals in the project's file; the rest stay to be looked at. */
export const acceptConnect = () =>
  acting(async () => {
    const s = useConnect.getState();
    const keys = tickedOf(s).map(connectorKey);
    const root = rootNow();
    if (!s.draft || !keys.length || !root) return;
    await post("/save", { id: s.draft.id, keys });
    const snapshot = useExplorer.getState().snapshot ?? undefined;
    await loadConnectors(root, snapshot);
    // as the code is now: when their function changes, they say they may be out of date
    if (snapshot?.rootDir === root) await saveConnectors(root, (all) => all.map((c) => (keys.includes(connectorKey(c)) && !c.seen && seenOf(snapshot, c.from) ? { ...c, seen: seenOf(snapshot, c.from) } : c)), snapshot);
    useConnect.setState({ draft: undefined, off: [] });
    await followConnect();
    if (!useConnect.getState().draft) useConnect.setState({ open: false });
  });
