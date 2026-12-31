import type { AgentEngine, SkillDef } from "@pervidere/schema";
import type { ContractsDraft } from "@pervidere/schema/contracts";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { currentEngine, threadHooks } from "./agent.ts";
import { useAssistants } from "./assistants.ts";
import { loadContracts, pickFolder, showContracts, useContracts } from "./contracts.ts";
import { type FolderView, folderViews } from "./contractsView.ts";
import { getJson } from "./tests.ts";

/*
 * "Write contracts": an assistant drafts them outside the chat (scanner/src/contractsDraft.ts holds the
 * draft and its checks), you tick the ones to keep, and only those are written. The page is a part of the
 * Contracts view (components/contracts/ContractsDraft.tsx).
 */

/** The app's own skill, or yours of the same name (scanner contractSkill.ts). */
export const CONTRACT_SKILL_NAME = "write-contracts";

interface DraftStore {
  root?: string;
  /** The page is on screen; with no draft it asks what to write. */
  open: boolean;
  /** The folder asked for ("" is the whole project). */
  dir: string;
  words: string;
  draft?: ContractsDraft;
  /** Files unticked: they aren't saved. */
  off: readonly string[];
  busy: boolean;
}
export const useContractsDraft = create<DraftStore>(() => ({ open: false, dir: "", words: "", off: [], busy: false }));

const rootNow = () => useExplorer.getState().snapshot?.rootDir;
const post = <T>(sub: string, body: Record<string, unknown> = {}) => getJson<T>(`/api/contracts/draft${sub}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: rootNow(), ...body }) });
const say = (e: unknown) => useExplorer.getState().notify((e as Error).message, "failed");

const POLL_MS = 700;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Follows the draft being written, here or before the page was loaded again. */
export async function followDraft(): Promise<void> {
  clearTimeout(timer);
  const root = rootNow();
  if (!root) return;
  let working = useContractsDraft.getState().draft?.state === "working";
  try {
    const { draft } = await getJson<{ draft?: ContractsDraft }>(`/api/contracts/draft?path=${encodeURIComponent(root)}`);
    if (rootNow() !== root) return;
    const s = useContractsDraft.getState();
    if (s.busy) return;
    if (working && draft?.state === "ready" && !s.open) useExplorer.getState().notify(`${draft.files.length === 1 ? "A contract is" : `${draft.files.length} contracts are`} written: look at them in Contracts`, "done");
    working = draft?.state === "working";
    useContractsDraft.setState({ root, draft, ...(draft?.id !== s.draft?.id ? { off: [] } : {}) });
  } catch {
    // the server is away: asked again while something was being written
  }
  if (working) timer = setTimeout(() => void followDraft(), POLL_MS);
}

/** Opens the page, for a folder or the whole project; a draft there is shows itself. */
export function writeContracts(dir?: string) {
  const root = rootNow();
  if (!root) return;
  const s = useContractsDraft.getState();
  const kept = s.root === root ? s.draft : undefined;
  useContractsDraft.setState({ root, open: true, draft: kept, dir: dir ?? (s.root === root ? s.dir : "") });
  showContracts();
  void followDraft();
}
export const closeDraft = () => useContractsDraft.setState({ open: false });

/** The model a job outside the chat is asked with: the one picked for that assistant. */
export const modelFor = (engine: AgentEngine, root: string) => (engine === "claude" ? threadHooks.settings(root).model : useAssistants.getState().model[engine]) || undefined;

async function acting(run: () => Promise<void>) {
  if (useContractsDraft.getState().busy) return;
  useContractsDraft.setState({ busy: true });
  try {
    await run();
  } catch (e) {
    say(e);
  } finally {
    useContractsDraft.setState({ busy: false });
  }
}

/** Starts writing with the assistant in use. */
export const startDraft = () =>
  acting(async () => {
    const engine = currentEngine();
    const root = rootNow();
    if (!engine || !root) return;
    const { dir, words } = useContractsDraft.getState();
    const model = modelFor(engine, root);
    const { draft } = await post<{ draft: ContractsDraft }>("", { dir, engine, ...(model ? { model } : {}), ...(words.trim() ? { words: words.trim() } : {}) });
    if (rootNow() === root) useContractsDraft.setState({ draft, off: [] });
  }).then(() => followDraft());

/** Stops the writing, or lets the draft go; the page asks again. */
export const dropDraft = () =>
  acting(async () => {
    clearTimeout(timer);
    await post(useContractsDraft.getState().draft?.state === "working" ? "/stop" : "/forget");
    useContractsDraft.setState({ draft: undefined, off: [] });
  });

export const tickFile = (file: string, on: boolean) => useContractsDraft.setState((s) => ({ off: on ? s.off.filter((f) => f !== file) : [...s.off, file] }));

/** Writes the ticked files; the view then shows the first of them. */
export const saveDraft = () =>
  acting(async () => {
    const { draft, off } = useContractsDraft.getState();
    if (!draft) return;
    const files = draft.files.map((f) => f.file).filter((f) => !off.includes(f));
    if (!files.length) return;
    const { saved, left } = await post<{ saved: string[]; left: string[] }>("/save", { id: draft.id, files });
    if (left.length) useExplorer.getState().notify(`Not saved: ${left.join("; ")}`, "failed");
    else useContractsDraft.setState({ open: false, draft: undefined, off: [], words: "" });
    await loadContracts();
    const first = saved[0];
    if (first && !left.length) pickFolder(first.slice(0, Math.max(0, first.lastIndexOf(".contracts") - 1)));
  }).then(() => (useContractsDraft.getState().draft ? followDraft() : undefined));

/** The draft as folders and lines with their states, as the view shows the saved ones (no test has run for them). */
export const draftViews = (d: ContractsDraft): FolderView["files"] =>
  folderViews({ root: "", folders: [{ dir: "", files: d.files, concepts: [], skills: [], exempt: [] }], problems: d.problems, changedAt: {}, scanned: 0 }, { results: {}, fileResults: {} })[0]!.files;

/** The skill it follows here: yours over the app's, the project's first. */
export function contractSkillOf(skills: readonly SkillDef[] | undefined): SkillDef | undefined {
  const all = (skills ?? []).filter((s) => s.name === CONTRACT_SKILL_NAME && !s.invalid);
  return all.find((s) => s.source === "project") ?? all[0];
}

/** Folders to pick from: those with code, three deep, the one asked for among them. */
export function draftFolders(files: Iterable<string>, dir: string): string[] {
  const out = new Set<string>(dir ? [dir] : []);
  for (const f of files) {
    const parts = f.split("/").slice(0, -1);
    for (let i = 1; i <= Math.min(3, parts.length); i++) out.add(parts.slice(0, i).join("/"));
  }
  return [...out].sort().slice(0, 200);
}

let started = false;
/** A draft left from before (a reload), and the page closed when another project opens (App.tsx, once). */
export function startContractsDraft() {
  if (started) return;
  started = true;
  let root = rootNow();
  if (root) void followDraft();
  useExplorer.subscribe((s) => {
    const now = s.snapshot?.rootDir;
    if (now === root) return;
    root = now;
    clearTimeout(timer);
    useContractsDraft.setState({ root: now, open: false, draft: undefined, off: [], words: "", dir: "" });
    if (now) void followDraft();
  });
  // a folder picked in the side panel shows its contract
  useContracts.subscribe((s, p) => {
    if (s.folder !== p.folder && s.folder !== undefined) closeDraft();
  });
}
