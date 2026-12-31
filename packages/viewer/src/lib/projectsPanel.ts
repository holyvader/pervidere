import type { ThreadState, WorktreeInfo, WorktreeList, WorktreeRepo } from "@pervidere/schema";
import type { BranchIssue } from "@pervidere/schema/plugins";
import { create } from "zustand";
import { lastSnapshotList, type SnapshotList } from "./api.ts";
import { scannedFolders } from "./folders.ts";
import type { RunningScript } from "./runningScripts.ts";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * The Projects panel (Bart 2026-12-18; design canvas "Projects and worktrees panel"): every folder the
 * app knows, grouped by repository, with every worktree of it — the main checkout, Claude threads' and
 * parallel steps' copies, ticket worktrees (Start work) and the user's own. It replaces the project
 * tabs of the top bar. The list comes from POST /api/git/worktrees (scanner/src/worktrees.ts); this
 * module keeps it and turns it into rows (`panelModel`, pure: tested in test/projectsPanel.test.ts).
 */

export type Chip = "all" | "running" | "open" | "needs" | "tickets";
export type Origin = "jira" | "linear" | "ticket" | "main" | "claude" | "parallel" | "worktree" | "folder";
export type Activity = "needs-input" | "working" | "done" | undefined;
export type RowState = "screen" | "open" | "closed" | "missing";

export interface PanelRow {
  /** Unique: the folder the row opens. */
  dir: string;
  tree: string;
  kind: WorktreeInfo["kind"] | "folder";
  origin: Origin;
  /** The ticket key (shown on the row), or the kind's name (its tooltip and aria-label only). Undefined for a plain folder. */
  badge?: string;
  /** Main checkout's badge beside a ticket key (a ticket branch checked out in the main checkout). */
  mainToo?: boolean;
  title: string;
  /** A plain folder's package version. */
  version?: string;
  /** A plain folder's place, when another project has the same name. */
  hint?: string;
  /** The title is a branch name (monospace). */
  titleIsBranch?: boolean;
  branch?: string;
  head?: string;
  detached?: boolean;
  ahead?: number;
  behind?: number;
  upstream?: string;
  changed?: number;
  unsaved: number;
  operation?: string;
  issue?: BranchIssue;
  /** Asked for in a chat: its title. */
  chat?: string;
  thread?: WorktreeInfo["thread"];
  state: RowState;
  activity: Activity;
  /** The assistant that waits for an answer there, by name. */
  asks?: string;
  /** The scripts running in it, whether it is open or not; an assistant's `activity` is beside them. */
  runs?: RunningScript[];
  /** Its thread is being discarded: it goes from the list once its folder is deleted. */
  discarding?: true;
  locked?: boolean;
  app?: boolean;
  /** The text the filter matches: title, badge, branch, path, ticket. */
  haystack: string;
}

export interface PanelGroup {
  key: string;
  /** The repository's project name (package.json name, else the folder's). */
  title: string;
  version?: string;
  /** Its place, when another project has the same name: the end of its path that tells them apart. */
  hint?: string;
  provider?: "github" | "gitlab";
  /** owner/name or host/path of origin, for the header's tooltip. */
  remote?: string;
  remoteUrl?: string;
  /** The main checkout's project folder. */
  path: string;
  rows: PanelRow[];
  more?: number;
}

export interface PanelModel {
  groups: PanelGroup[];
  /** Folders without git (and folders whose repository couldn't be read). */
  folders: PanelRow[];
  /** Known folders that are gone. */
  missing: string[];
}

/** What the model needs to know about the app's state for each folder. */
export interface PanelContext {
  onScreen?: string;
  open: ReadonlySet<string>;
  unsaved: (dir: string) => number;
  /** Who asks there, for a row that waits for you. */
  asks?: (row: { dir: string; thread?: WorktreeInfo["thread"] }) => string | undefined;
  activity: (row: { dir: string; kind: PanelRow["kind"]; thread?: WorktreeInfo["thread"] }) => Activity;
  /** The scripts running in the folder. */
  runs?: (dir: string) => RunningScript[] | undefined;
  label: (dir: string) => { name?: string; version?: string } | null | undefined;
  discarding?: (thread: { rootDir: string; id: string }) => boolean;
}

/** A package's version as the labels show it: 0.0.0 left out (lib/projectLabels.ts). */
const shownVersion = (v: string | undefined) => (v && v !== "0.0.0" ? v : undefined);
const base = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? p;
const join = (a: string, b?: string) => (b ? `${a.replace(/[\\/]+$/, "")}/${b}` : a);

/** For each path, the shortest end of it that none of the others has ("web-2", "copy/packages/web"). */
export function tellApart(paths: readonly string[]): string[] {
  const split = paths.map((p) => p.split(/[\\/]/).filter(Boolean));
  const end = (parts: string[], n: number) => parts.slice(-n).join("/");
  return split.map((parts, i) => {
    let n = 1;
    while (n < parts.length && split.some((o, j) => j !== i && end(o, n) === end(parts, n))) n++;
    return end(parts, n);
  });
}

/** origin's URL → "owner/name" (github.com, gitlab.com) or "host/path" (anything else, self-hosted). */
export function remoteLabel(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/i.exec(url.trim());
  if (!m) return url;
  const host = m[1]!.toLowerCase();
  return host === "github.com" || host === "gitlab.com" ? m[2] : `${host}/${m[2]}`;
}

function originOf(w: Pick<WorktreeInfo, "kind" | "issue" | "chat">): Origin {
  if (w.issue) return w.issue.plugin === "jira" ? "jira" : w.issue.plugin === "linear" ? "linear" : "ticket";
  return w.kind === "main" ? "main" : w.kind === "thread" ? "claude" : w.kind === "parallel" ? "parallel" : w.chat ? "claude" : "worktree";
}
const BADGE: Record<WorktreeInfo["kind"], string> = { main: "Main checkout", thread: "Assistant thread", parallel: "Parallel step", worktree: "Worktree" };

/** The panel's rows from the server's list and the app's state. Rows of a repository: main, then the rest by kind, then name. */
export function panelModel(list: WorktreeList | undefined, ctx: PanelContext): PanelModel {
  const out: PanelModel = { groups: [], folders: [], missing: [] };
  if (!list) return out;
  const repos = new Map(list.repos.map((r) => [r.key, r]));
  const seen = new Set<string>();
  // one group per (repository, place in it): a monorepo's packages are projects of their own
  const groups = new Map<string, { repo: WorktreeRepo; sub?: string; asked: string; pkg?: { name?: string; version?: string } }>();
  for (const f of list.folders) {
    if (f.missing) {
      out.missing.push(f.path);
      continue;
    }
    const repo = f.repo ? repos.get(f.repo) : undefined;
    if (!repo) {
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      const label = f.pkg ?? ctx.label(f.path) ?? undefined;
      const title = label?.name ?? base(f.path);
      out.folders.push(rowOf({ dir: f.path, tree: f.path, kind: "folder", origin: "folder", title, version: shownVersion(label?.version) }, ctx));
      continue;
    }
    // a thread's copy asked for directly belongs to its project's group (it's listed there as a worktree)
    const own = repo.worktrees.find((w) => w.tree === f.path || w.dir === f.path);
    if (own && own.kind !== "main" && !f.sub) continue;
    const key = `${repo.key}\n${f.sub ?? ""}`;
    if (!groups.has(key)) groups.set(key, { repo, sub: f.sub, asked: f.path, ...(f.pkg ? { pkg: f.pkg } : {}) });
  }
  for (const [key, { repo, sub, pkg }] of groups) {
    const mainTree = repo.worktrees.find((w) => w.kind === "main")?.tree ?? repo.top;
    const path = join(mainTree, sub);
    // the app's own (kept up to date while open), else what the server read from package.json
    const label = ctx.label(path) ?? pkg;
    const rows = repo.worktrees.map((w) => {
      const dir = w.kind === "thread" && w.dir !== w.tree ? w.dir : join(w.tree, sub);
      const origin = originOf(w);
      const title = w.issue ? w.issue.title : w.kind === "thread" ? (w.thread?.title ?? base(w.tree)) : w.kind === "main" || w.kind === "parallel" ? (w.branch ?? w.head ?? "detached") : base(w.tree);
      return rowOf(
        {
          dir,
          tree: w.tree,
          kind: w.kind,
          origin,
          badge: w.issue ? w.issue.kicker : BADGE[w.kind],
          mainToo: !!w.issue && w.kind === "main",
          title,
          titleIsBranch: !w.issue && (w.kind === "main" || w.kind === "parallel"),
          w,
        },
        ctx,
      );
    });
    const rank = (r: PanelRow) => (r.kind === "main" ? 0 : r.issue ? 1 : r.kind === "thread" ? 2 : r.kind === "parallel" ? 3 : 4);
    rows.sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title));
    out.groups.push({
      key,
      title: label?.name ?? (sub ? base(sub) : base(mainTree)),
      version: shownVersion(label?.version),
      provider: repo.remote?.provider,
      remote: remoteLabel(repo.remote?.url),
      remoteUrl: repo.remote?.url,
      path,
      rows,
      ...(repo.more ? { more: repo.more } : {}),
    });
  }
  out.groups.sort((a, b) => a.title.localeCompare(b.title));
  out.folders.sort((a, b) => a.title.localeCompare(b.title));
  // projects of one name (two clones of a repository): each says where it is
  const named = new Map<string, { path: string; to: { hint?: string } }[]>();
  for (const x of [...out.groups.map((g) => ({ title: g.title, path: g.path, to: g })), ...out.folders.map((r) => ({ title: r.title, path: r.dir, to: r }))]) {
    named.set(x.title, [...(named.get(x.title) ?? []), x]);
  }
  for (const same of named.values()) {
    if (same.length < 2) continue;
    const hints = tellApart(same.map((x) => x.path));
    same.forEach((x, i) => (x.to.hint = hints[i]!));
  }
  return out;
}

function rowOf(r: { dir: string; tree: string; kind: PanelRow["kind"]; origin: Origin; badge?: string; mainToo?: boolean; title: string; titleIsBranch?: boolean; version?: string; w?: WorktreeInfo }, ctx: PanelContext): PanelRow {
  const w = r.w;
  const discarding = !!w?.thread && !!ctx.discarding?.(w.thread);
  // half deleted, git may call it missing: it isn't one to prune
  const state: RowState = w?.missing && !discarding ? "missing" : ctx.onScreen === r.dir ? "screen" : ctx.open.has(r.dir) ? "open" : "closed";
  const row: PanelRow = {
    dir: r.dir,
    tree: r.tree,
    kind: r.kind,
    origin: r.origin,
    ...(r.badge ? { badge: r.badge } : {}),
    ...(r.mainToo ? { mainToo: true } : {}),
    title: r.title,
    ...(r.version ? { version: r.version } : {}),
    ...(r.titleIsBranch ? { titleIsBranch: true } : {}),
    unsaved: ctx.unsaved(r.dir),
    state,
    ...(discarding ? { discarding: true as const } : {}),
    activity: state === "missing" || discarding ? undefined : ctx.activity({ dir: r.dir, kind: r.kind, thread: w?.thread }),
    haystack: "",
  };
  if (row.activity === "needs-input") {
    const asks = ctx.asks?.({ dir: r.dir, thread: w?.thread });
    if (asks) row.asks = asks;
  }
  const runs = state === "missing" || discarding ? undefined : ctx.runs?.(r.dir);
  if (runs?.length) row.runs = runs;
  if (w) {
    if (w.branch) row.branch = w.branch;
    if (w.head) row.head = w.head;
    if (w.detached) row.detached = true;
    if (w.ahead !== undefined) row.ahead = w.ahead;
    if (w.behind !== undefined) row.behind = w.behind;
    if (w.upstream) row.upstream = w.upstream;
    if (w.changed !== undefined) row.changed = w.changed;
    if (w.operation) row.operation = w.operation;
    if (w.issue) row.issue = w.issue;
    if (w.thread) row.thread = w.thread;
    if (w.locked) row.locked = true;
    if (w.app) row.app = true;
    if (w.chat) row.chat = w.chat;
  }
  row.haystack = [row.title, row.badge, row.branch, row.dir, row.issue?.kicker, row.issue?.title, row.thread?.title, row.chat].filter(Boolean).join("\n").toLowerCase();
  return row;
}

/** Rows that pass the filter text and chip (a group whose rows all fail goes, unless its own name matches; From tickets lists projects by name, so there a name finds them too). */
export function filterModel(m: PanelModel, text: string, chip: Chip): PanelModel {
  const q = text.trim().toLowerCase();
  const pass = (r: PanelRow) => (!q || r.haystack.includes(q)) && (chip === "all" || (chip === "running" && !!r.runs) || (chip === "open" && (r.state === "open" || r.state === "screen")) || (chip === "needs" && r.activity === "needs-input") || (chip === "tickets" && !!r.issue));
  const groups = m.groups
    .map((g) => {
      const named = !!q && (chip === "all" || chip === "tickets") && (g.title.toLowerCase().includes(q) || (g.remote ?? "").toLowerCase().includes(q) || g.path.toLowerCase().includes(q));
      return { ...g, rows: named ? g.rows.filter((r) => chip === "all" || !!r.issue) : g.rows.filter(pass) };
    })
    .filter((g) => g.rows.length);
  return { groups, folders: m.folders.filter(pass), missing: chip === "all" && !q ? m.missing : [] };
}

export interface TicketRow {
  row: PanelRow;
  /** The project it is a checkout of: its name is the row's title. */
  group: PanelGroup;
  /** The ticket has more than one checkout of this project: the branch tells them apart. */
  branch: boolean;
}
/** A ticket with its checkouts in every project (From tickets). */
export interface TicketGroup {
  /** Its own among the fold keys, which repositories share. */
  key: string;
  issue: BranchIssue;
  origin: Origin;
  rows: TicketRow[];
  /** How many projects the rows are in. */
  projects: number;
}

const ticketNumber = (key: string) => {
  const m = /^(.*?)(\d+)$/.exec(key);
  return { prefix: m ? m[1]! : key, n: m ? Number(m[2]) : 0 };
};
/** The model's ticket rows by ticket: a tracker project's newest first, each with its projects by name. */
export function ticketGroups(m: PanelModel): TicketGroup[] {
  const by = new Map<string, TicketGroup>();
  for (const group of m.groups) {
    for (const row of group.rows) {
      if (!row.issue) continue;
      const key = `ticket:${row.issue.plugin}:${row.issue.kicker}`;
      const t = by.get(key) ?? { key, issue: row.issue, origin: row.origin, rows: [], projects: 0 };
      by.set(key, t);
      const same = t.rows.filter((x) => x.group === group);
      if (!same.length) t.projects++;
      same.forEach((x) => (x.branch = true));
      t.rows.push({ row, group, branch: same.length > 0 });
    }
  }
  return [...by.values()].sort((a, b) => {
    const [x, y] = [ticketNumber(a.issue.kicker), ticketNumber(b.issue.kicker)];
    return x.prefix.localeCompare(y.prefix) || y.n - x.n || a.key.localeCompare(b.key);
  });
}

/** The chips' counts. */
export function chipCounts(m: PanelModel): Record<Exclude<Chip, "all">, number> {
  const rows = [...m.groups.flatMap((g) => g.rows), ...m.folders];
  return { running: rows.filter((r) => r.runs).length, open: rows.filter((r) => r.state === "open" || r.state === "screen").length, needs: rows.filter((r) => r.activity === "needs-input").length, tickets: rows.filter((r) => !!r.issue).length };
}

export interface Reached {
  key: string;
  group?: PanelGroup;
  row?: PanelRow;
}
/** What the top bar's list reaches with ↑ ↓: a folded repository's header, else its rows; then the folders. Nothing that can't open. */
export function reachable(m: PanelModel, folded: (g: PanelGroup) => boolean): Reached[] {
  const rows = (rs: PanelRow[], group?: PanelGroup): Reached[] => rs.filter((r) => r.state !== "missing" && !r.discarding).map((row) => ({ key: row.dir, group, row }));
  return [...m.groups.flatMap((g): Reached[] => (folded(g) ? [{ key: g.key, group: g }] : rows(g.rows, g))), ...rows(m.folders)];
}
/** Where it starts: the first thing found by a search, else the project shown before this one, else the first other one. */
export function startOf(keys: readonly string[], searching: boolean, mru: readonly string[], onScreen?: string): string {
  if (searching) return keys[0]!;
  return mru.find((r) => r !== onScreen && keys.includes(r)) ?? keys.find((k) => k !== onScreen) ?? keys[0]!;
}

/** A thread's state → the row's one word. */
export const activityOfThread = (s: ThreadState | undefined, seen = false): Activity => (s === "needs-input" ? "needs-input" : s === "working" ? "working" : s === "done" && !seen ? "done" : undefined);

/** The rows where something runs, with their repository: the Running now part over the list, folded repositories' too. */
export function runningRows(m: PanelModel): { group?: PanelGroup; row: PanelRow }[] {
  return [...m.groups.flatMap((group) => group.rows.map((row) => ({ group, row }))), ...m.folders.map((row) => ({ row }))].filter((x) => x.row.runs);
}

/** The row's activity word (the right edge). An open row has none: a closed one's name is grey. */
export function activityWord(r: Pick<PanelRow, "activity" | "state" | "discarding" | "asks">): string {
  if (r.discarding) return "Discarding…";
  if (r.state === "missing") return "Missing";
  if (r.activity === "needs-input") return r.asks ? `${r.asks} asks` : "Needs you";
  if (r.activity === "working") return "Working";
  if (r.activity === "done") return "Done";
  return "";
}

/** The folders the list is asked about: every scanned folder (threads' copies left out) and every open project. */
export function knownFolders(list: SnapshotList | undefined, open: readonly string[]): string[] {
  return [...new Set([...scannedFolders(list).map((f) => f.dir), ...open])].slice(0, 64);
}

// ── the store ─────────────────────────────────────────────────────────────────────────────────────

const COLLAPSED_KEY = "pervidere.projectsCollapsed";
interface ProjectsPanelState {
  list?: WorktreeList;
  loading: boolean;
  error?: string;
  filter: string;
  chip: Chip;
  collapsed: Record<string, boolean>;
}
const savedCollapsed = readSetting<Record<string, boolean>>(COLLAPSED_KEY, {});
export const useProjectsPanel = create<ProjectsPanelState>(() => ({ loading: false, filter: "", chip: "all", collapsed: savedCollapsed && typeof savedCollapsed === "object" ? savedCollapsed : {} }));
useProjectsPanel.subscribe((s, p) => s.collapsed !== p.collapsed && writeSetting(COLLAPSED_KEY, Object.keys(s.collapsed).length ? s.collapsed : undefined));

export const toggleGroup = (key: string, collapsed?: boolean) =>
  useProjectsPanel.setState((s) => {
    const next = collapsed ?? !s.collapsed[key];
    const { [key]: _, ...rest } = s.collapsed;
    return { collapsed: next ? { ...rest, [key]: true } : rest };
  });

let inflight: Promise<void> | undefined;
let again = false;
/** Reads the list again (one request at a time; a call during one runs once more after it). */
export function refreshProjects(open: readonly string[] = []): Promise<void> {
  if (inflight) {
    again = true;
    return inflight;
  }
  inflight = (async () => {
    useProjectsPanel.setState({ loading: true });
    try {
      const paths = knownFolders(lastSnapshotList, open);
      const res = await fetch("/api/git/worktrees", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paths }) });
      const body = (await res.json().catch(() => undefined)) as (WorktreeList & { error?: string }) | undefined;
      if (!res.ok || !body || !Array.isArray(body.repos)) useProjectsPanel.setState({ error: body?.error ?? `HTTP ${res.status}` });
      else useProjectsPanel.setState({ list: body, error: body.error });
    } catch (e) {
      useProjectsPanel.setState({ error: (e as Error).message });
    } finally {
      useProjectsPanel.setState({ loading: false });
      inflight = undefined;
      if (again) {
        again = false;
        void refreshProjects(open);
      }
    }
  })();
  return inflight;
}

async function post(url: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown> };
  } catch (e) {
    return { status: 0, body: { error: (e as Error).message } };
  }
}

/** POST /api/git/worktree: a new branch in a new worktree. */
export async function createWorktree(path: string, branch: string, opts: { base?: string; issue?: BranchIssue; /** The chat it was asked for in. */ chat?: string } = {}): Promise<{ dir?: string; tree?: string; error?: string; code?: string }> {
  const r = await post("/api/git/worktree", { path, branch, ...(opts.base ? { base: opts.base } : {}), ...(opts.issue ? { issue: opts.issue } : {}), ...(opts.chat ? { chat: opts.chat } : {}) });
  if (r.status !== 200) return { error: typeof r.body.error === "string" ? r.body.error : `HTTP ${r.status}`, code: typeof r.body.code === "string" ? r.body.code : undefined };
  return { dir: r.body.dir as string, tree: r.body.tree as string };
}

/** POST /api/git/worktree-remove. */
export async function removeWorktree(path: string, tree: string, opts: { branch?: boolean; force?: boolean } = {}): Promise<{ error?: string; code?: string; note?: string }> {
  const r = await post("/api/git/worktree-remove", { path, tree, branch: !!opts.branch, force: !!opts.force });
  if (r.status !== 200) return { error: typeof r.body.error === "string" ? r.body.error : `HTTP ${r.status}`, code: typeof r.body.code === "string" ? r.body.code : undefined };
  const b = r.body.branch as { note?: string } | undefined;
  return { note: b?.note };
}

/** POST /api/git/worktree-prune. */
export const pruneWorktrees = (path: string) => post("/api/git/worktree-prune", { path });
