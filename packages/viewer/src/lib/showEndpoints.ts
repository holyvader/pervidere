import type { Snapshot } from "@pervidere/schema";
import { create } from "zustand";
import { openInView } from "../components/views/follow.ts";
import { useExplorer } from "../store.ts";

/**
 * "Show endpoints" (a route's menu, the details' Route section, a Find usages row): the route's page
 * (an API route: its route.ts) opens in the Call tree, whose Endpoints section opens and scrolls into
 * view (`useEndpointsFocus`).
 */
export const useEndpointsFocus = create<{ route?: string; seq: number }>(() => ({ seq: 0 }));

/** The element a route's endpoints are shown from: its page's file (or its component, merged), else its route.ts. */
export function routeStartOf(s: Snapshot, routeId: string): string | undefined {
  const r = s.nodes[routeId]?.route;
  return r?.files.page ?? r?.files.route;
}

/** The page or API route whose file this is (the Call tree / Render tree of a route file show its endpoints). */
export function routeOfFile(s: Snapshot | undefined, file: string | undefined): string | undefined {
  if (!s || !file) return undefined;
  for (const n of Object.values(s.nodes)) {
    if (n.kind !== "route" || !n.route) continue;
    for (const role of ["page", "route"] as const) {
      const f = n.route.files[role];
      if (f && s.nodes[f]?.filePath === file) return n.id;
    }
  }
  return undefined;
}

export function showEndpoints(routeId: string) {
  const s = useExplorer.getState().snapshot;
  const start = s ? routeStartOf(s, routeId) : undefined;
  if (!start) return;
  useEndpointsFocus.setState((st) => ({ route: routeId, seq: st.seq + 1 }));
  openInView(start, "calls");
}
