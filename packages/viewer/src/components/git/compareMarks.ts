import { createContext, useContext } from "react";
import type { CallSite } from "../../graph/callTree.ts";
import type { StackNode } from "../../graph/renderStack.ts";
import type { DeltaMark } from "../../lib/coverageCompare.ts";

/*
 * Comparing two coverage runs (F18) in the All changes window's own trees: what each row's delta is
 * (the newer run's state, ▲ / ▼), and which rows open on a click (those of the compared files). Unset:
 * the trees are the changes' (git), as before.
 */
export interface CompareMarks {
  render: (n: StackNode) => DeltaMark | undefined;
  call: (r: { id: string; site?: CallSite }) => DeltaMark | undefined;
  element: (id: string) => DeltaMark | undefined;
  /** A click on this element's row picks it in the window. */
  opens: (id: string) => boolean;
  lead: { render: string; calls: string };
}
export const CompareMarksContext = createContext<CompareMarks | undefined>(undefined);
export const useCompareMarks = () => useContext(CompareMarksContext);
