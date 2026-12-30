import { ContextMenu, type MenuEntry, Switch } from "@pervidere/design-system";
import { IconLocate } from "@pervidere/design-system/icons";
import { IconBack, IconChevronDown, IconChevronRight, IconCollapseAll, IconExpandAll, IconExternal, IconFile, IconForward, IconRenderTree, IconWarning } from "@pervidere/design-system/icons";
import type { ChangeKind, GraphNode } from "@pervidere/schema";
import { Fragment, type KeyboardEvent, type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fileStarts } from "../../lib/fileViews.ts";
import { badgesOf, type FileChanges, pinnedTree, renderForest, STACK_LIMIT, type StackBadge, type StackNode, treeFileChanges } from "../../graph/renderStack.ts";
import { boundaryOf } from "../../lib/boundary.ts";
import { formatCondition } from "../../lib/conditions.ts";
import { CHANGE_LETTER, CHANGE_WORD, changeOf } from "../../lib/diff.ts";
import { displayName } from "../../lib/displayName.ts";
import { KIND_META, nodeIcon } from "../../lib/kinds.tsx";
import { goBack, goForward } from "../../lib/selectionHistory.ts";
import { usePreviewDebug } from "../../lib/previewDebug.ts";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { openDetails } from "../../lib/openDetails.ts";
import { showDetails } from "../../lib/showDetails.ts";
import { followInView } from "../../lib/follow.ts";
import { useAgent } from "../../lib/agent.ts";
import { TREE_MAX, userBusy } from "../../lib/followClaude.ts";
import { StatusIcon } from "../StatusIcon.tsx";
import { CodeActions } from "./ViewParts.tsx";
import { pinEntry, usesMenuEntries, viewMenuEntries } from "./viewMenu.tsx";
import { ElementMenuTitle } from "../menus/ElementMenuTitle.tsx";
import { pinsOf } from "../../lib/treeTabs.ts";
import { EndpointsSection } from "./EndpointsSection.tsx";
import { routeOfFile } from "../../graph/routeEndpoints.ts";
import { StartTabs } from "./StartTabs.tsx";
import { BaseLetter, BaseStrip } from "../compare/BaseCompare.tsx";
import { useBaseCompare } from "../../lib/baseCompare.ts";
import type { GroupSide } from "../../lib/codeEditor.ts";
import { linesElsewhere, markStacks } from "../../lib/treeDiff.ts";
import { type DiffRow, diffRowMarks, markKind, opensFor, useFileTreeDiff, useTreeWalkOf } from "../../lib/treeDiffView.ts";
import { clipCode, DeclarationStat, ElsewhereNote, treeDiffMenu } from "./TreeDiff.tsx";
import { ViewStrip } from "./ViewStrip.tsx";
import { TreeChangeStrip } from "./ChangeStrip.tsx";
import { isWholeChange, type RowMark, rowMarks, type StripRow } from "../../lib/changeStrip.ts";
import "./views.css";
import { TreeTools } from "./TreeTools.tsx";
import { StatusSlot, ToolIcon } from "../StatusBar.tsx";
import { ViewKeys } from "../ViewKeys.tsx";
import { CovChip, CovGlyph } from "../coverage/CovGlyph.tsx";
import { copyCoverageLineItem, pillMenu, treeRowCoverageOwn } from "../coverage/coverageMenus.tsx";
import { pillCoverage, stepRows, useRenderTreeCoverage } from "../coverage/treeCoverage.ts";
import { entryCountText, pillText, rowRightText, STATE_WORD } from "../../lib/coverageLens.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { focusElement, type FocusRow, focusRows, noteAway, pickCondition, pickSite, siteToOpen, useFocusFor } from "../../lib/coverageSplit.ts";


/** What a click or key does in the render tree (the status bar's keys). */
const TREE_KEYS = [
  { keys: ["Click"], does: "Open the item: its details" },
  { keys: ["Double-click"], does: "Open or close a branch (or its chevron)" },
  { keys: ["→", "←"], does: "Open / close a branch" },
];

/** Levels open at first in a big tree (the entry point, its layouts and page, and a level under them); a tree of up to `OPEN_ALL` elements opens whole. */
const OPEN_DEPTH = 4;
const OPEN_ALL = 80;
/** Characters of a condition on a row before "…" (the whole of it in the row's tooltip). */
const COND_MAX = 60;
const BADGE_MARK: Record<StackBadge["kind"], string> = { function: "ƒ", type: "{}", hook: "⚓" };
const CHANGE_ORDER: ChangeKind[] = ["added", "changed", "removed"];


/** A condition: a `when …` pill over what renders when it holds, which it folds like a branch. */
interface WhenRow {
  kind: "when";
  key: string;
  depth: number;
  text: string;
  /** Rows under it, folded or not. */
  count: number;
  /** Inside the own render shown of a component above: marked so. */
  own?: boolean;
  /** The elements under it and the conditions it shows (the coverage lens's chip: F13). */
  items: StackNode[];
  texts: string[];
  /** The branches it's under: opened to reveal it (a coverage focus, F16). */
  up: string[];
}

interface ElRow {
  kind: "el";
  node: StackNode;
  /** Child indexes from the top of the place shown: its key. */
  key: string;
  depth: number;
  el?: GraphNode;
  /** Anything under it: it opens. */
  branch: boolean;
  /** All it renders is libraries' elements: a branch like any other, closed at first. */
  libOnly: boolean;
  /** Where it runs, when that's not where its parent runs (a client boundary): only then a chip. */
  side?: string;
  /** Handed in as this prop (as written where it's written: `header={<Header />}`): a badge before its name. */
  prop?: string;
  /** Inside the own render shown of a component above (not what that component was handed): marked so. */
  own?: boolean;
  /** A component handed JSX that also renders things of its own: its "renders itself" button, and whether that's shown. */
  ownToggle?: { on: boolean };
  /** The branches it's under (elements and pills): opened to reveal it. */
  up: string[];
}

/** A closed branch that isn't an element: what no entry point reaches (`r`, at the end). */
interface SectionRow {
  kind: "section";
  key: string;
  depth: number;
  count: number;
  label: string;
}

/** Where the tree stopped at `STACK_LIMIT` elements: a quiet line after the kids that were listed. */
interface CutRow {
  kind: "cut";
  key: string;
  depth: number;
}

type Row = ElRow | WhenRow | SectionRow | CutRow;
/** A kid to draw: its node, its path from the top (lifted out of an own render, it keeps its own), its conditions, its badge. */
type Item = { k: StackNode; path: (number | string)[]; conds: string[]; prop?: string };

const NO_DIFF: DiffRow[] = [];
const NONE: ReadonlySet<string> = new Set();
const keyOf = (path: readonly (number | string)[]) => path.join(".");
/** A child's conditions as text, the prop it's handed as left out (that's its badge: where it was written). */
const itemOf = (k: StackNode, path: (number | string)[]): Item => {
  const conds = k.via === "renders" ? (k.conditions ?? []) : [];
  // a layout's page is its children too
  return { k, path, conds: conds.filter((c) => c.kind !== "prop").map(formatCondition), prop: k.handedAs?.[0]?.prop ?? (k.via === "children" ? "children" : conds.find((c) => c.kind === "prop")?.expr) };
};
/** Handed to the component with this id (in its slots, or after its own render). */
const handedTo = (k: StackNode, uid: number) => !!k.handedAs?.some((h) => h.uid === uid);

/**
 * The toolbar's View → Render tree: every entry point's render tree side by side (`renderForest`: the
 * route files and `main.tsx`, or a Next app's routes), what none of them reaches in a closed branch at
 * the end; Back / Forward, tree-following, badges and diff marks as in the render stack, drawn as an indented tree like
 * the details' "Render tree": a row per element (its kind's icon, `<Name />` — in the diff colour with
 * its letter when changed — its role, where it runs, what it uses as counts), branches folded below
 * `OPEN_DEPTH`. Quiet by design: a condition is a dim "◇ condition" line above the name, showing only
 * what it adds to its parent's; siblings under the same condition sit indented under one such line; a component rendering only libraries
 * shows them as chips and doesn't open. A click
 * shows the element's details; the chevron (or → / ←) opens and closes a branch.
 */
export function RenderTreeView({ file, side: group = "left" }: { file?: string; side?: GroupSide } = {}) {
  const snapshot = useExplorer((s) => s.snapshot);
  const liveRenders = usePreviewDebug((s) => s.rendersByNode);
  const index = useExplorer((s) => s.index);
  const canBack = useExplorer((s) => s.stackPast.length > 0);
  const canForward = useExplorer((s) => s.stackFuture.length > 0);
  const selectedId = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const baseOpen = useBaseCompare((s) => (s.open?.where === "tree" ? s.open : undefined));
  const focus = useExplorer((s) => s.viewFocus);
  // Follow Claude: rows of its last edit's elements tinted for a moment (up to TREE_MAX, none in a
  // burst), and the view taken to the first component (Follow on, the user not busy here)
  const fresh = useAgent((s) => s.fresh);
  const burst = useAgent((s) => !!s.tick?.burst);
  const freshSet = useMemo(() => new Set(burst ? [] : fresh.slice(0, TREE_MAX)), [fresh, burst]);
  const tickN = useAgent((s) => s.tick?.n);
  useEffect(() => {
    const { tick, follow } = useAgent.getState();
    const st = useExplorer.getState();
    if (!tickN || !tick || tick.burst || !follow || userBusy() || !st.snapshot) return;
    const first = tick.ids.find((id) => st.snapshot!.nodes[id]?.kind === "component");
    if (first) followInView(first);
  }, [tickN]);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  const forest = useMemo(() => (snapshot && index ? renderForest(snapshot, index, filter) : undefined), [snapshot, index, filter]);
  // comparing: per entry point (and each "not reached" one), the changed files its tree holds
  const changes = useMemo(() => {
    const m = new Map<string, FileChanges>();
    if (!forest || !snapshot?.diff) return m;
    for (const top of [...forest.entries, ...forest.rest]) {
      const by = treeFileChanges(snapshot, top);
      if (by) m.set(top.id, by);
    }
    return m;
  }, [forest, snapshot]);
  // comparing, "Changed only" (the bar): only the entry points whose tree holds a changed file
  const changedOnlySetting = useExplorer((s) => s.treeChangedOnly);
  const changedOnly = !!snapshot?.diff && changedOnlySetting;
  const shows = useCallback((id: string) => !changedOnly || changes.has(id), [changedOnly, changes]);
  // pinned starts: tabs over the tree (per project); a pin's tab shows its tree alone
  const allPins = useExplorer((s) => s.treePins);
  const tab = useExplorer((s) => s.treeTab);
  const pins = useMemo(() => pinsOf(snapshot ?? undefined, allPins), [allPins, snapshot]);
  const pinnedTab = useMemo(() => (!file && snapshot && index && tab && pins.includes(tab) ? pinnedTree(snapshot, index, filter, tab) : undefined), [file, snapshot, index, filter, tab, pins]);
  // a file's view (design: per-file views): its render tree starts at what it declares (its routes,
  // then its components; the default export first)
  const plainTrees = useMemo(() => {
    if (!file || !snapshot || !index) return undefined;
    return fileStarts(snapshot, file)
      .roots.map((id) => pinnedTree(snapshot, index, filter, id))
      .filter((t): t is StackNode => !!t);
  }, [file, snapshot, index, filter]);
  // the file's diff in its trees (contract IDE-134): new, changed and gone elements where they are written
  const diff = useFileTreeDiff(snapshot ?? undefined, file);
  const marked = useMemo(() => (diff && plainTrees && snapshot ? markStacks(snapshot, plainTrees, diff) : undefined), [diff, plainTrees, snapshot]);
  const fileTrees = marked?.trees ?? plainTrees;
  const pinnedList = fileTrees ?? (pinnedTab ? [pinnedTab] : undefined);
  const pinned = pinnedList && pinnedList.length > 0 ? pinnedList : undefined;
  const rootKeys = pinned ? (pinned.length === 1 ? ["p"] : pinned.map((_, i) => `p.${i}`)) : [];
  // the components whose own render is shown around what they were handed ("renders itself"), per tab
  const [ownShown, setOwnShown] = useState<ReadonlySet<string>>(new Set());
  const tabKey = file ? `${marked ? "diff" : "file"}:${file}` : pinned ? `pin:${tab}` : "all";
  // one menu for the view: a row's right-click, or what a ƒ / {} / ⚓ count stands for
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; entries: MenuEntry[]; title?: ReactNode }>();

  // every row of the tree (folded or not), in order
  const all = useMemo(() => {
    const out: Row[] = [];
    if (!forest || !snapshot) return out;
    /**
     * `ownOf`: the component whose own render this is inside (shown by its "renders itself"): what it
     * wasn't handed is marked own. `up`: the branches above.
     */
    const walk = (n: StackNode, path: (number | string)[], depth: number, up: string[], above?: string, prop?: string, ownOf?: number) => {
      const el = snapshot.nodes[n.id];
      const side = el && el.kind !== "external" ? boundaryOf(el) : above;
      const key = keyOf(path);
      // a component handed JSX: what it was handed, in the order it renders it — its own render
      // (around it: where it renders each) only while its "renders itself" is on
      // (a route isn't a call: its pending / error components aren't handed JSX, its routes not its own render)
      const uid = el?.kind !== "route" ? n.uid : undefined;
      const hasOwn = uid !== undefined && n.kids.some((k) => !handedTo(k, uid));
      const showOwn = hasOwn && ownShown.has(`${tabKey}|${key}`);
      let items: Item[];
      if (uid === undefined || showOwn) items = n.kids.map((k, i) => itemOf(k, [...path, i]));
      else {
        // its own render folded away: what it was handed, lifted out of it (in place, in order)
        items = [];
        const lift = (kids: StackNode[], at: (number | string)[]) =>
          kids.forEach((k, i) => (handedTo(k, uid) ? items.push(itemOf(k, [...at, i])) : lift(k.kids, [...at, i])));
        lift(n.kids, path);
      }
      const own = ownOf !== undefined && !handedTo(n, ownOf);
      // only libraries' elements under it: they open like anything else, but start closed
      const libOnly = items.length > 0 && items.every((x) => snapshot.nodes[x.k.id]?.kind === "external");
      out.push({
        kind: "el",
        node: n,
        key,
        depth,
        el,
        branch: items.length > 0 || !!n.cut,
        libOnly,
        side: side !== (above ?? "server") ? side : undefined,
        prop,
        own,
        ownToggle: hasOwn ? { on: showOwn } : undefined,
        up,
      });
      // (what it was handed isn't its own render: the marks start over under it)
      const kidsOwnOf = showOwn ? uid : own ? ownOf : undefined;
      emit(items, depth + 1, side, [...up, key], kidsOwnOf);
      // (where the tree stopped: said after what was listed, only to who opens this far)
      if (n.cut) out.push({ kind: "cut", key: `${key}~cut`, depth: depth + 1 });
    };
    // every condition is a `when …` pill over what it holds (siblings in a row whose next condition is
    // the same share one, with what's left of theirs under it); folded like a branch
    const emit = (items: Item[], depth: number, above: string | undefined, up: string[], ownOf?: number) => {
      for (let a = 0; a < items.length; ) {
        const head = items[a]!.conds[0];
        let b = a + 1;
        while (head !== undefined && b < items.length && items[b]!.conds[0] === head) b++;
        const x = items[a]!;
        if (head === undefined) {
          walk(x.k, x.path, depth, up, above, x.prop, ownOf);
        } else {
          const group = items.slice(a, b);
          // one element: all its conditions on one pill; several: the shared one, the rest under it
          const text = b - a > 1 ? head : x.conds.join(" ∧ ");
          const key = `${keyOf(x.path)}~w${b - a > 1 ? `${depth}` : ""}`;
          const own = ownOf !== undefined && group.every((g) => !handedTo(g.k, ownOf));
          const at = out.length;
          out.push({ kind: "when", key, depth, text, count: 0, own, items: group.map((g) => g.k), texts: b - a > 1 ? [head] : x.conds, up });
          emit(b - a > 1 ? group.map((g) => ({ ...g, conds: g.conds.slice(1) })) : [{ ...x, conds: [] }], depth + 1, above, [...up, key], ownOf);
          (out[at] as WhenRow).count = out.length - at - 1;
        }
        a = b;
      }
    };
    if (pinned) {
      if (pinned.length === 1) walk(pinned[0]!, ["p"], 0, []);
      else pinned.forEach((t, i) => walk(t, ["p", i], 0, []));
      return out;
    }
    // (a file with nothing to start from: no rows)
    if (file) return out;
    // (keys keep each entry point's index, whichever are left out)
    forest.entries.forEach((e, i) => shows(e.id) && walk(e, [i], 0, []));
    const rest = forest.rest.filter((e) => shows(e.id));
    if (rest.length) {
      out.push({ kind: "section", key: "r", depth: 0, count: rest.length, label: "Not reached from an entry point" });
      forest.rest.forEach((e, i) => shows(e.id) && walk(e, ["r", i], 1, ["r"]));
    }
    return out;
  }, [forest, snapshot, pinned, file, shows, ownShown, tabKey]);
  const elements = useMemo(() => all.filter((r): r is ElRow => r.kind === "el"), [all]);
  // the coverage lens (F13): each row's site against its parent's file, its own numbers, the pills' chips
  const covNodes = useMemo(() => elements.map((r) => r.node), [elements]);
  const cov = useRenderTreeCoverage(snapshot ?? undefined, covNodes);
  // an entry row's "5 ran · 3 never": the component rows under it (F13)
  const entryCounts = useMemo(() => {
    const out = new Map<string, string>();
    if (!cov) return out;
    for (const e of elements) {
      if (!(e.depth === 0 || /^r\.\d+$/.test(e.key))) continue;
      const text = entryCountText(elements.filter((r) => r.up.includes(e.key) && r.el?.kind === "component").map((r) => cov.get(r.node)?.state ?? "none"));
      if (text) out.set(e.key, text);
    }
    return out;
  }, [cov, elements]);
  const diffRows = useMemo(() => {
    if (!marked || !diff) return NO_DIFF;
    // (a declaration with nothing marked in its tree is a change of its own, once)
    const said = new Set<string>();
    return all.map((r, i): DiffRow => {
      const up = r.kind === "el" || r.kind === "when" ? r.up : [];
      if (r.kind !== "el") return { key: r.key, up };
      const id = r.el ? r.node.id : undefined;
      const m = marked.marks.get(r.node);
      if (m) return { key: r.key, up, id, mark: { kind: markKind(m), label: `${CHANGE_WORD[markKind(m)]} · ${clipCode(m.text, 60)}` } };
      const h = id && !said.has(id) ? diff.hosts.get(id) : undefined;
      if (!h || !id) return { key: r.key, up, id };
      for (let j = i + 1; j < all.length && all[j]!.depth > r.depth; j++) {
        const x = all[j]!;
        if (x.kind === "el" && marked.marks.has(x.node)) return { key: r.key, up, id };
      }
      said.add(id);
      return { key: r.key, up, id, mark: { kind: h.change, label: `${CHANGE_WORD[h.change]} · ${r.el?.name ?? id}` } };
    });
  }, [marked, diff, all]);
  const diffMarked = useMemo(() => new Set(diffRows.flatMap((r) => (r.mark ? [r.key] : []))), [diffRows]);
  // what's open, per tree (a new snapshot or filter starts over); the "not reached" branch starts closed
  // (each tab keeps its own: back on a tab, it's as you left it)
  // (what the open rows belong to: the tab's tree and how it's drawn — not the row list, rebuilt on every switch)
  const source: object | undefined = fileTrees ?? pinnedTab ?? forest;
  const variant = `${changedOnly}`;
  const [openByTab, setOpen] = useState<Record<string, { of?: object; variant: string; keys: ReadonlySet<string> }>>({});
  const open = openByTab[tabKey];
  const openKeys = useMemo(
    () => (open && open.of === source && open.variant === variant ? open.keys : new Set(elements.filter((r) => r.branch && (r.node.uid !== undefined || (!r.libOnly && (pinned || !r.key.startsWith("r.")) && (elements.length <= OPEN_ALL || r.key.split(".").length <= OPEN_DEPTH - 1)))).map((r) => r.key).concat([...opensFor(diffRows)].filter((k) => !isPill(k))))),
    [open, source, variant, elements, pinned, diffRows],
  );
  const setKeys = (keys: ReadonlySet<string>) => setOpen((o) => ({ ...o, [tabKey]: { of: source, variant, keys } }));
  // `when` pills start open, any that shows up later too: the ones folded are kept instead
  const [foldedByTab, setFoldedByTab] = useState<Record<string, ReadonlySet<string>>>({});
  const folded = foldedByTab[tabKey] ?? NONE;
  const setFolded = (keys: ReadonlySet<string>) => setFoldedByTab((f) => ({ ...f, [tabKey]: keys }));
  const isOpenKey = (key: string) => (isPill(key) ? !folded.has(key) : openKeys.has(key));
  const toggle = (key: string, to?: boolean) => {
    const open = to ?? !isOpenKey(key);
    const next = new Set(isPill(key) ? folded : openKeys);
    if (open !== isPill(key)) next.add(key);
    else next.delete(key);
    if (isPill(key)) setFolded(next);
    else setKeys(next);
  };
  // a line that isn't an element opens on a click — and on a double-click (its second click doesn't close it again)
  const lastToggle = useRef<{ key: string; at: number }>(undefined);
  const toggleOnce = (key: string, now: number) => {
    if (lastToggle.current?.key === key && now - lastToggle.current.at < 400) return;
    lastToggle.current = { key, at: now };
    toggle(key);
  };
  const marks = (r: ElRow) => !!selectedId && (r.node.id === selectedId || r.el?.moduleId === selectedId);

  // a tree click lands here: the branches down to its rows open (once per click), then scrolled to
  // (a focus on the element shown that came with the switch to this view — Live preview's route opened
  // as a tab — is gone to on mount: the branches down to it open)
  const [mountFocus] = useState(() => (focus && focus.id === selectedId ? undefined : focus?.n));
  const [seenFocus, setSeenFocus] = useState(mountFocus);
  // (not in the open tab's tree: back to All, then it's looked for again)
  // (a file's view stays on its file: what's elsewhere is only shown in the details)
  const elsewhere = !file && !!focus && focus.n !== seenFocus && !!pinned && !elements.some(marks);
  useEffect(() => {
    if (elsewhere) useExplorer.getState().setTreeTab(undefined);
  }, [elsewhere]);
  if (focus && focus.n !== seenFocus && !elsewhere) {
    setSeenFocus(focus.n);
    const hits = elements.filter(marks);
    if (hits.length) {
      // every branch above it: the elements opened, the pills unfolded
      const next = new Set(openKeys);
      const unfold = new Set(folded);
      for (const h of hits)
        for (const up of h.up) {
          if (isPill(up)) unfold.delete(up);
          else next.add(up);
        }
      setKeys(next);
      setFolded(unfold);
    }
  }
  const list = useRef<HTMLDivElement>(null);
  const scrolled = useRef(mountFocus);
  useEffect(() => {
    if (!focus || focus.n === scrolled.current) return;
    const row = list.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!row) return;
    scrolled.current = focus.n;
    row.scrollIntoView({ block: "center" });
  }, [focus, openKeys]);

  // the rows shown: those whose every parent is open
  const rows = useMemo(() => {
    const out: Row[] = [];
    let skipBelow = Infinity;
    for (const r of all) {
      if (r.depth > skipBelow) continue;
      skipBelow = Infinity;
      out.push(r);
      if ((r.kind === "el" ? r.branch : r.kind === "section" || r.kind === "when") && !(r.kind === "when" ? !folded.has(r.key) : openKeys.has(r.key))) skipBelow = r.depth;
    }
    return out;
  }, [all, openKeys, folded]);

  // the change marks beside the scrollbar (contract IDE-101): the changed elements, and the closed branches that hide one
  const scroller = useRef<HTMLDivElement>(null);
  const baseChanges = useBaseCompare((s) => (s.base ? s.changes : undefined));
  const baseFiles = useBaseCompare((s) => (s.base ? s.files : undefined));
  const strip = useMemo(() => {
    if (marked) return diffRowMarks(diffRows, new Set(rows.map((r) => r.key)));
    // (a new or deleted file has none)
    if (!snapshot || isWholeChange(file, snapshot.diff?.files, baseFiles)) return new Map<string, RowMark>();
    const flat = all.map((r): StripRow => {
      if (r.kind !== "el") return { key: r.key, depth: r.depth, name: r.kind === "when" ? `when ${clip(r.text)}` : r.kind === "section" ? r.label : "" };
      const name = r.el ? displayName(r.el) : r.node.id;
      return { key: r.key, depth: r.depth, id: r.node.id, name: r.el?.kind === "component" ? `<${r.node.tag ?? name} />` : name };
    });
    return rowMarks(flat, new Set(rows.map((r) => r.key)), (id) => changeOf(snapshot, id) ?? baseChanges?.get(id));
  }, [snapshot, all, rows, baseChanges, baseFiles, file, marked, diffRows]);
  useTreeWalkOf(group, file, !!marked, diffRows, () => scroller.current, (keys) => {
    if (keys.some((k) => !isPill(k) && !openKeys.has(k))) setKeys(new Set([...openKeys, ...keys.filter((k) => !isPill(k))]));
    if (keys.some((k) => folded.has(k))) setFolded(new Set([...folded].filter((k) => !keys.includes(k))));
  });

  // side by side (F16): a mark picked in Code lands on the rows with a site or condition there (or the
  // element around the line); their branches open, the first scrolls into view, the selection stays
  const covFocus = useFocusFor("tree");
  const covHits = useMemo(() => {
    if (!covFocus) return [] as string[];
    const input: FocusRow[] = all.flatMap((r): FocusRow[] =>
      r.kind === "el"
        ? [{ key: r.key, id: r.node.id, ...(r.node.sites ? { sites: r.node.sites } : {}) }]
        : r.kind === "when"
          ? [{ key: r.key, id: "", sites: r.items.flatMap((k) => k.sites ?? []), conds: r.items.flatMap((k) => k.sites?.[0]?.conds ?? []), ...(r.items[0]?.sites?.[0] ? { file: r.items[0].sites[0].file } : {}) }]
          : [],
    );
    return focusRows(input, covFocus, focusElement(covFocus));
  }, [covFocus, all]);
  const [seenCov, setSeenCov] = useState(0);
  if (covFocus && covFocus.seq !== seenCov) {
    setSeenCov(covFocus.seq);
    if (covHits.length) {
      const next = new Set(openKeys);
      const unfold = new Set(folded);
      for (const r of all)
        if ((r.kind === "el" || r.kind === "when") && covHits.includes(r.key))
          for (const up of r.up) {
            if (isPill(up)) unfold.delete(up);
            else next.add(up);
          }
      setKeys(next);
      setFolded(unfold);
    }
  }
  const covMarks = useMemo(() => new Set(covFocus ? covHits : []), [covFocus, covHits]);
  const covMarkValue = covFocus ? (covFocus.seq % 2 ? "a" : "b") : undefined;
  useEffect(() => {
    if (!covFocus) return;
    if (!covHits.length) return noteAway(focusElement(covFocus), "tree", covFocus.seq);
    list.current?.querySelector<HTMLElement>("[data-cov-focus]")?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per focus
  }, [covFocus?.seq]);

  if (!snapshot) return null;
  const endpointsRoute = file ? routeOfFile(snapshot, file) : tab && pins.includes(tab) && snapshot.nodes[tab]?.kind === "route" ? tab : undefined;
  if (!file && !forest?.entries.length)
    return (
      <div className="pv-view">
        <ViewStrip label="Render tree" />
        <div className="pv-view--empty">
          <p>Nothing renders anything here: no routes with a page, and no component renders another.</p>
        </div>
      </div>
    );

  const missing = !file && focus && focus.id === selectedId && !focus.id.startsWith("dir:") && !elements.some(marks) ? snapshot.nodes[focus.id] : undefined;
  const isRoutes = !!forest?.entries[0] && snapshot.nodes[forest.entries[0].id]?.kind === "route";
  // an entry file by its path (`routes/_shell/wiki.tsx`): they're told apart by where they are
  const nameOf = (el: GraphNode | undefined, id: string, entry: boolean) => (el ? (el.kind === "external" ? el.name.replace(/^next\//, "") : entry && el.kind === "module" ? el.filePath.replace(/^src\//, "") : displayName(el)) : id);
  // the lens with Code beside (F16): Code goes to the row's site (the JSX that renders it), once (A33)
  const openRow = (r: ElRow) => {
    if (!r.el || r.el.kind === "external") return;
    const rc = cov?.get(r.node);
    if (rc && pickSite(r.el.id, siteToOpen(r.node.sites, rc.ran), rc.state, "jsx", "tree")) return;
    showDetails(r.el.id);
  };
  const onKey = (e: KeyboardEvent, r: ElRow) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openRow(r);
    } else if (e.key === "ArrowRight" && r.branch) toggle(r.key, true);
    else if (e.key === "ArrowLeft" && r.branch) toggle(r.key, false);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      // the next element's row, past ◇ lines
      let el = e.currentTarget as Element | null;
      do el = e.key === "ArrowDown" ? el!.nextElementSibling : el!.previousElementSibling;
      while (el && el.getAttribute("role") !== "treeitem");
      (el as HTMLElement | null)?.focus();
    }
  };
  const branches = [...elements.filter((r) => r.branch).map((r) => r.key), ...all.filter((r) => r.kind === "section").map((r) => r.key)];
  const rowMenu = (e: MouseEvent, r: ElRow) => {
    e.preventDefault();
    // DevTools' Elements: Expand / Collapse, Expand recursively, Collapse children
    const under = (k: string) => k === r.key || k.startsWith(`${r.key}.`);
    const branch: MenuEntry[] = r.branch
      ? [
          { type: "item", value: "toggle", label: openKeys.has(r.key) ? "Collapse" : "Expand", hint: openKeys.has(r.key) ? "←" : "→", onSelect: () => toggle(r.key) },
          { type: "item", value: "expand-all", label: "Expand all below", icon: <IconExpandAll size={14} />, onSelect: () => (setKeys(new Set([...openKeys, ...branches.filter(under)])), setFolded(new Set([...folded].filter((k) => !under(k))))) },
          { type: "item", value: "collapse-all", label: "Collapse all below", icon: <IconCollapseAll size={14} />, onSelect: () => setKeys(new Set([...openKeys].filter((k) => !under(k)))) },
        ]
      : [];
    // a component, route or file: pinned as a start (a tab), or unpinned
    const pin = pinEntry(r.node.id);
    // the lens: go to this render (its site, not the declaration) · what's missing in it · Copy its coverage line
    const rc = cov?.get(r.node);
    const site = r.node.sites?.[0];
    const lens: MenuEntry[] = rc
      ? [...treeRowCoverageOwn(site, "Go to this render in Code", () => openDetails(r.node.id)), copyCoverageLineItem(`${r.el?.name ?? r.node.id}: ${rc.state === "none" ? "not measured" : `rendered ${rc.ran.reduce((a, b) => a + b, 0)}×`}${site ? ` at ${site.file.split("/").pop()}:${site.line}` : ""}${rc.entered !== undefined ? ` · entered ${rc.entered}×` : ""}`)]
      : [];
    setMenu({ at: { x: e.clientX, y: e.clientY }, entries: viewMenuEntries(r.node.id, [...(pin ? [pin] : []), ...branch, ...lens]), title: <ElementMenuTitle id={r.node.id} /> });
  };
  const usesMenu = (e: MouseEvent, kind: StackBadge["kind"], ids: string[]) => {
    e.stopPropagation();
    setMenu({ at: { x: e.clientX, y: e.clientY }, entries: usesMenuEntries(ids), title: `${KIND_META[kind].label}s it uses` });
  };
  // the first row marked (the element shown) and the rows it sits under: the breadcrumb's trail
  const trail = (() => {
    const at = rows.find((r): r is ElRow => r.kind === "el" && marks(r));
    if (!at) return [] as ElRow[];
    return rows.filter((x): x is ElRow => x.kind === "el" && (at.key.startsWith(`${x.key}.`) || x.key === at.key));
  })();
  const locate = () => {
    const row = list.current?.querySelector<HTMLElement>("[aria-current]");
    if (row) row.scrollIntoView({ block: "center" });
    else if (selectedId) useExplorer.getState().focusInView(selectedId);
  };
  // a render count shows once per element (at its first row): it's the element's, not a place's
  const rendersShown = new Set<string>();
  // compare with master (lib/baseCompare.ts): the strip under the row it opened from (else the element's first row)
  const baseRow = baseOpen ? ((baseOpen.row && rows.some((r) => r.key === baseOpen.row) ? baseOpen.row : undefined) ?? rows.find((r) => r.kind === "el" && r.node.id === baseOpen.id)?.key) : undefined;
  const guides = (depth: number) => Array.from({ length: depth }, (_, i) => <span key={i} className="pv-rtree__guide" style={{ left: 16 + i * 18 }} aria-hidden />);

  const treeTools = (
    <>
          {/* comparing: only what changed, or everything */}
          {snapshot.diff && !file && (
            <Switch size="xs" checked={changedOnlySetting} onCheckedChange={(on) => useExplorer.getState().setTreeChangedOnly(on)} label="Only entry points with changes">
              <span className="pv-rtree__switch">Changed only</span>
            </Switch>
          )}
          <ToolIcon label="Locate the element shown" icon={<IconLocate />} disabled={!selectedId} onClick={locate} />
          {/* everything open is a lot across every entry point: only within a tab */}
          <TreeTools folds={{ expand: () => (setKeys(new Set(branches)), setFolded(NONE)), collapse: () => setKeys(new Set(rootKeys)), off: pinned ? undefined : "open a start in a tab first" }} />
          </>
  );
  return (
    <div data-strip-host="" className="pv-view pv-rtree" aria-label="Render tree">
      {missing && (
        <div className="pv-view__bar">
          <p className="pv-view__note" role="status">
            <b>{displayName(missing)}</b> isn't in any {isRoutes ? "route's" : "entry point's"} render tree: its details are on the right.
          </p>
        </div>
      )}

      {/* a file's view: its tools on the path row of the tree (the group's strip has the tabs); else
          the tabs: All, then each start opened in a tab (shared with the Call tree) */}
      {!file && <StartTabs snapshot={snapshot} pins={pins} active={pinned ? tab : undefined} tools={treeTools} />}

      {/* where the element shown sits, from its entry point (VS Code's sticky scroll, as a breadcrumb row) */}
      <nav className="pv-crumbs" aria-label="Path to the element shown">
        {trail.length ? (
          trail.map((x, i) => (
            <Fragment key={x.key}>
              {i > 0 && <span className="pv-crumbs__sep">›</span>}
              <button type="button" className="pv-crumbs__seg" data-last={i === trail.length - 1 || undefined} onClick={() => openRow(x)}>
                {nameOf(x.el, x.node.id, x.depth === 0)}
              </button>
            </Fragment>
          ))
        ) : (
          <span className="pv-crumbs__note">{file ? (pinned ? `${pinned.length === 1 ? "1 start" : `${pinned.length} starts`} in this file` : "This file renders nothing") : selectedId ? "Not in this tree" : "Nothing selected"}</span>
        )}
        {file && (
          <span className="pv-fileview__tools" role="toolbar" aria-label="Render tree tools">
            {treeTools}
          </span>
        )}
      </nav>

      <div className="pv-view__scroll" ref={scroller}>
        {/* a route's page (or a route tab): the backend requests it makes, first (CT1) */}
        {endpointsRoute && <EndpointsSection routeId={endpointsRoute} />}
        <div className="pv-rtree__list" role="tree" aria-label="Render tree" ref={list} onKeyDown={(e) => stepRows(e, list.current)}>
          {rows.length === 0 && changedOnly && (
            <p className="pv-view__note pv-rtree__empty" role="status">
              No entry point's tree holds a changed file. Turn off "Changed only" to see them all.
            </p>
          )}
          {rows.map((r) => {
            const branchKeys = (e: KeyboardEvent<HTMLDivElement>) => (e.key === "Enter" || e.key === " " || e.key === "ArrowRight" || e.key === "ArrowLeft") && (e.preventDefault(), toggle(r.key, e.key === "ArrowLeft" ? false : e.key === "ArrowRight" ? true : undefined));
            if (r.kind === "section") {
              const isOpen = openKeys.has(r.key);
              return (
                <div key={r.key} role="treeitem" aria-level={r.depth + 1} aria-expanded={isOpen} tabIndex={0} data-strip={strip.has(r.key) ? r.key : undefined} className="pv-rtree__row pv-rtree__section" onClick={(e) => toggleOnce(r.key, e.timeStamp)} onKeyDown={branchKeys} title="Components nothing in the project renders: a library does (a router's object, a nodeTypes map…)">
                  <span className="pv-rtree__chev" aria-hidden>{isOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}</span>
                  <span className="pv-rtree__line">
                    <span className="pv-rtree__section-name">{r.label}</span>
                    <span className="pv-rtree__count">{r.count}</span>
                  </span>
                </div>
              );
            }
            if (r.kind === "cut")
              return (
                <div key={r.key} role="none" className="pv-rtree__group" style={{ paddingLeft: 8 + r.depth * 18 }} title={`The tree is listed up to its first ${STACK_LIMIT} elements: what else renders here isn't shown`}>
                  {guides(r.depth)}
                  <span className="pv-rtree__warn">
                    <IconWarning size={13} aria-hidden />
                    More not listed: cut at {STACK_LIMIT} elements
                  </span>
                </div>
              );
            if (r.kind === "when") {
              // a condition: a pill over what renders when it holds, folded like a branch
              const isOpen = !folded.has(r.key);
              const pc = pillCoverage(cov, r.items, r.texts);
              const pcSite = r.items[0]?.sites?.[0];
              const pillCopy = pc.chip ? pillText(r.text, pc.chip) : `when ${r.text}`;
              const pcAt = pcSite?.conds.find((c) => c.at && r.texts.includes(formatCondition(c)))?.at;
              return (
                <div
                  key={r.key}
                  role="treeitem"
                  aria-level={r.depth + 1}
                  aria-expanded={isOpen}
                  tabIndex={0}
                  className="pv-rtree__row pv-rtree__when"
                  data-strip={strip.has(r.key) ? r.key : undefined}
                  data-own={r.own || undefined}
                  data-cov={pc.chip?.state}
                  data-cov-focus={covMarks.has(r.key) ? covMarkValue : undefined}
                  data-menu=""
                  style={{ paddingLeft: 8 + r.depth * 18 }}
                  // side by side (F16): a pill click goes to its condition in Code (the chevron still folds)
                  onClick={(e) => (pcSite && pcAt && pickCondition(pcSite.file, pcAt, pc.chip?.state ?? "none") ? undefined : toggleOnce(r.key, e.timeStamp))}
                  onKeyDown={branchKeys}
                  onContextMenu={(e) => openMenu(e, () => pillMenu(pcSite?.file ?? r.items[0]?.id ?? "", pcSite?.line ?? 1, pillCopy, { open: isOpen, toggle: () => toggle(r.key) }), `when ${clip(r.text)}`)}
                  title={[`What's under it renders when ${r.text}`, ...pc.lines].join("\n")}
                >
                  {guides(r.depth)}
                  <span className="pv-rtree__line">
                    <span className="pv-rtree__pill">
                      <span
                        aria-hidden
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleOnce(r.key, e.timeStamp);
                        }}
                      >
                        {isOpen ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                      </span>
                      <span aria-hidden>◇</span> when {clip(r.text)}
                    </span>
                    {r.own && <span className="pv-rtree__own">own</span>}
                    {!isOpen && <span className="pv-rtree__count">{r.count} inside</span>}
                    {/* D5: one chip at the row's right end, the worst of its conditions */}
                    {pc.chip && <CovChip state={pc.chip.state} text={pc.chip.hint === pc.chip.chip ? pc.chip.chip : `${pc.chip.hint.replace(/ in the tests$/, "")} · ${pc.chip.chip}`} title={pc.lines.join("\n")} className="pv-rtree__covchip" derived={!!pc.chip.derived} />}
                  </span>
                </div>
              );
            }
            const el = r.el;
            const mark = marked?.marks.get(r.node);
            // an element the file no longer writes, where it was
            if (mark?.sign === "-" && file)
              return (
                <div
                  key={r.key}
                  role="treeitem"
                  aria-level={r.key.split(".").length}
                  tabIndex={0}
                  className="pv-rtree__row"
                  data-tdiff="-"
                  data-tdiff-key={r.key}
                  data-strip={strip.has(r.key) ? r.key : undefined}
                  data-menu=""
                  style={{ paddingLeft: 8 + r.depth * 18 }}
                  title={`Before: ${mark.text}`}
                  onContextMenu={(e) => treeDiffMenu(e, { file, side: group, line: mark.line, text: mark.text })}
                >
                  {guides(r.depth)}
                  <span className="pv-rtree__chev" aria-hidden />
                  <span className="pv-rtree__line">
                    <span className="pv-tdiff-sign" aria-label="removed">−</span>
                    <span className="pv-tdiff-code" data-gone="">{clipCode(mark.text)}</span>
                  </span>
                </div>
              );
            const host = diff?.hosts.get(r.node.id);
            const name = nameOf(el, r.node.id, r.depth === 0);
            // a library's element written as a tag (`<Link />`), or JSX only resolved to a file
            // (`<SomeContext.Provider />`): the tag is its name, the package / file a chip
            const libTag = el?.kind === "external" || el?.kind === "module" ? r.node.tag : undefined;
            // a compound's part (`<AppShell.Main />`): its own tag, the component it belongs to
            const partTag = el?.kind === "component" ? r.node.tag : undefined;
            const Icon = el ? nodeIcon(el) : undefined;
            const isOpen = openKeys.has(r.key);
            const conds = r.node.via === "renders" ? r.node.conditions?.filter((c) => c.kind !== "prop") : undefined;
            // a TanStack route by its id as written (`/_shell/wiki`), its URL beside when it differs
            const role = el?.role ?? (el?.kind === "serverAction" ? "server action" : el?.kind === "route" && el.route && el.route.url !== el.name ? el.route.url : undefined);
            const side = el && el.kind !== "external" ? boundaryOf(el) : undefined;
            // (the diff's own letter, while it is on)
            const change = host ? undefined : changeOf(snapshot, r.node.id);
            const props = mark && /\s/.test(mark.text) ? mark.text.replace(/^<[\w.$]+\s+/, "").replace(/\s*\/?>$/, "") : "";
            const badges = snapshot && index ? badgesOf(snapshot, index, r.node.id, filter) : [];
            const uses = (["function", "type", "hook"] as const).map((k) => ({ k, ids: badges.filter((x) => x.kind === k).map((x) => x.id) })).filter((u) => u.ids.length);
            const rc = cov?.get(r.node);
            return (
              <Fragment key={r.key}>
              {mark?.was && file && (
                <div className="pv-rtree__row" role="presentation" data-tdiff="-" data-menu="" tabIndex={-1} style={{ paddingLeft: 8 + r.depth * 18 }} title={`Before: ${mark.was}`} onContextMenu={(e) => treeDiffMenu(e, { file, side: group, line: mark.line, text: mark.was })}>
                  {guides(r.depth)}
                  <span className="pv-rtree__chev" aria-hidden />
                  <span className="pv-rtree__line">
                    <span className="pv-tdiff-sign" aria-label="before">−</span>
                    <span className="pv-tdiff-code" data-gone="">{clipCode(mark.was)}</span>
                  </span>
                </div>
              )}
              <div
                role="treeitem"
                aria-level={r.key.split(".").length}
                aria-expanded={r.branch ? isOpen : undefined}
                aria-current={marks(r) || undefined}
                tabIndex={0}
                className="pv-rtree__row"
                data-strip={strip.has(r.key) ? r.key : undefined}
                data-tdiff={mark?.sign ?? (host?.change === "added" ? "+" : undefined)}
                data-tdiff-key={diffMarked.has(r.key) ? r.key : undefined}
                data-own={r.own || undefined}
                data-kind={el?.kind}
                data-change={change}
                data-cov={rc?.state}
                data-cov-row={rc && rc.state !== "none" ? rc.state : undefined}
                data-cov-focus={covMarks.has(r.key) ? covMarkValue : undefined}
                data-risk={rc?.risk || undefined}
                data-ai={freshSet.has(r.node.id) ? "fresh" : undefined}
                style={{ paddingLeft: 8 + r.depth * 18 }}
                aria-label={rc ? `${name}, ${STATE_WORD[rc.state]}${rc.state === "none" ? "" : `, rendered ${rc.ran.reduce((a, b) => a + b, 0)} times`}` : undefined}
                title={[[name, el ? KIND_META[el.kind].label.toLowerCase() : "", side, r.prop ? `passed as the prop ${r.prop}` : undefined, conds?.length ? `rendered ${conds.map(formatCondition).join(" ∧ ")}` : undefined].filter(Boolean).join(" · "), ...(rc ? rc.tip : [])].join("\n")}
                onClick={() => openRow(r)}
                onDoubleClick={() => r.branch && toggle(r.key)}
                onContextMenu={(e) => rowMenu(e, r)}
                onKeyDown={(e) => onKey(e, r)}
              >
                {/* indent guides, one per level */}
                {guides(r.depth)}
                <span
                  className="pv-rtree__chev"
                  aria-hidden
                  onClick={(e) => {
                    if (!r.branch) return;
                    e.stopPropagation();
                    toggle(r.key);
                  }}
                >
                  {r.branch ? isOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} /> : null}
                </span>
                <span className="pv-rtree__line">
                {mark && <span className="pv-tdiff-sign" aria-label={mark.sign === "+" ? "added" : "changed"}>+</span>}
                {rc && <CovGlyph state={rc.state} />}
                {rc?.risk && (
                  <span className="pv-cov-risk" title="Changed and not fully run">
                    ⚠
                  </span>
                )}
                {change && (
                  <span className="pv-stack__change" data-change={change} title={`${CHANGE_WORD[change]} in this diff`}>
                    {CHANGE_LETTER[change]}
                  </span>
                )}
                {Icon && el?.kind !== "component" && !libTag && <Icon size={13} className="pv-rtree__icon" aria-hidden />}
                {/* handed in as a prop: its name first, as it's written (`header={<Header />}`) */}
                {r.prop && (
                  <span className="pv-rtree__prop" title={`handed in as the prop "${r.prop}"`}>
                    {r.prop}
                  </span>
                )}
                <span className="pv-rtree__name">
                  {el?.kind === "component" || libTag ? (
                    <>
                      <span className="pv-jsx">&lt;</span>
                      {libTag ?? partTag ?? name}
                      <span className="pv-jsx"> /&gt;</span>
                    </>
                  ) : (
                    name
                  )}
                </span>
                {props && <span className="pv-tdiff-code" title={mark!.text}>{clipCode(props)}</span>}
                {host && file && <DeclarationStat diff={host} place={{ file, side: group, line: host.line }} />}
                {r.own && <span className="pv-rtree__own" title="Part of the own render shown above, not what it was handed">own</span>}
                {/* a component handed JSX: its own render around it, or not */}
                {r.ownToggle && (
                  <button
                    type="button"
                    className="pv-rtree__ownbtn"
                    aria-pressed={r.ownToggle.on}
                    title={`What ${name} renders itself: ${r.ownToggle.on ? "hide it" : "show it around what this call handed it, where it renders each"}`}
                    aria-label={`What ${name} renders itself`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const k = `${tabKey}|${r.key}`;
                      setOwnShown((o) => {
                        const next = new Set(o);
                        if (!next.delete(k)) next.add(k);
                        return next;
                      });
                      // (opened, to show it)
                      if (!openKeys.has(r.key)) toggle(r.key, true);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <IconRenderTree size={12} aria-hidden />
                    renders itself
                  </button>
                )}
                {/* a library's element: <Link /> and the package it's from */}
                {libTag && el?.kind === "external" && (
                  <span className="pv-rtree__lib" data-kind="external" title={`${libTag} from ${name} (a library)`}>
                    <IconExternal size={11} aria-hidden />
                    {name}
                  </span>
                )}
                {libTag && el?.kind === "module" && (
                  <span className="pv-rtree__lib" data-kind="module" title={`${libTag}, from ${el.filePath} (not a component the scan found: a context, a constant…)`}>
                    <IconFile size={11} aria-hidden />
                    {name}
                  </span>
                )}
                {role && <span className="pv-stack__role">{role}</span>}
                {r.side && (
                  <span className="pv-chip" data-boundary={r.side} title={`runs on the ${r.side === "client" ? "client" : r.side} from here down`}>
                    {r.side}
                  </span>
                )}
                {/* a top-level one: what its tree's files went through, one badge per kind */}
                {(r.depth === 0 || /^r\.\d+$/.test(r.key)) && changes.get(r.node.id) && <FileChangeBadges by={changes.get(r.node.id)!} snapshot={snapshot} />}
                {!isOpen && r.branch && <span className="pv-rtree__count">{countBelow(r.node)} inside</span>}
                {/* Debug in the live preview: how many times it rendered there (all its instances) */}
                {liveRenders[r.node.id] !== undefined && !rendersShown.has(r.node.id) && !!rendersShown.add(r.node.id) && (
                  <span className="pv-renders" title={`${snapshot.nodes[r.node.id]?.name ?? "It"} rendered ${liveRenders[r.node.id]} time${liveRenders[r.node.id] === 1 ? "" : "s"} in the live preview (all its instances on the page together, counted while Debug is on; shown at its first row)`}>
                    ×{liveRenders[r.node.id]}
                  </span>
                )}
                {/* what it uses, as counts: a click lists them (a pick shows its details) */}
                {uses.length > 0 && (
                  <span className="pv-rtree__uses">
                    {uses.map((u) => (
                      <button
                        key={u.k}
                        type="button"
                        data-kind={u.k}
                        title={`${KIND_META[u.k].label}s it uses: ${u.ids.map((id) => snapshot.nodes[id]?.name ?? id).join(", ")}`}
                        onClick={(e) => usesMenu(e, u.k, u.ids)}
                      >
                        {BADGE_MARK[u.k]}
                        {u.ids.length}
                      </button>
                    ))}
                  </span>
                )}
                {!change && !host && <BaseLetter id={r.node.id} where="tree" row={r.key} />}
                {entryCounts.get(r.key) && (
                  <span
                    className="pv-cov-entry"
                    title="Rows under this entry that ran / never ran in the tests (a click goes to the first that never ran)"
                    onClick={(e) => {
                      e.stopPropagation();
                      const row = (e.currentTarget as HTMLElement).closest<HTMLElement>("[role=treeitem]");
                      const all = [...(row?.parentElement?.querySelectorAll<HTMLElement>("[role=treeitem]") ?? [])];
                      const at = row ? all.indexOf(row) : -1;
                      all.slice(at + 1).find((x) => x.dataset.cov === "missed")?.focus();
                    }}
                  >
                    {entryCounts.get(r.key)}
                  </span>
                )}
                {rc && rowRightText(rc) && (
                  <span className="pv-cov-pct pv-cov-pill" data-cov={rc.state}>
                    <CovGlyph state={rc.state} size={11} />
                    {rowRightText(rc)}
                  </span>
                )}
                </span>
                {el && <CodeActions id={el.id} />}
              </div>
              {baseRow === r.key && <BaseStrip id={r.node.id} indent={8 + (r.depth + 1) * 18} />}
              </Fragment>
            );
          })}
          {diff && marked && file && <ElsewhereNote count={linesElsewhere(diff, marked.shown)} none={!diffMarked.size} place={{ file, side: group, line: diff.first }} />}
        </div>
      </div>
      <TreeChangeStrip scroller={scroller} marks={strip} />

      <StatusSlot side="right">
        <StatusIcon label="Back: the previous place (⌘ [)" icon={<IconBack />} disabled={!canBack} onClick={goBack} />
        <StatusIcon label="Forward: the next place (⌘ ])" icon={<IconForward />} disabled={!canForward} onClick={goForward} />
        <ViewKeys area="editor" title="Render tree keys" shortcuts={TREE_KEYS} note={'A "when" pill folds what renders when it holds; "renders itself" shows a component\'s own render around what it was handed.'} />
      </StatusSlot>
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu?.entries ?? []} title={menu?.title} />
    </div>
  );
}

/** One pill per kind of change: "A 3", "M 5"; the files in its tooltip. */
function FileChangeBadges({ by, snapshot }: { by: FileChanges; snapshot: { nodes: Record<string, GraphNode | undefined> } }) {
  return (
    <span className="pv-rtree__changes">
      {CHANGE_ORDER.filter((c) => by[c].length).map((c) => (
        <span key={c} className="pv-rtree__chg" data-change={c} title={`${CHANGE_WORD[c]} files in its tree: ${by[c].map((f) => snapshot.nodes[f]?.filePath ?? f).join(", ")}`}>
          {CHANGE_LETTER[c]} {by[c].length}
        </span>
      ))}
    </span>
  );
}

/** A condition's pill, not an element: it is open unless folded. */
const isPill = (key: string) => key.includes("~w");

const clip = (s: string) => (s.length > COND_MAX ? s.slice(0, COND_MAX - 1) + "…" : s);

/** Elements under a branch (all levels). */
function countBelow(n: StackNode): number {
  return n.kids.reduce((sum, k) => sum + 1 + countBelow(k), 0);
}
