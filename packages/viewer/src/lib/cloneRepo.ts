import type { CloneEvent, CloneHost, CloneListing, CloneProtocol, CloneRepo } from "@pervidere/schema";
import { create } from "zustand";
import { readNdjson } from "./api.ts";
import { read } from "./projects.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { useExplorer } from "../store.ts";
import { markCloned } from "./welcome.ts";

/*
 * Clone repository… (G2, Bart: "get a project from a repo without a folder"): the dialog's state, the
 * listing of every host the user's gh / glab are logged in to (GET /api/clone/repos), and the clone
 * itself (POST /api/clone, NDJSON progress; Cancel aborts it, the server stops git and removes the
 * folder). A finished clone opens as a project, as Open folder does.
 */

/** Where clones go (Settings › Project › "Clone into", and the dialog remembers the last folder used). */
export const CLONE_PARENT_KEY = "pervidere.cloneParent";
export const readCloneParent = () => readSetting(CLONE_PARENT_KEY, "");
export const writeCloneParent = (dir: string) => writeSetting(CLONE_PARENT_KEY, dir.trim());

export interface CloneJob {
  state: "running" | "error" | "cancelled";
  phase: string;
  percent?: number;
  detail?: string;
  overall: number;
  dest?: string;
  error?: string;
}

interface CloneState {
  open: boolean;
  listing?: CloneListing;
  loading: boolean;
  error?: string;
  query: string;
  /** "all" or one host. */
  host: string;
  /** The selected repository (`repoKey`). */
  selected?: string;
  /** "list": pick a repository; "url": paste an address. */
  source: "list" | "url";
  url: string;
  parent: string;
  folderName: string;
  /** The user typed a folder name: picking another repository keeps it. */
  nameTouched: boolean;
  /** Chosen protocol, else the host CLI's. */
  protocol?: CloneProtocol;
  job?: CloneJob;
  /** What to do with the copy, instead of opening it as a project (a backend of this one). */
  then?: (dir: string) => void;
}

export const useClone = create<CloneState>(() => ({ open: false, loading: false, query: "", host: "all", source: "list", url: "", parent: "", folderName: "", nameTouched: false }));

export const repoKey = (r: Pick<CloneRepo, "host" | "fullPath">) => `${r.host}/${r.fullPath}`;

/** The repositories shown: the host picked, every word of the search in name, path or description. */
export function visibleRepos(repos: readonly CloneRepo[], host: string, query: string): CloneRepo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return repos.filter((r) => (host === "all" || r.host === host) && words.every((w) => `${r.name} ${r.fullPath} ${r.description ?? ""}`.toLowerCase().includes(w)));
}

/** The URL a repository is cloned from: the protocol chosen, else its host CLI's (`git_protocol`). */
export function cloneUrlOf(r: CloneRepo, hosts: readonly CloneHost[], protocol?: CloneProtocol): string {
  const p = protocol ?? hosts.find((h) => h.host === r.host)?.protocol ?? "https";
  return p === "ssh" && r.sshUrl ? r.sshUrl : r.httpsUrl;
}

/** The folder name an address suggests (its last part, no `.git`). */
export function folderNameOf(url: string): string {
  const last = url.trim().replace(/[/\\]+$/, "").split(/[/:\\]/).pop() ?? "";
  return last.replace(/\.git$/i, "");
}

/** The line under a repository's name: "updated 3 days ago". */
export function updatedLabel(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const days = Math.floor((now - t) / 86_400_000);
  if (days < 1) return "updated today";
  if (days === 1) return "updated yesterday";
  if (days < 30) return `updated ${days} days ago`;
  if (days < 365) return `updated ${Math.floor(days / 30)} mo ago`;
  return `updated ${new Date(t).toISOString().slice(0, 10)}`;
}

export const selectedRepo = (s: CloneState = useClone.getState()) => s.listing?.repos.find((r) => repoKey(r) === s.selected);

/** What Clone would fetch now (the pasted address, else the selected repository's URL). */
export function privateCloneAddress(input: string) {
  try {
    const url = new URL(input.trim());
    return !!(url.password || (url.protocol !== "ssh:" && url.username) || url.search || url.hash);
  } catch { return false; }
}

export function cloneSource(s: CloneState = useClone.getState()): string | undefined {
  if (s.source === "url") return privateCloneAddress(s.url) ? undefined : s.url.trim() || undefined;
  const r = selectedRepo(s);
  return r ? cloneUrlOf(r, s.listing?.hosts ?? [], s.protocol) : undefined;
}

let seq = 0;
/** Reads the listing (cached by the server for a minute; `refresh` asks the hosts again). */
export async function loadCloneRepos(refresh = false): Promise<void> {
  const mine = ++seq;
  useClone.setState({ loading: true, error: undefined });
  try {
    const res = await fetch(`/api/clone/repos${refresh ? "?refresh=1" : ""}`);
    const data = (await res.json()) as CloneListing & { error?: string };
    if (!res.ok || !Array.isArray(data.repos)) throw new Error(data.error ?? `Couldn't list repositories (${res.status})`);
    if (mine !== seq) return;
    const s = useClone.getState();
    useClone.setState({
      listing: data,
      loading: false,
      parent: s.parent || data.defaultParent,
      // a host that's gone from the list: back to all
      host: s.host === "all" || data.hosts.some((h) => h.host === s.host) ? s.host : "all",
    });
  } catch (e) {
    if (mine === seq) useClone.setState({ loading: false, error: (e as Error).message });
  }
}

/** Opens the dialog (a URL prefilled: the "Paste URL" tab). */
export function openCloneDialog(url?: string, then?: (dir: string) => void) {
  const s = useClone.getState();
  if (s.open) return;
  useClone.setState({
    open: true,
    then,
    source: url ? "url" : s.source,
    url: url ?? s.url,
    parent: readCloneParent() || s.listing?.defaultParent || s.parent,
    job: s.job?.state === "running" ? s.job : undefined,
    ...(url ? { folderName: folderNameOf(url), nameTouched: false } : {}),
  });
  void loadCloneRepos();
}

export function closeCloneDialog() {
  // a running clone keeps running only while its dialog is open: closing cancels it
  if (useClone.getState().job?.state === "running") cancelClone();
  useClone.setState({ open: false });
}

export function selectRepo(r: CloneRepo) {
  const s = useClone.getState();
  useClone.setState({ selected: repoKey(r), source: "list", ...(s.nameTouched ? {} : { folderName: r.name }) });
}

export function setPastedUrl(url: string) {
  const s = useClone.getState();
  useClone.setState({ url, ...(s.nameTouched ? {} : { folderName: privateCloneAddress(url) ? "" : folderNameOf(url) }) });
}

let abort: AbortController | undefined;

/** Clones what's chosen into parent/folderName, then opens it as a project. */
export async function startCloneNow(): Promise<void> {
  const s = useClone.getState();
  const url = cloneSource(s);
  if (!url || !s.parent.trim() || !s.folderName.trim() || s.job?.state === "running") return;
  abort = new AbortController();
  const mine = abort;
  useClone.setState({ job: { state: "running", phase: "Connecting", overall: 0 } });
  let done: string | undefined;
  let failed: string | undefined;
  try {
    const res = await fetch("/api/clone", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url, parentDir: s.parent.trim(), folderName: s.folderName.trim() }), signal: mine.signal });
    if (!res.ok || !res.body) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error ?? `Couldn't clone (${res.status})`);
    }
    await readNdjson<CloneEvent>(res.body, (e) => {
      const job = useClone.getState().job;
      if (!job) return;
      if (e.type === "started") useClone.setState({ job: { ...job, dest: e.dest } });
      else if (e.type === "progress") useClone.setState({ job: { ...job, phase: e.phase, percent: e.percent, detail: e.detail, overall: Math.max(job.overall, e.overall) } });
      else if (e.type === "done") done = e.path;
      else if (e.type === "error") failed = e.message;
      else if (e.type === "cancelled") failed = "cancelled";
    });
  } catch (e) {
    failed = mine.signal.aborted ? "cancelled" : (e as Error).message;
  }
  if (abort === mine) abort = undefined;
  if (done) {
    writeCloneParent(s.parent);
    const { then } = useClone.getState();
    useClone.setState({ job: undefined, open: false, then: undefined, selected: undefined, url: "", folderName: "", nameTouched: false });
    if (then) {
      useExplorer.getState().notify(`Cloned ${s.folderName.trim()}`, "done");
      return then(done);
    }
    useExplorer.getState().notify(`Cloned ${s.folderName.trim()}: opening it`, "done");
    markCloned(done);
    await read(done, {});
    return;
  }
  const job = useClone.getState().job;
  useClone.setState({ job: failed === "cancelled" ? { ...(job ?? { phase: "", overall: 0 }), state: "cancelled" } : { ...(job ?? { phase: "", overall: 0 }), state: "error", error: failed ?? "The clone stopped" } });
}

/** Stops the running clone (the server kills git and removes the half-made folder). */
export function cancelClone() {
  abort?.abort();
}
