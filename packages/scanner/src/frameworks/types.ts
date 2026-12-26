import type { DbTable, Edge, Framework, GraphNode, FileRole, NodeId, Snapshot } from "@pervidere/schema";
import type { DeclExtract, FileExtract } from "../extract/types.ts";

/*
 * Framework adapters: what the scanner knows about one framework or library (Next.js, React, TanStack
 * Router…), behind one interface, so the core (discovery, parsing, symbol linking, types, diffs) stays
 * framework-free and a new framework is a new adapter. Adapters are trusted, first-party code: they run
 * in the scan (server side, CLI included), never in the viewer's plugin sandbox.
 *
 * Phase 1 covers discovery and the graph (roles, routes, boundaries, rendering, middleware, cache).
 * Per-file extraction (JSX, hooks, directives, request-time APIs) still lives in extract/ and moves
 * behind hooks of its own later.
 */

/** What an adapter may look at to tell whether a project uses its framework. */
export interface ProjectProbe {
  rootDir: string;
  /** dependencies + devDependencies of the project's package.json. */
  deps: Record<string, string>;
  /** Those of the package.json files above it, up to the repository's root (a monorepo's). */
  above: Record<string, string>;
  /** Whether a path (relative to rootDir) exists. */
  exists(rel: string): boolean;
  /** A file's text (relative to rootDir), or undefined. */
  readText(rel: string): string | undefined;
}

/** An adapter found active in a project, with what it found (plain data: it travels with the scan). */
export interface DetectedFramework {
  id: string;
  features: Record<string, unknown>;
}

/** The project as the graph passes see it. */
export interface ProjectContext {
  rootDir: string;
  frameworks: DetectedFramework[];
}

/** A local binding resolved through imports to a node. */
export interface RefTarget {
  id: NodeId;
  importedName?: string;
}

/** What graph passes work on: the extracts, the nodes and edges built so far, and the core's linking helpers. */
export interface GraphContext {
  files: Map<string, FileExtract>;
  project: ProjectContext;
  nodes: Record<NodeId, GraphNode>;
  edges: Edge[];
  /** The database's tables: an adapter that finds them puts them here. */
  tables: DbTable[];
  /** The endpoints servers of the project answer: requests of its own are matched to them. */
  endpoints: { id: NodeId; method: string; segs: string[] }[];
  /** Adds an edge, merging it into one with the same key (kind, from, to, import type by default). */
  addEdge(e: Edge, mergeKey?: string): void;
  rel(absPath: string): string;
  moduleId(absPath: string): NodeId;
  declId(absPath: string, local: string): NodeId;
  /** A local binding of a file (`Foo`, `ns.member`) → the node it stands for. */
  resolveRef(f: FileExtract, local: string, member?: string): RefTarget | undefined;
  /** Where a constant is written: its file and name there, through imports and re-exports. */
  originOf(f: FileExtract, local: string, member?: string): { f: FileExtract; local: string; ns?: true } | undefined;
  /** What a file exports under a name → its node (the file itself when it isn't a declaration). */
  exportOf(absPath: string, name: string): NodeId | undefined;
  /** A text's `{name}`s filled in with the string constants they name; the others stay. */
  textOf(f: FileExtract, text: string): string;
  /** The class that has a method: the one given, or one it extends. */
  methodOwner(id: NodeId, member: string): NodeId | undefined;
  /** The edges that start at a node. */
  edgesFrom(id: NodeId): Edge[];
  /** The role a file plays for the active frameworks (page, layout, middleware…). */
  roleOf(absPath: string): FileRole | undefined;
}

export interface FrameworkAdapter<F extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  /** Shown to people (badges, settings). */
  name: string;
  /** Bump when what the adapter adds to a snapshot changes: it is part of SCAN_VERSION (projects read again). */
  version: number;
  /** Whether the project uses it, and what it found (folders, settings). Undefined: not active. */
  detect(probe: ProjectProbe): F | undefined;
  /** Whether the snapshot lists it in `frameworks` (default yes): an adapter active everywhere lists itself only where the project declares it. */
  listed?(features: F): boolean;
  /** The snapshot's `framework` label, when this adapter is the first active one that has one. */
  label?(features: F): Framework | undefined;
  /** Snapshot-level fields it owns (`next: { cacheComponents }`). */
  snapshot?(features: F): Partial<Pick<Snapshot, "next">>;
  /** The role a file plays (page, layout, middleware…). The first active adapter that answers wins. */
  roleOf?(absPath: string, features: F, project: ProjectContext): FileRole | undefined;
  /** Names any of the project's files may use without importing them (Nuxt): where each is exported. */
  autoImports?(files: Map<string, FileExtract>, features: F): Map<string, { path: string; name: string }>;
  /** Fills a declaration's node with fields it owns (a "use cache" scope). Not called for module nodes. */
  decl?(node: GraphNode, d: DeclExtract, f: FileExtract, features: F): void;
  /** Server / client / shared for every file. The first active adapter that has it decides. */
  boundaries?(ctx: GraphContext, features: F): void;
  /** Whether a file is where the server starts (an API route, a handler) in an app whose other files run in the browser. */
  serverFile?(f: FileExtract, features: F, ctx: GraphContext): boolean;
  /** Its own nodes and edges (routes, middleware, invalidations), after the core's edges and the boundaries. */
  graph?(ctx: GraphContext, features: F): void;
}
