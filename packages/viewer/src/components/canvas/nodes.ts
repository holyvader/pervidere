import type { ReviewThread, Snapshot } from "@pervidere/schema";
import { Position } from "@xyflow/react";
import { type CSSProperties, useMemo } from "react";
import type { Collapse } from "../../graph/collapse.ts";
import { type DrawnGraph, FOLDER_PREFIX, routeChain, routeOf } from "../../graph/drawn.ts";
import { folderExpansion, folderPath, foldersAbove, parentFolders } from "../../graph/folder.ts";
import { type PlacedElement, rowRank } from "../../graph/layout.ts";
import { privatePropsType } from "../../graph/privateProps.ts";
import { childEdges, downKinds, type GraphIndex, hasUndrawn, INVOKES, parentEdges, type RelationFilter } from "../../graph/relations.ts";
import { bigFileOf, fileSize } from "../../lib/bigFile.ts";
import { changeOf, fileOf } from "../../lib/diff.ts";
import type { ElementCov } from "../../lib/coverageLens.ts";
import { type ElementFlowNode, FRAME_HANDLE } from "../nodes/types.ts";
import { CARD_Z } from "./edges.ts";
import { nodesOf, perProject } from "../../graph/perProject.ts";

/*
 * The canvas's nodes, in memoized steps so each change re-creates only the nodes involved: one per
 * placed element (kind, size, what its actions can add, diff mark) → hidden inside a collapsed
 * frame, or the frame's count → selected / related. Selection never goes into the first step: a
 * click would re-create every node (performance rules, react-flow skill).
 */

/** What the selection relates to: the other ends of its edges, and its containers / contents. */
export interface Related {
  nodes: Set<string>;
  edges: Set<string>;
}

export function useRelated(selection: string[], graph: DrawnGraph): Related {
  return useMemo(() => {
    const nodes = new Set<string>();
    const edges = new Set<string>();
    if (!selection.length) return { nodes, edges };
    const sel = new Set(selection);
    for (const r of graph.relations) {
      if (sel.has(r.source) || sel.has(r.target)) {
        edges.add(r.id);
        nodes.add(r.source);
        nodes.add(r.target);
      }
    }
    const parentOf = new Map(graph.elements.map((e) => [e.id, e.parent]));
    const kids = new Map<string, string[]>();
    for (const e of graph.elements) if (e.parent) kids.set(e.parent, [...(kids.get(e.parent) ?? []), e.id]);
    const addInside = (id: string) => {
      for (const k of kids.get(id) ?? []) {
        nodes.add(k);
        addInside(k);
      }
    };
    for (const id of selection) {
      for (let p = parentOf.get(id) ?? null; p; p = parentOf.get(p) ?? null) nodes.add(p);
      // a selected frame (file or folder) highlights everything inside it
      addInside(id);
    }
    for (const id of selection) nodes.delete(id);
    return { nodes, edges };
  }, [selection, graph]);
}

/** An element's review threads, with those on its undrawn declarations (a file): how many, how many unresolved. */
function reviewOf(id: string, undrawn: string[], byNode: Map<string, ReviewThread[]>): { count: number; open: number } | undefined {
  const threads = [id, ...undrawn].flatMap((x) => byNode.get(x) ?? []);
  if (!threads.length) return undefined;
  return { count: threads.length, open: threads.filter((t) => !t.resolved).length };
}

export interface CanvasNodesInput {
  snapshot?: Snapshot;
  index?: GraphIndex;
  placed: PlacedElement[];
  filter: RelationFilter;
  showDiff: boolean;
  collapse: Collapse;
  selection: string[];
  related: Related;
  /** Review threads by element (lib/review.ts): a badge on what they're on. */
  review: Map<string, ReviewThread[]>;
  /** Settings → Code health: files past these limits wear a red badge. */
  bigFile: { lines: number; functions: number };
  /** Elements fading in (a Claude edit just added them). */
  appearing: ReadonlySet<string>;
  /** The file Claude is editing (project-relative): its file card or frame wears `data-ai="editing"`. */
  editingFile?: string;
  /** The coverage lens (F15): each drawn element's coverage; undefined while it's off (the nodes stay the same objects). */
  cov?: ReadonlyMap<string, ElementCov>;
}

/**
 * The lens's marks on the drawn nodes (F15): `cov` in the data of the nodes it holds. Without marks
 * (lens off) the same array and the same node objects come back, so nothing redraws (F15 AC 2).
 */
export function withCoverage(nodes: ElementFlowNode[], cov: ReadonlyMap<string, ElementCov> | undefined): ElementFlowNode[] {
  if (!cov?.size) return nodes;
  return nodes.map((n) => (cov.has(n.id) ? ({ ...n, data: { ...n.data, cov: cov.get(n.id) } } as ElementFlowNode) : n));
}

/** How many elements each folder holds, itself and under it: only a folder on the canvas asks. */
const scannedUnder = perProject((s: Snapshot) => {
  const counts = new Map<string, number>();
  for (const n of nodesOf(s.nodes)) {
    if (n.kind === "external") continue;
    for (let i = n.filePath.lastIndexOf("/"); i > 0; i = n.filePath.lastIndexOf("/", i - 1)) {
      const dir = n.filePath.slice(0, i);
      counts.set(dir, (counts.get(dir) ?? 0) + 1);
    }
  }
  return counts;
});

export function useCanvasNodes({ snapshot, index, placed, filter, showDiff, collapse, selection, related, bigFile, review, appearing, editingFile, cov }: CanvasNodesInput): ElementFlowNode[] {
  // Scanned elements (files + declarations) under each folder, for folder headers.
  const derived = useMemo<ElementFlowNode[]>(() => {
    if (!snapshot || !index) return [];
    const drawn = new Set(placed.map((p) => p.element.id));
    const distinct = (ids: string[]) => new Set(ids).size;
    // A file's declarations are the rows of its list (graph/layout.ts fileListOf): they can't be
    // dragged (the file moves as one); a hairline above each kind group's first. Inside folders
    // everything moves freely.
    const kindOf = new Map(placed.map((p) => [p.element.id, p.element.kind]));
    const isRow = (p: PlacedElement) => !p.holds && !!p.element.parent && kindOf.get(p.element.parent) === "module";
    const groupStarts = new Set<string>();
    const rowsOf = new Map<string, PlacedElement[]>();
    for (const p of placed) if (isRow(p)) rowsOf.set(p.element.parent!, [...(rowsOf.get(p.element.parent!) ?? []), p]);
    for (const rows of rowsOf.values()) {
      rows.sort((a, b) => a.y - b.y);
      rows.forEach((r, i) => i > 0 && rowRank(r.element) !== rowRank(rows[i - 1]!.element) && groupStarts.add(r.element.id));
    }
    // Nesting depth: deeper elements float higher (bigger shadows), so the diagram reads in layers.
    const parentOf = new Map(placed.map((p) => [p.element.id, p.element.parent]));
    const depthOf = (id: string) => {
      let d = 0;
      for (let p = parentOf.get(id) ?? null; p; p = parentOf.get(p) ?? null) d++;
      return d;
    };
    return placed.map((p) => {
      const id = p.element.id;
      const node = snapshot.nodes[id];
      const parents = node ? parentEdges(snapshot, index, id, filter) : [];
      const down = downKinds(node?.kind);
      const children = node ? childEdges(snapshot, index, id, filter, down) : [];
      const invokes = node?.kind === "component" ? childEdges(snapshot, index, id, filter, INVOKES) : undefined;
      const propsType = node ? privatePropsType(snapshot, index, node) : undefined;
      return {
        id,
        type: p.holds ? "frame" : "card",
        position: { x: p.x, y: p.y },
        width: p.width,
        height: p.height,
        // Its handles, known up front (top and bottom middle, as the node components draw them).
        // Without them React Flow renders every node it hasn't measured yet, on screen or not:
        // opening the collapsed files of a big diagram mounted all ~3,400 at once (77,000 elements
        // styled in one frame, e2e/zoomProfile.ts).
        handles: [
          { type: "target", position: Position.Top, x: p.width / 2, y: 0 },
          { type: "source", position: Position.Bottom, x: p.width / 2, y: p.height },
        ],
        parentId: p.element.parent ?? undefined,
        dragHandle: p.holds ? `.${FRAME_HANDLE}` : undefined,
        draggable: !isRow(p),
        // over the relations' lines (edges.ts); a folder's frame stays under them
        zIndex: id.startsWith(FOLDER_PREFIX) ? undefined : CARD_Z,
        style: { "--depth": depthOf(id) } as CSSProperties,
        selected: false,
        // React Flow's own selection stays off (it flips its internal node state on click, out of
        // the store's reach); selection is the store's, passed in via `selected`.
        selectable: false,
        data: {
          element: p.element,
          node,
          path: id.startsWith(FOLDER_PREFIX) ? id.slice(FOLDER_PREFIX.length) : undefined,
          scannedCount: id.startsWith(FOLDER_PREFIX) ? scannedUnder(snapshot).get(id.slice(FOLDER_PREFIX.length)) : undefined,
          parents: distinct(parents.map((e) => e.from)),
          children: distinct(children.map((e) => e.to)),
          hiddenParents: distinct(parents.filter((e) => !drawn.has(e.from)).map((e) => e.from)),
          hiddenChildren: distinct(children.filter((e) => !drawn.has(e.to)).map((e) => e.to)),
          invokes: invokes && distinct(invokes.map((e) => e.to)),
          hiddenInvokes: invokes && distinct(invokes.filter((e) => !drawn.has(e.to)).map((e) => e.to)),
          propsType: propsType && { id: propsType.id, name: propsType.name, keyword: propsType.typeKind ?? "type" },
          can: node
            ? {
                parents: parents.some((e) => !drawn.has(e.from)),
                allParents: hasUndrawn(snapshot, index, id, "parents", true, filter, drawn),
                children: children.some((e) => !drawn.has(e.to)),
                allChildren: hasUndrawn(snapshot, index, id, "children", true, filter, drawn, downKinds(node.kind)),
                invokes: !!invokes?.some((e) => !drawn.has(e.to)),
                routeChain: (() => {
                  const route = routeOf(snapshot, id);
                  return !!route && routeChain(snapshot, route).some((x) => !drawn.has(x));
                })(),
                // files: their own folder, and every folder above it
                folder: node.kind === "module" && foldersAbove(snapshot, id, false).some((x) => !drawn.has(x)),
                allFolders: node.kind === "module" && foldersAbove(snapshot, id, true).filter((x) => !drawn.has(x)).length > 1,
                // declarations: the file they're in, when it isn't drawn
                file: (() => {
                  const file = fileOf(snapshot, id);
                  return !!file && !drawn.has(file);
                })(),
              }
            : id.startsWith(FOLDER_PREFIX)
              ? // folders: "children" = the files inside, "all children" = files and their declarations
                {
                  // parents = the folders above it, up to the project root
                  parents: parentFolders(id, false).some((x) => !drawn.has(x)),
                  allParents: parentFolders(id, true).filter((x) => !drawn.has(x)).length > 1,
                  children: folderExpansion(snapshot, folderPath(id), false).some((x) => !drawn.has(x)),
                  allChildren: folderExpansion(snapshot, folderPath(id), true).some((x) => !drawn.has(x)),
                }
              : { parents: false, allParents: false, children: false, allChildren: false },
          change: showDiff ? changeOf(snapshot, id) : undefined,
          big: node ? bigFileOf(fileSize(snapshot, index, node), bigFile) : undefined,
          review: review.size ? reviewOf(id, node?.kind === "module" ? (index.out.get(id) ?? []).filter((e) => e.kind === "declares" && !drawn.has(e.to)).map((e) => e.to) : [], review) : undefined,
          row: isRow(p) ? { groupStart: groupStarts.has(id) } : undefined,
          undrawnContents: p.element.undrawn,
        },
      } as ElementFlowNode;
    });
  }, [snapshot, index, placed, filter, showDiff, bigFile, review]);

  // the coverage lens beside the diff: a second attribute, only on the nodes it marks (F15 AC 2: off, the same nodes)
  const covered = useMemo(() => withCoverage(derived, cov), [derived, cov]);
  const shownNodes = useMemo(() => {
    if (!collapse.frames.size) return covered;
    return covered.map((n) => {
      if (collapse.shownAs.has(n.id)) return { ...n, hidden: true } as ElementFlowNode;
      const count = collapse.frames.get(n.id);
      return count ? ({ ...n, data: { ...n.data, collapsed: count } } as ElementFlowNode) : n;
    });
  }, [covered, collapse]);

  // Selection and relatedness are applied on top, so only the nodes involved are re-created. What's
  // hidden in a collapsed frame shows as the frame: it's marked related.
  const selectedNodes = useMemo(() => {
    if (!selection.length) return shownNodes;
    const sel = new Set(selection);
    const block = (id: string) => collapse.shownAs.get(id);
    const marked = new Set([...selection, ...related.nodes].map(block).filter((id): id is string => !!id));
    return shownNodes.map((n) =>
      sel.has(n.id)
        ? ({ ...n, selected: true } as ElementFlowNode)
        : related.nodes.has(n.id) || marked.has(n.id)
          ? ({ ...n, className: "pv-related" } as ElementFlowNode)
          : n,
    );
  }, [shownNodes, selection, related, collapse]);

  // What a Claude edit just added fades in: only those nodes are re-created, and again once it's done
  const appearingNodes = useMemo(
    () => (appearing.size ? selectedNodes.map((n) => (appearing.has(n.id) ? ({ ...n, className: n.className ? `${n.className} pv-appear` : "pv-appear" } as ElementFlowNode) : n)) : selectedNodes),
    [selectedNodes, appearing],
  );
  // The file Claude is editing: its module card or frame only (a merged file's node too), so the
  // outline marks the file, not every declaration in it
  return useMemo(() => {
    if (!editingFile || !snapshot) return appearingNodes;
    return appearingNodes.map((n) => {
      const node = n.data.node;
      return node && node.filePath === editingFile && (node.kind === "module" || node.file) ? ({ ...n, data: { ...n.data, ai: "editing" } } as ElementFlowNode) : n;
    });
  }, [appearingNodes, editingFile, snapshot]);
}
