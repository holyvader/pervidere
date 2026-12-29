import type { Snapshot } from "@pervidere/schema";
import { useEffect, useState } from "react";
import type { GraphIndex } from "../graph/relations.ts";
import { type RouteEndpoints, routeEndpointsWork } from "../graph/routeEndpoints.ts";
import { inSlices } from "./inSlices.ts";

/**
 * Every route's backend requests, for the lists of all routes. It walks each page's render and call
 * trees, so it's done after the project is drawn, a bit at a time; until then a project read again
 * shows the ones it had.
 */
export function useRouteRequests(snapshot: Snapshot | undefined, index: GraphIndex | undefined): Map<string, RouteEndpoints> | undefined {
  const [read, setRead] = useState<{ root: string; all: Map<string, RouteEndpoints> }>();
  useEffect(() => {
    if (!snapshot || !index) return;
    const stop = new AbortController();
    void inSlices(routeEndpointsWork(snapshot, index), stop.signal).then((all) => all && !stop.signal.aborted && setRead({ root: snapshot.rootDir, all }));
    return () => stop.abort();
  }, [snapshot, index]);
  return snapshot && read?.root === snapshot.rootDir ? read.all : undefined;
}
