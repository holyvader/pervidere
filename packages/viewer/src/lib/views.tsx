import { IconCode, IconInvokes, IconRenderTree, IconViewDiagram, IconViewPreview } from "@pervidere/design-system/icons";
import type { ViewMode } from "../store.ts";

/** The views, on ⌘1 – ⌘5 in this order: the file views (Code, Render tree, Call tree), then the Diagram and the Live preview. */
export const VIEWS: { value: ViewMode; label: string; hint: string; icon: React.ReactNode }[] = [
  { value: "code", label: "Code", hint: "Files in tabs: go to declaration, find usages", icon: <IconCode size={15} /> },
  { value: "tree", label: "Render tree", hint: "What the app renders, from its entry points", icon: <IconRenderTree size={15} /> },
  { value: "calls", label: "Call tree", hint: "What an element calls — hooks, functions, data — down to its API calls", icon: <IconInvokes size={15} /> },
  { value: "diagram", label: "Diagram", hint: "Elements on a canvas", icon: <IconViewDiagram size={15} /> },
  { value: "preview", label: "Live preview", hint: "The running app, its components named and changed ones marked", icon: <IconViewPreview size={15} /> },
];

export const MOD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

/** ⌘1 – ⌘5 (Ctrl elsewhere): the view of that number, if any. */
export function viewByKey(e: KeyboardEvent): ViewMode | undefined {
  if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return undefined;
  const n = Number(e.key);
  return Number.isInteger(n) && n >= 1 ? VIEWS[n - 1]?.value : undefined;
}

