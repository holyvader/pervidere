import { type AgentEngine, ENGINE_NAME, type GitBranchFlow, type GitCommitDetails, type GitLocate, type GitLogPage, type GitRefs, type GitResolve, type GitOverview, type GitRequestList, type GitStatus, type GitSynced, type GitTools, type GraphNode, type ProviderSetting, type NextNodeInfo, type NextRouteInfo, type ProjectChange, type RequestSource, type RouteInfo, type ScanEvent, type Snapshot, type SnapshotIndexEntry, type RequestPlan } from "@pervidere/schema";
import { applyDiff } from "./diff.ts";
import { noteAppGitWrite } from "./appGitWrites.ts";

export interface SnapshotList {
  dir: string;
  /** The desktop app's server log (where scan failures are detailed); absent in dev. */
  logFile?: string;
  /** Set by the desktop app's server. */
  desktop?: boolean;
  /** How the server's scanner builds snapshots now (scanner/src/version.ts); absent from older servers. */
  scanVersion?: string;
  /** Where thread worktrees live: their folders are left out of Recent (F2.5.b). */
  threadsRoot?: string;
  snapshots: (Pick<SnapshotIndexEntry, "file" | "createdAt"> & Partial<SnapshotIndexEntry>)[];
}

/** The server's log file, once known (the desktop app reports it with the snapshot list). */
export let serverLogFile: string | undefined;
/** Whether the viewer runs in the desktop app (its server says so with the snapshot list). */
export let serverIsDesktop = false;

/** How the server builds snapshots now (`scanVersion`), once the snapshot list said. */
export let serverScanVersion: string | undefined;
/** The snapshot list as last fetched (newer than the app's copy while that is being set). */
export let lastSnapshotList: SnapshotList | undefined;

export async function fetchSnapshotList(): Promise<SnapshotList> {
  const res = await fetch("/api/snapshots/");
  if (!res.ok) throw new Error(`Failed to list snapshots (${res.status})`);
  const list = (await res.json()) as SnapshotList;
  serverLogFile = list.logFile;
  serverIsDesktop = list.desktop === true;
  serverScanVersion = list.scanVersion;
  lastSnapshotList = list;
  return list;
}

/**
 * Whether a snapshot (or its list entry) was built another way than the server builds them now: by
 * an older version of the app, or before snapshots recorded how (no `scanVersion`). Such a project
 * is read again when opened. Never with a server that doesn't say (nothing to compare with).
 */
export const isOutdated = (s: { scanVersion?: string } | undefined, current = serverScanVersion): boolean => !!s && !!current && s.scanVersion !== current;

/** A node as schema v2 / v3 wrote it. */
type OldNode = GraphNode & NextNodeInfo & { nextRole?: GraphNode["role"] };
type OldRoute = RouteInfo & NextRouteInfo;

/**
 * Upgrades older snapshots in place (schema v1 named invokes edges `calls` / `callsAction`; v2 named a
 * file's role `nextRole`; v3 kept Next.js details on the node and route, not under `next`); a diff's removed nodes become ghosts. An outdated snapshot is read again
 * anyway: this keeps it readable until then.
 */
export function normalizeSnapshot(s: Snapshot): Snapshot {
  if ((s.schemaVersion ?? 1) < 2) {
    for (const e of s.edges as { kind: string }[]) {
      if (e.kind === "calls") e.kind = "invokes";
      else if (e.kind === "callsAction") e.kind = "invokesAction";
    }
  }
  const v = s.schemaVersion ?? 1;
  if (v < 4) {
    const upgrade = (n: OldNode) => {
      if (v < 3) {
        if (n.nextRole && !n.role) n.role = n.nextRole;
        delete n.nextRole;
      }
      // v3 kept Next.js details at the top level
      const { dynamicApis, cache, invalidates, middleware } = n;
      if (dynamicApis || cache || invalidates || middleware) n.next = { ...n.next, dynamicApis, cache, invalidates, middleware };
      delete n.dynamicApis;
      delete n.cache;
      delete n.invalidates;
      delete n.middleware;
      const r = n.route as OldRoute | undefined;
      if (r && (r.rendering || r.middleware)) r.next = { ...r.next, rendering: r.rendering, middleware: r.middleware };
      if (r) {
        delete r.rendering;
        delete r.middleware;
      }
    };
    for (const n of Object.values(s.nodes)) upgrade(n);
    for (const n of Object.values(s.diff?.removed ?? {})) upgrade(n);
    for (const n of Object.values(s.diff?.before ?? {})) upgrade(n);
  }
  return applyDiff(s);
}

export async function fetchSnapshot(file: string): Promise<Snapshot> {
  const res = await fetch(`/api/snapshots/${encodeURIComponent(file)}`);
  if (!res.ok) throw new Error(`Failed to load ${file} (${res.status})`);
  return normalizeSnapshot(await res.json());
}

export interface FsListing {
  path: string;
  parent: string | null;
  /** `project`: a folder that is a project (Next.js: a next.config; package: a package.json). */
  entries: { name: string; path: string; kind: "dir" | "file"; project?: "next" | "package" }[];
  /** Project markers found in this dir (package.json, tsconfig.json, next.config.*). */
  markers: string[];
}

export async function listDir(path?: string): Promise<FsListing> {
  const res = await fetch(`/api/fs${path ? `?path=${encodeURIComponent(path)}` : ""}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? `Failed to list ${path}`);
  return data;
}

/**
 * Starts a scan and reports its events as they stream in (NDJSON): progress, the structure snapshot,
 * then the typed snapshot. Resolves when the stream ends; rejects if the scan can't start.
 */
/** How to scan: TypeScript type info, and merging files that declare one exported thing into it. */
export interface ScanSettings {
  types: boolean;
  merge: boolean;
  /** Diff mode: compare `head` (a branch / sha) or `request` (a PR / MR ref) with `base`. */
  diff?: { base?: string; head?: string; request?: string; requestInfo?: { title?: string; author?: string; url?: string }; worktree?: boolean; against?: "merge-base" | "base" };
  /** Read the newest commit of a branch (fetched first; the checkout isn't touched): origin's default one (`true`), or this one. Not with `diff`. */
  latest?: boolean | string;
}

/** The git repo a folder is in, with its branches. */
export async function fetchGit(path: string): Promise<GitOverview> {
  const res = await fetch(`/api/git?path=${encodeURIComponent(path)}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "git info failed");
  return data;
}

/** A file's text at a commit (`sha`), or in the working tree (`"worktree"`), for the code diff. `file` is relative to `dir` (the scanned folder). */
export async function fetchSource(dir: string, sha: string, file: string): Promise<{ text: string; truncated?: boolean; missing?: boolean; binary?: boolean; size?: number }> {
  const res = await fetch(`/api/git/source?path=${encodeURIComponent(dir)}&sha=${encodeURIComponent(sha)}&file=${encodeURIComponent(file)}`);
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error ?? `Couldn't read ${file}`);
  return data;
}

/** The GitHub / GitLab CLIs here (installed, logged in) and what Auto picks; `refresh` re-checks them. */
export async function fetchGitTools(path: string, refresh = false): Promise<GitTools> {
  const res = await fetch(`/api/git/tools?path=${encodeURIComponent(path)}${refresh ? "&refresh=1" : ""}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "checking the CLIs failed");
  return data;
}

/** A remote's Provider setting (git config `remote.<name>.pervidereprovider`): github / gitlab / none, or auto (unset). */
export async function setGitProvider(path: string, remote: string, provider: ProviderSetting | "auto"): Promise<void> {
  const res = await fetch("/api/git/provider", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, remote, provider }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "Couldn't save the provider");
}

/** Pull / merge requests on origin, from `source` (a network call): git's refs, or the host's CLI. */
/** Fetch (git fetch --prune) or Update project (pull, fast-forward only): the repo after it, `error` when it didn't. */
export async function gitAction(action: "fetch" | "pull", path: string): Promise<GitOverview> {
  if (action === "pull") noteAppGitWrite();
  const res = await fetch(`/api/git/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) });
  const data = await res.json();
  if (action === "pull") noteAppGitWrite();
  if (!res.ok) throw new Error(data.error ?? `git ${action} failed`);
  return data;
}

/** A new repository in the project folder (`git init`, POST /api/git/init): its root and branch, or the server's refusal. */
export async function gitInit(path: string): Promise<{ root: string; branch: string | null }> {
  const res = await fetch("/api/git/init", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) });
  const data = (await res.json().catch(() => ({}))) as { root?: unknown; branch?: unknown; error?: unknown };
  if (!res.ok || typeof data.root !== "string") throw new Error(typeof data.error === "string" ? data.error : `Couldn't initialize the repository (${res.status})`);
  return { root: data.root, branch: typeof data.branch === "string" ? data.branch : null };
}

export async function fetchGitRequests(path: string, source: RequestSource = "auto"): Promise<GitRequestList> {
  const res = await fetch(`/api/git/requests?path=${encodeURIComponent(path)}&source=${source}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "listing requests failed");
  return data;
}

export async function runScan(path: string, { types, merge, diff, latest }: ScanSettings, onEvent: (e: ScanEvent) => void, signal?: AbortSignal): Promise<void> {
  const ask = () =>
    fetch("/api/scan", {
      signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, types, merge, diff, latest: latest && !diff ? latest : undefined }),
    });
  let res = await ask();
  // busy: a read just cancelled is still winding down on the server (it stops the type checker, a
  // copy being exported…): asked again for a few seconds before giving up
  for (let tries = 0; res.status === 409 && tries < 30 && !signal?.aborted; tries++) {
    await new Promise((ok) => setTimeout(ok, 200));
    res = await ask();
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error ?? `Couldn't open the project (${res.status})`);
  }
  await readNdjson(res.body, onEvent);
}

/** Reads a stream of JSON lines (the servers' NDJSON responses), one call per line, until it ends. */
export async function readNdjson<T>(body: ReadableStream<Uint8Array<ArrayBuffer>>, onEvent: (e: T) => void): Promise<void> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += value;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) onEvent(JSON.parse(line) as T);
    }
    if (done) break;
  }
}

/** Deletes snapshot files (and their index entries). Returns the files removed. */
export async function deleteSnapshots(files: string[]): Promise<string[]> {
  const res = await fetch("/api/snapshots/", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ files }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Delete failed (${res.status})`);
  return data.removed ?? [];
}

/** Every uncommitted change in a project folder (new files too): what "Revert all changes" would undo. */
export async function fetchProjectChanges(path: string): Promise<ProjectChange[]> {
  const res = await fetch(`/api/git/changes?path=${encodeURIComponent(path)}`);
  const data = (await res.json().catch(() => ({}))) as { changes?: ProjectChange[]; error?: string };
  if (!res.ok || !data.changes) throw new Error(data.error ?? `Couldn't list the changes (${res.status})`);
  return data.changes;
}

/** Reverts a project folder to its last commit; `backup` is a commit holding what was reverted. */
export async function revertProject(path: string): Promise<{ reverted: number; backup: string | null }> {
  const res = await fetch("/api/git/revert", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) });
  const data = (await res.json().catch(() => ({}))) as { reverted?: number; backup?: string | null; error?: string };
  if (!res.ok || data.reverted === undefined) throw new Error(data.error ?? `Couldn't revert (${res.status})`);
  return { reverted: data.reverted, backup: data.backup ?? null };
}

/** The Changes view's files: the project folder's working tree against HEAD or the base branch (read only). */
/** The commits a sync brought in from the target branch (What changed): reachable from `to` and the target, not from `from`. */
export async function fetchGitSynced(path: string, from: string, to: string, target?: string): Promise<GitSynced> {
  const sp = new URLSearchParams({ path, from, to, ...(target ? { target } : {}) });
  const res = await fetch(`/api/git/synced?${sp}`, { cache: "no-store" });
  const data = (await res.json().catch(() => ({}))) as GitSynced;
  if (!res.ok) throw new Error(data.error ?? `Couldn't read what changed (${res.status})`);
  return { commits: Array.isArray(data.commits) ? data.commits : [], more: !!data.more, ...(data.target ? { target: data.target } : {}), ...(data.error ? { error: data.error } : {}) };
}

export async function fetchGitStatus(path: string, against: GitStatus["against"]): Promise<GitStatus> {
  const res = await fetch(`/api/git/status?path=${encodeURIComponent(path)}&against=${against}`);
  const data = (await res.json().catch(() => ({}))) as GitStatus & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Couldn't list the changes (${res.status})`);
  return data;
}

/** A file the Commit dialog commits: project-relative, a rename's old path too. */
export type CommitFileRef = { file: string; from?: string };

async function postGit<T>(route: string, body: unknown, fallback: string): Promise<T> {
  const res = await fetch(`/api/git/${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok || data.error) throw new Error(data.error ?? `${fallback} (${res.status})`);
  return data;
}

/** Commits only these files of the project folder (the Commit dialog); hooks run unless `hooks` is false. */
export const commitFiles = (path: string, files: CommitFileRef[], message: string, hooks: boolean) =>
  postGit<{ sha: string; branch: string | null; files: number }>("commit-files", { path, files, message, hooks }, "Couldn't commit");

/** Pushes the current branch (published with an upstream when it has none). Never forced. */
export const pushBranch = (path: string, hooks: boolean) => postGit<{ branch: string; remote: string; upstream: string; created: boolean }>("push", { path, hooks }, "Couldn't push");

/** The assistant's commit message for these files' changes (nothing in the repository changes). */
export const generateCommitMessage = (path: string, files: CommitFileRef[], model?: string, engine: AgentEngine = "claude") =>
  postGit<{ message: string }>("commit-message", { path, files, ...(model ? { model } : {}), ...(engine === "claude" ? {} : { engine }) }, `${ENGINE_NAME[engine]} couldn't write a message`).then((r) => r.message);

/** The pull / merge request the checked-out branch would get (nothing is written), then opening it as agreed. */
export const planRequest = (path: string) => postGit<RequestPlan>("open-request", { path, check: true }, "Couldn't read what a request would hold");
export const openRequest = (path: string, r: Pick<RequestPlan, "title" | "body" | "head" | "base">) => postGit<{ number: number; url?: string; existed?: boolean }>("open-request", { path, title: r.title, body: r.body, head: r.head, base: r.base }, "Couldn't open the request");

/** Reverts files of a project folder to their last commit, with one backup (the Changes view's selection). */
export async function revertFiles(path: string, files: { file: string; from?: string }[]): Promise<{ reverted: number; backup: string | null }> {
  const res = await fetch("/api/git/revert", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, files }) });
  const data = (await res.json().catch(() => ({}))) as { reverted?: number; backup?: string | null; error?: string };
  if (!res.ok || data.reverted === undefined) throw new Error(data.error ?? `Couldn't revert (${res.status})`);
  return { reverted: data.reverted, backup: data.backup ?? null };
}

/** Reverts one file of a project folder to its last commit (a renamed one: its old path too); `backup` holds what was reverted. */
export async function revertFile(path: string, file: string, from?: string): Promise<{ reverted: number; backup: string | null }> {
  const res = await fetch("/api/git/revert", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, file, ...(from ? { from } : {}) }) });
  const data = (await res.json().catch(() => ({}))) as { reverted?: number; backup?: string | null; error?: string };
  if (!res.ok || data.reverted === undefined) throw new Error(data.error ?? `Couldn't revert (${res.status})`);
  return { reverted: data.reverted, backup: data.backup ?? null };
}

/** A place in the code from the Code view's checker (scanner/src/codeNav.ts): 1-based line, 0-based UTF-16 columns. */
export interface CodeLocation {
  file: string;
  line: number;
  col: number;
  endCol: number;
  text: string;
  outside?: boolean;
  role?: "declaration" | "import" | "usage";
  /** A problem's (the problems list). */
  severity?: "error" | "warning";
}
export interface CodeNavAnswer {
  name?: string;
  locations: CodeLocation[];
  error?: string;
}

/** Go to declaration / find usages of the name at a position (TypeScript's checker, on the working tree). */
export async function fetchCodeNav(what: "definition" | "usages" | "typeDefinition" | "implementation", dir: string, file: string, line: number, col: number, rev?: string): Promise<CodeNavAnswer> {
  const q = new URLSearchParams({ path: dir, file, line: String(line), col: String(col), ...(rev ? { rev } : {}) });
  const res = await fetch(`/api/code/${what}?${q}`);
  const data = (await res.json()) as CodeNavAnswer;
  if (!res.ok) throw new Error(data.error ?? `Couldn't ask about ${file}`);
  return data;
}

export interface CodeHover {
  name?: string;
  kind?: string;
  type?: string;
  docs?: string;
  tags?: { name: string; text?: string }[];
  /** A component's own props, required first (scanner's codeNav `CodeProp`). */
  props?: { name: string; type: string; optional?: boolean; docs?: string }[];
  error?: string;
}

/** Parameter hints at a position (scanner's codeNav `CodeSignatureHelp`). */
export interface CodeSignatureHelp {
  signatures?: { name: string; params: { label: string; docs?: string }[]; returns?: string; docs?: string }[];
  active?: number;
  param?: number;
  line?: number;
  col?: number;
  error?: string;
}

export async function fetchSignature(dir: string, file: string, line: number, col: number, rev?: string, signal?: AbortSignal, explicit = false): Promise<CodeSignatureHelp> {
  const q = new URLSearchParams({ path: dir, file, line: String(line), col: String(col), ...(rev ? { rev } : {}), ...(explicit ? { explicit: "1" } : {}) });
  const res = await fetch(`/api/code/signature?${q}`, { signal });
  return (await res.json()) as CodeSignatureHelp;
}

/** The type and docs of the name at a position (the Code view's hover). */
export async function fetchHover(dir: string, file: string, line: number, col: number, rev?: string, signal?: AbortSignal): Promise<CodeHover> {
  const q = new URLSearchParams({ path: dir, file, line: String(line), col: String(col), ...(rev ? { rev } : {}) });
  const res = await fetch(`/api/code/hover?${q}`, { signal });
  return (await res.json()) as CodeHover;
}

/** A problem TypeScript reports in a file (scanner/src/codeNav.ts `fileProblems`). */
export interface CodeProblem {
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  message: string;
  code: number;
  severity: "error" | "warning";
}

/** Code TypeScript only hints at (scanner's codeNav `CodeHint`): unused, deprecated. */
export interface CodeHint extends Omit<CodeProblem, "severity"> {
  tag: "unused" | "deprecated";
}

/** What the checker knows about a name (scanner's codeNav `CodeSemantic`): a parameter, a type parameter, a module-level variable. */
export interface CodeSemantic {
  line: number;
  col: number;
  len: number;
  kind: "param" | "tparam" | "global";
}

/** A file's errors and warnings (the working tree), its hints and the checker's colours. */
export async function fetchProblems(dir: string, file: string, rev?: string): Promise<{ problems: CodeProblem[]; hints?: CodeHint[]; semantic?: CodeSemantic[]; error?: string }> {
  const q = new URLSearchParams({ path: dir, file, ...(rev ? { rev } : {}) });
  const res = await fetch(`/api/code/problems?${q}`);
  return (await res.json()) as { problems: CodeProblem[]; hints?: CodeHint[]; semantic?: CodeSemantic[]; error?: string };
}

export interface SearchOptions {
  regex?: boolean;
  caseSensitive?: boolean;
  word?: boolean;
  include?: string;
}

/** Find in files: matches of `query` in the project's text files (the working tree). */
export async function searchInFiles(dir: string, query: string, opts: SearchOptions, signal?: AbortSignal): Promise<{ locations: CodeLocation[]; truncated?: boolean; error?: string }> {
  const q = new URLSearchParams({ path: dir, q: query, ...(opts.regex ? { regex: "1" } : {}), ...(opts.caseSensitive ? { case: "1" } : {}), ...(opts.word ? { word: "1" } : {}), ...(opts.include ? { include: opts.include } : {}) });
  const res = await fetch(`/api/code/search?${q}`, { signal });
  return (await res.json()) as { locations: CodeLocation[]; truncated?: boolean; error?: string };
}

export interface RenamePlan {
  name?: string;
  edits: { file: string; line: number; col: number; endCol: number; text: string; insert: string }[];
  refused?: string;
  applied?: { places: number; files: number };
  error?: string;
}

/** Rename: the places TypeScript would change (`apply` false), or change them on disk (a POST). */
export async function fetchRename(dir: string, file: string, line: number, col: number, to: string, apply: boolean, rev?: string, signal?: AbortSignal): Promise<RenamePlan> {
  const q = new URLSearchParams({ path: dir, file, line: String(line), col: String(col), to, ...(apply ? { apply: "1" } : {}), ...(rev ? { rev } : {}) });
  const res = await fetch(`/api/code/rename?${q}`, { method: apply ? "POST" : "GET", signal });
  return (await res.json()) as RenamePlan;
}

/** The editor's unsaved text of a file (`null`: back to the disk's): problems, completions and moves answer on it. */
export async function sendBuffer(dir: string, file: string, text: string | null): Promise<void> {
  await fetch("/api/code/buffer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: dir, file, text }) });
}

/** Saves a file; `expected` (textHash of the text it was opened with) → a conflict when the disk changed since. */
export async function saveCode(dir: string, file: string, text: string, expected?: string): Promise<{ saved: boolean; conflict?: boolean; error?: string }> {
  const res = await fetch("/api/code/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: dir, file, text, expected }) });
  return (await res.json()) as { saved: boolean; conflict?: boolean; error?: string };
}

/** A completion row as the server sends it (scanner's codeNav `CodeCompletion`). */
export interface CodeCompletion {
  label: string;
  kind?: string;
  /** TypeScript's sortText. */
  sort?: string;
  insert?: string;
  group: "project" | "library" | "global";
  /** In scope here; else a global, or a name an import would bring in. */
  scope: boolean;
  /** Where it's declared: a path from this file, a package, `lib.dom`. */
  source?: string;
  /** Not imported yet: the module picking it imports it from. */
  import?: string;
  /** That module's default export: `import Name from`. */
  importDefault?: boolean;
  /** A JSX attribute's value, by its type: `name=""`, `name={}`, the name alone. */
  attr?: "string" | "expr" | "bare";
  params?: string;
  type?: string;
  deprecated?: boolean;
  /** Declared by the receiver's own type (after `.`), beside inherited members. */
  own?: boolean;
}

/** Completions for the word typed before a position (matched and ranked on the server); `more`: ⌃Space again. */
export async function fetchCompletions(dir: string, file: string, line: number, col: number, word: string, more: boolean, rev?: string, signal?: AbortSignal): Promise<{ items: CodeCompletion[]; owner?: string; incomplete?: boolean; tag?: boolean; error?: string }> {
  const q = new URLSearchParams({ path: dir, file, line: String(line), col: String(col), word, ...(more ? { more: "1" } : {}), ...(rev ? { rev } : {}) });
  const res = await fetch(`/api/code/completions?${q}`, { signal });
  return (await res.json()) as { items: CodeCompletion[]; owner?: string; incomplete?: boolean; tag?: boolean; error?: string };
}

/** The docs panel of a completion row: the name resolved at the caret (type, docs, tags, where declared). */
export async function fetchCompletionDetail(dir: string, file: string, line: number, col: number, name: string, rev?: string, from?: string): Promise<CodeHover & { source?: string }> {
  const q = new URLSearchParams({ path: dir, file, line: String(line), col: String(col), name, ...(rev ? { rev } : {}), ...(from ? { from } : {}) });
  const res = await fetch(`/api/code/completionDetail?${q}`);
  return (await res.json()) as CodeHover & { source?: string };
}

/** The project's formatter for a file (scanner's formatter.ts `FormatterInfo`). */
export interface FormatterInfo {
  name?: "oxfmt" | "biome" | "prettier" | "dprint";
  config?: string;
  /** Configured but not installed. */
  missing?: boolean;
  /** The launcher that runs (the project's own install). */
  bin?: string;
  /** ESLint's config and launcher: its fixes run before formatting (Biome lints in its own `check`). */
  eslint?: { config: string; bin: string };
  indent: { tabs: boolean; width: number };
}

export async function fetchFormatter(dir: string, file: string): Promise<FormatterInfo> {
  const res = await fetch(`/api/code/formatter?${new URLSearchParams({ path: dir, file })}`);
  const body = (await res.json().catch(() => undefined)) as (Partial<FormatterInfo> & { error?: string }) | undefined;
  // an error answer ({error}) has no indentation: the caller falls back to the editor's
  if (!res.ok || !body || typeof body.indent?.tabs !== "boolean" || typeof body.indent.width !== "number") throw new Error(body?.error ?? `formatter: HTTP ${res.status}`);
  return body as FormatterInfo;
}

/** A text with the project's linter's safe fixes, formatted with its formatter (the file's path picks its configs and parser). */
export async function formatCode(dir: string, file: string, text: string): Promise<{ text?: string; formatter?: string; error?: string; lintError?: string }> {
  const res = await fetch("/api/code/format", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: dir, file, text }) });
  if (res.status === 403 && typeof window !== "undefined") window.dispatchEvent(new Event("pv-restricted"));
  return (await res.json()) as { text?: string; formatter?: string; error?: string; lintError?: string };
}

/** Deletes a project file (moved to the Trash on macOS). */
export async function deleteCodeFile(dir: string, file: string): Promise<{ deleted: boolean; trashed?: boolean; error?: string }> {
  const res = await fetch("/api/code/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: dir, file }) });
  return (await res.json()) as { deleted: boolean; trashed?: boolean; error?: string };
}

// ── the Git panel (GET /api/git/refs, /log, /commit, /resolve, /locate, /branch-flow) ──────────────

/** A GET of the Git panel's: the answer when it has the expected shape, else an Error with the server's reason. */
export async function gitGet<T>(route: string, params: Record<string, string | string[] | undefined>, ok: (d: unknown) => boolean, signal?: AbortSignal): Promise<T> {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) for (const x of v === undefined ? [] : [v].flat()) sp.append(k, x);
  let res: Response;
  try {
    res = await fetch(`/api/git/${route}?${sp}`, { signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ServerUnreachable();
  }
  const data = (await res.json().catch(() => undefined)) as { error?: string } | undefined;
  if (!res.ok) throw new Error(data?.error ?? `${route} failed (${res.status})`);
  if (!data || typeof data !== "object" || !ok(data)) throw new Error(`Unexpected answer from ${route}`);
  return data as T;
}

/** The app's server didn't answer at all (it stopped, or the network is down). */
export class ServerUnreachable extends Error {
  constructor() {
    super("Can't reach the app's server");
  }
}

const isArr = (d: unknown, k: string) => Array.isArray((d as Record<string, unknown>)[k]);

export const fetchGitRefs = (path: string, signal?: AbortSignal) => gitGet<GitRefs>("refs", { path }, (d) => isArr(d, "local") && isArr(d, "remote") && isArr(d, "tags"), signal);
export const fetchGitLog = (path: string, params: Record<string, string | string[] | undefined>, signal?: AbortSignal) => gitGet<GitLogPage>("log", { path, ...params }, (d) => isArr(d, "commits"), signal);
export const fetchGitCommit = (path: string, sha: string, against?: string, signal?: AbortSignal) => gitGet<GitCommitDetails>("commit", { path, sha, against }, (d) => isArr(d, "files"), signal);
export const fetchGitResolve = (path: string, q: string, signal?: AbortSignal) => gitGet<GitResolve>("resolve", { path, q }, (d) => isArr(d, "matches"), signal);
export const fetchGitLocate = (path: string, sha: string, params: Record<string, string | string[] | undefined>, signal?: AbortSignal) => gitGet<GitLocate>("locate", { path, sha, ...params }, (d) => typeof (d as GitLocate).index === "number", signal);
export const fetchGitCommitRequests = (path: string, sha: string, signal?: AbortSignal) => gitGet<GitRequestList>("commit-requests", { path, sha }, (d) => isArr(d, "requests"), signal);
export const fetchBranchFlow = (path: string, ref: string, base?: string, signal?: AbortSignal) => gitGet<GitBranchFlow>("branch-flow", { path, ref, base }, () => true, signal);
