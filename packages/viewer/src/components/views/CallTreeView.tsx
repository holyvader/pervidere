import { fileStarts } from "../../lib/fileViews.ts";
import { ContextMenu, type MenuEntry, SegmentedControl } from "@pervidere/design-system";
import { IconFocus } from "@pervidere/design-system/icons";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { type CSSProperties, Fragment, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { usePersistentState } from "../../lib/settings.ts";
import { type CallRow, callersOf, callTree, signatureOf } from "../../graph/callTree.ts";
import { CHANGE_LETTER, CHANGE_WORD, changeOf } from "../../lib/diff.ts";
import { displayName } from "../../lib/displayName.ts";
import { gutterDigits } from "../../lib/callCode.ts";
import { callToolsMenuEntries, DIRECTIONS } from "../../lib/fileViewMenus.ts";
import { editorLanguage } from "../../lib/editorThemes.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { pinnedTree, type StackNode } from "../../graph/renderStack.ts";
import { pageComponent } from "../../lib/preview.ts";
import { showNodeCode } from "../../lib/codeEditor.ts";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { pinsOf } from "../../lib/treeTabs.ts";
import { StartTabs } from "./StartTabs.tsx";
import { openDetails } from "../../lib/openDetails.ts";
import { showDetails } from "../../lib/showDetails.ts";
import { pinEntry, viewMenuEntries } from "./viewMenu.tsx";
import { ElementMenuTitle } from "../menus/ElementMenuTitle.tsx";
import { TreeChangeStrip } from "./ChangeStrip.tsx";
import { isWholeChange, type RowMark, rowMarks, type StripRow } from "../../lib/changeStrip.ts";
import "./views.css";
import { BaseCallsStrip, BaseLetter } from "../compare/BaseCompare.tsx";
import { baseDelta, useBaseCompare } from "../../lib/baseCompare.ts";
import type { DeltaRow } from "../../lib/baseDelta.ts";
import type { GroupSide } from "../../lib/codeEditor.ts";
import { linesElsewhere, markCalls } from "../../lib/treeDiff.ts";
import { type DiffRow, diffRowMarks, markKind, opensFor, useFileTreeDiff, useTreeWalkOf } from "../../lib/treeDiffView.ts";
import { clipCode, DeclarationStat, ElsewhereNote, treeDiffMenu } from "./TreeDiff.tsx";
import { openTreeFilter, TreeTools } from "./TreeTools.tsx";
import { StatusSlot, StatusText } from "../StatusBar.tsx";
import { ViewKeys } from "../ViewKeys.tsx";
import { CovChip, CovGlyph } from "../coverage/CovGlyph.tsx";
import { callPillMenu, copyCoverageLineItem, treeRowCoverageOwn } from "../coverage/coverageMenus.tsx";
import { callKey, stepRows, useCallTreeCoverage } from "../coverage/treeCoverage.ts";
import { type CallCov, callLine } from "../../lib/coverageLens.ts";
import { focusElement, type FocusRow, focusRows, noteAway, pickSite, useFocusFor } from "../../lib/coverageSplit.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { callWords } from "../../graph/dbUse.ts";
import { dbCallEntries } from "./databaseMenu.tsx";
import { DatabaseSection } from "./DatabaseSection.tsx";
import { EndpointsSection } from "./EndpointsSection.tsx";
import { ConnectAll } from "../backends/ConnectAll.tsx";
import { routeEndpoints, routeOfFile } from "../../graph/routeEndpoints.ts";
import { runsFor, servedIn, servedName } from "../../graph/served.ts";
import { useServedPick } from "../../lib/showEndpoints.ts";
import { ServedSection } from "./ServedSection.tsx";
import { CallName, CallSignature, CloseBrace, Declared, IndentGuides, KeyText, signatureText, Tok } from "./callParts.tsx";
import { RequestRow } from "../backends/RequestRow.tsx";
import { OutsideCallers } from "../backends/OutsideCallers.tsx";
import { useBackendsOf, useConnectorsOf } from "../backends/useAnswer.ts";

/** Plain kinds are marked by the kind's icon, as everywhere else; the rest (method, query, HTTP…) keep a word. */
const PLAIN = new Set(["COMP", "FN", "HOOK", "ACTION", "MODULE"]);

function KindIcon({ n }: { n: GraphNode }) {
  const Icon = KIND_META[n.kind].icon;
  return <Icon size={14} className="pv-calls__icon" data-kind={n.kind} aria-label={KIND_META[n.kind].label} />;
}

function Mark({ n, badge }: { n: GraphNode | undefined; badge: { text: string; tone: string } }) {
  if (n && PLAIN.has(badge.text)) return <KindIcon n={n} />;
  return (
    <span className="pv-calls__badge" data-tone={badge.tone}>
      {badge.text}
    </span>
  );
}

/** What a click does in the call tree (the status bar's keys). */
const CALL_KEYS = [
  { keys: ["Click"], does: "Show its details" },
  { keys: [":line"], does: "Open the call in the code" },
  { keys: ["Double-click", "⌥↵"], does: "Start the tree here" },
];

/** What a call tree starts from: something that calls (not a type, a file, a library). */
const STARTS = new Set(["component", "hook", "function", "serverAction"]);
const NO_DIFF: DiffRow[] = [];
/** Levels open at first. */
const OPEN_DEPTH = 3;

/** Where a tab's call tree starts: a route at its page's component, anything else at itself. */
function tabStartOf(snapshot: Snapshot, id: string): string {
  const n = snapshot.nodes[id];
  return n?.kind === "route" ? (pageComponent(snapshot, n)?.id ?? id) : id;
}

interface Flat {
  row: CallRow;
  key: string;
  depth: number;
  branch: boolean;
}

/**
 * The toolbar's View → Call tree: what the selected component, hook or function calls — hooks,
 * functions, server actions — down to its API calls, which go on into the backend's repository when
 * the project says which one answers (components/backends). Every call is shown. An invalidation lists the queries it refreshes and who reads them. Below: who
 * calls it. Selecting something outside the tree starts it there; a double-click on a row too.
 */
export function CallTreeView({ file, side = "left" }: { file?: string; side?: GroupSide } = {}) {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const selectedId = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const [picked, setRoot] = useState<string>();
  useBackendsOf(snapshot?.rootDir, snapshot);
  const connectors = useConnectorsOf(snapshot);
  // a file's view (design: per-file views): the tree starts at the file (each declaration that calls),
  // or at its one declaration when the file has nothing else that calls (so Callers works there too);
  // a pick elsewhere only shows its details
  const fileRoot = useMemo(() => {
    if (!file) return undefined;
    const f = fileStarts(snapshot ?? undefined, file);
    if (f.callers.length !== 1 || !f.module || f.module === f.callers[0] || !snapshot || !index) return f.module;
    return callTree(snapshot, index, f.module).rows.length ? f.module : f.callers[0];
  }, [file, snapshot, index]);
  // a server's file: the endpoints it answers; one picked shows alone
  // (the tree started at something in it, or at a caller: only that; the file's name leads back)
  const [started, setStarted] = useState<{ file: string; id: string }>();
  const at = file && started?.file === file && snapshot?.nodes[started.id] ? started.id : undefined;
  const whole = at ? undefined : file;
  const startAt = (id: string) => (file ? setStarted(id === fileRoot ? undefined : { file, id }) : setRoot(id));
  const served = useMemo(() => servedIn(snapshot ?? undefined, whole), [snapshot, whole]);
  const chosen = useServedPick((s) => (whole ? s[whole] : undefined));
  const endpoint = served.length === 1 ? served[0] : chosen && served.includes(chosen) ? chosen : undefined;
  const root = at ?? (file ? (served.length ? (fileStarts(snapshot ?? undefined, file).module ?? fileRoot) : fileRoot) : picked);
  // compare with master (lib/baseCompare.ts): its strip over the lines, the base's calls struck through
  const baseOpen = useBaseCompare((s) => (s.open?.where === "calls" ? s.open.id : undefined));
  useBaseCompare((s) => s.changes);
  useEffect(() => void useBaseCompare.setState({ callsRoot: root }), [root]);
  useEffect(() => {
    if (baseOpen && baseOpen !== root && snapshot?.nodes[baseOpen]) setRoot(baseOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a comparison opens
  }, [baseOpen]);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; entries: MenuEntry[]; title?: ReactNode }>();
  // JetBrains' Call Hierarchy toggle: what it calls (callees), or who calls / renders it (callers)
  const [direction, setDirection] = usePersistentState<"callees" | "callers">("pervidere.callsDirection", "callees");
  // the tabs, shared with the Render tree: a tab's call tree starts at it (a route: its page), and
  // whatever its render tree draws is looked at inside it
  const allPins = useExplorer((s) => s.treePins);
  const tab = useExplorer((s) => s.treeTab);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  const pins = useMemo(() => pinsOf(snapshot ?? undefined, allPins), [allPins, snapshot]);
  const activeTab = tab && pins.includes(tab) ? tab : undefined;
  const scope = useMemo(() => {
    if (!activeTab || !snapshot || !index) return undefined;
    const ids = new Set<string>([activeTab, tabStartOf(snapshot, activeTab)]);
    const walk = (n: StackNode) => {
      ids.add(n.id);
      n.kids.forEach(walk);
    };
    const t = pinnedTree(snapshot, index, filter, activeTab);
    if (t) walk(t);
    return ids;
  }, [activeTab, snapshot, index, filter]);

  // a file: each of its declarations that calls something, a group under its name (in source order),
  // its own module-level calls first; a callable: its tree; anything else (a type…): nothing to show
  const plain = useMemo((): { rows: CallRow[]; truncated: boolean; decls?: number } | undefined => {
    const n = snapshot && index && root ? snapshot.nodes[root] : undefined;
    if (!n || !snapshot || !index) return undefined;
    const route = endpoint ? snapshot.nodes[endpoint] : undefined;
    if (route) {
      let truncated = false;
      const rows = runsFor(snapshot, route).flatMap((x): CallRow[] => {
        const t = callTree(snapshot, index, x.id, x.member, connectors);
        truncated ||= t.truncated;
        const at = snapshot.nodes[x.id];
        const line = (x.member && at?.functions?.find((f) => f.name === x.member)?.loc.line) || at?.loc?.line;
        return at ? [{ kind: "el", id: x.id, via: "call", kids: t.rows, ...(x.member ? { member: x.member } : {}), ...(line ? { site: { from: x.id, line } } : {}) }] : [];
      });
      return { rows, truncated };
    }
    if (n.kind === "module") {
      const decls = (index.out.get(n.id) ?? [])
        .filter((e) => e.kind === "declares")
        .map((e) => snapshot.nodes[e.to])
        .filter((d): d is GraphNode => !!d && STARTS.has(d.kind))
        .sort((a, b) => (a.loc?.line ?? 0) - (b.loc?.line ?? 0));
      const rows: CallRow[] = [];
      let truncated = false;
      const own = callTree(snapshot, index, n.id, undefined, connectors);
      if (own.rows.length) rows.push({ kind: "el", id: n.id, via: "call", kids: own.rows });
      for (const d of decls) {
        const t = callTree(snapshot, index, d.id, undefined, connectors);
        truncated ||= t.truncated;
        if (t.rows.length) rows.push({ kind: "el", id: d.id, via: "call", kids: t.rows, site: d.loc ? { from: d.id, line: d.loc.line } : undefined });
      }
      return { rows, truncated, decls: decls.length };
    }
    return STARTS.has(n.kind) ? callTree(snapshot, index, n.id, undefined, connectors) : { rows: [], truncated: false };
  }, [snapshot, index, root, endpoint, connectors]);
  // the file's diff in its tree (contract IDE-134): new, changed and gone calls on their lines
  const diff = useFileTreeDiff(snapshot ?? undefined, file);
  const marked = useMemo(() => {
    if (!diff || !plain || !snapshot || !root) return undefined;
    return markCalls(snapshot, plain.rows, diff, { id: root, module: !endpoint && snapshot.nodes[root]?.kind === "module" });
  }, [diff, plain, snapshot, root, endpoint]);
  const tree = useMemo(() => (plain && marked ? { ...plain, rows: marked.rows } : plain), [plain, marked]);
  // (what the open rows belong to: the same tree when a connector changed what a request is, or the project was read again)
  // (the diff has its own: left, the tree is folded as it was)
  const treeOf = useMemo(() => ({}), [snapshot?.rootDir, root, endpoint]);
  const inDiff = !!marked;
  // every row (folded or not), in order
  const all = useMemo(() => {
    const out: Flat[] = [];
    const walk = (rows: CallRow[], path: string, depth: number) =>
      rows.forEach((row, i) => {
        const key = `${path}${i}`;
        const kids = row.kind === "el" || row.kind === "invalidates" ? row.kids : [];
        out.push({ row, key, depth, branch: kids.length > 0 });
        walk(kids, `${key}.`, depth + 1);
      });
    walk(tree?.rows ?? [], "", 0);
    return out;
  }, [tree]);
  // a folded call's `{…n}`: how many calls are under it
  const below = useMemo(() => {
    const out = new Map<string, number>();
    all.forEach((f, i) => {
      if (!f.branch) return;
      let n = 0;
      for (let j = i + 1; j < all.length && all[j]!.depth > f.depth; j++) n++;
      out.set(f.key, n);
    });
    return out;
  }, [all]);
  // the line numbers' column: one width for the whole tree (LOOK-R12)
  const digits = useMemo(() => gutterDigits(all.map((f) => f.row)), [all]);
  const inTree = useMemo(() => new Set(all.flatMap((f) => (f.row.kind === "el" || f.row.kind === "query" ? [f.row.id] : []))), [all]);

  // the selection starts the tree — unless it's already in it (a row clicked, Find): then it's only marked.
  // A tab shown starts at the selection when its render tree draws it, else at the tab itself; a
  // selection outside the tab (and its call tree) goes back to All.
  const [seen, setSeen] = useState<{ sel?: string | null; tab?: string; n: number }>({ n: 0 });
  const [leave, setLeave] = useState(0);
  const [opened, setOpen] = useState<Record<"plain" | "diff", { of?: unknown; keys: ReadonlySet<string> }>>({ plain: { keys: new Set() }, diff: { keys: new Set() } });
  const open = opened[inDiff ? "diff" : "plain"];
  const diffRows = useMemo(() => {
    if (!marked || !diff || !snapshot) return NO_DIFF;
    // (a declaration with nothing marked under it is a change of its own; one said once is enough)
    const said = new Set<string>();
    return all.map((f, i): DiffRow => {
      const up: string[] = [];
      for (let k = f.key.lastIndexOf("."); k > 0; k = f.key.lastIndexOf(".", k - 1)) up.push(f.key.slice(0, k));
      const m = marked.marks.get(f.row);
      const id = f.row.kind === "el" ? f.row.id : undefined;
      if (m) return { key: f.key, up, id, mark: { kind: markKind(m), label: `${CHANGE_WORD[markKind(m)]} · ${clipCode(m.text, 60)}` } };
      const h = id && !said.has(id) ? diff.hosts.get(id) : undefined;
      if (!h || !id) return { key: f.key, up, id };
      for (let j = i + 1; j < all.length && all[j]!.depth > f.depth; j++) if (all[j]!.depth === f.depth + 1 && marked.marks.has(all[j]!.row)) return { key: f.key, up, id };
      said.add(id);
      const name = snapshot.nodes[id]?.name ?? id;
      return { key: f.key, up, id, mark: { kind: h.change, label: `${CHANGE_WORD[h.change]} · ${name}` } };
    });
  }, [marked, diff, all, snapshot]);
  // (a file: its declarations' groups start closed — open the ones you want)
  const openKeys = useMemo(() => (open.of === treeOf ? open.keys : new Set([...(tree?.decls !== undefined ? [] : all.filter((f) => f.branch && f.depth < OPEN_DEPTH).map((f) => f.key)), ...opensFor(diffRows)])), [open, treeOf, tree, all, diffRows]);
  const setKeys = (keys: ReadonlySet<string>) => setOpen((o) => ({ ...o, [inDiff ? "diff" : "plain"]: { of: treeOf, keys } }));
  if (selectedId !== seen.sel || activeTab !== seen.tab) {
    // started elsewhere, and something of the open file is picked: the file's tree again
    const picks = at && selectedId ? snapshot?.nodes[selectedId] : undefined;
    if (picks && picks.filePath === file && picks.id !== root && !inTree.has(picks.id)) setStarted(undefined);
    const tabChanged = activeTab !== seen.tab;
    setSeen({ sel: selectedId, tab: activeTab, n: seen.n + 1 });
    const n = selectedId ? snapshot?.nodes[selectedId] : undefined;
    const inScope = !!n && !!scope?.has(n.id) && (STARTS.has(n.kind) || n.kind === "module");
    // (from Live preview: the element shown there, though the tab's render tree may not list it — cut short, a portal…)
    const handed = useExplorer.getState().tabStart;
    const fromPreview = !!n && handed?.tab === activeTab && handed?.id === n.id && (STARTS.has(n.kind) || n.kind === "module");
    if (tabChanged && activeTab && snapshot) setRoot(inScope || fromPreview ? n!.id : tabStartOf(snapshot, activeTab));
    // (anything the project scanned: a callable, a file — its declarations' trees — or a type, which has none)
    else if (n && selectedId !== root && !inTree.has(selectedId!)) {
      setRoot(selectedId!);
      if (activeTab && !inScope) setLeave(seen.n + 1);
    }
    // already in it: its row shown (the folds above it opened), and a file's declaration (IconButton
    // picked in the project tree while its file is shown) opened too: what it calls, not a folded row
    else if (n && inTree.has(n.id)) {
      const at = all.findIndex((f) => (f.row.kind === "el" || f.row.kind === "query") && f.row.id === n.id);
      const hit = all[at];
      if (hit) {
        const next = new Set(openKeys);
        for (let k = hit.key.lastIndexOf("."); k > 0; k = hit.key.lastIndexOf(".", k - 1)) next.add(hit.key.slice(0, k));
        if (hit.branch && hit.depth === 0 && tree?.decls !== undefined) next.add(hit.key);
        if (next.size !== openKeys.size) setKeys(next);
      }
    }
  }
  useEffect(() => {
    if (leave && !file) useExplorer.getState().setTreeTab(undefined);
  }, [leave, file]);

  const toggle = (key: string) => {
    const next = new Set(openKeys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setKeys(next);
  };
  const rows = useMemo(() => {
    const out: Flat[] = [];
    let skipBelow = Infinity;
    for (const f of all) {
      if (f.depth > skipBelow) continue;
      skipBelow = Infinity;
      out.push(f);
      if (f.branch && !openKeys.has(f.key)) skipBelow = f.depth;
    }
    return out;
  }, [all, openKeys]);
  // the coverage lens (F14): did each call run, was the callee entered, the branches it sits under;
  // and (callers direction) the call inside each caller
  const covRows = useMemo(() => {
    const out: { id: string; site?: { from: string; line: number; col?: number } }[] = [];
    for (const f of rows) if (f.row.kind === "el") out.push({ id: f.row.id, ...(f.row.site ? { site: f.row.site } : {}) });
    if (snapshot && index && root)
      for (const c of callersOf(snapshot, index, root)) {
        const e = (index.in.get(root) ?? []).find((x) => x.from === c && x.line);
        out.push({ id: root, ...(e ? { site: { from: c, line: e.line!, ...(e.col ? { col: e.col } : {}) } } : {}) });
      }
    return out;
  }, [rows, snapshot, index, root]);
  const ccov = useCallTreeCoverage(snapshot ?? undefined, covRows);
  // side by side (F16): a mark picked in Code lands on the calls there (or the element around the line);
  // their folds open, the first scrolls into view, the selection stays
  const covFocus = useFocusFor("calls");
  const covHits = useMemo(() => {
    if (!covFocus || !snapshot) return [] as string[];
    const input: FocusRow[] = all.flatMap((f): FocusRow[] => {
      if (f.row.kind !== "el") return [];
      const file = f.row.site ? snapshot.nodes[f.row.site.from]?.filePath : undefined;
      return [{ key: f.key, id: f.row.id, ...(f.row.site && file ? { sites: [{ file, line: f.row.site.line, ...(f.row.site.col ? { col: f.row.site.col } : {}) }] } : {}) }];
    });
    return focusRows(input, covFocus, focusElement(covFocus));
  }, [covFocus, all, snapshot]);
  const [seenCov, setSeenCov] = useState(0);
  if (covFocus && covFocus.seq !== seenCov) {
    setSeenCov(covFocus.seq);
    if (covHits.length) {
      const next = new Set(openKeys);
      for (const key of covHits) for (let k = key.lastIndexOf("."); k > 0; k = key.lastIndexOf(".", k - 1)) next.add(key.slice(0, k));
      if (next.size !== openKeys.size) setKeys(next);
    }
  }
  const covMarks = useMemo(() => new Set(covFocus ? covHits : []), [covFocus, covHits]);
  const covMarkValue = covFocus ? (covFocus.seq % 2 ? "a" : "b") : undefined;
  const treeBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!covFocus) return;
    if (!covHits.length) return noteAway(focusElement(covFocus), "calls", covFocus.seq);
    treeBox.current?.querySelector<HTMLElement>("[data-cov-focus]")?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per focus
  }, [covFocus?.seq]);

  // the change marks beside the scrollbar (contract IDE-101): the changed calls, and the folds that hide one
  const scroller = useRef<HTMLDivElement>(null);
  const baseChanges = useBaseCompare((s) => (s.base ? s.changes : undefined));
  const baseFiles = useBaseCompare((s) => (s.base ? s.files : undefined));
  const strip = useMemo(() => {
    if (marked) return diffRowMarks(diffRows, new Set(rows.map((f) => f.key)));
    // (a new or deleted file has none)
    if (!snapshot || isWholeChange(file, snapshot.diff?.files, baseFiles)) return new Map<string, RowMark>();
    const flat = all.map((f): StripRow => {
      const n = f.row.kind === "el" || f.row.kind === "query" ? snapshot.nodes[f.row.id] : undefined;
      // (the file's own top-level code isn't a change of its own: it has no letter)
      const el = f.row.kind === "el" && f.row.id !== root ? f.row.id : undefined;
      const name = f.row.kind === "el" && f.row.member && n ? `${displayName(n)}.${f.row.member}()` : n ? `${displayName(n)}()` : f.row.kind === "invalidates" ? "invalidateQueries()" : "a call";
      return { key: f.key, depth: f.depth, name, ...(el ? { id: el } : {}) };
    });
    return rowMarks(flat, new Set(rows.map((f) => f.key)), (id) => changeOf(snapshot, id) ?? baseChanges?.get(id));
  }, [snapshot, all, rows, root, baseChanges, baseFiles, file, marked, diffRows]);
  useTreeWalkOf(side, file, !!marked, diffRows, () => scroller.current, (keys) => keys.some((k) => !openKeys.has(k)) && setKeys(new Set([...openKeys, ...keys])));

  const diffMarked = useMemo(() => new Set(diffRows.flatMap((r) => (r.mark ? [r.key] : []))), [diffRows]);

  if (!snapshot || !index) return null;
  const rootNode = root ? snapshot.nodes[root] : undefined;
  const endpointsRoute = file ? (whole ? routeOfFile(snapshot, whole) : undefined) : activeTab && snapshot.nodes[activeTab]?.kind === "route" ? activeTab : undefined;
  const tabs = <StartTabs snapshot={snapshot} pins={pins} active={activeTab} allLabel="Selection" />;
  const baseCalls = rootNode && !marked && baseOpen === rootNode.id ? callsDelta(baseDelta(rootNode.id)?.rows) : undefined;
  if (!rootNode)
    return (
      <div data-strip-host="" className="pv-view pv-calls">
        {tabs}
        <div className="pv-view__empty">
        <p>Select a component, hook or function — in the file tree, with Find (⌘F), or in another view — to see what it calls, down to its API calls.</p>
        </div>
      </div>
    );

  // nothing that calls: a type, a library, a route… says so (a file shows its declarations' trees)
  const isFile = rootNode.kind === "module" || !!endpoint;
  if (!isFile && !STARTS.has(rootNode.kind))
    return (
      <div data-strip-host="" className="pv-view pv-calls">
        {tabs}
        <div className="pv-view__empty">
        <p>
          <b>{displayName(rootNode)}</b> is {rootNode.kind === "external" ? "a library" : `a ${KIND_META[rootNode.kind].label.toLowerCase()}`}: it calls nothing, so there's no call tree to show. Select a component, hook, function or file.
        </p>
        </div>
      </div>
    );

  // who calls it; a component isn't called but rendered: who renders it
  const called = callersOf(snapshot, index, rootNode.id);
  const rendered = rootNode.kind === "component" ? [...new Set((index.in.get(rootNode.id) ?? []).filter((e) => e.kind === "renders" && snapshot.nodes[e.from] && snapshot.nodes[e.from]!.kind !== "module").map((e) => e.from))] : [];
  const byRender = !called.length && rendered.length > 0;
  // a renderer's line: where its JSX writes this component (its render tree)
  const rendersAt = (from: string): { from: string; line: number } | undefined => {
    let at: { from: string; line: number } | undefined;
    const walk = (t: { targetId?: string; file?: string; loc: { line: number }; children: unknown[] }[]) => {
      for (const j of t) {
        if (at) return;
        // (written in a template file: that file's line)
        if (j.targetId === rootNode.id) at = { from: j.file && snapshot.nodes[j.file] ? j.file : from, line: j.loc.line };
        else walk(j.children as typeof t);
      }
    };
    walk(snapshot.nodes[from]?.renderTree ?? []);
    return at;
  };
  /** Where a caller calls it: the call's line, else where its JSX or template writes it. */
  const calledAt = (from: string): { from: string; line?: number } => {
    const e = (index.in.get(rootNode.id) ?? []).find((x) => x.from === from && x.line);
    if (e) return { from: e.calls?.find((x) => x.line === e.line)?.file ?? from, line: e.line };
    return (byRender ? rendersAt(from) : undefined) ?? { from };
  };
  const callers = byRender ? rendered : called;
  // a file has no callers of its own (its declarations each have theirs)
  const dir = isFile ? "callees" : direction;
  const label = (n: GraphNode | undefined, id: string) => {
    if (!n) return id;
    const name = displayName(n);
    return n.kind === "component" ? `<${name} />` : n.kind === "hook" || n.kind === "function" || n.kind === "serverAction" ? `${name}()` : name;
  };
  const badgeOf = (n: GraphNode | undefined, via?: string, member?: string) => {
    if (!n) return { text: "?", tone: "fn" };
    if (member) return { text: "METHOD", tone: "fn" };
    if (n.queries?.some((q) => q.kind === "mutation")) return { text: "MUTATION", tone: "data" };
    if (n.queries?.some((q) => q.kind === "query")) return { text: "QUERY", tone: "data" };
    if (n.kind === "hook" || via === "hook") return { text: "HOOK", tone: "hook" };
    if (n.kind === "serverAction" || via === "action") return { text: "ACTION", tone: "api" };
    if (n.kind === "component") return { text: "COMP", tone: "comp" };
    if (n.kind === "module") return { text: "MODULE", tone: "fn" };
    return { text: "FN", tone: "fn" };
  };
  const nameEl = (id: string, member?: string) => {
    const n = snapshot.nodes[id];
    const change = changeOf(snapshot, id);
    return (
      <>
        <span className="pv-calls__name" data-change={change}>
          {member && n ? `${displayName(n)}.${member}` : n && signatureOf(n) ? displayName(n) : label(n, id)}
        </span>
        {change && (
          <span className="pv-stack__change" data-change={change} title={`${CHANGE_WORD[change]} in this diff`}>
            {CHANGE_LETTER[change]}
          </span>
        )}
      </>
    );
  };
  /** `callee`: a Callers row stands for a call of the root (N3): its lens entries are about that call. */
  const rowMenu = (e: MouseEvent, id: string, site?: { from: string; line: number; col?: number }, callee = id) => {
    e.preventDefault();
    const pin = pinEntry(id);
    // the lens: go to this call · what's missing in the callee · Copy its coverage line
    const c = ccov?.get(callKey({ id: callee, ...(site ? { site } : {}) }));
    const file = site ? snapshot.nodes[site.from]?.filePath : undefined;
    const lens: MenuEntry[] = c
      ? [...treeRowCoverageOwn(site && file ? { file, line: site.line } : undefined, "Go to this call in Code", () => openDetails(callee)).map((x) => (x.type === "item" && x.value === "cov-missing-in" ? { ...x, label: "Show what's missing in the callee" } : x)), copyCoverageLineItem(callLine(snapshot.nodes[id]?.name ?? id, site, c, file))]
      : [];
    setMenu({ at: { x: e.clientX, y: e.clientY }, entries: viewMenuEntries(id, [{ type: "item", value: "start", label: "Focus call tree here", icon: <IconFocus size={14} />, onSelect: () => startAt(id) }, ...(pin ? [pin] : []), ...lens]), title: <ElementMenuTitle id={id} /> });
  };
  // where a call is: `:111`, a click opens that code at that line (in the caller's file)
  const siteLink = (from: string | undefined, line: number | undefined) => {
    const n = from ? snapshot.nodes[from] : undefined;
    if (!n || !line) return null;
    return (
      <button
        type="button"
        className="pv-calls__line"
        title={`${n.filePath}:${line} — open the code here`}
        aria-label={`Open ${n.filePath} at line ${line}`}
        onClick={(e) => {
          e.stopPropagation();
          showNodeCode(n.id, line);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        :{line}
      </button>
    );
  };
  const keyText = (key: string[]) => `[${key.map((k) => (k.startsWith("{") ? k : `'${k}'`)).join(", ")}]`;
  // the gutter: the call's line (in the caller's file); a click opens the code there
  const lineNo = (from: string | undefined, line: number | undefined, cov?: CallCov, what = "Called") => {
    const n = from ? snapshot.nodes[from] : undefined;
    if (!n || !line) return <span className="pv-calls__ln" />;
    return (
      <button
        type="button"
        className="pv-calls__ln"
        data-cov={cov?.state}
        title={`${cov ? `${cov.sentence}\n` : ""}${what} at ${n.filePath}:${line} — open the code here`}
        aria-label={`Open ${n.filePath} at line ${line}`}
        onClick={(e) => {
          e.stopPropagation();
          showNodeCode(n.id, line);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {/* the lens: the strip in front of the number, as in Code (no extra column: F14 AC 6) */}
        {cov && cov.state !== "none" && <span className="pv-cov-strip" data-cov={cov.state} aria-hidden />}
        {line}
      </button>
    );
  };
  // a file's own module-level calls: a comment, its calls under it without braces
  const unbraced = (f: Flat) => isFile && !endpoint && f.depth === 0 && f.row.kind === "el" && f.row.id === rootNode.id;
  const codeLines = (shown: Flat[], base: number) => {
    const out: { key: string; f?: Flat; close?: number }[] = [];
    const open: Flat[] = [];
    const closeTo = (depth: number) => {
      while (open.length && open[open.length - 1]!.depth >= depth) {
        const o = open.pop()!;
        out.push({ key: `${o.key}}`, close: o.depth + base });
      }
    };
    for (const f of shown) {
      closeTo(f.depth);
      out.push({ key: f.key, f });
      if (f.branch && openKeys.has(f.key) && !unbraced(f)) open.push(f);
    }
    closeTo(0);
    return out;
  };
  const branchable = (f: Flat) => f.branch;

  const expandAll = () => setKeys(new Set(all.filter(branchable).map((f) => f.key)));
  const collapseAll = () => setKeys(new Set());
  const toolsMenu = (e: MouseEvent) => openMenu(e, () => callToolsMenuEntries({ back: at && file ? { file, go: () => setStarted(undefined) } : undefined, dir, byRender, onDirection: isFile ? undefined : setDirection, onExpand: expandAll, onCollapse: collapseAll, onFilter: openTreeFilter }), "Call tree");
  // the switch last, under the file's own (FileViewSwitch) and in its look: it stays put when the other two go
  const callTools = (
    <>
      {dir === "callees" && <ConnectAll />}
      <TreeTools folds={dir === "callees" ? { expand: expandAll, collapse: collapseAll } : undefined} />
      {!isFile && (
        <span className="pv-calls__dir" data-menu="" onContextMenu={toolsMenu}>
          <SegmentedControl
            label="Call hierarchy"
            look="line"
            value={dir}
            onValueChange={(v) => setDirection(v as "callees" | "callers")}
            options={DIRECTIONS.map((d) => ({ value: d.value, label: d.label, icon: d.icon, title: `${d.label}: ${d.hint(byRender)}` }))}
          />
        </span>
      )}
    </>
  );
  return (
    <div data-strip-host="" className="pv-view pv-calls" aria-label="Call tree">
      {!file && <StartTabs snapshot={snapshot} pins={pins} active={activeTab} allLabel="Selection" tools={callTools} />}
      {/* the breadcrumb row: what the tree starts from */}
      <div className="pv-crumbs">
        {at && file && (
          <>
            <button type="button" className="pv-crumbs__seg" data-menu="" title={`Back to what ${file} calls`} onClick={() => setStarted(undefined)} onContextMenu={toolsMenu}>
              {file.split("/").pop()}
            </button>
            <span className="pv-crumbs__sep">›</span>
          </>
        )}
        <span className="pv-calls__title">
          <KindIcon n={rootNode} />
          {nameEl(rootNode.id)}
          <span className="pv-calls__what">{endpoint ? `· ${servedName(snapshot.nodes[endpoint], endpoint)}` : isFile ? `· ${tree?.rows.filter((r) => r.kind === "el" && r.id !== rootNode.id).length ?? 0} of ${tree?.decls ?? 0} declarations call something` : dir === "callers" ? (byRender ? "is rendered by" : "is called by") : "calls"}</span>
        </span>
          {diff?.hosts.get(rootNode.id) && file ? <DeclarationStat diff={diff.hosts.get(rootNode.id)!} place={{ file, side, line: diff.hosts.get(rootNode.id)!.line }} /> : <BaseLetter id={rootNode.id} where="calls" />}
        {file && (
          <span className="pv-fileview__tools" role="toolbar" aria-label="Call tree tools">
            {callTools}
          </span>
        )}
      </div>

      {baseOpen === rootNode.id && <BaseCallsStrip id={rootNode.id} />}
      <div className="pv-view__scroll" ref={scroller}>
        {/* a route's page (or a route tab): the backend requests it makes, first (CT1) */}
        {whole && served.length > 1 && <ServedSection file={whole} routes={served} picked={endpoint} />}
        {endpoint && routeEndpoints(snapshot, index, endpoint, filter).endpoints.length > 0 && <EndpointsSection routeId={endpoint} />}
        {dir === "callees" && endpointsRoute && <EndpointsSection routeId={endpointsRoute} />}
        {/* a server's endpoint: who asks it from another repository */}
        {(endpoint || (endpointsRoute && snapshot.nodes[endpointsRoute]?.route?.kind === "api")) && <OutsideCallers id={(endpoint ?? endpointsRoute)!} />}
        {/* the tables and fields it reads and writes */}
        {dir === "callees" && <DatabaseSection id={endpoint ?? endpointsRoute ?? rootNode.id} />}
        {dir === "callees" && (
        <div ref={treeBox} className="pv-rtree__list pv-calls__code" role="tree" aria-label={`What ${displayName(rootNode)} calls`} data-pv-lang={editorLanguage(rootNode.filePath)} style={{ "--pv-calls-digits": digits } as CSSProperties} onKeyDown={(e) => stepRows(e, e.currentTarget)}>
          {rows.length === 0 && (
            <p className="pv-view__note pv-rtree__empty">
              {endpoint ? "Its handler isn't the project's own code, or calls nothing" : isFile ? "Nothing in this file calls anything" : "It calls nothing"} of the project's or a library's.
            </p>
          )}
          {/* a callable: written as its function, `function Page() {` … `}`; a file: its declarations each one */}
          {rows.length > 0 && !isFile && (
            <div className="pv-calls__row pv-calls__brace" role="presentation">
              <span className="pv-calls__ln" />
              <span className="pv-calls__fold" />
              <span className="pv-calls__src">
                <Tok k="kw">function </Tok>
                <Tok k="fn">{displayName(rootNode)}</Tok>
                <Tok k="punct">{"() {"}</Tok>
                <Tok k="cmt">{`  // ${rootNode.filePath.split("/").pop()}`}</Tok>
              </span>
            </div>
          )}
          {baseCalls?.gone.map((r, i) => <WasLine key={`gone${i}`} row={r} indent={1} />)}
          {codeLines(rows, isFile ? 0 : 1).map((line) => {
            if (line.close !== undefined) return <CloseBrace key={line.key} indent={line.close} />;
            const f = line.f!;
            const { row } = f;
            const mark = marked?.marks.get(row);
            const markKey = diffMarked.has(f.key) ? f.key : undefined;
            const indent = f.depth + (isFile ? 0 : 1);
            const isOpen = openKeys.has(f.key);
            const fold = (
              <span
                className="pv-calls__fold"
                aria-hidden
                data-open={f.branch ? isOpen : undefined}
                onClick={(e) => {
                  if (!f.branch) return;
                  e.stopPropagation();
                  toggle(f.key);
                }}
              />
            );
            // after the call: `;` (calls nothing more), ` {` (open), the editor's `{…n}` fold (closed)
            const end = unbraced(f) ? null : !f.branch ? (
              <Tok k="punct">;</Tok>
            ) : isOpen ? (
              <Tok k="punct">{" {"}</Tok>
            ) : (
              <>
                {" "}
                <button
                  type="button"
                  className="pv-calls__folded"
                  title="Show what it calls"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggle(f.key);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {`{…${below.get(f.key) ?? 0}}`}
                </button>
              </>
            );
            const src = (code: ReactNode, note?: string, place?: ReactNode) => (
              <span className="pv-calls__src">
                <IndentGuides depth={indent} />
                {code}
                {end}
                {(note || place) && (
                  <Tok k="cmt">
                    {"  // "}
                    {place}
                    {place && note && " · "}
                    {note}
                  </Tok>
                )}
              </span>
            );
            if (row.kind === "was")
              return (
                <WasLine key={f.key} row={{ text: row.text }} indent={indent} level={f.depth + 1} at={f.key} onMenu={file && mark ? (e) => treeDiffMenu(e, { file, side, line: mark.line, text: row.text, id: snapshot.nodes[row.owner] && row.owner }) : undefined} />
              );
            const wasLine = mark?.was && file ? <WasLine row={{ text: mark.was }} indent={indent} onMenu={(e) => treeDiffMenu(e, { file, side, line: mark.line, text: mark.was })} /> : null;
            if (row.kind === "api")
              return mark ? <Fragment key={f.key}>{wasLine}<div className="pv-tdiff-host" data-base={mark.sign} data-tdiff-key={markKey} data-strip={strip.has(f.key) ? f.key : undefined}><RequestRow at={{ root: snapshot.rootDir, snapshot, index, chain: [] }} call={row.call} path={row.path} owner={row.owner} told={row} level={f.depth + 1} indent={indent} number={lineNo(row.owner, row.call.line)} /></div></Fragment> : <RequestRow key={f.key} at={{ root: snapshot.rootDir, snapshot, index, chain: [] }} call={row.call} path={row.path} owner={row.owner} told={row} level={f.depth + 1} indent={indent} number={lineNo(row.owner, row.call.line)} />;
            if (row.kind === "db")
              return (
                <Fragment key={f.key}>
                {wasLine}
                <div
                  data-base={mark?.sign}
                  data-tdiff-key={markKey}
                  data-strip={strip.has(f.key) ? f.key : undefined}
                  role="treeitem"
                  aria-level={f.depth + 1}
                  tabIndex={0}
                  data-menu=""
                  className="pv-rtree__row pv-calls__row"
                  title={`A call to the database: the call tree stops here\n${row.call.name}.${row.call.op}: ${callWords(row.call)}`}
                  onContextMenu={(e) => openMenu(e, dbCallEntries(snapshot, index, filter, row.owner, row.call), `${row.call.name}.${row.call.op}`)}
                >
                  {lineNo(row.owner, row.call.line)}
                  {fold}
                  {src(
                    <>
                      <Tok k="type">{row.call.name}</Tok>
                      <Tok k="punct">.</Tok>
                      <Tok k="fn">{row.call.op}</Tok>
                      <Tok k="punct">()</Tok>
                    </>,
                    callWords(row.call),
                  )}
                </div>
                </Fragment>
              );
            if (row.kind === "context")
              return (
                <Fragment key={f.key}>
                {wasLine}
                <div role="treeitem" aria-level={f.depth + 1} tabIndex={-1} data-base={mark?.sign} data-tdiff-key={markKey} data-strip={strip.has(f.key) ? f.key : undefined} className="pv-rtree__row pv-calls__row" title={`Reads the React context ${row.name}`}>
                  {lineNo(row.owner, row.line)}
                  {fold}
                  {src(
                    <>
                      <Tok k="fn">useContext</Tok>
                      <Tok k="punct">(</Tok>
                      <Tok k="global">{row.name}</Tok>
                      <Tok k="punct">)</Tok>
                    </>,
                    row.providers.length ? `provided by ${row.providers.map((p) => label(snapshot.nodes[p], p)).join(", ")}` : "no provider in the project (its default value)",
                  )}
                </div>
                </Fragment>
              );
            if (row.kind === "lib") {
              const pkg = row.lib ? snapshot.nodes[row.lib] : undefined;
              const libBase = !isFile && f.depth === 0 ? baseCalls?.byName.get(row.name.split(".").pop()!) : undefined;
              return (
                <Fragment key={f.key}>
                {wasLine}
                {libBase?.sign === "~" && libBase.was && <WasLine row={{ ...libBase, text: libBase.was }} indent={indent} />}
                <div role="treeitem" aria-level={f.depth + 1} tabIndex={-1} className="pv-rtree__row pv-calls__row" data-base={mark?.sign ?? libBase?.sign} data-tdiff-key={markKey} data-strip={strip.has(f.key) ? f.key : undefined} onContextMenu={pkg && pkg.kind !== "external" ? (e) => rowMenu(e, pkg.id) : undefined} title={pkg && pkg.kind !== "external" ? "Its code can't be told from the source: not followed" : `A library's ${row.via === "hook" ? "hook" : "function"}: not followed`}>
                  {lineNo(row.owner, row.line)}
                  {fold}
                  {src(
                    <>
                      <CallName name={row.name} />
                      <Tok k="punct">()</Tok>
                    </>,
                    pkg?.name ?? "a library",
                  )}
                </div>
                </Fragment>
              );
            }
            if (row.kind === "invalidates")
              return (
                <div key={f.key} role="treeitem" aria-level={f.depth + 1} aria-expanded={f.branch ? isOpen : undefined} tabIndex={-1} data-strip={strip.has(f.key) ? f.key : undefined} className="pv-rtree__row pv-calls__row" onDoubleClick={() => f.branch && toggle(f.key)}>
                  {lineNo(undefined, undefined)}
                  {fold}
                  {src(
                    <>
                      <Tok k="fn">invalidateQueries</Tok>
                      <Tok k="punct">(</Tok>
                      <KeyText k={row.key} />
                      <Tok k="punct">)</Tok>
                    </>,
                    row.kids.length ? `refreshes ${row.kids.length} quer${row.kids.length > 1 ? "ies" : "y"}` : "no query of the project matches",
                  )}
                </div>
              );
            if (row.kind === "query")
              return (
                <div key={f.key} role="treeitem" aria-level={f.depth + 1} tabIndex={0} aria-current={row.id === selectedId || undefined} className="pv-rtree__row pv-calls__row" onClick={() => showDetails(row.id)} onContextMenu={(e) => rowMenu(e, row.id)}>
                  {lineNo(row.id, row.line, undefined, "Written")}
                  {fold}
                  {src(
                    <>
                      <Tok k="prop">queryKey</Tok>
                      <Tok k="punct">{": "}</Tok>
                      <KeyText k={row.key} />
                    </>,
                    `${snapshot.nodes[row.id] ? displayName(snapshot.nodes[row.id]!) : row.id}${row.readers.length ? ` · read by ${row.readers.map((r) => label(snapshot.nodes[r], r)).join(", ")}` : ""}`,
                  )}
                </div>
              );
            const n = snapshot.nodes[row.id];
            const query = n?.queries?.find((q) => q.kind === "query" && q.key);
            const mutation = n?.queries?.some((q) => q.kind === "mutation");
            // (the diff's own letter, while it is on)
            const host = diff?.hosts.get(row.id);
            const change = host ? undefined : changeOf(snapshot, row.id);
            // a file's declaration (the tree's first level): written as it is declared
            const decl = isFile && f.depth === 0 && row.id !== rootNode.id;
            const note = row.id === rootNode.id ? undefined : [query?.key ? `query ${keyText(query.key)}` : mutation ? "mutation" : undefined, row.via === "action" || n?.kind === "serverAction" ? "server action" : undefined].filter(Boolean).join(" · ");
            const baseRow = !isFile && f.depth === 0 && n ? baseCalls?.byName.get(row.member ?? n.name) : undefined;
            const cc = ccov?.get(callKey(row));
            const entered = cc?.entered === undefined ? "none" : cc.entered === 0 ? "missed" : "covered";
            const callerFile = row.site ? snapshot.nodes[row.site.from]?.filePath : undefined;
            // the lens with Code beside (F16): Code goes to the call (its arm, or the call itself), once (A33)
            const pick = () => {
              if (cc && callerFile && row.site && pickSite(row.id, { file: callerFile, line: row.site.line, ...(row.site.col ? { col: row.site.col } : {}) }, cc.state, "call", "calls")) return;
              showDetails(row.id);
            };
            return (
              <Fragment key={f.key}>
              {wasLine}
              {baseRow?.sign === "~" && baseRow.was && <WasLine row={{ ...baseRow, text: baseRow.was }} indent={indent} />}
              <div
                role="treeitem"
                aria-level={f.depth + 1}
                aria-expanded={f.branch ? isOpen : undefined}
                aria-current={row.id === selectedId || undefined}
                tabIndex={0}
                className="pv-rtree__row pv-calls__row"
                data-strip={strip.has(f.key) ? f.key : undefined}
                data-change={change}
                data-base={mark?.sign ?? (host?.change === "added" ? "+" : undefined) ?? baseRow?.sign}
                data-tdiff-key={markKey}
                data-cov={cc?.state}
                data-cov-row={cc && cc.state !== "none" ? cc.state : undefined}
                data-cov-focus={covMarks.has(f.key) ? covMarkValue : undefined}
                data-risk={cc?.risk || undefined}
                title={`${n ? signatureText(n, row.member) : ""}${n?.filePath ?? row.id} · double-click or ⌥↵: start here${cc ? `\n${callLine(n?.name ?? row.id, row.site, cc, callerFile)}` : ""}`}
                onClick={pick}
                onDoubleClick={() => startAt(row.id)}
                onKeyDown={(e) => {
                  // ⌥↵: start the tree here (the double-click, from the keyboard)
                  if (e.key === "Enter" && e.altKey) {
                    e.preventDefault();
                    startAt(row.id);
                  } else if (e.key === "Enter") pick();
                }}
                onContextMenu={(e) => rowMenu(e, row.id, row.site)}
              >
                {lineNo(row.site?.from, row.site?.line, cc, decl || (endpoint && f.depth === 0) ? "Written" : "Called")}
                {fold}
                {src(
                  <>
                    {decl && <Tok k="kw">function </Tok>}
                    {row.id === rootNode.id ? (
                      <Tok k="cmt">// top-level code</Tok>
                    ) : (
                      <span className="pv-calls__callee" data-change={change}>
                        {cc && <span title={entered === "none" ? "not measured" : cc.entered === 0 ? "never entered" : `entered ${cc.entered}×`}><CovGlyph state={entered} /></span>}
                        {cc?.risk && (
                          <span className="pv-cov-risk" title="Changed and not fully run">
                            ⚠
                          </span>
                        )}
                        <CallName name={row.member && n ? `${displayName(n)}.${row.member}` : n ? displayName(n) : row.id} of={decl ? undefined : n} />
                        {mark?.text.includes("(") ? <span className="pv-tdiff-code" title={mark.text}>{clipCode(mark.text.slice(mark.text.indexOf("(")))}</span> : n ? <CallSignature owner={n} member={row.member} /> : <Tok k="punct">()</Tok>}
                      </span>
                    )}
                    {change && (
                      <span className="pv-stack__change" data-change={change} title={`${CHANGE_WORD[change]} in this diff`}>
                        {CHANGE_LETTER[change]}
                      </span>
                    )}
                    {host && file && row.id !== rootNode.id && <DeclarationStat diff={host} place={{ file, side, line: host.line }} />}
                    {!change && !host && row.id !== rootNode.id && <BaseLetter id={row.id} where="calls" />}
                    {cc?.pills.map((p) => (
                      <span key={`${p.line}:${p.col}`} data-menu="" tabIndex={-1} onContextMenu={(e) => (e.stopPropagation(), openMenu(e, () => callPillMenu(callerFile ?? "", p.line, p.label), p.label))}>
                        <CovChip state={p.state} text={p.label} title={`${p.label} (line ${p.line})`} />
                      </span>
                    ))}
                    {cc?.own && (
                      <span className="pv-cov-pct pv-cov-pill" data-cov={cc.own.state} title={cc.own.chip === "0×" ? "never entered" : `${cc.own.totals.statements.covered} of ${cc.own.totals.statements.total} statements`}>
                        <CovGlyph state={cc.own.state} size={11} />
                        {cc.own.chip}
                      </span>
                    )}
                  </>,
                  note || undefined,
                  !decl && n && row.id !== rootNode.id ? <Declared n={n} member={row.member} open={(line) => showNodeCode(n.id, line)} /> : undefined,
                )}
              </div>
              </Fragment>
            );
          })}
          {rows.length > 0 && !isFile && <CloseBrace indent={0} />}
          {diff && marked && file && <ElsewhereNote count={linesElsewhere(diff, marked.shown)} none={!diffMarked.size && !diff.hosts.has(rootNode.id)} place={{ file, side, line: diff.first }} />}
        </div>
        )}
        {/* the other way: who calls it — what a change to it reaches (a file: its declarations each have theirs) */}
        {dir === "callers" && (
        <div className="pv-calls__callers" aria-label={byRender ? "Rendered by" : "Called by"}>
          <div className="pv-calls__callers-head">
            {byRender ? "Rendered by" : "Called by"} <b>{label(rootNode, rootNode.id)}</b>
            <span className="pv-calls__dim">{callers.length ? `${callers.length}` : "nothing of the project's"}</span>
          </div>
          {callers.map((c) => {
            const e0 = (index.in.get(rootNode.id) ?? []).find((e) => e.from === c && e.line);
            const site = e0 ? { from: c, line: e0.line!, ...(e0.col ? { col: e0.col } : {}) } : undefined;
            const cc = byRender ? undefined : ccov?.get(callKey({ id: rootNode.id, ...(site ? { site } : {}) }));
            return (
            <div key={c} className="pv-calls__caller" data-cov={cc?.state} data-cov-row={cc && cc.state !== "none" ? cc.state : undefined} title={cc ? callLine(snapshot.nodes[c]?.name ?? c, site, cc, snapshot.nodes[c]?.filePath) : undefined} onContextMenu={(e) => rowMenu(e, c, site, rootNode.id)}>
              <button type="button" className="pv-calls__caller-open" onClick={() => startAt(c)} title="Start the call tree here">
                <Mark n={snapshot.nodes[c]} badge={badgeOf(snapshot.nodes[c])} />
                {nameEl(c)}
                <span className="pv-calls__dim">{snapshot.nodes[c]?.filePath.split("/").pop()}</span>
              </button>
              {((at) => siteLink(at.from, at.line))(calledAt(c))}
              {cc && cc.state !== "none" && <CovGlyph state={cc.state} />}
            </div>
            );
          })}
        </div>
        )}
      </div>
      {dir === "callees" && <TreeChangeStrip scroller={scroller} marks={strip} />}

      {tree?.truncated && (
        <StatusSlot side="left">
          <StatusText>Cut at 3000 rows</StatusText>
        </StatusSlot>
      )}
      <StatusSlot side="right">
        <ViewKeys area="editor" title="Call tree keys" shortcuts={CALL_KEYS} note="A request goes on into its backend once you say which repository answers it." />
      </StatusSlot>
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu?.entries ?? []} title={menu?.title} />
    </div>
  );
}

/** The comparison's calls and hooks: by name (new and changed ones, on their lines), and the ones gone. */
function callsDelta(rows: DeltaRow[] | undefined): { byName: Map<string, DeltaRow>; gone: DeltaRow[] } | undefined {
  if (!rows) return undefined;
  const calls = rows.filter((r) => r.group === "Calls" || r.group === "Hooks");
  return { byName: new Map(calls.filter((r) => r.sign !== "-").map((r) => [r.name, r])), gone: calls.filter((r) => r.sign === "-") };
}

/** A line the base had: struck through, in the removed colour (a call gone, or a call as it was). */
function WasLine({ row, indent, level, at, onMenu }: { row: Pick<DeltaRow, "text">; indent: number; level?: number; at?: string; onMenu?: (e: MouseEvent) => void }) {
  return (
    <div className="pv-calls__row pv-base-was" role={level ? "treeitem" : "presentation"} aria-level={level} tabIndex={onMenu ? -1 : undefined} data-menu={onMenu ? "" : undefined} data-tdiff-key={at} data-strip={at} onContextMenu={onMenu} title={`${onMenu ? "Before" : "On the base branch"}: ${row.text}`}>
      <span className="pv-calls__ln" />
      <span className="pv-calls__fold" />
      <span className="pv-calls__src">
        <IndentGuides depth={indent} />
        <span className="pv-base-was__sign" aria-label="removed">
          −
        </span>
        <Tok k="fn">{onMenu ? clipCode(row.text) : row.text}</Tok>
        <Tok k="punct">;</Tok>
      </span>
    </div>
  );
}
