import { elementTestsGroup } from "../tests/testsMenu.tsx";
import { elementCoverageGroup } from "../coverage/coverageMenus.tsx";
import { editPropsEntries } from "../debug/editProps.tsx";
import type { MenuEntry } from "@pervidere/design-system";
import {
  IconAgent,
  IconCode,
  IconCodeDiff,
  IconDiff,
  IconCopy,
  IconFile,
  IconFolderTree,
  IconList,
  IconRevealFile,
  IconSelect,
  IconTrash,
  IconViewOptions,
} from "@pervidere/design-system/icons";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { isFolder } from "../../graph/drawn.ts";
import { folderPath } from "../../graph/folder.ts";
import { askDelete, canDelete } from "../../lib/deleteFile.ts";
import { changeOf, isComparison } from "../../lib/diff.ts";
import { hasCode } from "../../lib/nodeDiff.ts";
import { canRevealFiles, REVEAL_LABEL, revealFile } from "../../lib/revealFile.ts";
import { revealInTree } from "../../lib/treeReveal.ts";
import { VIEWS } from "../../lib/views.tsx";
import { windowInUse } from "../../lib/previewWindow.ts";
import { useExplorer, diagramShown, diagramOpen } from "../../store.ts";
import { openInView } from "../../lib/follow.ts";
import { showDetails } from "../../lib/showDetails.ts";
import { useAgent } from "../../lib/agent.ts";
import { historyEntries } from "./historyMenu.tsx";
import { toggleBaseCompare, useBaseCompare, whereOf } from "../../lib/baseCompare.ts";
import { openCompareList } from "../../lib/compareDialog.ts";
import { keyHint } from "../../lib/keymap.ts";
import { routeEndpoints } from "../../graph/routeEndpoints.ts";
import { isServed } from "../../graph/served.ts";
import { showEndpoints } from "../../lib/showEndpoints.ts";

/*
 * Every element's right-click menu, whatever the view, has the same groups in the same order
 * (VS Code's and JetBrains' convention: navigate first, destructive last):
 *   1 navigate (details, code, diff) · 2 the view's own · 3 relations · 4 arrange · 5 extra
 *   6 copy and reveal (Copy ▸, Show in ▸, Reveal in Finder) · 7 Claude · 8 destructive (Remove, Delete file…)
 * A group with nothing for the element is left out, and its separator with it.
 */

export const I = 14;

/** After the menu has closed (and given focus back): a dialog opened in the same click would close at once. */
export const later = (f: () => void) => () => void setTimeout(f, 0);

/** Groups joined by separators; empty ones left out. */
export function groups(...gs: (MenuEntry[] | undefined | null | false)[]): MenuEntry[] {
  const out: MenuEntry[] = [];
  for (const g of gs) {
    if (!g || !g.length) continue;
    if (out.length) out.push({ type: "separator" });
    out.push(...g);
  }
  return out;
}

/** A pick from the menu shows the details: the panel opens if it was collapsed. */
export const reveal = (id: string) => {
  useExplorer.getState().setDetailsOpen(true);
  showDetails(id);
};

export interface ElementMenuParts {
  /** The view's own actions (expand, pin, focus the call tree…). */
  own?: MenuEntry[];
  /** Uses ▸ / Used by ▸ (the diagram and the file tree while the diagram is shown). */
  relations?: MenuEntry[];
  /** Arranging on the diagram (tidy, unwrap). */
  arrange?: MenuEntry[];
  /** Anything else of the view's, before Copy (the file tree's routes). */
  extra?: MenuEntry[];
  /** Destructive, last (Remove from diagram); Delete file… is added after it where the element is a file. */
  destructive?: MenuEntry[];
  /** The selection the element is part of (Ask Claude about all of it). */
  selection?: string[];
  /** The instance on the live preview's page that was right-clicked (Edit props… edits that one). */
  instance?: number;
}

/** The element menu: `parts` slot into the shared groups. */
export function elementMenu(id: string, parts: ElementMenuParts = {}): MenuEntry[] {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s) return [];
  if (isFolder(id)) return groups(parts.own, parts.arrange, parts.extra, copyRevealGroup(id), [askClaude(id, parts.selection ?? [])], parts.destructive);
  const node = s.nodes[id];
  if (!node) return parts.own ?? [];
  return groups(
    navigateGroup(id),
    parts.own,
    // a page or API route: its backend requests (CT1)
    routeEndpointsGroup(id),
    // Debug (L1): a component on the live preview's page: Edit props… (a server one: Show live props)
    editPropsEntries(id, parts.instance),
    parts.relations,
    parts.arrange,
    parts.extra,
    // Tests (design §4): the element's file has tests
    node.kind !== "external" ? elementTestsGroup(node.filePath) : [],
    // Coverage (F15): an element whose file is in the shown run
    elementCoverageGroup(id),
    copyRevealGroup(id),
    node.kind !== "external" ? [askClaude(id, parts.selection ?? [])] : [],
    [...(parts.destructive ?? []), ...deleteEntry(id)],
  );
}

/** A page or API route: "Show endpoints (N)", its Call tree's Endpoints section. */
export function routeEndpointsGroup(id: string): MenuEntry[] {
  const st = useExplorer.getState();
  const s = st.snapshot;
  const r = s?.nodes[id]?.route;
  if (!s || !st.index || !r || (r.kind !== "page" && r.kind !== "api") || !(isServed(s.nodes[id]) || (r.files.page ?? r.files.route))) return [];
  if (isServed(s.nodes[id])) return [{ type: "item", value: "endpoints", label: "Show its calls and database fields", icon: <IconList size={I} />, onSelect: later(() => showEndpoints(id)) }];
  const n = routeEndpoints(s, st.index, id).endpoints.length;
  return [{ type: "item", value: "endpoints", label: `Show endpoints (${n})`, icon: <IconList size={I} />, onSelect: later(() => showEndpoints(id)) }];
}

/** A Copy ▸ submenu beside an entry that copies the text or the file itself (two "Copy" in one menu told nothing apart). */
export const COPY_REFERENCE = "Copy path or reference";
/** Relabels the menu's Copy ▸ when the menu also has a plain Copy. */
export function apartFromCopy(entries: MenuEntry[]): MenuEntry[] {
  if (!entries.some((e) => e.type === "item" && e.label === "Copy")) return entries;
  return entries.map((e) => (e.type === "submenu" && e.label === "Copy" ? { ...e, label: COPY_REFERENCE } : e));
}

/** Show details · Show code · Show file code · Show diff · Show file diff. */
export function navigateGroup(id: string): MenuEntry[] {
  const st = useExplorer.getState();
  const s = st.snapshot;
  const node = s?.nodes[id];
  if (!s || !node) return [];
  const file = node.moduleId && node.moduleId !== id ? s.nodes[node.moduleId] : undefined;
  const comparing = isComparison(s);
  const out: MenuEntry[] = [];
  if (node.kind !== "external") out.push({ type: "item", value: "details", label: "Show details", icon: <IconSelect size={I} />, onSelect: () => reveal(id) });
  if (hasCode(node)) out.push({ type: "item", value: "code", label: node.kind === "module" ? "Show file code" : "Show code", icon: <IconCode size={I} />, onSelect: later(() => st.showCode(id)) });
  // a route written in code: the line it's written on
  if (node.kind === "route" && node.loc) out.push({ type: "item", value: "code", label: "Show code", icon: <IconCode size={I} />, onSelect: later(() => openInView(id, "code")) });
  if (file && hasCode(file)) out.push({ type: "item", value: "file-code", label: "Show file code", icon: <IconFile size={I} />, hint: file.name, onSelect: later(() => st.showCode(file.id)) });
  if (comparing && hasCode(node) && changeOf(s, id)) out.push({ type: "item", value: "diff", label: "Show diff", icon: <IconCodeDiff size={I} />, onSelect: later(() => st.showCodeDiff(id)) });
  if (comparing && file && hasCode(file) && changeOf(s, file.id))
    out.push({ type: "item", value: "file-diff", label: "Show file diff", icon: <IconCodeDiff size={I} />, hint: file.name, onSelect: later(() => st.showCodeDiff(file.id)) });
  // a file's commits in the Git panel (F10)
  if (node.kind === "module" || node.file) out.push(...historyEntries(node.filePath));
  // on a branch: changed since master, compared where you are (lib/baseCompare.ts), or with another branch in All changes
  const base = useBaseCompare.getState();
  if (!comparing && base.base && base.changes.has(id)) {
    out.push({ type: "item", value: "compare-base", label: `Compare with ${base.base}`, icon: <IconDiff size={I} />, hint: keyHint("compareBase"), onSelect: later(() => toggleBaseCompare(id, whereOf(useExplorer.getState()))) });
    out.push({ type: "item", value: "compare-other", label: "Compare with another branch…", icon: <IconDiff size={I} />, onSelect: later(openCompareList) });
  }
  return out;
}

/** Copy ▸ · Show in ▸ · Reveal in Finder (desktop). */
export function copyRevealGroup(id: string): MenuEntry[] {
  const s = useExplorer.getState().snapshot;
  if (!s) return [];
  const out: MenuEntry[] = [];
  const copy = copySubmenu([id]);
  if (copy) out.push(copy);
  const showIn = showInSubmenu(id);
  if (showIn) out.push(showIn);
  const abs = absPathOf(s, id);
  if (abs && canRevealFiles()) out.push({ type: "item", value: "reveal-os", label: REVEAL_LABEL, icon: <IconRevealFile size={I} />, onSelect: () => void revealFile(abs).catch((e: Error) => useExplorer.getState().notify(e.message)) });
  return out;
}

/** Delete file… for a file of the working tree (asks first, listing what uses it). */
export function deleteEntry(id: string): MenuEntry[] {
  if (!canDelete(id)) return [];
  return [{ type: "item", value: "delete", label: "Delete file…", icon: <IconTrash size={I} />, onSelect: later(() => askDelete(id)) }];
}

/** "Ask Claude about this": the element (or the whole selection it's part of) attached to the next message. */
export function askClaude(id: string, selection: string[]): MenuEntry {
  const ids = selection.length > 1 && selection.includes(id) ? selection : [id];
  return { type: "item", value: "ask-claude", label: ids.length > 1 ? `Ask Claude about ${ids.length} selected` : "Ask Claude about this", icon: <IconAgent size={I} />, onSelect: () => useAgent.getState().attach(ids) };
}

// ─── Copy ▸ ─────────────────────────────────────────────────────────────────────────────────────

const relPathOf = (s: Snapshot, id: string): string | undefined => (isFolder(id) ? folderPath(id) : s.nodes[id]?.filePath || undefined);
function absPathOf(s: Snapshot, id: string): string | undefined {
  if (isFolder(id)) return `${s.rootDir.replace(/\/$/, "")}/${folderPath(id)}`.replace(/\/$/, "");
  const n = s.nodes[id];
  return n?.absPath ?? (n?.filePath ? `${s.rootDir.replace(/\/$/, "")}/${n.filePath}` : undefined);
}
const nameOf = (s: Snapshot, id: string) => (isFolder(id) ? folderPath(id).split("/").filter(Boolean).pop() ?? folderPath(id) : s.nodes[id]?.name);

/** `import { Name } from "./src/lib/name"` for an exported declaration (the path from the project's root). */
export function importStatement(n: GraphNode): string | undefined {
  if (n.kind === "module" || n.kind === "external" || n.kind === "route" || !n.filePath) return undefined;
  const names = n.exportNames ?? [];
  if (!names.length) return undefined;
  const from = `./${n.filePath.replace(/\.(tsx?|jsx?|mts|cts|mjs|cjs)$/, "").replace(/\/index$/, "")}`;
  const typeOnly = n.kind === "type" ? "type " : "";
  if (names.includes("default")) return `import ${typeOnly}${n.name} from "${from}";`;
  const named = names.includes(n.name) ? n.name : names[0]!;
  return `import ${typeOnly}{ ${named} } from "${from}";`;
}

/** Copies text, and says so. */
export function copyText(text: string, what: string) {
  void windowInUse()
    .navigator.clipboard?.writeText(text)
    .then(() => useExplorer.getState().notify(`Copied ${what}`))
    .catch(() => useExplorer.getState().notify(`Couldn't copy ${what}`));
}

/**
 * JetBrains' Copy Path/Reference…, DevTools' Copy ▸: the name, the paths, path:line and the import,
 * for one element or each of several (one per line).
 */
export function copySubmenu(ids: string[]): MenuEntry | undefined {
  const s = useExplorer.getState().snapshot;
  if (!s || !ids.length) return undefined;
  const many = ids.length > 1;
  const each = (f: (id: string) => string | undefined) => ids.map(f).filter((x): x is string => !!x);
  const names = each((id) => nameOf(s, id));
  const rels = each((id) => relPathOf(s, id));
  const abss = each((id) => absPathOf(s, id));
  const lines = each((id) => {
    const n = s.nodes[id];
    return n?.filePath && n.kind !== "module" && n.loc ? `${n.filePath}:${n.loc.line}` : undefined;
  });
  const imports = each((id) => (s.nodes[id] ? importStatement(s.nodes[id]!) : undefined));
  const entries: MenuEntry[] = [];
  const item = (value: string, label: string, list: string[], what: string) => {
    if (list.length) entries.push({ type: "item", value: `copy:${value}`, label, hint: many ? `${list.length}` : undefined, onSelect: () => copyText(list.join("\n"), many ? `${list.length} ${what}s` : what) });
  };
  item("name", many ? "Names" : "Name", names, "name");
  item("rel", many ? "Relative paths" : "Relative path", rels, "relative path");
  item("abs", many ? "Absolute paths" : "Absolute path", abss, "path");
  item("line", "Path:line", lines, "path and line");
  item("import", many ? "Import statements" : "Import statement", imports, "import");
  if (!entries.length) return undefined;
  return { type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries };
}

// ─── Show in ▸ ──────────────────────────────────────────────────────────────────────────────────

/** The element in the project tree: shown (its details) and its row revealed. */
export function revealInProjectTree(id: string) {
  const st = useExplorer.getState();
  if (diagramOpen(st) && st.graph.elements.some((e) => e.id === id)) st.select(id);
  else {
    st.select(undefined);
    st.inspect(id);
  }
  revealInTree();
}

/**
 * JetBrains' Select In…, VS Code's Reveal in Explorer: the other main views (not the one on screen,
 * nor Live preview, which shows the running app, not an element), Code only for one with a file, and
 * the project tree.
 */
export function showInSubmenu(id: string): MenuEntry | undefined {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s) return undefined;
  const node = s.nodes[id];
  const folder = isFolder(id);
  if (!folder && (!node || node.kind === "external")) return undefined;
  const entries: MenuEntry[] = [];
  // (the view worked in is left out: the Diagram's panel, else the editor's view of its file)
  const inFront = diagramShown(st) ? "diagram" : st.viewMode;
  if (!folder)
    for (const v of VIEWS) {
      if (v.value === inFront || v.value === "preview" || (v.value === "code" && !node!.filePath)) continue;
      entries.push({ type: "item", value: `view:${v.value}`, label: v.label, icon: v.icon, onSelect: later(() => openInView(id, v.value)) });
    }
  if (folder && !diagramShown(st))
    entries.push({ type: "item", value: "view:diagram", label: "Diagram", icon: VIEWS.find((v) => v.value === "diagram")?.icon, onSelect: later(() => openInView(id, "diagram")) });
  entries.push({ type: "item", value: "project-tree", label: "Project tree", icon: <IconFolderTree size={I} />, onSelect: later(() => revealInProjectTree(id)) });
  return { type: "submenu", value: "show-in", label: "Show in", icon: <IconViewOptions size={I} />, entries };
}
