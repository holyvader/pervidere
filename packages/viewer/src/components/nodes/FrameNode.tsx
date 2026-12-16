import { CovMark, NodeCovChip } from "../coverage/diagramCovStore.tsx";
import { motionMs } from "@rae/design-system/motion";
import { IconFile, IconFolder, IconLock } from "@rae/design-system/icons";
import { Handle, type NodeProps, Position, useReactFlow, useStoreApi } from "@xyflow/react";
import { memo, type MouseEvent, type PointerEvent } from "react";
import { CHANGE_LETTER, CHANGE_WORD } from "../../lib/diff.ts";
import { indexFolderOf } from "../../lib/displayName.ts";
import { KIND_META, renderingKey, renderingLabel, routeCaption } from "../../lib/kinds.tsx";
import { useExplorer } from "../../store.ts";
import { COMPACT_BELOW, useLod } from "../lod.ts";
import { ReviewBadge } from "../review/ReviewThreads.tsx";
import { ContainsButton, NodeTab } from "./NodeActions.tsx";
import { FRAME_HANDLE, type FrameFlowNode, HIDDEN_HANDLE } from "./types.ts";
import { NodeIcon } from "../NodeIcon.tsx";

/** How far a pointer may move between press and release and still be a click. */
const CLICK_SLOP = 4;

/**
 * A frame's room is the canvas to the reader: dragged, it pans the view; double-clicked, it zooms
 * in around the pointer; clicked (not dragged), it clears the selection as the empty canvas does.
 * The frame itself is selected, dragged and hovered from its header only. React Flow blocks both
 * panning and zooming on nodes, so they're done here, on the room itself (not what's inside).
 */
function useRoomAsCanvas() {
  const { getViewport, setViewport } = useReactFlow();
  const store = useStoreApi();
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || event.target !== event.currentTarget) return;
    event.stopPropagation();
    const room = event.currentTarget;
    const from = { x: event.clientX, y: event.clientY, view: getViewport() };
    room.setPointerCapture(event.pointerId);
    room.dataset.panning = "";
    let frame = 0;
    let last: globalThis.PointerEvent | null = null;
    const move = (to: globalThis.PointerEvent) => {
      last = to;
      // One viewport update per animation frame, however fast the pointer reports.
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (last) void setViewport({ ...from.view, x: from.view.x + last.clientX - from.x, y: from.view.y + last.clientY - from.y });
      });
    };
    const end = (to: globalThis.PointerEvent) => {
      cancelAnimationFrame(frame);
      if (to.type === "pointerup" && Math.hypot(to.clientX - from.x, to.clientY - from.y) < CLICK_SLOP) {
        useExplorer.getState().select(undefined);
      } else {
        // Final position from the release itself: fast drags can deliver their (coalesced) moves late.
        void setViewport({ ...from.view, x: from.view.x + to.clientX - from.x, y: from.view.y + to.clientY - from.y });
      }
      delete room.dataset.panning;
      room.removeEventListener("pointermove", move);
      room.removeEventListener("pointerup", end);
      room.removeEventListener("pointercancel", end);
    };
    room.addEventListener("pointermove", move);
    room.addEventListener("pointerup", end);
    room.addEventListener("pointercancel", end);
  };
  const onDoubleClick = (event: MouseEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    event.stopPropagation();
    const canvas = event.currentTarget.closest(".react-flow");
    if (!canvas) return;
    const box = canvas.getBoundingClientRect();
    const at = { x: event.clientX - box.left, y: event.clientY - box.top };
    const view = getViewport();
    const zoom = Math.min(store.getState().maxZoom, view.zoom * 2);
    const by = zoom / view.zoom;
    void setViewport({ x: at.x - (at.x - view.x) * by, y: at.y - (at.y - view.y) * by, zoom }, { duration: motionMs("relayout") });
  };
  return { onPointerDown, onDoubleClick };
}

/**
 * A container drawn around what it holds: a file module (its declarations inside) or a folder
 * (files inside). Dragged by its header; what it holds moves with it.
 */
function FrameNodeImpl({ id, data }: NodeProps<FrameFlowNode>) {
  const { node, element, refused } = data;
  const folder = element.kind === "folder";
  const route = element.kind === "route" ? node?.route : undefined;
  const Icon = folder ? IconFolder : route ? KIND_META.route.icon : undefined;
  const room = useRoomAsCanvas();
  const { fitView } = useReactFlow();
  // zoomed out: the title only (larger, canvas.css), no chips or actions
  const lod = useLod();
  const detailed = lod === "full";
  const title = !folder && !route && node ? node.filePath : element.name;
  // zoomed far out: one block (what's inside hidden, graph/collapse.ts), selected and dragged anywhere;
  // a double-click zooms in until it opens
  if (data.collapsed) {
    return (
      <div className="rae-frame" data-kind={folder ? "folder" : route ? "route" : "module"} data-collapsed="" data-change={data.change} data-ai={data.ai}>
        <CovMark id={id} from={data.cov} />
        <Handle type="target" position={Position.Top} isConnectable={false} style={HIDDEN_HANDLE} />
        <div
          className={`rae-frame__block ${FRAME_HANDLE}`}
          title={`${title}\n${data.collapsed} inside · double-click to zoom in`}
          onDoubleClick={(e) => {
            e.stopPropagation();
            void fitView({ nodes: [{ id }], minZoom: COMPACT_BELOW, maxZoom: 1, padding: 0.1, duration: motionMs("relayout") });
          }}
        >
          <div className="rae-frame__block-title">{title}</div>
          <div className="rae-frame__block-count">
            {data.collapsed} inside
            {/* N1 (fix round 2): zoomed out, the block still carries its coverage (D6's chip, sized to the
                block); far out the count line is hidden (canvas.css), so the fill and bar say it alone */}
            {lod !== "far" && <NodeCovChip id={id} from={data.cov} className="rae-cov--card rae-cov--block" />}
          </div>
        </div>
        <Handle type="source" position={Position.Bottom} isConnectable={false} style={HIDDEN_HANDLE} />
      </div>
    );
  }
  return (
    <div className="rae-frame" data-kind={folder ? "folder" : route ? "route" : "module"} data-refused={refused || undefined} data-change={data.change} data-ai={data.ai}>
      <CovMark id={id} from={data.cov} />
      {data.change && (
        <span className="rae-change" data-change={data.change} title={`${CHANGE_WORD[data.change]} in this diff`}>
          {CHANGE_LETTER[data.change]}
        </span>
      )}
      <Handle type="target" position={Position.Top} isConnectable={false} style={HIDDEN_HANDLE} />
      {element.kind === "module" && node ? (
        // a file: its name, its folder dimmed below; its declarations are the rows under it
        <div className={`rae-frame__header rae-file__header ${FRAME_HANDLE}`}>
          <span className="rae-icon">
            <IconFile size={16} />
          </span>
          <div className="rae-file__titles">
            <div className="rae-file__name" title={node.filePath}>
              {element.name}
            </div>
            <div className="rae-file__path">{node.filePath.includes("/") ? node.filePath.slice(0, node.filePath.lastIndexOf("/") + 1) : "./"}</div>
          </div>
          {/* D6: the file's coverage chip right after its name block */}
          <NodeCovChip id={id} from={data.cov} className="rae-cov--card" />
          {data.review && <ReviewBadge id={element.id} {...data.review} />}
          {data.big && (
            <span className="rae-chip rae-chip--big" title={data.big.title}>
              {data.big.label}
            </span>
          )}
          {detailed && indexFolderOf(node) && <span className="rae-chip rae-chip--props">index</span>}
          {detailed && node.role && <span className="rae-badge rae-badge--role">{node.role}</span>}
          {detailed && node.moduleType && <span className="rae-chip" data-boundary={node.moduleType}>{node.moduleType}</span>}
          <span className="rae-file__lock" title="Its declarations keep their order: drag the file to move them">
            <IconLock size={13} />
          </span>
        </div>
      ) : route && node ? (
        // a route: its URL in bold, its folder and what it serves dimmed below
        <div className={`rae-frame__header rae-route__header ${FRAME_HANDLE}`}>
          <span className="rae-icon">
            {Icon ? <Icon size={15} /> : <NodeIcon node={node} size={15} />}
          </span>
          <div className="rae-file__titles">
            <div className="rae-route__name" title={route.url}>
              {element.name}
            </div>
            <div className="rae-file__path" title={node.filePath}>
              {node.filePath === "." ? "./" : `${node.filePath}/`} · {routeCaption(route)}
            </div>
          </div>
          {detailed && route.next?.rendering && (
            <span className="rae-chip" data-render={renderingKey(route.next?.rendering)} title={route.next?.rendering.reasons.join("\n")}>
              {renderingLabel(route.next?.rendering)}
            </span>
          )}
        </div>
      ) : (
      <div className={`rae-frame__header ${FRAME_HANDLE}`}>
        <span className="rae-icon">
          {Icon ? <Icon size={13} /> : <NodeIcon node={node} size={13} />}
        </span>
        <div className="rae-frame__title">
          {/* a folder by its name: one mono line */}
          <div className="rae-name" title={data.path ?? node?.filePath}>
            {title}
            <NodeCovChip id={id} from={data.cov} className="rae-cov--card" />
          </div>
          {route && <div className="rae-sub">{routeCaption(route)}</div>}
          {folder && data.scannedCount !== undefined && <div className="rae-sub">{data.scannedCount} elements</div>}
        </div>
        {detailed && route?.next?.rendering && (
          <span className="rae-chip" data-render={renderingKey(route.next?.rendering)} title={route.next?.rendering.reasons.join("\n")}>
            {renderingLabel(route.next?.rendering)}
          </span>
        )}
        {detailed && node?.role && <span className="rae-badge rae-badge--role">{node.role}</span>}
        {detailed && node?.moduleType && <span className="rae-chip" data-boundary={node.moduleType}>{node.moduleType}</span>}
      </div>
      )}
      <div className="rae-frame__room nopan" {...room} />
      {detailed && <ContainsButton data={data} />}
      {detailed && <NodeTab data={data} frame />}
      <Handle type="source" position={Position.Bottom} isConnectable={false} style={HIDDEN_HANDLE} />
    </div>
  );
}

export const FrameNode = memo(FrameNodeImpl);
