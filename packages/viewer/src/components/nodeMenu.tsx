import type { Edge, EdgeKind, Snapshot } from "@pervidere/schema";
import { lensSubmenu } from "./coverage/coverageMenus.tsx";
import type { MenuEntry } from "@pervidere/design-system";
import type { ReactNode } from "react";
import {
  IconArrowDown,
  IconClear,
  IconCode,
  IconCodeDiff,
  IconFilter,
  IconFit,
  IconHide,
  IconMinimap,
  IconRedo,
  IconSelect,
  IconUndo,
  IconPlus,
  IconClose,
  IconArrowUp,
  IconChevronsDown,
  IconChevronsUp,
  IconRenderedBy,
  IconFocus,
  IconFolder,
  IconFile,
  IconFolderTree,
  IconFolderUp,
  IconInvokes,
  IconRenders,
  IconRenderTree,
  IconRouteChain,
  IconRemove,
  IconLayout,
  IconRelations,
  IconUnwrap,
} from "@pervidere/design-system/icons";
import { FOLDER_PREFIX, isFolder, routeChain, routeOf } from "../graph/drawn.ts";
import { folderContents, folderExpansion, folderPath, foldersAbove, parentFolders } from "../graph/folder.ts";
import { isFiltered } from "../graph/packages.ts";
import { downKinds, EDGE_GROUP_OF, EDGE_GROUPS, hasUndrawn, INVOKES, reachable, type EdgeKinds } from "../graph/relations.ts";
import { hasCode } from "../lib/nodeDiff.ts";
import { fileOf } from "../lib/diff.ts";
import { nodeIcon } from "../lib/kinds.tsx";
import { displayName } from "../lib/displayName.ts";
import { relationFilterOf, useExplorer } from "../store.ts";
import { keyHint } from "../lib/keymap.ts";
import { askClaude, copySubmenu, elementMenu } from "./menus/elementMenu.tsx";
import { keyOf } from "../lib/fileViewMenus.ts";
import { groups, later } from "./menus/menuParts.ts";
import { showNodeCode } from "../lib/codeEditor.ts";
import { routesEntry } from "./routesMenu.tsx";

/** Each relation, read both ways: what the node points at, and what points at it. */
const RELATIONS: { kinds: EdgeKind[]; out: string; in: string }[] = [
  { kinds: ["imports"], out: "Imports", in: "Imported by" },
  { kinds: ["declares"], out: "Declares", in: "Declared in" },
  { kinds: ["renders"], out: "Components it renders", in: "Components rendering it" },
  { kinds: ["usesHook"], out: "Uses hooks", in: "Hook used by" },
  { kinds: ["invokes", "invokesAction"], out: "Functions it calls", in: "Invoked by" },
  { kinds: ["usesType"], out: "Uses types", in: "Type used by" },
  { kinds: ["navigates"], out: "Navigates to", in: "Navigated to from" },
  { kinds: ["fetches"], out: "Calls APIs", in: "API called by" },
  { kinds: ["revalidates"], out: "Revalidates", in: "Revalidated by" },
  { kinds: ["runsBefore"], out: "Runs before routes", in: "Middleware" },
  { kinds: ["invalidates"], out: "Invalidates caches", in: "Invalidated by" },
  { kinds: ["routeFile"], out: "Route files", in: "Route" },
  { kinds: ["routeChild"], out: "Nested routes", in: "Parent route" },
];

export { askClaude };

/** Items listed per submenu before "Show all" is the way to get the rest. */
const MAX_ITEMS = 60;
const I = 14;

function relationMenu(label: string, edges: Edge[], side: "from" | "to", anchor: string, s: Snapshot, onCanvas: Set<string>): MenuEntry | null {
  const ids = [...new Set(edges.map((e) => e[side]))].filter((id) => s.nodes[id]);
  if (!ids.length) return null;
  const { addNodes, requestAdd } = useExplorer.getState();
  const missing = ids.filter((id) => !onCanvas.has(id));
  ids.sort((a, b) => Number(onCanvas.has(a)) - Number(onCanvas.has(b)) || displayName(s.nodes[a]!).localeCompare(displayName(s.nodes[b]!)));
  const items: MenuEntry[] = ids.slice(0, MAX_ITEMS).map((id) => {
    const n = s.nodes[id]!;
    const Icon = nodeIcon(n);
    return {
      type: "item",
      value: `${label}:${id}`,
      label: displayName(n),
      icon: <Icon size={I} />,
      hint: onCanvas.has(id) ? "✓ shown" : n.kind === "external" ? "library" : n.filePath.split("/").slice(-2, -1)[0] ?? "",
      onSelect: () => addNodes([id], { anchor, select: id }),
    };
  });
  return {
    type: "submenu",
    value: label,
    label,
    icon: <IconRelations size={I} />,
    hint: `${ids.length}`,
    entries: [
      {
        type: "item",
        value: `${label}:all`,
        label: missing.length ? `Show all (${missing.length} not shown)` : "All shown",
        disabled: !missing.length,
        onSelect: () => requestAdd(missing, `${label} (${displayName(s.nodes[anchor]!)})`, anchor),
      },
      { type: "separator" },
      ...items,
      ...(ids.length > MAX_ITEMS ? [{ type: "label" as const, label: `…and ${ids.length - MAX_ITEMS} more (use Show all)` }] : []),
    ],
  };
}

/** The diagram's right-click menu for an element, a folder, or the selection it's part of. */
export function nodeMenuEntries(id: string): MenuEntry[] {
  const st = useExplorer.getState();
  if (!st.snapshot || !st.index) return [];
  if (st.selection.length > 1 && st.selection.includes(id)) return multiMenuEntries(st.selection);
  const holds = st.graph.elements.some((e) => e.parent === id);
  const remove: MenuEntry = { type: "item", value: "hide", label: holds ? "Remove with contents" : "Remove from diagram", icon: <IconRemove size={I} />, hint: keyHint("remove"), onSelect: () => st.hideNode(id) };
  const unwrap: MenuEntry[] = holds && (isFolder(id) || st.snapshot.nodes[id]?.kind === "module") ? [{ type: "item", value: "hide-only", label: "Unwrap (keep contents)", icon: <IconUnwrap size={I} />, onSelect: () => st.hideNode(id, { keepContents: true }) }] : [];
  // a file's rows have their fixed order: nothing to tidy
  const tidy: MenuEntry[] = holds && st.snapshot.nodes[id]?.kind !== "module" ? [{ type: "item", value: "tidy", label: "Tidy up inside", icon: <IconLayout size={I} />, onSelect: () => void st.arrange(id) }] : [];
  if (isFolder(id)) return elementMenu(id, { own: folderOwn(id, true), arrange: [...tidy, ...unwrap], destructive: [remove], selection: st.selection });
  return elementMenu(id, { own: diagramOwn(id, true), relations: relationsGroup(id), arrange: [...tidy, ...unwrap], destructive: [remove], selection: st.selection });
}

/**
 * Right-click inside a selection of several (VS Code's Explorer, JetBrains' Project view): what
 * applies to all of them at once.
 */
export function multiMenuEntries(ids: string[]): MenuEntry[] {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s) return [];
  const real = ids.filter((x) => s.nodes[x]);
  const each = (f: (x: string) => void) => () => real.forEach(f);
  return groups(
    [{ type: "item", value: "center", label: "Fit selection", icon: <IconFocus size={I} />, onSelect: () => st.addNodes([], { fit: true, fitTo: ids }) }],
    real.length
      ? [
          { type: "item", value: "parents", label: "Show parents of each", icon: <IconArrowUp size={I} />, onSelect: each((x) => st.expand(x, "parents", false)) },
          { type: "item", value: "children", label: "Show children of each", icon: <IconArrowDown size={I} />, onSelect: each((x) => st.expand(x, "children", false, downKinds(s.nodes[x]?.kind))) },
        ]
      : [],
    [copySubmenu(ids)].filter((x): x is MenuEntry => !!x),
    [askClaude(ids[0]!, ids)],
    [{ type: "item", value: "hide-selected", label: `Remove ${ids.length} from diagram`, icon: <IconRemove size={I} />, hint: keyHint("remove"), onSelect: () => st.hideNodes(ids) }],
  );
}

/** A folder's own actions: centre it, its parents, what it holds. */
export function folderOwn(id: string, onDiagram: boolean): MenuEntry[] {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s) return [];
  const path = folderPath(id);
  const drawnNow = new Set(st.graph.elements.map((e) => e.id));
  return [
    ...(onDiagram ? [{ type: "item", value: "center", label: "Center", icon: <IconFocus size={I} />, onSelect: () => st.addNodes([], { focus: id }) } satisfies MenuEntry] : []),
    {
      type: "item",
      value: "parent",
      label: "Show parent folder",
      icon: <IconFolderUp size={I} />,
      disabled: !parentFolders(id, false).some((x) => !drawnNow.has(x)),
      onSelect: () => st.showParentFolders(id, false),
    },
    {
      type: "item",
      value: "parents",
      label: "Show parent folders up to the root",
      icon: <IconFolderTree size={I} />,
      disabled: parentFolders(id, true).filter((x) => !drawnNow.has(x)).length < 2,
      onSelect: () => st.showParentFolders(id, true),
    },
    countedItem("files", "Show files inside", <IconArrowDown size={I} />, folderExpansion(s, path, false), drawnNow, () => st.expandFolder(id, false)),
    countedItem("all", "Show everything inside", <IconChevronsDown size={I} />, folderExpansion(s, path, true), drawnNow, () => st.expandFolder(id, true)),
    ...subfolderMenu(id, path, drawnNow),
  ];
}

/**
 * The diagram's own actions for an element: centre it (when it's there), its route chain, parents and
 * children (one level, or all the way), its file and folders, what it invokes.
 */
export function diagramOwn(id: string, onDiagram: boolean): MenuEntry[] {
  const st = useExplorer.getState();
  const { snapshot: s, index } = st;
  const node = s?.nodes[id];
  if (!s || !index || !node) return [];
  const { expand, addNodes } = st;
  const entries: MenuEntry[] = [];
  const drawnNow = new Set(st.graph.elements.map((e) => e.id));
  if (onDiagram) entries.push({ type: "item", value: "center", label: "Center", icon: <IconFocus size={I} />, onSelect: () => addNodes([id], { focus: id }) });
  const rf = relationFilterOf(st);
  const can = (dir: "parents" | "children", deep: boolean, only?: EdgeKinds) => hasUndrawn(s, index, id, dir, deep, rf, drawnNow, only);
  const isComponent = node.kind === "component";
  const down = downKinds(node.kind);
  const route = routeOf(s, id);
  if (route)
    entries.push({
      type: "item",
      value: "routeChain",
      label: "Show route chain",
      icon: <IconRouteChain size={I} />,
      hint: s.nodes[route]!.route!.url,
      disabled: !routeChain(s, route).some((x) => !drawnNow.has(x)),
      onSelect: () => st.showRouteChain(id),
    });
  entries.push({ type: "item", value: "parents", label: isComponent ? "Rendered by" : "Show parents", icon: isComponent ? <IconRenderedBy size={I} /> : <IconArrowUp size={I} />, disabled: !can("parents", false), onSelect: () => expand(id, "parents", false) });
  entries.push(
    countedItem("parents-all", isComponent ? "Rendered by, up to the route" : "Show parents up to the root", <IconChevronsUp size={I} />, reachable(s, index, id, "parents", true, rf), drawnNow, () => expand(id, "parents", true)),
  );
  entries.push({ type: "item", value: "children", label: isComponent ? "Renders" : "Show children", icon: isComponent ? <IconRenders size={I} /> : <IconArrowDown size={I} />, disabled: !can("children", false, down), onSelect: () => expand(id, "children", false, down) });
  entries.push(
    countedItem(
      "children-all",
      isComponent ? "Show render tree" : "Show children down to the leaves",
      isComponent ? <IconRenderTree size={I} /> : <IconChevronsDown size={I} />,
      reachable(s, index, id, "children", true, rf, down),
      drawnNow,
      () => expand(id, "children", true, down),
    ),
  );
  if (isComponent && (index.out.get(id) ?? []).some((e) => INVOKES.includes(e.kind)))
    entries.push({ type: "item", value: "invokes", label: "Invokes", icon: <IconInvokes size={I} />, disabled: !can("children", false, INVOKES), onSelect: () => expand(id, "children", false, INVOKES) });
  const file = fileOf(s, id);
  if (file)
    entries.push(
      drawnNow.has(file)
        ? { type: "item", value: "file", label: "Go to its file", icon: <IconFile size={I} />, hint: s.nodes[file]!.name, onSelect: () => addNodes([], { focus: file }) }
        : { type: "item", value: "file", label: "Show its file", icon: <IconFile size={I} />, hint: s.nodes[file]!.name, onSelect: () => addNodes([file, id], { anchor: id, select: id, focus: file }) },
    );
  if (node.kind === "module") {
    const own = foldersAbove(s, id, false)[0];
    const above = foldersAbove(s, id, true).filter((x) => !drawnNow.has(x));
    if (own) {
      entries.push(
        drawnNow.has(own)
          ? { type: "item", value: "folder", label: "Go to its folder", icon: <IconFolderUp size={I} />, hint: folderPath(own), onSelect: () => addNodes([], { focus: own }) }
          : { type: "item", value: "folder", label: "Show its folder", icon: <IconFolderUp size={I} />, hint: folderPath(own), onSelect: () => st.showParentFolders(id, false) },
      );
      entries.push({ type: "item", value: "folders-all", label: "Show its folders up to the root", icon: <IconFolderTree size={I} />, disabled: above.length < 2, onSelect: () => st.showParentFolders(id, true) });
    }
  }
  return entries;
}

/**
 * Uses ▸ / Used by ▸: each relation, read both ways, a submenu per kind (show all, or one by one).
 * Libraries hidden by the filter stay hidden.
 */
export function relationsGroup(id: string): MenuEntry[] {
  const st = useExplorer.getState();
  const { snapshot: s, index } = st;
  const node = s?.nodes[id];
  if (!s || !index || !node) return [];
  const { libraries } = relationFilterOf(st);
  const onCanvas = new Set(st.graph.elements.map((e) => e.id));
  const keep = (other: string) => !isFiltered(s.nodes[other], libraries);
  const uses: MenuEntry[] = [];
  const usedBy: MenuEntry[] = [];
  // Declarations don't import themselves: their file does. Show the file's imports, and who imports
  // this declaration specifically (importers naming its export, or the whole module via `* as`).
  if (node.kind !== "module" && node.kind !== "external" && node.moduleId) {
    const names = node.exportNames ?? [];
    const namesIt = (e: { specifiers?: string[] }) => (e.specifiers ?? []).some((sp) => sp.startsWith("* as ") || names.some((n) => sp === n || sp.startsWith(`${n} as `)));
    const fileImports = (index.out.get(node.moduleId) ?? []).filter((e) => e.kind === "imports" && keep(e.to));
    const importedBy = names.length ? (index.in.get(node.moduleId) ?? []).filter((e) => e.kind === "imports" && keep(e.from) && namesIt(e)) : [];
    const a = relationMenu("Imports (its file)", fileImports, "to", id, s, onCanvas);
    const b = relationMenu("Imported by", importedBy, "from", id, s, onCanvas);
    if (a) uses.push(a);
    if (b) usedBy.push(b);
  }
  for (const r of RELATIONS) {
    const out = (index.out.get(id) ?? []).filter((e) => r.kinds.includes(e.kind) && keep(e.to));
    const inc = (index.in.get(id) ?? []).filter((e) => r.kinds.includes(e.kind) && keep(e.from));
    const a = relationMenu(r.out, out, "to", id, s, onCanvas);
    const b = relationMenu(r.in, inc, "from", id, s, onCanvas);
    if (a) uses.push(a);
    if (b) usedBy.push(b);
  }
  const total = (list: MenuEntry[]) => list.reduce((n, e) => n + (e.type === "submenu" ? Number(e.hint) || 0 : 0), 0);
  const out: MenuEntry[] = [];
  if (uses.length) out.push({ type: "submenu", value: "uses", label: "Uses", icon: <IconRelations size={I} />, hint: `${total(uses)}`, entries: uses });
  if (usedBy.length) out.push({ type: "submenu", value: "used-by", label: "Used by", icon: <IconRelations size={I} />, hint: `${total(usedBy)}`, entries: usedBy });
  return out;
}

/** A folder's "Subfolders" submenu: add all of them, or any one (as folders on the diagram). */
function subfolderMenu(id: string, path: string, drawn: ReadonlySet<string>): MenuEntry[] {
  const st = useExplorer.getState();
  if (!st.snapshot) return [];
  const subs = folderContents(st.snapshot, path).subfolders;
  if (!subs.length) return [];
  const missing = subs.filter((f) => !drawn.has(`${FOLDER_PREFIX}${f.path}`)).map((f) => `${FOLDER_PREFIX}${f.path}`);
  return [
    {
      type: "submenu",
      value: "subfolders",
      label: "Subfolders",
      icon: <IconFolder size={I} />,
      hint: `${subs.length}`,
      entries: [
        {
          type: "item",
          value: "subfolders:all",
          label: missing.length ? `Add all (${missing.length} not shown)` : "All shown",
          disabled: !missing.length,
          onSelect: () => st.requestAdd(missing, `The subfolders of ${path}`, id),
        },
        { type: "separator" },
        ...subs.map(
          (f): MenuEntry => ({
            type: "item",
            value: `subfolders:${f.path}`,
            label: f.name,
            icon: <IconFolder size={I} />,
            hint: drawn.has(`${FOLDER_PREFIX}${f.path}`) ? "✓ shown" : `${f.count}`,
            onSelect: () => st.addNodes([`${FOLDER_PREFIX}${f.path}`], { anchor: id }),
          }),
        ),
      ],
    },
  ];
}

/**
 * A batch add ("up to the root", "everything inside"…) with how many it would add as its hint;
 * past the confirmation limit the hint says it will ask first. Disabled when it would add nothing.
 */
function countedItem(value: string, label: string, icon: ReactNode, ids: string[], drawn: ReadonlySet<string>, onSelect: () => void): MenuEntry {
  const fresh = ids.filter((x) => !drawn.has(x)).length;
  const asks = fresh > useExplorer.getState().confirmAbove;
  return { type: "item", value, label, icon, hint: fresh ? `${asks ? "⚠ " : ""}${fresh}` : undefined, disabled: !fresh, onSelect };
}

/**
 * A right-click on the empty diagram (every IDE gives the container a menu): fit, re-layout, select
 * all, the routes, undo / redo, the minimap, and clearing it last.
 */
export function paneMenuEntries(opts: { add: () => void; fit: () => void; minimap: boolean; setMinimap: (on: boolean) => void }): MenuEntry[] {
  const st = useExplorer.getState();
  const has = st.graph.elements.length > 0;
  const routes = routesEntry(false);
  const add: MenuEntry = { type: "item", value: "add-elements", label: "Add elements…", icon: <IconPlus size={I} />, hint: "Space", onSelect: later(opts.add) };
  // nothing on it: what fills it, first the diagram it had last time
  if (!has)
    return groups(
      st.lastDiagram && [{ type: "item", value: "bring-back", label: "Bring back last diagram", icon: <IconUndo size={I} />, hint: keyHint("undo"), onSelect: () => st.bringBackDiagram() }],
      [add, ...(routes ? [routes] : [])],
      [{ type: "item", value: "redo", label: "Redo a diagram change", icon: <IconRedo size={I} />, hint: keyHint("redo"), disabled: !st.future.length, onSelect: () => st.redo() }],
      [{ type: "item", value: "close", label: "Close the Diagram", icon: <IconClose size={I} />, hint: keyOf("diagram"), onSelect: () => st.setPanel("diagram", false) }],
    );
  return groups(
    [add],
    [
      { type: "item", value: "fit", label: "Fit everything", icon: <IconFit size={I} />, disabled: !has, onSelect: opts.fit },
      { type: "item", value: "relayout", label: "Re-layout everything", icon: <IconLayout size={I} />, disabled: !has, onSelect: () => st.relayout() },
      { type: "item", value: "select-all", label: "Select all", icon: <IconSelect size={I} />, hint: keyHint("selectAll"), disabled: !has, onSelect: () => st.selectMany(st.graph.elements.map((e) => e.id)) },
    ],
    routes ? [routes] : [],
    [
      { type: "item", value: "undo", label: "Undo a diagram change", icon: <IconUndo size={I} />, hint: keyHint("undo"), disabled: !st.past.length, onSelect: () => st.undo() },
      { type: "item", value: "redo", label: "Redo a diagram change", icon: <IconRedo size={I} />, hint: keyHint("redo"), disabled: !st.future.length, onSelect: () => st.redo() },
    ],
    [
      { type: "item", value: "minimap", label: opts.minimap ? "Hide minimap" : "Show minimap", icon: <IconMinimap size={I} />, onSelect: () => opts.setMinimap(!opts.minimap) },
      ...(st.snapshot?.diff ? [{ type: "item", value: "tip-diff", label: st.diffCode ? "Hide diff in tooltips" : "Show diff in tooltips", icon: <IconCodeDiff size={I} />, onSelect: () => st.setDiffCode(!st.diffCode) } satisfies MenuEntry] : []),
      lensSubmenu(),
    ],
    [{ type: "item", value: "clear", label: "Clear diagram", icon: <IconClear size={I} />, disabled: !has, onSelect: () => st.clear() }],
  );
}

/**
 * A relation's line: where it happens in the code, its two ends, and its kind shown alone or hidden
 * (the Relations filter, as the status bar's).
 */
export function edgeMenuEntries(e: Edge): MenuEntry[] {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s) return [];
  const from = s.nodes[e.from];
  const to = s.nodes[e.to];
  const group = EDGE_GROUP_OF[e.kind];
  const label = EDGE_GROUPS.find((g) => g.group === group)?.label ?? group;
  const others = EDGE_GROUPS.filter((g) => g.group !== group && st.enabled[g.group]);
  return groups(
    [
      ...(e.line && from && hasCode(from) ? [{ type: "item", value: "line", label: "Show where it happens", icon: <IconCode size={I} />, hint: `:${e.line}`, onSelect: () => setTimeout(() => showNodeCode(e.from, e.line), 0) } satisfies MenuEntry] : []),
      { type: "item", value: "from", label: `Go to ${from ? displayName(from) : "source"}`, icon: <IconArrowUp size={I} />, onSelect: () => st.addNodes([], { focus: e.from }) },
      { type: "item", value: "to", label: `Go to ${to ? displayName(to) : "target"}`, icon: <IconArrowDown size={I} />, onSelect: () => st.addNodes([], { focus: e.to }) },
      { type: "item", value: "ends", label: "Select both ends", icon: <IconSelect size={I} />, onSelect: () => st.selectMany([e.from, e.to]) },
    ],
    [
      { type: "item", value: "only", label: `Show only ${label}`, icon: <IconFilter size={I} />, disabled: !others.length, onSelect: () => others.forEach((g) => st.toggleGroup(g.group)) },
      { type: "item", value: "hide-kind", label: `Hide ${label}`, icon: <IconHide size={I} />, onSelect: () => st.toggleGroup(group) },
    ],
  );
}
