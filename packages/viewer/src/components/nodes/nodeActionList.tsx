import {
  IconArrowDown,
  IconArrowUp,
  IconChevronsDown,
  IconChevronsUp,
  IconFile,
  IconFolderTree,
  IconFolderUp,
  IconInvokes,
  IconLayout,
  IconRenderedBy,
  IconRenders,
  IconRenderTree,
  IconRouteChain,
  IconUnwrap,
} from "@pervidere/design-system/icons";
import type { ReactNode } from "react";
import { downKinds, INVOKES } from "../../graph/relations.ts";
import { useExplorer } from "../../store.ts";
import type { ElementNodeData } from "./types.ts";

const I = 12;

/** One of a node's actions (expand, tidy up, remove only the file…): drawn in the details panel. */
export interface NodeAction {
  label: string;
  icon: ReactNode;
  run: () => void;
}

/**
 * What a drawn node's actions can still add or do — expand (parents, children, the render tree,
 * invokes, the route chain, its file / folders), tidy up inside, remove only the file or folder —
 * from its canvas data (`can`: only what would add something). Shown in the details panel
 * (`NodeActionBar`); code, diff and remove are the node's always-shown `NodeTab`.
 */
export function nodeActions(data: ElementNodeData, frame: boolean, size = I): NodeAction[] {
  const { expand, expandFolder, showParentFolders, showRouteChain, hideNode, arrange, addNodes } = useExplorer.getState();
  const { element, node, parents, children, hiddenParents, hiddenChildren, invokes, hiddenInvokes, can } = data;
  const id = element.id;
  const isComponent = node?.kind === "component";
  const down = downKinds(node?.kind);
  const out: NodeAction[] = [];
  const add = (on: unknown, label: string, icon: ReactNode, run: () => void) => {
    if (on) out.push({ label, icon, run });
  };
  add(node && can.parents, node ? `${isComponent ? "Rendered by" : "Show parents"} (${hiddenParents} of ${parents} not drawn)` : "", isComponent ? <IconRenderedBy size={size} /> : <IconArrowUp size={size} />, () => expand(id, "parents", false));
  add(node && can.allParents, isComponent ? "Rendered by, up to the route" : "Show all parents up to the root", <IconChevronsUp size={size} />, () => expand(id, "parents", true));
  add(node && can.children, `${isComponent ? "Renders" : "Show children"} (${hiddenChildren} of ${children} not drawn)`, isComponent ? <IconRenders size={size} /> : <IconArrowDown size={size} />, () => expand(id, "children", false, down));
  add(node && can.allChildren, isComponent ? "Show the render tree" : "Show all children down to the leaves", isComponent ? <IconRenderTree size={size} /> : <IconChevronsDown size={size} />, () => expand(id, "children", true, down));
  add(node && can.invokes, `Invokes (${hiddenInvokes} of ${invokes} not drawn)`, <IconInvokes size={size} />, () => expand(id, "children", false, INVOKES));
  add(node && can.routeChain, "Show the route chain (layouts down to the page)", <IconRouteChain size={size} />, () => showRouteChain(id));
  add(node && can.file && node.moduleId, `Show its file (${node?.filePath})`, <IconFile size={size} />, () => addNodes([node!.moduleId!, id], { anchor: id, select: id, focus: node!.moduleId! }));
  add(node?.kind === "module" && can.folder, `Show its folder (${node?.filePath.slice(0, node.filePath.lastIndexOf("/"))})`, <IconFolderUp size={size} />, () => showParentFolders(id, false));
  add(node?.kind === "module" && can.allFolders, "Show all its folders up to the root", <IconFolderTree size={size} />, () => showParentFolders(id, true));
  add(element.kind === "folder" && can.parents, "Show the parent folder", <IconFolderUp size={size} />, () => showParentFolders(id, false));
  add(element.kind === "folder" && can.allParents, "Show all parent folders up to the root", <IconFolderTree size={size} />, () => showParentFolders(id, true));
  add(element.kind === "folder" && can.children, "Show the files inside", <IconArrowDown size={size} />, () => expandFolder(id, false));
  add(element.kind === "folder" && can.allChildren, "Show everything inside (files and their declarations)", <IconChevronsDown size={size} />, () => expandFolder(id, true));
  // a file's rows have their fixed order: nothing to tidy
  add(frame && element.kind !== "module", "Tidy up inside", <IconLayout size={size} />, () => void arrange(id));
  add(frame && (node?.kind === "module" || element.kind === "folder"), `Remove only this ${node ? "file" : "folder"}, keep what it holds`, <IconUnwrap size={size} />, () => hideNode(id, { keepContents: true }));
  return out;
}
