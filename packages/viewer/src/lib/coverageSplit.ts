import type { CoverageFileData, CoverageState } from "@pervidere/schema/coverage";
import { holds } from "@pervidere/schema/coverage";
import { diagramShown, showCode, useExplorer } from "../store.ts";
import { closeGroup, codeBeside, codeGroupBeside, elementAtLine, focusGroup, here, inCodeBeside, nodePos, openCode, openInCodeBeside, splitEditor, useCodeEditor, withoutFollow } from "./codeEditor.ts";
import { type CovFocus, fileCoverageOf, setCoverageMode, useCoverage } from "./coverage.ts";

/*
 * Side by side (F16): the existing beside split, a tree (or the diagram) as the main view and Code
 * beside it, both in the lens, with one shared highlight (`useCoverage.focus`). A row picked in the
 * tree opens its *site* in Code (the JSX that renders it, the call), once (A33); a mark picked in Code
 * marks the tree's rows there without changing the selection. The pure parts are unit-tested
 * (test/coverageSplit.test.ts).
 */

export type SplitView = "tree" | "calls" | "diagram";
export const SPLIT_LABEL: Record<SplitView, string> = { tree: "Render tree", calls: "Call tree", diagram: "Diagram" };

// ── pure ─────────────────────────────────────────────────────────────────────────────────────────

/** Whether a place (line, 0-based col) lies in the focus: its range, or its lines when it has no column. */
export function inFocus(f: Pick<CovFocus, "line" | "col" | "endLine" | "endCol">, line: number, col?: number): boolean {
  const end = f.endLine ?? f.line;
  if (line < f.line || line > end) return false;
  if (f.col === undefined || col === undefined) return true;
  return holds([f.line, f.col, end, f.endCol ?? null], line, col);
}

/** A tree row as focusRows sees it: its key, element, the sites in its parent / caller (1-based cols) and the conditions over it. */
export interface FocusRow {
  key: string;
  id: string;
  sites?: readonly { file: string; line: number; col?: number }[];
  /** Conditions over it (`at` 1-based), in `file`. */
  conds?: readonly { at?: { line: number; col: number } }[];
  file?: string;
}

/**
 * The rows a focus lands on (F16 AC 8): those with a site in the focused range, or a condition whose
 * `at` is in it; failing that, the rows of `fallback` (the element around the line: `elementAtLine`).
 */
export function focusRows(rows: readonly FocusRow[], f: Pick<CovFocus, "file" | "line" | "col" | "endLine" | "endCol">, fallback?: string): string[] {
  const out: string[] = [];
  for (const r of rows) {
    const bySite = r.sites?.some((s) => s.file === f.file && inFocus(f, s.line, s.col === undefined ? undefined : s.col - 1));
    const byCond = !!r.file && r.file === f.file && r.conds?.some((c) => c.at && inFocus(f, c.at.line, c.at.col - 1));
    if (bySite || byCond) out.push(r.key);
  }
  if (out.length || !fallback) return out;
  return rows.filter((r) => r.id === fallback).map((r) => r.key);
}

/** The site a row opens (F16): the first that never ran, else the first. */
export function siteToOpen<T>(sites: readonly T[] | undefined, ran?: readonly number[]): T | undefined {
  if (!sites?.length) return undefined;
  const i = ran ? ran.findIndex((n) => n === 0) : -1;
  return sites[i >= 0 ? i : 0];
}

/**
 * The range a site's flash covers on its line (0-based columns, end exclusive): a JSX element up to
 * its `/>` (or its opening tag's `>`), a call up to its closing parenthesis; else to the line's end.
 */
export function siteExtent(text: string, col: number, kind: "jsx" | "call"): [number, number] {
  const from = Math.max(0, Math.min(col, text.length));
  if (kind === "jsx") {
    const self = text.indexOf("/>", from);
    const open = text.indexOf(">", from);
    const end = self >= 0 && (open < 0 || self < open || open === self + 1) ? self + 2 : open >= 0 ? open + 1 : text.length;
    return [from, end];
  }
  const p = text.indexOf("(", from);
  if (p < 0) return [from, text.length];
  let depth = 0;
  for (let i = p; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return [from, i + 1];
  }
  return [from, text.length];
}

/** The innermost positional branch arm that holds a call and starts on its line (F16 AC 4: `audit("bulk") + net`), else undefined. */
export function armAround(d: CoverageFileData | undefined, line: number, col: number): [number, number, number, number | null] | undefined {
  let best: [number, number, number, number | null] | undefined;
  for (const b of d?.b ?? []) {
    if (b.type === "if" || b.type === "default-arg") continue;
    for (const a of b.arms) {
      if (!a.at || a.at[0] !== line || !holds(a.at, line, col)) continue;
      if (!best || a.at[1] > best[1]) best = a.at;
    }
  }
  return best;
}

// ── the split ────────────────────────────────────────────────────────────────────────────────────

/**
 * Side by side with a view (F16): the lens on (its last mode), that view and Code side by side, at
 * the element shown. A tree is the editor split (design: per-file views): the file in two groups, one
 * in the tree (focused), the other in Code. The Diagram is its right panel, beside the editor in Code. From Code (A34) the
 * open file stays where it is.
 */
export function openCoverageSplit(view: SplitView) {
  const c = useCoverage.getState();
  if (c.mode === "off") setCoverageMode(c.last);
  const st = useExplorer.getState();
  if (view === "diagram") {
    const fromCode = st.viewMode === "code";
    st.setPanel("diagram", true);
    if (fromCode) return;
    showCode();
    const now = useExplorer.getState();
    const shown = now.inspectedId ?? now.selectedId;
    if (shown) openInCodeBeside(shown, { quiet: true });
    return;
  }
  // the file: the one open, else the element shown's
  const shownId = st.inspectedId ?? st.selectedId;
  const shownPos = shownId && st.snapshot ? nodePos(st.snapshot.nodes[shownId]!) : undefined;
  if (!useCodeEditor.getState().active && shownPos) openCode(shownPos);
  if (!useCodeEditor.getState().active) return void st.setFileView(view);
  // from Code (A34): the declaration at the caret is the one shown, so the tree marks where you were
  const at = st.viewMode === "code" ? here() : undefined;
  const atId = at && st.snapshot ? elementAtLine(st.snapshot, at.file, at.line) : undefined;
  if (atId && st.snapshot?.nodes[atId]?.kind !== "module" && atId !== shownId) selectQuietly(atId);
  // the file both sides show: the one open where you are
  const file = useCodeEditor.getState().active!;
  const caretAt = useCodeEditor.getState().caret[file];
  const split = !!useCodeEditor.getState().other;
  if (!split) splitEditor();
  // already split: Code stays where it was (the group in Code, else this one), the tree takes the other
  const g = split ? codeGroupBeside() : undefined;
  const codeSide = g ?? useCodeEditor.getState().side;
  const treeSide = codeSide === "left" ? "right" : "left";
  useExplorer.getState().setFileView("code", codeSide);
  useExplorer.getState().setFileView(view, treeSide);
  if (split) {
    focusGroup(codeSide);
    if (useCodeEditor.getState().active !== file) openCode(caretAt ?? { file, line: 1 }, false);
  }
  focusGroup(treeSide);
  if (useCodeEditor.getState().active !== file) openCode(caretAt ?? { file, line: 1 }, false);
  useExplorer.getState().setViewMode(view);
}

/** Close the split (F16 AC 9): one pane again; the lens stays on. */
export function closeCoverageSplit() {
  const st = useExplorer.getState();
  const g = codeGroupBeside();
  if (g) {
    focusGroup(g);
    closeGroup();
  } else if (diagramShown(st)) st.setPanel("diagram", false);
  useCoverage.setState({ focus: undefined, away: undefined });
}

/** The split is up: a tree beside Code (the editor split), or the Diagram's panel worked in beside the editor. */
export const splitOpen = () => codeBeside() || diagramShown(useExplorer.getState());

let seq = 0;
/** Writes the shared highlight (a deliberate act in one pane); nothing while the lens is off or Follow is. */
export function writeFocus(f: Omit<CovFocus, "seq">) {
  const c = useCoverage.getState();
  if (c.mode === "off" || !c.sync) return;
  useCoverage.setState({ focus: { ...f, seq: ++seq }, away: undefined });
}

/** Selects like a tree click (drawn: selected, else shown in the details), without the Code beside following (A33). */
function selectQuietly(id: string) {
  withoutFollow(() => {
    const st = useExplorer.getState();
    if (st.graph.elements.some((e) => e.id === id)) {
      st.inspect(undefined);
      st.select(id);
    } else {
      st.select(undefined);
      st.inspect(id);
    }
  });
}

/** Opens a site in the Code beside and flashes it there (1.2 s, in its state's colour). */
function openSite(file: string, line: number, col: number, state: CoverageState, kind: "jsx" | "call" | "range", end?: { line: number; col: number | null }) {
  inCodeBeside(() => openCode({ file, line, col }));
  useCoverage.setState({ flash: { file, line, col, kind, ...(end ? { endLine: end.line, endCol: end.col } : {}), state, seq: ++seq, at: Date.now() } });
}

/**
 * A tree row picked (click, Enter) while the lens is on and Code is beside (F16): selected as today,
 * and Code goes to the site (not the declaration), once. False: not handled (the caller does today's
 * pick: lens off, no Code beside, no site: a root row).
 */
export function pickSite(id: string, site: { file: string; line: number; col?: number } | undefined, state: CoverageState, kind: "jsx" | "call", from: "tree" | "calls") {
  if (useCoverage.getState().mode === "off" || !splitOpen() || !site) return false;
  selectQuietly(id);
  if (site.col === undefined) {
    // no column (a value use, an older snapshot): the line
    openSite(site.file, site.line, 0, state, "range", { line: site.line, col: null });
    writeFocusFrom(from, site.file, site.line);
    return true;
  }
  const col = site.col - 1;
  const arm = kind === "call" ? armAround(fileCoverageOf(site.file)?.data, site.line, col) : undefined;
  if (arm) openSite(site.file, site.line, arm[1], state, "range", { line: arm[2], col: arm[3] });
  else openSite(site.file, site.line, col, state, kind);
  writeFocusFrom(from, site.file, site.line, col);
  return true;
}

/** A `when` pill picked with the split up (F16): Code goes to the condition's `at`. */
export function pickCondition(file: string, at: { line: number; col: number }, state: CoverageState) {
  if (useCoverage.getState().mode === "off" || !splitOpen()) return false;
  openSite(file, at.line, at.col - 1, state, "range", { line: at.line, col: null });
  return true;
}

/** (The tree's own pick is the focus too, so the diagram / another tree reading it could follow; trees ignore their own.) */
function writeFocusFrom(from: CovFocus["from"], file: string, line: number, col?: number) {
  const c = useCoverage.getState();
  if (!c.sync) return;
  useCoverage.setState({ focus: { file, line, ...(col !== undefined ? { col } : {}), from, seq: ++seq }, away: undefined });
}

/** The focus a view should react to: written by another pane, Follow on, lens on. */
export function useFocusFor(view: CovFocus["from"]): CovFocus | undefined {
  return useCoverage((s) => (s.mode !== "off" && s.sync && s.focus && s.focus.from !== view ? s.focus : undefined));
}

/** The element around a focus (the fallback rows, the diagram's card). */
export function focusElement(f: Pick<CovFocus, "file" | "line">): string | undefined {
  const s = useExplorer.getState().snapshot;
  return s ? elementAtLine(s, f.file, f.line) : undefined;
}

/** Nothing of the focus in the shown part of the main view: the bar's chip names the element (F16 AC 7). */
export function noteAway(id: string | undefined, view: SplitView, seqOf: number) {
  const n = id ? useExplorer.getState().snapshot?.nodes[id] : undefined;
  // only while the split is up (a focus left from before isn't news to a view opened later)
  if (!n || !splitOpen()) return;
  useCoverage.setState({ away: { id: n.id, name: n.name, view, seq: seqOf } });
}
