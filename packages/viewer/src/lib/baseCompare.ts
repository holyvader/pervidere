import type { GitStatusFile, GraphNode } from "@pervidere/schema";
import { create } from "zustand";
import { fetchGitStatus, fetchSource } from "./api.ts";
import { type ElementDelta, elementDelta } from "./baseDelta.ts";
import { type ElementChange, changedDeclarations, changedLines, declaredFiles, eachAtMost, READS_AT_ONCE } from "./changedElements.ts";
import { isComparison } from "./diff.ts";
import { openDiff, setAgainst, useGitStatus } from "./gitStatus.ts";
import { openAllChanges } from "./compareDialog.ts";
import { runCommit, stopBranchRun, useBranchRun } from "./branchRun.ts";
import { elementAtLine, openCode, useCodeEditor } from "./codeEditor.ts";
import { useExplorer, showCode } from "../store.ts";

/*
 * Compare with master, in place: on a feature branch, which elements changed since the base branch
 * (master / main, from the merge-base, uncommitted changes included, as a pull request would show
 * them), and what changed in each. Every main view marks those elements with a letter (M / A) and
 * opens the comparison where you are: the diagram's popover, the render tree's strip, the call
 * tree's lines, the Code view's peek, the details' section, Live preview's side by side. ⌥⇧D
 * (`compareBase` in lib/keymap.ts) toggles it for the element shown. Read only: git isn't touched.
 * On the base branch itself nothing is marked (the Changes view covers uncommitted work).
 */

export type BaseWhere = "diagram" | "tree" | "calls" | "code" | "details";

export interface BaseOpen {
  id: string;
  where: BaseWhere;
  /** The diagram's popover: the point (client px) it hangs from. */
  at?: { x: number; y: number };
  /** The render tree's row it opened under (an element can be drawn more than once). */
  row?: string;
  /** The Code view's peek: which changed run of lines it's under. */
  hunk?: number;
}

interface FileText {
  before?: string;
  after: string;
}

interface BaseCompareState {
  /** The project folder it's of. */
  dir?: string;
  /** The base branch's name (master, main) and the merge-base it compares with. */
  base?: string;
  sha?: string;
  branch?: string;
  files: GitStatusFile[];
  /** Element id → added / changed since the base. */
  changes: Map<string, ElementChange>;
  texts: Map<string, FileText>;
  /** The comparison shown, and where. */
  open?: BaseOpen;
  /** Live preview: the base running beside this branch. */
  previewSide: boolean;
  /** Live preview's page path on this branch (the base's follows it). */
  path?: string;
  /** What the call tree starts at (⌥⇧D there compares it when nothing is selected). */
  callsRoot?: string;
}

export const useBaseCompare = create<BaseCompareState>(() => ({ files: [], changes: new Map(), texts: new Map(), previewSide: false }));

const sameBranch = (a: string, b: string) => a.replace(/^origin\//, "") === b.replace(/^origin\//, "");

function projectDir(): string | undefined {
  const s = useExplorer.getState().snapshot;
  if (!s?.rootDir || isComparison(s) || s.commit) return undefined;
  return s.rootDir;
}

let asking = false;
let again = false;
let lastKey = "";
const deltas = new Map<string, ElementDelta | undefined>();

/** The texts of a changed file then and now (a new file: now only). */
async function readFile(dir: string, sha: string, f: GitStatusFile): Promise<FileText | undefined> {
  if (f.status === "deleted") return undefined;
  const now = await fetchSource(dir, "worktree", f.path);
  if (now.missing || now.binary) return undefined;
  if (f.status === "added" || f.status === "untracked") return { after: now.text };
  const then = await fetchSource(dir, sha, f.from ?? f.path).catch(() => undefined);
  return { before: then && !then.missing && !then.binary ? then.text : undefined, after: now.text };
}

const off = (dir?: string) => {
  lastKey = "";
  deltas.clear();
  if (useBranchRun.getState().base) void stopBranchRun();
  useBaseCompare.setState({ dir, base: undefined, sha: undefined, branch: undefined, files: [], changes: new Map(), texts: new Map(), open: undefined, previewSide: false });
};

/** Asks git again what changed since the base, and which elements that touches (one at a time). */
export async function refreshBaseCompare(): Promise<void> {
  if (asking) {
    again = true;
    return;
  }
  asking = true;
  try {
    do {
      again = false;
      const dir = projectDir();
      const snap = useExplorer.getState().snapshot;
      if (!dir || !snap) {
        if (useBaseCompare.getState().dir) off();
        break;
      }
      const status = await fetchGitStatus(dir, "base").catch(() => undefined);
      const repo = status?.repo;
      if (!status || status.error || !repo?.branch || !repo.defaultBranch || sameBranch(repo.branch, repo.defaultBranch) || !status.compared?.sha) {
        if (useBaseCompare.getState().dir !== dir || useBaseCompare.getState().base) off(dir);
        continue;
      }
      const sha = status.compared.sha;
      const key = [dir, sha, Object.keys(snap.nodes).length, snap.createdAt, ...status.files.map((f) => `${f.path}:${f.status}:${f.additions}:${f.deletions}`)].join("|");
      if (key === lastKey) continue;
      const texts = new Map<string, FileText>();
      // only files an element can be marked in, a few at a time: a branch can change thousands of
      // files, and one request each at once runs the browser out of sockets
      const declared = declaredFiles(snap);
      await eachAtMost(
        status.files.filter((f) => declared.has(f.path)),
        READS_AT_ONCE,
        async (f) => {
          const t = await readFile(dir, sha, f).catch(() => undefined);
          if (t) texts.set(f.path, t);
        },
      );
      if (projectDir() !== dir) {
        again = true;
        continue;
      }
      const cur = useExplorer.getState().snapshot ?? snap;
      const changes = new Map<string, ElementChange>();
      for (const [path, t] of texts) {
        const lines = t.before === undefined ? { added: new Set<number>(), touched: new Set<number>(), all: true } : changedLines(t.before, t.after);
        for (const e of changedDeclarations(cur, path, lines)) changes.set(e.node.id, e.change);
      }
      lastKey = key;
      deltas.clear();
      const open = useBaseCompare.getState().open;
      useBaseCompare.setState({ dir, base: repo.defaultBranch.replace(/^origin\//, ""), sha, branch: repo.branch, files: status.files, changes, texts, open: open && changes.has(open.id) ? open : undefined });
    } while (again);
  } finally {
    asking = false;
  }
}

/** Keeps the marks up to date (App.tsx, once): on each project read and each round of the Changes list. */
export function startBaseCompare(): () => void {
  void refreshBaseCompare();
  const offProject = useExplorer.subscribe((s, prev) => {
    if (s.snapshot !== prev.snapshot) void refreshBaseCompare();
  });
  const offStatus = useGitStatus.subscribe((s, prev) => {
    if (s.status !== prev.status) void refreshBaseCompare();
  });
  return () => {
    offProject();
    offStatus();
  };
}

/** An element's change since the base (a primitive: safe in a selector). */
export const useBaseChange = (id: string | undefined): ElementChange | undefined => useBaseCompare((s) => (id ? s.changes.get(id) : undefined));

/** The base branch's name while there's something to compare (else undefined). */
export const baseName = (): string | undefined => useBaseCompare.getState().base;

/** What changed in an element since the base (cached until the next read). */
export function baseDelta(id: string): ElementDelta | undefined {
  if (deltas.has(id)) return deltas.get(id);
  const st = useBaseCompare.getState();
  const n: GraphNode | undefined = useExplorer.getState().snapshot?.nodes[id];
  let d: ElementDelta | undefined;
  if (st.changes.has(id) && n?.filePath && n.loc) {
    const t = st.texts.get(n.filePath);
    if (t) d = elementDelta(n.name, t.after, n.loc.line, n.endLine ?? n.loc.line, t.before);
  }
  deltas.set(id, d);
  return d;
}

/** Which view the comparison opens in for the area worked in: a right panel, else the editor's view of its file. */
export function whereOf(st: { viewMode: string; area: string }): BaseWhere {
  if (st.area === "diagram") return "diagram";
  if (st.area === "preview") return "details";
  return st.viewMode === "tree" ? "tree" : st.viewMode === "calls" ? "calls" : "code";
}

export function openBaseCompare(id: string, where: BaseWhere, at?: { x: number; y: number }) {
  if (!useBaseCompare.getState().changes.has(id)) return;
  useBaseCompare.setState({ open: { id, where, at } });
}

export function closeBaseCompare() {
  if (useBaseCompare.getState().open) useBaseCompare.setState({ open: undefined });
}

/** The element ⌥⇧D is about: the one shown in the details (selected or inspected). */
export function shownElement(): string | undefined {
  const s = useExplorer.getState();
  // in Code: the declaration the caret is in
  if (s.viewMode === "code" && s.snapshot) {
    const ce = useCodeEditor.getState();
    const caret = ce.active ? ce.caret[ce.active] : undefined;
    const at = ce.active && caret ? elementAtLine(s.snapshot, ce.active, caret.line) : undefined;
    if (at) return at;
  }
  return s.inspectedId ?? s.selectedId ?? (s.viewMode === "calls" ? useBaseCompare.getState().callsRoot : undefined);
}

/** ⌥⇧D: opens the comparison of the element shown in the view you're in, or closes it. Live preview: master beside. */
export function toggleBaseCompare(id = shownElement(), where?: BaseWhere, opts: { row?: string; anchor?: Element | null } = {}): boolean {
  const st = useBaseCompare.getState();
  if (!st.base) return false;
  const ex = useExplorer.getState();
  if (ex.area === "preview" && !where) {
    useBaseCompare.setState({ previewSide: !st.previewSide });
    return true;
  }
  const w = where ?? whereOf(ex);
  if (st.open && st.open.where === w && (!id || st.open.id === id)) {
    closeBaseCompare();
    return true;
  }
  if (!id || !st.changes.has(id)) return false;
  let at: { x: number; y: number } | undefined;
  if (w === "diagram") {
    const el = opts.anchor?.closest(".react-flow__node") ?? document.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
    const r = el?.getBoundingClientRect();
    if (r) at = { x: r.left, y: r.bottom + 6 };
  }
  useBaseCompare.setState({ open: { id, where: w, at, row: opts.row } });
  return true;
}

/** The Code view's peek under the next / previous changed run of the element (wrapping). */
export function stepHunk(by: 1 | -1, count: number) {
  const open = useBaseCompare.getState().open;
  if (!open || count < 1) return;
  useBaseCompare.setState({ open: { ...open, hunk: (((open.hunk ?? 0) + by) % count + count) % count } });
}

/** Live preview: the base's commit running (a copy of its own), beside this branch. */
export function runBase(): void {
  const st = useBaseCompare.getState();
  if (st.dir && st.sha) void runCommit(st.dir, st.sha, { base: true });
}

export function stopBase(): void {
  if (useBranchRun.getState().base) void stopBranchRun();
}

export const setPreviewPath = (path: string) => useBaseCompare.getState().path !== path && useBaseCompare.setState({ path });

export function setPreviewSide(on: boolean) {
  useBaseCompare.setState({ previewSide: on });
}

/** The ids of every changed element in file order, for ‹ › between them. */
export function changedOrder(): string[] {
  const st = useBaseCompare.getState();
  const nodes = useExplorer.getState().snapshot?.nodes ?? {};
  return [...st.changes.keys()].filter((id) => nodes[id]).sort((a, b) => {
    const x = nodes[a]!;
    const y = nodes[b]!;
    return (x.filePath ?? "").localeCompare(y.filePath ?? "") || (x.loc?.line ?? 0) - (y.loc?.line ?? 0);
  });
}

/** The next / previous changed element after `id` (wrapping). */
export function stepChanged(id: string, by: 1 | -1): string | undefined {
  const order = changedOrder();
  if (!order.length) return undefined;
  const i = order.indexOf(id);
  return order[(i + by + order.length) % order.length];
}

// ---- the comparison's actions (the popover's, the strip's, the section's buttons and menus) ----

/** The element in the Code view, the base's lines in a peek under its first change. */
export function diffInCode(id: string) {
  const st = useExplorer.getState();
  const n = st.snapshot?.nodes[id];
  if (!n?.filePath) return;
  showCode();
  const d = baseDelta(id);
  const first = d?.lines.find((l) => l.type === "add");
  openCode({ file: n.filePath, line: first && first.type === "add" ? first.b : (n.loc?.line ?? 1), name: n.name });
  useBaseCompare.setState({ open: { id, where: "code", hunk: 0 } });
}

/** The element's file as a diff against the base, in the Code view (the Changes view then compares with the base too). */
export function fileDiffWithBase(id: string) {
  const n = useExplorer.getState().snapshot?.nodes[id];
  if (!n?.filePath) return;
  closeBaseCompare();
  if (useGitStatus.getState().against !== "base") setAgainst("base");
  openDiff(n.filePath, n.loc?.line ?? 1);
}

/** Every change since the base, in the All changes window. */
export function allChangesSinceBase() {
  closeBaseCompare();
  if (useGitStatus.getState().against !== "base") setAgainst("base");
  openAllChanges();
}

/** ‹ › / F7: the next (or previous) changed element, shown and compared where you are. */
export function goToChange(by: 1 | -1) {
  const open = useBaseCompare.getState().open;
  const from = open?.id ?? shownElement();
  const next = from ? stepChanged(from, by) : changedOrder()[0];
  if (!next) return;
  const st = useExplorer.getState();
  const where = open?.where ?? whereOf(st);
  if (where === "code") return diffInCode(next);
  if (where === "diagram") st.addNodes([next], { select: next, focus: next });
  else st.select(next);
  useBaseCompare.setState({ open: { id: next, where } });
}

/** "M · compact?: boolean added, useToggle → useState …": what changed, as text (Copy ▸). */
export function deltaText(id: string): string {
  const n = useExplorer.getState().snapshot?.nodes[id];
  const d = baseDelta(id);
  const st = useBaseCompare.getState();
  if (!n || !d) return "";
  const head = `${n.name} (${n.filePath}): ${d.change === "added" ? "added" : "changed"} since ${st.base ?? "the base"} · +${d.added} −${d.removed}`;
  return [head, ...d.rows.map((r) => `${r.group} ${r.sign} ${r.text}${r.was ? ` (was ${r.was})` : ""}`)].join("\n");
}
