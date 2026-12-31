import { FilterChoices, FilterField, FilterRow } from "@pervidere/design-system";
import { IconChevronDown, IconChevronRight, IconFolder, IconLibrary, IconStyleFile } from "@pervidere/design-system/icons";
import { useLanguagesVersion } from "../../lib/pluginLanguages.ts";
import { readSetting, writeSetting } from "../../lib/settings.ts";
import { type CSSProperties, Fragment, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { buildTree, changesTree, countMatches, idsUnder, matcherOf, openKeys, type TreeNode, type TreeRow, treeSection, visibleRows, type FilterKind, kindsIn } from "../../graph/tree.ts";
import { groupByName, groupMembers, rowName } from "../../graph/nameGroups.ts";
import { useNameGroups } from "../../lib/nameGroups.ts";
import { pickKeys, topPicks } from "../../graph/picks.ts";
import { hasCodeLanguage, isStyleFile } from "../../lib/codeFiles.ts";
import { loadDir, useLoadedDirs } from "../../lib/projectFiles.ts";
import { useProjectFiles } from "../../lib/useProjectFiles.ts";
import { bigFileOf, fileSize } from "../../lib/bigFile.ts";
import { FILE_TONE, sinceWords } from "../../lib/changesList.ts";
import { fileNodeId } from "../../lib/codeEditor.ts";
import { useGitStatus } from "../../lib/gitStatus.ts";
import { useInsideFiles } from "../../lib/insideFiles.ts";
import { CHANGE_LETTER, CHANGE_WORD, changeOf } from "../../lib/diff.ts";
import type { NodeKind, Snapshot } from "@pervidere/schema";
import { KIND_META, nodeIcon, plainFileIcon, renderingLabel } from "../../lib/kinds.tsx";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { setDragGhost, TREE_DRAG_TYPE } from "../../lib/treeDrag.ts";
import { useExplorerCoverage } from "../coverage/explorerCoverage.ts";
import { needsReveal, typeAhead } from "../../lib/treeReveal.ts";
import { coverageLine } from "../../lib/coverageLens.ts";
import { isServed } from "../../graph/served.ts";
import { countLabel, summaryLine } from "../../graph/routeEndpoints.ts";
import "./picker.css";
import { useRouteRequests } from "../../lib/routeRequests.ts";

export type TickState = "off" | "on" | "partial";

/** How a row was activated: shown by a click (or Space), or opened (Enter, a double-click). */
export type Activation = "peek" | "open";

export interface ElementTreeProps {
  /**
   * "toggle": rows tick elements in/out (Add elements); a folder or file stands for what it holds, as far
   * as the filter shows it (`ids`). "pick": a click picks one, drawn ones left out
   * (quick add). "browse": the file tree panel — a click opens / goes to the element, + adds it.
   */
  mode: "toggle" | "pick" | "browse";
  /** The snapshot listed, when it isn't the open project's (a comparison's). */
  snapshot?: Snapshot;
  onActivate: (node: TreeNode, how?: Activation, ids?: readonly string[]) => void;
  /** Tick state of a row (toggle mode), from the elements it stands for. */
  tickOf?: (node: TreeNode, ids: readonly string[]) => TickState | null;
  /** Hidden rows (pick mode: what's drawn already). */
  keep?: (node: TreeNode) => boolean;
  /** Greyed rows that only open (pick mode: drawn files with undrawn contents). */
  inactive?: (node: TreeNode) => string | null;
  inputRef: RefObject<HTMLInputElement | null>;
  placeholder?: string;
  /** Without the filter row (the Explorer's Routes and Libraries). */
  hideFilter?: boolean;
  /** Where the filter row is drawn when it isn't over the tree (the Explorer: under its bar). Null: not there yet. */
  filterInto?: HTMLElement | null;
  /**
   * Browse mode, one Explorer section (FileTree): the project's files only, or the Routes /
   * Libraries group's contents as their own tree. None: everything, the groups as folders.
   */
  section?: "files" | "routes" | "libraries";
  /** Browse mode: whether a row's element is on the diagram (no + then; a click goes to it). */
  drawn?: (node: TreeNode) => boolean;
  /** Browse mode: the selected element's id; its row is marked, and opened up to when it changes. */
  selectedId?: string;
  /** Bumped to bring `selectedId`'s row into sight again (its folders opened), though it didn't change: "Select opened file". */
  revealNonce?: number;
  /** Diff snapshots: only what the diff touched (and the folders / files down to it), all opened at first. */
  changesOnly?: boolean;
  /**
   * Browse mode: rows picked for adding together (⌘-click toggles one, ⇧-click a run from the last
   * one, ⇧↑ / ⇧↓ grow it from the keyboard), marked; `toggle` flips the keys, `range` adds them, `set`
   * leaves only them. Picked rows drag onto the canvas together.
   */
  picked?: ReadonlySet<string>;
  onPick?: (keys: string[], how: "toggle" | "range" | "set" | "clear") => void;
  /** Browse mode: rows can be dragged onto the canvas (the diagram is the main view); default yes. */
  canAdd?: boolean;
  /** A row right-clicked (the file tree's menu; Add elements'), at that point. `ids`: what it stands for (toggle mode). */
  onRowMenu?: (node: TreeNode, at: { x: number; y: number }, ids?: readonly string[]) => void;
  /** Browse mode: a key on a row before the tree's own (the file tree's ⌘C / ⌘V / F2…); true when it was handled. */
  onRowKey?: (node: TreeNode, e: KeyboardEvent) => boolean;
  /** Shown when there are no rows at all (without a filter). */
  emptyText?: string;
}

const TICK: Record<TickState, string> = { off: "", on: "✓", partial: "–" };

/** The Filter menu's kinds, in this order (only kinds the project has are offered). Routes have their own section in the Explorer, so only Add elements offers them. */
const KIND_FILTERS: { kind: FilterKind; label: string; toggleOnly?: boolean }[] = [
  { kind: "component", label: "Components" },
  { kind: "hook", label: "Hooks" },
  { kind: "function", label: "Functions" },
  { kind: "serverAction", label: "Server actions" },
  { kind: "route", label: "Routes", toggleOnly: true },
  { kind: "type", label: "Types" },
  { kind: "module", label: "Files" },
  { kind: "style", label: "Styles" },
  { kind: "external", label: "Libraries" },
];

/** A row's kind, for the kind filter: files are modules (stylesheets `style`), libraries externals; folders and groups none. */
function kindOfRow(n: TreeNode, nodes: Record<string, { kind: NodeKind }> | undefined): FilterKind | undefined {
  if (n.kind === "route") return "route";
  if (n.kind === "file") return isStyleFile(n.path) ? "style" : "module";
  if (n.kind === "library") return "external";
  if (n.kind === "decl" && n.id) return nodes?.[n.id]?.kind;
  return undefined;
}

/** What a row is found by: its element's id, else its key. */
const rowId = (n: TreeNode) => n.id ?? n.key;

const NO_KINDS: ReadonlySet<FilterKind> = new Set();

const OPEN_MAX = 600;
/** The folders left open in a project's tree (`pervidere.treeOpen:<root>|<section>`). */
function savedOpen(key: string | undefined): Set<string> {
  const v = key ? readSetting<unknown>(key, []) : [];
  return new Set(Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : []);
}

/**
 * The scanned model as a tree under a filter box. ↓ from the box steps into the tree; ↑/↓ move,
 * →/← (or the chevron) open/close, Enter or Space activates the row — folders included.
 */
export function ElementTree({ mode, snapshot: given, onActivate, tickOf, keep, inactive, inputRef, placeholder, hideFilter, filterInto, section, drawn, selectedId: selected, revealNonce, changesOnly, emptyText, onRowMenu, onRowKey: onRowKeyExtra, picked, onPick, canAdd = true }: ElementTreeProps) {
  const project = useExplorer((s) => s.snapshot);
  const snapshot = given ?? project;
  const filter = useRelationFilter({ allGroups: true });
  const index = useExplorer((s) => s.index);
  // the Routes section: each page / API route's backend requests (CT1)
  const requests = useRouteRequests(section === "routes" ? snapshot : undefined, index);
  const bigLimits = useExplorer((s) => s.bigFile);
  // diff snapshots: folders holding changed files get a dot
  const diffShown = !!snapshot?.diff;
  const changedDirs = useMemo(() => {
    const dirs = new Set<string>();
    if (!diffShown) return dirs;
    for (const f of snapshot!.diff!.files) for (const p of [f.path, f.from]) for (let i = p?.lastIndexOf("/") ?? -1; i > 0; i = p!.lastIndexOf("/", i - 1)) dirs.add(p!.slice(0, i));
    return dirs;
  }, [snapshot, diffShown]);
  // the working tree: what git says isn't committed yet has the same colours and letters
  const uncommitted = useGitStatus((s) => (!diffShown && mode === "browse" && !!snapshot && s.dir === snapshot.rootDir ? s.status?.files : undefined));
  const gitSource = useGitStatus((s) => s.against);
  const gitTone = useMemo(() => new Map(uncommitted?.map((f) => [f.path, FILE_TONE[f.status]])), [uncommitted]);
  const gitDirs = useMemo(() => {
    const dirs = new Set<string>();
    for (const p of gitTone.keys()) for (let i = p.lastIndexOf("/"); i > 0; i = p.lastIndexOf("/", i - 1)) dirs.add(p.slice(0, i));
    return dirs;
  }, [gitTone]);
  // "Show what's inside files" off (Settings › Project): the selected element's row is its file's
  const inside = useInsideFiles(mode === "browse" ? snapshot?.rootDir : undefined);
  const selectedNode = !inside && selected ? snapshot?.nodes[selected] : undefined;
  const selectedId = (selectedNode && selectedNode.kind !== "module" && fileNodeId(snapshot!, selectedNode.filePath)) || selected;
  const [query, setQuery] = useState("");
  // the filter's kinds: none chosen = every kind
  const [kinds, setKinds] = useState<ReadonlySet<FilterKind>>(new Set());
  // the filter row hidden: its text and kinds no longer filter
  if (hideFilter && query) setQuery("");
  if (hideFilter && kinds.size) setKinds(new Set());
  const presentKinds: ReadonlySet<FilterKind> = snapshot ? kindsIn(snapshot.nodes) : NO_KINDS;
  const accept = useMemo(() => (kinds.size ? (n: TreeNode) => kinds.has(kindOfRow(n, snapshot?.nodes) as FilterKind) : undefined), [kinds, snapshot]);
  // only files (or styles) asked for: nothing inside a file can match, so files don't open
  const filesOnly = !inside || (kinds.size > 0 && [...kinds].every((k) => k === "module" || k === "style"));
  const list = useRef<HTMLDivElement>(null);
  // the last row clicked: ⇧-click picks the run from it
  const pickAnchor = useRef<string | null>(null);
  // a plain click came last: the row it shows is the first of those ⌘-clicked next (not once they were let go)
  const justShown = useRef(false);

  // changes view: what git says about each file (status, line counts)
  const fileChanges = useMemo(() => new Map((changesOnly && snapshot?.diff?.files.map((f) => [f.path, f])) || []), [changesOnly, snapshot]);
  // a plugin language on or off changes which files open in Code (A17)
  const languages = useLanguagesVersion();
  // the Files section lists every file of the project, the ones the scan didn't model too (a README, `.gitignore`)
  // (and what .gitignore ignores, dimmed: an ignored folder's contents once it's opened)
  const projectFiles = useProjectFiles(mode === "browse" && section === "files" ? snapshot : undefined);
  const loadedDirs = useLoadedDirs((s) => (snapshot ? s.byRoot[snapshot.rootDir] : undefined));
  const named = useNameGroups(mode === "browse" && section === "files" && !changesOnly ? snapshot?.rootDir : undefined);
  // (a filter finds by the whole name, so it shows them whole, each in its folder)
  const grouping = named.on && !query.trim() && !kinds.size ? named : undefined;
  const allRoots = useMemo(() => {
    if (!snapshot || languages < 0) return [];
    const files = projectFiles && { ...projectFiles, loaded: loadedDirs };
    const all = section ? treeSection(snapshot, section, filter.libraries, files) : buildTree(snapshot, filter.libraries, files);
    if (!changesOnly || !snapshot.diff) return all;
    const d = snapshot.diff;
    return changesTree(all, (n) => !!n.id && (!!d.nodes[n.id] || ((n.kind === "file" || !!n.file) && fileChanges.has(n.path))));
  }, [snapshot, filter, changesOnly, fileChanges, section, languages, projectFiles, loadedDirs]);
  const roots = useMemo(() => (grouping ? groupByName(allRoots, new Set(grouping.except)) : allRoots), [allRoots, grouping]);
  // the changes view starts with everything open (it's short); the full tree closed
  // (the Explorer's: kept per project, so a restart or another side view brings the tree back as it was)
  const openKey = mode === "browse" && !changesOnly && snapshot ? `pervidere.treeOpen:${snapshot.rootDir}|${section ?? "all"}` : undefined;
  const [open, setOpen] = useState<Set<string>>(() => (changesOnly ? openKeys(roots) : savedOpen(openKey)));
  const [openOf, setOpenOf] = useState(openKey);
  if (openOf !== openKey) {
    setOpenOf(openKey);
    setOpen(savedOpen(openKey));
  }
  useEffect(() => {
    if (openKey) writeSetting(openKey, open.size ? [...open].slice(-OPEN_MAX) : undefined);
  }, [openKey, open]);
  // rows closed by hand while filtering (a filter opens everything holding a match); a new filter starts over
  const filterKey = `${query}|${[...kinds].join(",")}`;
  const [closed, setClosed] = useState<{ filter: string; keys: ReadonlySet<string> }>({ filter: "", keys: new Set() });
  const closedNow = closed.filter === filterKey ? closed.keys : undefined;
  const shownRoots = useMemo(() => (filesOnly ? withoutFileChildren(roots) : roots), [roots, filesOnly]);
  const { rows, truncated } = useMemo(() => visibleRows(shownRoots, open, query, keep, accept, closedNow), [shownRoots, open, query, keep, accept, closedNow]);
  // toggle mode: what each row stands for (itself and what it holds, narrowed by the filter), and how many the filter found
  const matcher = useMemo(() => (mode === "toggle" ? matcherOf(query, accept) : undefined), [mode, query, accept]);
  const under = useMemo(() => new Map(mode === "toggle" ? rows.map((r) => [r.node.key, idsUnder(r.node, matcher)]) : []), [mode, rows, matcher]);
  const standsFor = (n: TreeNode): readonly string[] => under.get(n.key) ?? [];
  const found = useMemo(() => (matcher ? countMatches(shownRoots, matcher) : undefined), [shownRoots, matcher]);
  // the coverage lens (F15): the Explorer's rows only (browse mode)
  const covs = useExplorerCoverage(mode === "browse" ? snapshot : undefined, rows);

  // browse mode: a newly selected element's row comes into sight (its folders opened)
  const [revealed, setRevealed] = useState<string>();
  const revealKey = selectedId && `${selectedId}\u0000${revealNonce ?? 0}`;
  if (mode === "browse" && revealKey && revealKey !== revealed) {
    setRevealed(revealKey);
    const chain = pathTo(roots, selectedId);
    if (chain && chain.some((k) => !open.has(k))) setOpen(new Set([...open, ...chain]));
    // closed by hand while filtering: opened again down to it
    if (chain && closedNow && chain.some((k) => closedNow.has(k))) setClosed({ filter: filterKey, keys: new Set([...closedNow].filter((k) => !chain.includes(k))) });
  }
  // asked for ("Select opened file"): to the middle, once; else just into sight. Only once per selection /
  // reveal (G3): opening a folder changes the rows but must not scroll back to the selected row. `rows` is
  // a dependency only so a row not drawn yet (a snapshot still loading) is scrolled to when it appears.
  const centred = useRef(revealNonce);
  const scrolledFor = useRef<string>(undefined);
  useEffect(() => {
    if (mode !== "browse" || !selectedId || !needsReveal(revealKey, scrolledFor.current)) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(selectedId)}"]`);
    if (!row) return;
    scrolledFor.current = revealKey;
    const asked = revealNonce !== centred.current;
    centred.current = revealNonce;
    row.scrollIntoView({ block: asked ? "center" : "nearest" });
  }, [mode, selectedId, rows, revealNonce, revealKey]);

  // a group closed by its heading while that was stuck to the top: the heading stays in sight
  const closedGroup = useRef<string>(undefined);
  useEffect(() => {
    if (!closedGroup.current) return;
    list.current?.querySelector(`[data-id="${CSS.escape(closedGroup.current)}"]`)?.scrollIntoView({ block: "nearest" });
    closedGroup.current = undefined;
  }, [rows]);

  // opens / closes a row as it's shown now (a filter may hold it open without it being in `open`)
  const toggleOpen = (key: string, to?: boolean) => {
    const row = rows.find((r) => r.node.key === key);
    const shown = row?.open ?? open.has(key);
    const opening = to ?? !shown;
    if (!opening && row?.node.kind === "group") closedGroup.current = key;
    // an ignored folder (node_modules…): its contents read as it opens, again each time
    if (opening && row?.node.lazy && snapshot) void loadDir(snapshot.rootDir, row.node.path);
    setOpen((prev) => {
      const next = new Set(prev);
      if (opening) next.add(key);
      else next.delete(key);
      return next;
    });
    const keys = new Set(closedNow);
    if (opening) keys.delete(key);
    else keys.add(key);
    setClosed({ filter: filterKey, keys });
  };

  const focusRow = (i: number) => (list.current?.querySelectorAll<HTMLElement>("[role=treeitem]")[i])?.focus();

  // the rows from the last one clicked to this one: only them, or with those picked already (`add`)
  const pickRun = (to: number, add: boolean) => {
    const at = rows.findIndex((r) => rowId(r.node) === pickAnchor.current);
    const from = at < 0 ? to : at;
    if (at < 0) pickAnchor.current = rowId(rows[to]!.node);
    const run = rows.slice(Math.min(from, to), Math.max(from, to) + 1);
    justShown.current = false;
    // (an open group's rows are in the run themselves)
    onPick?.(run.flatMap((r) => (r.node.kind === "group" && r.open ? [] : pickKeys(r.node))), add ? "range" : "set");
  };

  const activate = (n: TreeNode, how: Activation = "open") => {
    // browse: a click on a file opens it (never closes it: only its chevron or ← does); folders and
    // groups open / close; the row is then shown (details, or its diff in the code diff dialog)
    if (n.placeholder) return;
    if (mode === "browse") {
      if (n.children.length) toggleOpen(n.key, n.kind === "file" ? true : undefined);
      // (an ignored folder has no element of its own to show)
      if (n.ignored && n.kind === "folder") return;
      return onActivate(n, how);
    }
    const note = inactive?.(n);
    // Folders are addable too (the chevron / → opens them); the Libraries group only opens.
    if (n.kind === "libraries" || n.kind === "package" || n.kind === "routes" || note) return toggleOpen(n.key);
    onActivate(n, how, standsFor(n));
  };

  const typedAt = useRef({ text: "", at: 0 });
  // Tab reaches the marked row (the open file's), else the first one
  const tabStop = Math.max(0, mode === "browse" && selectedId ? rows.findIndex((r) => (r.node.id ?? r.node.key) === selectedId) : 0);
  const onRowKey = (e: KeyboardEvent, i: number) => {
    const row = rows[i]!;
    if (onRowKeyExtra?.(row.node, e)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (mode === "browse" && onPick && e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const to = Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)));
      if (!picked?.size) pickAnchor.current = rowId(row.node);
      focusRow(to);
      return pickRun(to, false);
    }
    const actions: Record<string, () => void> = {
      ArrowDown: () => focusRow(Math.min(i + 1, rows.length - 1)),
      ArrowUp: () => (i === 0 ? inputRef.current?.focus() : focusRow(i - 1)),
      ArrowRight: () => {
        if (!row.node.children.length) return;
        if (row.open) focusRow(i + 1);
        else toggleOpen(row.node.key, true);
      },
      ArrowLeft: () => {
        if (row.open) return toggleOpen(row.node.key, false);
        for (let j = i - 1; j >= 0; j--) if (rows[j]!.depth < row.depth) return focusRow(j);
      },
      Enter: () => activate(row.node),
      " ": () => activate(row.node, "peek"),
      Home: () => focusRow(0),
      End: () => focusRow(rows.length - 1),
    };
    const action = actions[e.key];
    if (!action) {
      // letters go to the next row whose name starts with them (IntelliJ's speed search)
      if (mode !== "browse" || e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return;
      const now = e.timeStamp;
      const text = (now - typedAt.current.at < 800 ? typedAt.current.text : "") + e.key.toLowerCase();
      typedAt.current = { text, at: now };
      const to = typeAhead(rows.map((r) => rowName(r.node)), text, i);
      e.preventDefault();
      if (to >= 0) focusRow(to);
      return;
    }
    e.preventDefault();
    action();
  };

  // the filter row: the name, and the kinds in its Filter menu (any number of them)
  const offered = KIND_FILTERS.filter((k) => presentKinds.has(k.kind) && (mode === "toggle" || !k.toggleOnly));
  const filterRow = (
    <FilterRow>
      <FilterField
        inputRef={inputRef}
        value={query}
        onValueChange={setQuery}
        placeholder={placeholder ?? "Find by name or path"}
        label={mode === "browse" ? (section && section !== "files" ? `Filter ${section}` : "Filter files") : "Filter elements"}
        extra={found !== undefined && <output className="pv-tree-found">{found} found</output>}
        active={offered.filter((k) => kinds.has(k.kind)).map((k) => ({ label: k.label }))}
        onClearFilters={() => setKinds(new Set())}
        menu={
          offered.length
            ? () => (
                <FilterChoices
                  label="Filter by kind"
                  title="Show only"
                  several
                  choices={offered.map((k) => {
                    const Icon = k.kind === "style" ? IconStyleFile : KIND_META[k.kind].icon;
                    return { value: k.kind, label: k.label, on: kinds.has(k.kind), icon: <Icon size={14} />, attrs: { "data-kind": k.kind } };
                  })}
                  onPick={(k) => setKinds((was) => (was.has(k as FilterKind) ? new Set([...was].filter((x) => x !== k)) : new Set([...was, k as FilterKind])))}
                />
              )
            : undefined
        }
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            focusRow(0);
          } else if (e.key === "Escape" && mode === "browse" && (query || kinds.size)) {
            // Esc: the filter first, then what the panel does with it
            e.preventDefault();
            setQuery("");
            setKinds(new Set());
          } else if (e.key === "Enter") {
            // The first match that can be added (not a folder, not already drawn).
            const q = query.trim().toLowerCase();
            const addable = (r: (typeof rows)[number]) => (!!r.node.id || r.node.kind === "folder") && !inactive?.(r.node);
            const first = rows.find((r) => addable(r) && r.node.name.toLowerCase().includes(q)) ?? rows.find(addable);
            if (!first) return;
            e.preventDefault();
            activate(first.node);
          }
        }}
      />
    </FilterRow>
  );

  return (
    <>
      {!hideFilter && (filterInto ? createPortal(filterRow, filterInto) : filterInto === undefined && filterRow)}
      <div className="pv-tree" role="tree" aria-label={mode === "browse" ? (section && section !== "files" ? (section === "routes" ? "Routes" : "Libraries") : "Files") : "Project elements"} ref={list}>
        {rows.length === 0 && <div className="pv-tree__empty">{!query && !kinds.size && emptyText ? emptyText : "Nothing matches."}</div>}
        {nested(rows, (r, i) => {
          const n = r.node;
          const node = n.id ? snapshot?.nodes[n.id] : undefined;
          const Icon = n.kind === "folder" || n.kind === "group" ? IconFolder : n.kind === "libraries" || n.kind === "package" ? IconLibrary : n.kind === "routes" ? KIND_META.route.icon : n.plain ? plainFileIcon(n.path) : nodeIcon(node);
          const tick = mode === "toggle" ? tickOf?.(n, standsFor(n)) : null;
          const note = inactive?.(n);
          const isFile = n.kind === "file" || !!n.file || !!n.plain;
          const change = diffShown ? (n.id ? changeOf(snapshot, n.id) : undefined) : isFile ? gitTone.get(n.path) : undefined;
          // a folder holding changes, or (changes view) a file git didn't change whose elements did
          const dirChanged = (gitDirs.size > 0 && (n.kind === "folder" ? gitDirs.has(n.path) : n.kind === "group" && groupMembers(n).some((m) => (m.kind === "folder" ? gitDirs : gitTone).has(m.path)))) || (diffShown && ((n.kind === "folder" && changedDirs.has(n.path)) || (n.kind === "group" && groupMembers(n).some((m) => (m.kind === "folder" ? changedDirs.has(m.path) : !!m.id && !!changeOf(snapshot, m.id)))) || (!!changesOnly && n.kind === "file" && !change && !fileChanges.has(n.path))));
          const big = node && index && (n.kind === "file" || n.file) ? bigFileOf(fileSize(snapshot!, index, node), bigLimits) : undefined;
          // what picking this row picks: its element, file or folder (a name group: all it holds)
          const keys = pickKeys(n);
          const isPicked = keys.length > 0 && !!picked && keys.every((k) => picked.has(k));
          // what dragging it takes along: all the picked rows when it's one of them
          const dragged = isPicked ? [...picked!] : keys;
          const gitFile = changesOnly && (n.kind === "file" || n.file) ? fileChanges.get(n.path) : undefined;
          const cov = covs?.get(n.key);
          return (
            <button
              key={n.key}
              type="button"
              role="treeitem"
              aria-level={r.depth + 1}
              aria-expanded={n.children.length ? r.open : undefined}
              aria-checked={tick ? (tick === "partial" ? "mixed" : tick === "on") : undefined}
              className="pv-tree__row"
              data-inactive={note ? "" : undefined}
              data-id={n.id ?? n.key}
              data-drawn={mode === "browse" && drawn?.(n) ? "" : undefined}
              data-selected={mode === "browse" && !!selectedId && (n.id ?? n.key) === selectedId ? "" : undefined}
              tabIndex={i === tabStop ? 0 : -1}
              style={{ paddingLeft: mode === "browse" ? 10 + r.depth * 12 : 8 + r.depth * 16 }}
              data-picked={isPicked ? "" : undefined}
              // (a file the scan didn't read can't be on the diagram)
              draggable={mode === "browse" && canAdd && dragged.some((k) => !!snapshot?.nodes[k] || k.startsWith("dir:"))}
              onDragStart={(e) => {
                if (!snapshot) return;
                e.dataTransfer.setData(TREE_DRAG_TYPE, JSON.stringify(dragged));
                e.dataTransfer.effectAllowed = "copy";
                const count = topPicks(snapshot, dragged).length;
                setDragGhost(e.nativeEvent, count > 1 ? `+${count}` : `+ ${rowName(n)}`);
              }}
              onClick={(e) => {
                if (mode === "browse" && onPick && keys.length && (e.metaKey || e.ctrlKey || e.shiftKey)) {
                  // ⇧-click: the run from the last row clicked; ⌘-click: this row in or out
                  if (e.shiftKey) return pickRun(i, e.metaKey || e.ctrlKey);
                  // (the row a plain click has just shown is the first of them, as in Finder and VS Code)
                  const first = justShown.current && !picked?.size && selectedId && pickAnchor.current === selectedId && !keys.includes(selectedId) ? [selectedId] : [];
                  // a group: all it holds in, or out when it all was
                  justShown.current = false;
                  onPick([...first, ...keys], isPicked || keys.length === 1 ? "toggle" : "range");
                  pickAnchor.current = rowId(n);
                  return;
                }
                if (picked?.size) onPick?.([], "clear");
                pickAnchor.current = rowId(n);
                justShown.current = true;
                activate(n, "peek");
              }}
              onDoubleClick={() => mode === "browse" && n.kind !== "folder" && n.kind !== "group" && !n.placeholder && onActivate(n, "open")}
              onContextMenu={
                onRowMenu &&
                ((e) => {
                  e.preventDefault();
                  if (mode === "toggle") e.stopPropagation();
                  onRowMenu(n, { x: e.clientX, y: e.clientY }, mode === "toggle" ? standsFor(n) : undefined);
                })
              }
              onKeyDown={(e) => onRowKey(e, i)}
              data-cov={cov?.state}
              data-plain={n.plain ? "" : undefined}
              data-ignored={n.ignored ? "" : undefined}
              data-placeholder={n.placeholder ? "" : undefined}
              data-group={n.kind === "group" ? "" : undefined}
              title={n.kind === "group" ? `${groupMembers(n).length} names starting with ${n.name}: grouped in this list only, not a folder` : note && mode === "browse" ? `${n.path || n.name} — ${note}` : n.placeholder ? n.name : n.ignored && n.kind === "folder" ? `${n.path} — ignored by .gitignore` : n.plain ? `${n.path} — ${n.ignored ? "ignored by .gitignore" : "not part of the scan"}: opens in Code${hasCodeLanguage(n.path) ? "" : " as plain text"}` : n.path || n.name}
            >
              <span
                aria-hidden
                className="pv-tree__chev"
                onClick={(e) => {
                  if (!n.children.length) return;
                  e.stopPropagation();
                  toggleOpen(n.key);
                }}
              >
                {n.children.length ? r.open ? <IconChevronDown size={11} /> : <IconChevronRight size={11} /> : null}
              </span>
              {tick && (
                <span className="pv-tree__tick" data-state={tick} aria-hidden>
                  {TICK[tick]}
                </span>
              )}
              <span className="pv-tree__icon" data-kind={n.kind === "folder" || n.kind === "group" ? "folder" : n.kind === "libraries" ? n.kind : n.kind === "package" ? "external" : n.kind === "routes" ? "route" : node?.kind}>
                <Icon size={14} />
              </span>
              <span className="pv-tree__name" data-change={change}>
                {mode === "toggle" ? <Marked text={n.name} term={query.trim()} /> : rowName(n)}
              </span>
              {change && (
                <span className="pv-tree__change" data-change={change} title={`${CHANGE_WORD[change]} ${diffShown ? "in this diff" : sinceWords(gitSource)}`}>
                  {CHANGE_LETTER[change]}
                </span>
              )}
              {big && (
                <span className="pv-tree__big" title={big.title} aria-label={big.title}>
                  {big.label}
                </span>
              )}
              {cov && (
                <span className="pv-tree__cov" data-cov={cov.state} title={`Coverage: ${coverageLine(cov)}`}>
                  {cov.chip}
                </span>
              )}
              {dirChanged && <span className="pv-tree__change" data-change="dir" title={n.kind === "file" ? "Unchanged file: elements in it changed" : "Changes inside"} />}
              {/* the picker says why a row can't be added; the file tree only greys it (the why in its tooltip) */}
              {note && mode !== "browse" && <span className="pv-tree__note">{note}</span>}
              {gitFile && (
                <span className="pv-tree__note" title={gitFile.from ? `renamed from ${gitFile.from}` : undefined}>
                  +{gitFile.additions} −{gitFile.deletions}
                </span>
              )}
              {!note && n.file && node?.fileName && !node.route?.next?.rendering && <span className="pv-tree__note">{node.fileName}</span>}
              {node && requests?.has(node.id) && (
                <span className="pv-tree__note pv-tree__req" title={summaryLine(requests.get(node.id)!)}>
                  {countLabel(requests.get(node.id), isServed(snapshot?.nodes[node.id]))}
                </span>
              )}
              {!note && node?.route?.next?.rendering && (
                <span className="pv-tree__note" title={node.route.next?.rendering.reasons.join("\n")}>
                  {renderingLabel(node.route.next?.rendering)}
                </span>
              )}
            </button>
          );
        })}
        {truncated && <div className="pv-tree__more">More elements: refine the filter.</div>}
      </div>
    </>
  );
}

/**
 * The rows, each name group's in a box of its own: its heading sticks to the top of the list only as far
 * as the group goes, and a group in it sticks right under it (`--pv-group`: how many are above).
 */
function nested(rows: readonly TreeRow[], draw: (r: TreeRow, i: number) => ReactNode): ReactNode[] {
  const from = (start: number, end: number, level: number): ReactNode[] => {
    const out: ReactNode[] = [];
    for (let i = start; i < end; i++) {
      const r = rows[i]!;
      if (r.node.kind !== "group") {
        out.push(<Fragment key={r.node.key}>{draw(r, i)}</Fragment>);
        continue;
      }
      let last = i + 1;
      while (last < end && rows[last]!.depth > r.depth) last++;
      out.push(
        <div key={r.node.key} role="none" className="pv-tree__group" style={{ "--pv-group": level } as CSSProperties}>
          {draw(r, i)}
          {from(i + 1, last, level + 1)}
        </div>,
      );
      i = last - 1;
    }
    return out;
  };
  return from(0, rows.length, 0);
}

/** A name with the filter's text marked in it. */
function Marked({ text, term }: { text: string; term: string }) {
  const at = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark className="pv-tree__hit">{text.slice(at, at + term.length)}</mark>
      {text.slice(at + term.length)}
    </>
  );
}

/** The keys of the rows down to the one for `id` (its folders, file…), without that row itself. */
function pathTo(roots: TreeNode[], id: string): string[] | undefined {
  const walk = (nodes: TreeNode[], chain: string[]): string[] | undefined => {
    for (const n of nodes) {
      if ((n.id ?? n.key) === id) return chain;
      const found = n.children.length ? walk(n.children, [...chain, n.key]) : undefined;
      if (found) return found;
    }
    return undefined;
  };
  return walk(roots, []);
}

/** The tree with files' declarations left out (the kind filter on files only, or "Show what's inside files" off). */
function withoutFileChildren(nodes: TreeNode[]): TreeNode[] {
  return nodes.map((n) => (n.kind === "file" || n.file ? (n.children.length ? { ...n, children: [] } : n) : n.children.length ? { ...n, children: withoutFileChildren(n.children) } : n));
}
