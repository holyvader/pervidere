import { SCHEMA_VERSION } from "@pervidere/schema";
import { EXTRACT_VERSION } from "./cache.ts";
import { ADAPTERS_VERSION } from "./frameworks/index.ts";

/**
 * Bump when building the graph from the extracts changes what a snapshot holds (graph.ts, merge.ts,
 * resolve.ts, diff.ts): new node / edge kinds, edges found differently, fields filled in. Changes to
 * extraction bump `EXTRACT_VERSION` (cache.ts) instead.
 */
export const GRAPH_VERSION = 3;

/**
 * How a snapshot was built: the schema, extraction and graph versions. Every snapshot (and its index
 * entry) records it as `scanVersion`, and the servers report the current one with the snapshot list:
 * a viewer that opens a snapshot built another way reads the project again, as an IDE rebuilds an
 * index made by an older version of itself. The framework adapters' versions are part of it
 * (frameworks/: `next@1,…`): a changed adapter, or a new one, has projects read again too.
 */
export const SCAN_VERSION = `${SCHEMA_VERSION}.${EXTRACT_VERSION}.${GRAPH_VERSION}+${ADAPTERS_VERSION}`;
