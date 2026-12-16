import { createContext, useContext, useSyncExternalStore } from "react";
import type { ElementCov } from "../../lib/coverageLens.ts";

/* The diagram's coverage marks store (N2, fix round 2); see diagramCovStore.tsx. */
export interface CovStore {
  get(id: string): ElementCov | undefined;
  subscribe(fn: () => void): () => void;
  set(map: ReadonlyMap<string, ElementCov> | undefined): void;
}

export function createCovStore(): CovStore {
  let map: ReadonlyMap<string, ElementCov> | undefined;
  const fns = new Set<() => void>();
  return {
    get: (id) => map?.get(id),
    subscribe(fn) {
      fns.add(fn);
      return () => void fns.delete(fn);
    },
    set(next) {
      if (next === map) return;
      map = next;
      for (const fn of [...fns]) fn();
    },
  };
}

export const CovContext = createContext<CovStore | null>(null);
const none = () => () => {};

/** A node's mark: what its data carries (other canvases, tests), else the diagram's store. */
export function useNodeCov(id: string, fromData?: ElementCov): ElementCov | undefined {
  const store = useContext(CovContext);
  const own = useSyncExternalStore(store?.subscribe ?? none, () => store?.get(id));
  return fromData ?? own;
}

