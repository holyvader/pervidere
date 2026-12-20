import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useExplorer, diagramShown } from "../../store.ts";
import { focusElement, noteAway, useFocusFor } from "../../lib/coverageSplit.ts";
import type { Snapshot } from "@rae/schema";
import type { ElementCov } from "../../lib/coverageLens.ts";
import { CovContext, type CovStore, createCovStore, useNodeCov } from "./diagramCovContext.ts";
import { CovChip } from "./CovGlyph.tsx";
import { type ChangedFiles, useDiagramCoverage } from "./diagramCoverage.ts";

/*
 * The diagram's coverage marks, off the node array (N2, fix round 2): toggling the lens used to give
 * every node with a mark a new data object, so React Flow re-rendered each of them (and the Canvas
 * with them): ~125 ms on 600 files even with no mark drawn. Now the nodes stay the same objects and
 * each node component reads its own element's mark here: only those whose mark changes re-render.
 */
/** Feeds the diagram's marks to its nodes; the only part of the canvas that reads the lens. */
function Feeder({ store, snapshot, placed, opts }: { store: CovStore; snapshot: Snapshot | undefined; placed: readonly { element: { id: string } }[]; opts?: { on: boolean; changed?: ChangedFiles } }) {
  const cov = useDiagramCoverage(snapshot, placed, opts);
  // before paint: the marks show in the frame the lens turns on
  useLayoutEffect(() => store.set(cov), [store, cov]);
  return null;
}

/** `marks`: given outright (comparing two runs, F18: the newer run's state and "60% → 80% ▲") instead of the lens's. */
export function DiagramCovProvider({ snapshot, placed, opts, marks, children }: { snapshot: Snapshot | undefined; placed: readonly { element: { id: string } }[]; opts?: { on: boolean; changed?: ChangedFiles }; marks?: ReadonlyMap<string, ElementCov>; children: ReactNode }) {
  const [store] = useState(createCovStore);
  return (
    <CovContext.Provider value={store}>
      {marks ? <Given store={store} marks={marks} /> : <Feeder store={store} snapshot={snapshot} placed={placed} opts={opts} />}
      {children}
    </CovContext.Provider>
  );
}
function Given({ store, marks }: { store: CovStore; marks: ReadonlyMap<string, ElementCov> }) {
  useLayoutEffect(() => store.set(marks), [store, marks]);
  return null;
}

/**
 * A node's coverage mark (D6): `data-cov` on the element it sits in (written here, so a toggle
 * re-renders this span and not the node) and, with `bar`, the 3 px card bar. Off: no attribute.
 */
export function CovMark({ id, from, bar = true }: { id: string; from?: ElementCov; bar?: boolean }) {
  const cov = useNodeCov(id, from);
  const ref = useRef<HTMLSpanElement>(null);
  const state = cov?.state;
  useLayoutEffect(() => {
    const host = ref.current?.parentElement;
    if (!host) return;
    if (state) host.setAttribute("data-cov", state);
    else host.removeAttribute("data-cov");
  }, [state]);
  return <span ref={ref} className={bar && cov ? "rae-cov-cardbar" : undefined} hidden={!bar || !cov} aria-hidden />;
}

/** A node's coverage chip, when it has a mark. */
export function NodeCovChip({ id, from, className }: { id: string; from?: ElementCov; className: string }) {
  const cov = useNodeCov(id, from);
  return cov ? <CovChip state={cov.state} text={cov.chip} className={className} /> : null;
}

/**
 * Side by side with the diagram (F16): a mark picked in Code outlines the card of the element around
 * it (data-cov-focus, 1.6 s); a card not drawn or off-screen: the Coverage bar's chip names it instead
 * of the camera moving by itself. The selection never changes.
 */
export function DiagramFocus() {
  const focus = useFocusFor("diagram");
  // (the canvas stays mounted under another view: only the diagram on screen answers)
  const shown = useExplorer((s) => diagramShown(s));
  useEffect(() => {
    if (!focus || !shown) return;
    const id = focusElement(focus);
    const s = useExplorer.getState();
    const drawn = id ? (s.graph.elements.some((e) => e.id === id) ? id : s.snapshot?.nodes[id]?.moduleId) : undefined;
    const node = drawn ? document.querySelector<HTMLElement>(`.rae-canvas .react-flow__node[data-id="${CSS.escape(drawn)}"]`) : null;
    const box = document.querySelector(".rae-canvas .react-flow")?.getBoundingClientRect();
    const r = node?.getBoundingClientRect();
    const onScreen = !!r && !!box && r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom;
    if (!node || !onScreen) return noteAway(id, "diagram", focus.seq);
    const card = node.querySelector<HTMLElement>(".rae-card, .rae-frame") ?? node;
    card.setAttribute("data-cov-focus", focus.seq % 2 ? "a" : "b");
    return () => card.removeAttribute("data-cov-focus");
  }, [focus, shown]);
  return null;
}
