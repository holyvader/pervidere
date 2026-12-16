import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Snapshot } from "@rae/schema";
import type { ElementCov } from "../../lib/coverageLens.ts";
import { CovContext, type CovStore, createCovStore, useNodeCov } from "./diagramCovContext.ts";
import { CovChip } from "./CovGlyph.tsx";
import { useDiagramCoverage } from "./diagramCoverage.ts";

/*
 * The diagram's coverage marks, off the node array (N2, fix round 2): toggling the lens used to give
 * every node with a mark a new data object, so React Flow re-rendered each of them (and the Canvas
 * with them): ~125 ms on 600 files even with no mark drawn. Now the nodes stay the same objects and
 * each node component reads its own element's mark here: only those whose mark changes re-render.
 */
/** Feeds the diagram's marks to its nodes; the only part of the canvas that reads the lens. */
function Feeder({ store, snapshot, placed }: { store: CovStore; snapshot: Snapshot | undefined; placed: readonly { element: { id: string } }[] }) {
  const cov = useDiagramCoverage(snapshot, placed);
  // before paint: the marks show in the frame the lens turns on
  useLayoutEffect(() => store.set(cov), [store, cov]);
  return null;
}

export function DiagramCovProvider({ snapshot, placed, children }: { snapshot: Snapshot | undefined; placed: readonly { element: { id: string } }[]; children: ReactNode }) {
  const [store] = useState(createCovStore);
  return (
    <CovContext.Provider value={store}>
      <Feeder store={store} snapshot={snapshot} placed={placed} />
      {children}
    </CovContext.Provider>
  );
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
