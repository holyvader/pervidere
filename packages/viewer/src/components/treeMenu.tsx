import type { MenuEntry } from "@pervidere/design-system";
import { historyEntries } from "./menus/historyMenu.tsx";
import { IconFocus, IconModule, IconPlus, IconRoute } from "@pervidere/design-system/icons";
import { isFolder } from "../graph/drawn.ts";
import { impactOf } from "../graph/impact.ts";
import type { Snapshot } from "@pervidere/schema";
import type { TreeNode } from "../graph/tree.ts";
import { fileTargetOf } from "../lib/fileOps.ts";
import { deletePathEntry, fileActionEntries, plainRowMenu } from "./menus/fileTreeMenu.tsx";
import { useExplorer, diagramOpen } from "../store.ts";
import { diagramOwn, folderOwn, relationsGroup } from "./nodeMenu.tsx";
import { apartFromCopy, elementMenu } from "./menus/elementMenu.tsx";
import { pinEntry } from "./views/viewMenu.tsx";

const I = 14;

/**
 * A file-tree row's right-click menu. An element (a scanned file, a declaration, a route, a library):
 * the shared element menu (menus/elementMenu.tsx) with the main view's own group (the diagram: add it
 * or go to it, its parents / children / folders, Uses ▸ / Used by ▸). A file or folder of the
 * project, scanned or not: the file actions too (new, cut / copy / paste, duplicate, rename, delete,
 * Copy ▸ paths, Reveal in Finder). The routes only where they belong (a route, a route's file, a
 * folder holding routes) and only while the diagram is the main view.
 */
export function treeMenuEntries(n: TreeNode, changesView: boolean): MenuEntry[] {
  const id = n.id ?? (n.kind === "folder" ? n.key : undefined);
  const routes = routesFor(n, changesView);
  const target = fileTargetOf(n);
  if (!id || (!useExplorer.getState().snapshot?.nodes[id] && !isFolder(id))) {
    if (target) return plainRowMenu(target, routes ? [routes] : undefined);
    return routes ? [routes] : [];
  }
  // a folder's commits (F10; a file's come with the element menu's navigate group)
  const files = target ? [...(target.folder ? historyEntries(target.path, { folder: true }) : []), ...fileActionEntries(target)] : [];
  // a scanned file has Delete file… (it lists what uses it); a folder: Delete folder…
  const destructive = target?.folder ? deletePathEntry(target) : [];
  return apartFromCopy(elementMenuFor(id, routes, { files, destructive }));
}

/** The routes entry where it belongs: a route row or the Routes group, a route's file, a folder holding routes; only on the diagram. */
export function routesFor(n: TreeNode, changesView: boolean): MenuEntry | null {
  const st = useExplorer.getState();
  if (!diagramOpen(st) || !st.snapshot) return null;
  const s = st.snapshot;
  if (n.kind === "routes" || n.kind === "route") return routesEntry(changesView);
  const files = routeFiles(s);
  if (n.kind === "folder") {
    const dir = n.path ? `${n.path}/` : "";
    const inside = Object.values(s.nodes).filter((r) => r.kind === "route" && Object.values(r.route?.files ?? {}).some((m) => !!m && (s.nodes[m]?.filePath ?? "").startsWith(dir)));
    if (!inside.length) return null;
    if (!dir) return routesEntry(changesView);
    return routesInFolder(inside.map((r) => r.id), n.path);
  }
  const fileId = n.kind === "file" ? n.id : n.file ? (n.id ? (s.nodes[n.id]?.moduleId ?? n.id) : undefined) : undefined;
  return fileId && files.has(fileId) ? routesEntry(changesView) : null;
}

/** Module ids that are some route's page / layout / route.ts… */
function routeFiles(s: Snapshot): Set<string> {
  const out = new Set<string>();
  for (const n of Object.values(s.nodes)) if (n.kind === "route") for (const m of Object.values(n.route?.files ?? {})) if (m) out.add(m);
  return out;
}

/** "Show the routes in this folder" (app/blog → its routes). */
function routesInFolder(ids: string[], dir: string): MenuEntry {
  const st = useExplorer.getState();
  const drawn = new Set(st.graph.elements.map((e) => e.id));
  const fresh = ids.filter((x) => !drawn.has(x));
  return {
    type: "item",
    value: "routes-folder",
    label: "Show the routes in this folder",
    icon: <IconRoute size={I} />,
    hint: `${fresh.length} of ${ids.length}`,
    disabled: !fresh.length,
    onSelect: () => st.requestAdd(fresh, `The routes in ${dir}`),
  };
}

/**
 * An element's menu wherever it's shown outside the diagram itself (a tree row, a link in the
 * details, a breadcrumb, a mention), by the main view.
 */
export function elementMenuFor(id: string, routes?: MenuEntry | null, file: { files?: MenuEntry[]; destructive?: MenuEntry[] } = {}): MenuEntry[] {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s) return [];
  const extra = [...(file.files ?? []), ...(routes ? [{ type: "separator" } as MenuEntry, routes] : [])];
  if (!diagramOpen(st)) {
    if (!s.nodes[id] && !isFolder(id)) return [];
    const pin = pinEntry(id);
    return elementMenu(id, { own: pin ? [pin] : [], extra: tidy(extra), destructive: file.destructive });
  }
  const onDiagram = st.graph.elements.some((e) => e.id === id);
  const node = s.nodes[id];
  const own: MenuEntry[] = [];
  if (onDiagram) own.push({ type: "item", value: "reveal", label: "Go to on diagram", icon: <IconFocus size={I} />, onSelect: () => st.addNodes([id], { select: id, focus: id }) });
  else {
    own.push({ type: "item", value: "add", label: "Add to diagram", icon: <IconPlus size={I} />, onSelect: () => st.addNodes([id], { select: id, focus: id }) });
    // a declaration: with the file it's in, as a row of that file (already so with Settings → "Add with their file")
    const file = node && node.kind !== "module" && !node.file && !st.addWithFile ? node.moduleId : undefined;
    if (file && s.nodes[file]) own.push({ type: "item", value: "add-file", label: "Add with its file", icon: <IconModule size={I} />, hint: s.nodes[file]!.name, onSelect: () => st.addNodes([file, id], { select: id, focus: id }) });
  }
  own.push(...(isFolder(id) ? folderOwn(id, false) : diagramOwn(id, false)));
  return elementMenu(id, { own, relations: isFolder(id) ? undefined : relationsGroup(id), extra: tidy(extra), destructive: file.destructive });
}

/** No separator at the start or end of a group. */
const tidy = (es: MenuEntry[]) => {
  const out = [...es];
  while (out[0]?.type === "separator") out.shift();
  while (out.at(-1)?.type === "separator") out.pop();
  return out.length ? out : undefined;
};

/** "Show all routes" (Files view), or "Show the routes this diff affects" (Changes view); asks first when many. */
export function routesEntry(changesView: boolean): MenuEntry | null {
  const st = useExplorer.getState();
  const { snapshot: s, index } = st;
  if (!s || !index) return null;
  const all = Object.values(s.nodes).filter((n) => n.kind === "route").map((n) => n.id);
  if (!all.length) return null;
  const drawn = new Set(st.graph.elements.map((e) => e.id));
  if (changesView && s.diff) {
    const affected = impactOf(s, index).routes.map((r) => r.id);
    const fresh = affected.filter((x) => !drawn.has(x));
    return {
      type: "item",
      value: "routes-affected",
      label: affected.length ? "Show the routes this diff affects" : "No route is affected",
      icon: <IconRoute size={I} />,
      hint: affected.length ? `${fresh.length} of ${affected.length}` : undefined,
      disabled: !fresh.length,
      onSelect: () => st.requestAdd(fresh, "The routes this diff affects"),
    };
  }
  const fresh = all.filter((x) => !drawn.has(x));
  return {
    type: "item",
    value: "routes-all",
    label: "Show all routes",
    icon: <IconRoute size={I} />,
    hint: `${fresh.length} of ${all.length}`,
    disabled: !fresh.length,
    onSelect: () => st.requestAdd(fresh, "All routes"),
  };
}
