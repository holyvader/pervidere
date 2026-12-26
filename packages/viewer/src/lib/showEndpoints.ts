import type { Snapshot } from "@pervidere/schema";
import { create } from "zustand";
import { isServed } from "../graph/served.ts";
import { openInView } from "./follow.ts";
import { useExplorer } from "../store.ts";

/**
 * "Show endpoints" (a route's menu, the details' Route section, a Find usages row): the route's page
 * (an API route: its route.ts) opens in the Call tree, whose Endpoints section opens and scrolls into
 * view (`useEndpointsFocus`).
 */
export const useEndpointsFocus = create<{ route?: string; seq: number }>(() => ({ seq: 0 }));

/** The endpoint picked in a file that answers several, by the file (components/views/ServedSection.tsx). */
export const useServedPick = create<Record<string, string | undefined>>(() => ({}));

/** The element a route's endpoints are shown from: its page's file (or its component, merged), else its route.ts. */
export function routeStartOf(s: Snapshot, routeId: string): string | undefined {
  const n = s.nodes[routeId];
  const r = n?.route;
  // (a server's endpoint whose handler isn't known: the file that declares it)
  return r?.files.page ?? r?.files.route ?? (isServed(n) ? Object.values(s.nodes).find((x) => x.filePath === n!.filePath && (x.kind === "module" || x.file))?.id : undefined);
}

export function showEndpoints(routeId: string) {
  const s = useExplorer.getState().snapshot;
  const start = s ? routeStartOf(s, routeId) : undefined;
  if (!start) return;
  useEndpointsFocus.setState((st) => ({ route: routeId, seq: st.seq + 1 }));
  const file = s!.nodes[start]?.filePath;
  if (file && isServed(s!.nodes[routeId])) useServedPick.setState({ [file]: routeId });
  openInView(start, "calls");
}
