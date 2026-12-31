/**
 * Snapshot format produced by @pervidere/scanner and consumed by @pervidere/viewer.
 * The app is stored as a normalized graph (id-keyed nodes + edges); trees are derived on demand.
 */
export const SCHEMA_VERSION = 4;

export type NodeId = string;

/** The project's main framework, as the first adapter that labels it says (`next-app`, `next-pages`, `react`…). */
export type Framework = "next-app" | "next-pages" | "react" | (string & {});

/** Framework labels in words (a badge's text). */
const FRAMEWORK_NAMES: Record<string, string> = { "next-app": "Next.js", "next-pages": "Next.js", react: "React", "react-router": "React Router", remix: "Remix", expo: "Expo", angular: "Angular", vue: "Vue", nuxt: "Nuxt", svelte: "Svelte", sveltekit: "SvelteKit", express: "Express", fastify: "Fastify", hono: "Hono", koa: "Koa", elysia: "Elysia", nestjs: "NestJS", electron: "Electron", solid: "Solid", solidstart: "SolidStart" };

/** A framework label in words: `next-app` → Next.js; an unknown one capitalised (`remix` → Remix). */
export const frameworkName = (f: Framework): string => FRAMEWORK_NAMES[f] ?? f.charAt(0).toUpperCase() + f.slice(1);

/** A generic type parameter: `T`, its constraint (`extends …`) and default (`= …`), as written. */
export interface TypeParam {
  name: string;
  constraint?: string;
  default?: string;
}

export type NodeKind = "module" | "component" | "hook" | "serverAction" | "function" | "type" | "route" | "external";

/**
 * How a route segment (an app/ directory) takes part in the URL: `static` (`blog`), `dynamic`
 * (`[slug]`), `catchAll` (`[...slug]`), `optionalCatchAll` (`[[...slug]]`), `group` (`(marketing)`,
 * not in the URL), `slot` (`@modal`, parallel route, not in the URL), `intercept` (`(.)photo`),
 * `root` (app/ itself), `optional` (React Router: `:lang?`, `($lang)`, an optional static `edit?`).
 */
export type SegmentKind = "root" | "static" | "dynamic" | "catchAll" | "optionalCatchAll" | "group" | "slot" | "intercept" | "optional";

/** A route: a Next.js App Router directory with special files, a TanStack Router file route (`router: "tanstack"`), or a React Router / Remix route (`router: "react-router"`, its URL in React Router's syntax: `/concerts/:city`, `/files/*`, `/:lang?/about`). */
export interface RouteInfo {
  /** Whose route it is: Next.js (default), TanStack Router (`tanstack`: `createFileRoute`, its id as `name`), or another adapter's id. */
  router?: "next" | "tanstack" | (string & {});
  /** The URL pattern (`/blog/[slug]`); groups and slots don't appear in it. */
  url: string;
  /** This directory's segment as written (`[slug]`, `(app)`, `@modal`), "" for app/ itself. */
  segment: string;
  segmentKind: SegmentKind;
  /** Dynamic parameters along the URL (`["slug"]`). */
  params: string[];
  /** What the route serves: a page, an API (route.ts), or only shared UI (layout, loading…). */
  kind: "page" | "api" | "segment";
  /** Its special files by role (`page`, `layout`, `loading`, `error`, `not-found`, `template`, `default`, `route`; a route object's `loader`, `action`) → module (or declaration) ids. */
  files: Partial<Record<string, NodeId>>;
  /** API routes: the HTTP methods route.ts exports. */
  methods?: string[];
  /** API routes: the method of `files.route` that answers, when that's a class or an object (`UsersController.create`). */
  member?: string;
  /** An endpoint known from the server's OpenAPI file (`router: "openapi"`): what it takes and answers. */
  openapi?: OpenApiInfo;
  /** The nearest enclosing route. */
  parent?: NodeId;
  /** TanStack: a higher-order component around its component (`component: withViewHeader(WikiView)` → withViewHeader). */
  wrapper?: NodeId;
  /** Written in a component's JSX (`<Routes>`, wouter's `<Route>`) or hook (`useRoutes`): the component they show in (the file, for its own code). */
  in?: NodeId;
  /** Next.js only: how it renders and the middleware in front of it. */
  next?: NextRouteInfo;
}

/** A field of what an endpoint takes or answers, as its OpenAPI file says. */
export interface ApiField {
  name: string;
  type: string;
  optional?: true;
  /** An object's own (an array's: of what it holds). */
  fields?: ApiField[];
}
export interface OpenApiInfo {
  summary?: string;
  query?: ApiField[];
  takes?: { type: string; fields: ApiField[] };
  answers?: { status: string; type: string; fields: ApiField[] };
}

/** A Next.js route's own details (`RouteInfo.next`, schema v4; top-level on RouteInfo before). */
export interface NextRouteInfo {
  /**
   * How Next renders it (pages and API routes), as `next build` labels it: `static` (○ prerendered),
   * `ssg` (● prerendered for generateStaticParams), `dynamic` (ƒ on every request). `revalidate`:
   * seconds between regenerations (ISR). `reasons`: why it's dynamic / static, as found in the code.
   */
  rendering?: {
    /** `ppr`: ◐ Partial Prerender (Cache Components) — a static shell, request-time parts streamed in. */
    mode: "static" | "ssg" | "ppr" | "dynamic";
    revalidate?: number;
    /** Cache Components: seconds until cached data expires (from cacheLife). */
    expire?: number;
    /** Cache Components: request-time data outside <Suspense> — `next build` fails (blocking prerender). */
    blocking?: boolean;
    reasons: string[];
  };
  /** The middleware (middleware.ts / proxy.ts) that runs before this route, and the matcher that selects it. */
  middleware?: { id: NodeId; matcher?: string; conditions?: string[] };
}

/** A `"use cache"` scope: `"use cache"` / `"use cache: remote"` / `"use cache: private"`, in the function or the whole file. */
export interface CacheInfo {
  variant: "default" | "remote" | "private";
  scope: "function" | "file";
  /** cacheLife as written (`hours`, `{ revalidate: 60 }`); revalidate / expire in seconds when known. */
  life?: string;
  revalidate?: number;
  expire?: number;
  tags?: string[];
}

/** One entry of a middleware's `config.matcher`, as written; `has` / `missing` as "cookie session", "header x-flag=1"… */
export interface MiddlewareMatcher {
  source: string;
  has?: string[];
  missing?: string[];
}

/** Where a declaration sends the user or a request, as written in the source. */
export interface Navigation {
  via: "link" | "push" | "replace" | "redirect" | "rewrite" | "fetch" | "revalidate";
  /** The target as written: `/blog/[…]` stands for a template part. */
  href: string;
  /** The route it matches, when it's a path of this app. */
  route?: NodeId;
}

/**
 * A call to an API — another service, maybe in another repo or language: where the call graph ends
 * (nothing behind it is followed). `fetch(url, { method })`; a typed RPC client's chain
 * (`api.users[':id'].$get(…)`, Hono); an HTTP client's method (`axios.get('/users')`, `api.post(…)`);
 * a tRPC procedure (`trpc.user.byId.useQuery()`).
 */
export interface ApiCall {
  via: "fetch" | "rpc" | "http" | "trpc";
  /** GET / POST / … ; tRPC: QUERY / MUTATION. */
  method: string;
  /**
   * As written: `/changes/:change/design-docs/:id`, `https://api.x.com/users/[…]` (`[…]`: a computed part), tRPC `user.byId`.
   * Constants are filled in (`{API_URL}/x` → `https://api.x.com/x` when the project defines it); a name left in braces
   * (`{API_URL}`, `{url}`) is one that isn't a string constant of the project — an environment variable, a parameter
   * (the call tree fills a parameter in from the call site's arguments, EdgeCall.args).
   */
  path: string;
  /** The method is the parameter by this name (`request(method, url)`): the call tree fills it in from the call site; `method` until then. */
  methodFrom?: string;
  /** What the client puts before every path (`axios.create({ baseURL })`), constants filled in. */
  base?: string;
  /** The client it goes through (`api`, `axios`, `trpc`); none for fetch. */
  client?: string;
  /**
   * Told where it's handed over whole, not where it's sent: `this.request({ path, method })` in a generated
   * client, whose own sending (a runtime, a fetch function from a configuration) can't be read. The
   * function it's handed to (`request`).
   */
  through?: string;
  line: number;
  /** Made in a component's or hook's event handler (`onClick`, a local `handleSubmit`, `useMutation`'s function), not on load. */
  event?: true;
}

/** Fields of one table a database call touches. */
export interface DbFields {
  /** The table (`DbTable.id`). */
  table: string;
  fields: string[];
  /** Every field of the table (no `select`): `fields` lists them where the schema is known. */
  all?: true;
  /** Reached through another table's relation (`include: { author: … }`): its name there. */
  relation?: string;
  /** Some of the fields are only known when the code runs (a spread, a computed key). */
  more?: true;
}

/**
 * A call to the database (Prisma, Drizzle…), as the code writes it: a leaf of the call tree, as an API
 * call is. A field is read when the query fetches it, whether or not the code then uses it.
 */
export interface DbCall {
  via: "prisma" | "drizzle" | (string & {});
  /** `findMany`, `select`, `insert`… */
  op: string;
  /** The table's id; none: it can't be told (raw SQL). */
  table?: string;
  /** The table as the code names it (`article`). */
  name: string;
  line: number;
  col?: number;
  reads?: DbFields[];
  writes?: DbFields[];
  /** What it looks for or sorts by (`where`, `orderBy`). */
  filters?: DbFields[];
  /** What it touches can't be told from the code (raw SQL, arguments made elsewhere). */
  unknown?: true;
  /** Made in an event handler (see Edge.event). */
  event?: true;
}

/** A table of the project's database, as its schema declares it (`schema.prisma`, Drizzle's `pgTable(…)`, an entity class). */
export interface DbTable {
  id: string;
  name: string;
  via: DbCall["via"];
  /** Its schema file from the project's root, and the line it starts on. */
  file: string;
  line: number;
  fields: { name: string; type: string; line?: number; /** A relation: the other table. */ relation?: string }[];
}

/** A React Query query or mutation it defines (`queryOptions`, `useQuery`, `useMutation`…), by its key: literal parts as written, the rest `{expr}`. */
export interface QueryUse {
  kind: "query" | "mutation";
  key?: string[];
  line: number;
}

export type ModuleType = "server" | "client" | "shared";

/** The role a file plays for its framework (a route module, a layout, the middleware…). */
export type FileRole =
  | "page"
  | "layout"
  | "template"
  | "loading"
  | "error"
  | "not-found"
  | "route"
  | "middleware"
  | "default"
  | "api";

/** @deprecated Schema v2 name of FileRole. */
export type NextRole = FileRole;

/** A framework adapter that read the project (frameworks/ in the scanner): its id and name. */
export interface FrameworkInfo {
  /** `next`, `react`, `tanstack-router`… */
  id: string;
  /** As people say it: `Next.js`, `React`, `TanStack Router`. */
  name: string;
}

export interface Loc {
  line: number;
  col: number;
}

export interface PropDef {
  name: string;
  type?: string;
  optional: boolean;
  default?: string;
  /** The type annotation as written in the source (kept when the type pass fills `type`): what a diff compares. */
  written?: string;
  /**
   * Where the prop is declared when it isn't the project's own: a package (`react` for `@types/react`'s
   * DOM attributes, `@chakra-ui/react`) or TypeScript's lib (`lib.dom`). The details list the project's
   * own props and keep these behind "Show more".
   */
  from?: string;
}

export interface ParamDef {
  name: string;
  type?: string;
  optional?: boolean;
  default?: string;
  /** The type annotation as written (see PropDef.written). */
  written?: string;
}

export interface Signature {
  params: ParamDef[];
  returnType?: string;
  /** The return type annotation as written (see PropDef.written). */
  returnWritten?: string;
  /** A hash of the returned code (`return` statements, or an arrow's expression body): a diff tells "returns something else" by it. */
  returnHash?: string;
}

export interface HookUsage {
  /** Hook name as called, e.g. `useState` or `React.useState`. */
  hook: string;
  /** Linked graph node (local hook or external module). */
  targetId?: NodeId;
  /** Source text of the arguments. */
  args: string[];
  /** Source text of the binding pattern, e.g. `[open, setOpen]`. */
  assignedTo?: string;
  returnType?: string;
  loc: Loc;
}

export interface FnDef {
  name: string;
  isAsync: boolean;
  params: ParamDef[];
  returnType?: string;
  loc: Loc;
  /** Class methods: their last line. */
  endLine?: number;
}

export type ConditionKind =
  | "and"
  | "or"
  | "ternary-true"
  | "ternary-false"
  | "if"
  | "early-return"
  | "switch-case"
  | "map"
  | "render-prop"
  | "prop"
  | "suspense"
  | "error-boundary";

export interface Condition {
  kind: ConditionKind;
  /** Source text, e.g. `user && isAdmin` → expr `user`. */
  expr: string;
  /**
   * Render trees only (never on edges): where the construct that decides this condition starts (the
   * `if` / `switch` statement, the `&&` / `||` / `?:` expression, the `.map` / render-prop callback),
   * so coverage can tie it to that branch. Absent on `prop` / `suspense` / `error-boundary`.
   */
  at?: Loc;
  /** `if` / `early-return`: which arm of the `if` leads to this render (0 = then, 1 = else / skipped), istanbul's order. */
  side?: 0 | 1;
}

export interface JsxProp {
  name: string;
  /** Source text of the value (truncated); `true` for boolean shorthand. */
  value?: string;
  isSpread?: boolean;
}

export interface JsxNode {
  tag: string;
  native: boolean;
  targetId?: NodeId;
  props: JsxProp[];
  /** Conditions relative to the parent element. */
  conditions: Condition[];
  loc: Loc;
  /** The file `loc` is in, when it isn't the component's own (Angular's `templateUrl`): its path from the project's root. */
  file?: string;
  children: JsxNode[];
  /**
   * A placeholder, not an element: where the component renders one of its own props (`{header}`,
   * `{children}`, `{props.footer}`, or handed on: `<Bar title={header} />`); the prop's name.
   * `tag` is `{header}`, no `targetId`. What the caller hands as that prop renders here.
   */
  slot?: string;
}

/** A node's Next.js details (`GraphNode.next`, schema v4; top-level on GraphNode before). */
export interface NextNodeInfo {
  /** Request-time APIs it calls (`cookies()`, `headers()`, `fetch … no-store`…): they make a route dynamic. */
  dynamicApis?: string[];
  /** `"use cache"` (Cache Components): how it's cached — variant, where the directive is, cacheLife and cacheTag. */
  cache?: CacheInfo;
  /** `revalidateTag` / `updateTag` calls: the cache tags it invalidates. */
  invalidates?: { via: "revalidateTag" | "updateTag"; tag: string }[];
  /** Middleware modules: their `config.matcher` (none → it runs on every route). */
  middleware?: { matchers: MiddlewareMatcher[] };
}

export interface GraphNode {
  id: NodeId;
  kind: NodeKind;
  name: string;
  /** Path relative to Snapshot.rootDir (for external: the module specifier). */
  filePath: string;
  /** Calls to libraries' functions (`queryOptions(…)`, `clsx(…)`, `zod.object(…)`): name, package, line. Libraries' hooks are in `hooksUsed`. */
  libraryCalls?: { name: string; lib: NodeId; line?: number }[];
  /** Calls to an API it makes itself (not through what it calls): the call graph's leaves. */
  apiCalls?: ApiCall[];
  /** Its calls to the database: leaves of the call graph too. */
  dbCalls?: DbCall[];
  /** A class: its methods calling its own other methods (`this.load()`), by method (`member`) and where from (`in`). */
  selfCalls?: EdgeCall[];
  /** React Query queries / mutations it defines. */
  queries?: QueryUse[];
  /** React Query keys it invalidates / refetches / resets (a key matches every query it prefixes). */
  invalidatesQueries?: string[][];
  /** Next.js only: request-time APIs, "use cache", tag invalidation, middleware matchers. */
  next?: NextNodeInfo;
  /** Route nodes (`kind: "route"`). */
  route?: RouteInfo;
  /** Where this declaration navigates / sends requests (matched to routes where possible). */
  navigations?: Navigation[];
  /** Generic type parameters (`<T extends Item = Item>`) of a type, function, hook or component. */
  typeParams?: TypeParam[];
  /** Interfaces: what they extend, as written (`Base`, `Omit<Props, "x">`). */
  extends?: string[];
  /** Type declarations (`kind: "type"`): the declaration as written — the type's full preview. */
  typeText?: string;
  typeKind?: "interface" | "type" | "enum";
  /**
   * Named types this declaration's annotations refer to, by the name used in its source → the node
   * they resolve to (a `type` node, or an external package for library types). Lets UIs link type text.
   */
  typeRefs?: Record<string, NodeId>;
  /** A project file that isn't source code (CSS, images, JSON…): a module node without declarations. */
  asset?: boolean;
  /** A project file that's imported but doesn't exist (a tsconfig alias or relative path to nothing). */
  missing?: boolean;
  /** For missing files: the import specifier as written. */
  specifier?: string;
  absPath?: string;
  loc?: Loc;
  /** Declarations: their last line. Files and declarations: a hash of their source text (diffs tell changed ones by it). */
  endLine?: number;
  /** Files (and declarations standing for their file): how many lines the file has. */
  lines?: number;
  hash?: string;
  moduleType?: ModuleType;
  /** The role the file plays for its framework (page, layout, middleware…); a file's default export shares it. Schema v2: `nextRole`. */
  role?: FileRole;
  /**
   * A declaration standing for its whole file: the file declared only it (and exported it), and the
   * scan merged the two (`mergeSingleExport`). Its id is the file's; `fileName` is the file's name.
   */
  file?: boolean;
  fileName?: string;
  /** For decls: owning module node id. */
  moduleId?: NodeId;
  exported?: boolean;
  /** Export names under which the decl is exported (`default` for default export). */
  exportNames?: string[];
  isAsync?: boolean;
  directives?: string[];
  props?: PropDef[];
  signature?: Signature;
  hooksUsed?: HookUsage[];
  functions?: FnDef[];
  renderTree?: JsxNode[];
}

/**
 * - invokes: a declaration (or module-level code) calls / constructs / references-as-handler another declaration.
 * - invokesAction: the same, when the target is a server action.
 * (Schema v1 named these `calls` / `callsAction`.)
 */
/**
 * `usesType`: a declaration's annotations (props, params, return type, extends…) refer to a type declaration.
 * Routes: `routeFile` (route → its page/layout/… module), `routeChild` (route → nested route),
 * `navigates` (Link / router.push / redirect → page route), `fetches` (fetch → API route),
 * `revalidates` (revalidatePath → route).
 */
export type EdgeKind =
  | "imports"
  | "declares"
  | "renders"
  | "invokes"
  | "usesHook"
  | "invokesAction"
  | "usesType"
  | "routeFile"
  | "routeChild"
  | "navigates"
  | "fetches"
  | "revalidates"
  /** Middleware (middleware.ts / proxy.ts) → each route its matcher selects (every route without a matcher). */
  | "runsBefore"
  /** revalidateTag / updateTag → the "use cache" declarations tagged with it. */
  | "invalidates";

export type ImportType = "static" | "dynamic" | "lazy" | "next-dynamic" | "type-only" | "reexport";

export interface Edge {
  from: NodeId;
  to: NodeId;
  kind: EdgeKind;
  importType?: ImportType;
  /** Cumulative conditions from the component root to this render. */
  conditions?: Condition[];
  /** When the same target is rendered at several places: conditions of each occurrence. */
  variants?: Condition[][];
  /** Imported / used names. */
  specifiers?: string[];
  /** Navigation edges: the target as written, and how (`link`, `push`, `redirect`…). */
  href?: string;
  via?: Navigation["via"];
  /** Calls (`invokes`, `invokesAction`, `usesHook`): the line in the caller's file of its first call. */
  line?: number;
  /** Its column (1-based), only for a real call (`f()`, `new F()`, a hook): never for a value use (`items.map(format)`). */
  col?: number;
  /**
   * `invokes` into or out of a class: each call, first one per method — `member` the target's method
   * (`Foo.find()`, `repo.find()` with `repo: Foo`, `this.repo.find()`), `in` the caller's method when
   * the caller is a class.
   */
  calls?: EdgeCall[];
  /** `invokes` / `invokesAction` from a component or hook: every call of it is made in an event handler (`onClick`, `useCallback`…), not on load. */
  event?: true;
}

export interface EdgeCall {
  member?: string;
  in?: string;
  line: number;
  /** 1-based column of the call (see Edge.col). */
  col?: number;
  /** The arguments that are URLs, constants filled in (`""` for the others): the call tree fills the callee's URL parameters in with them. */
  args?: string[];
  /** What else the callee puts in a request, by its parameter's name: an address without a slash, a method, a property of an object handed over. */
  named?: Record<string, string>;
  /** The file the call is in, when it isn't the caller's own (a template's): its node. */
  file?: NodeId;
  /** Made in an event handler (see Edge.event). */
  event?: true;
}

export interface ScanStats {
  files: number;
  durationMs: number;
  phases: Record<string, number>;
  cacheHits: number;
  types: boolean;
}

export interface Snapshot {
  /** The database's tables, when the project has their schema and something asks for them. */
  tables?: DbTable[];
  schemaVersion: number;
  /**
   * How it was built (scanner/src/version.ts: schema, extraction and graph versions). One built
   * another way (or before this was recorded) is read again when opened. Compare for equality only.
   */
  scanVersion?: string;
  createdAt: string;
  rootDir: string;
  entry: string;
  framework: Framework;
  /** The framework adapters that read it, in precedence order (absent before schema v3). */
  frameworks?: FrameworkInfo[];
  /** Next.js settings that change how routes render (`cacheComponents` in next.config). */
  next?: { cacheComponents?: boolean };
  stats: ScanStats;
  /** A diff snapshot: the head's graph, and what changed against the base. */
  diff?: SnapshotDiff;
  /** How it was scanned: `mergeSingleExport` — files declaring one exported thing became that declaration. */
  options?: { mergeSingleExport?: boolean };
  /**
   * Scanned at a commit rather than the checkout: the newest commit of origin's default branch
   * (`ref`: `origin/main`), fetched and exported to a temporary folder. `rootDir` is still the folder asked for.
   */
  commit?: { ref: string; sha: string; subject?: string; date?: string };
  nodes: Record<NodeId, GraphNode>;
  edges: Edge[];
}

export type ChangeKind = "added" | "removed" | "changed";

/** A commit a diff compares: the ref as asked for (`main`, `refs/pull/12/head`), its sha and subject. */
export interface DiffSide {
  ref: string;
  sha: string;
  subject?: string;
  /** The head is the working tree: the checkout at `sha` plus its uncommitted changes. */
  worktree?: boolean;
  /** The head is a pull / merge request: what the CLI said about it (when it was listed by one). */
  request?: { number: number; provider: "github" | "gitlab"; title?: string; author?: string; url?: string };
}

/**
 * What changed between two commits (a branch or pull / merge request against its base). The snapshot
 * holding it is the head's; `removed` keeps what only the base had, so UIs can draw it as ghosts.
 */
export interface SnapshotDiff {
  base: DiffSide;
  head: DiffSide;
  /** The commit compared against: the merge-base of base and head (what the request's own diff shows), or base itself. */
  against: "merge-base" | "base";
  compared: string;
  /** Node id (the head's) → how it changed. Unchanged nodes aren't listed. */
  nodes: Record<NodeId, ChangeKind>;
  /** Nodes only the base had, as they were (ids as in the base). */
  removed: Record<NodeId, GraphNode>;
  /** Props / params / return types carry their annotations as written (`written`): signatures are compared by those. */
  annotations?: boolean;
  /** Changed nodes as they were in the base (by head id), without their render trees: for before → after. */
  before: Record<NodeId, GraphNode>;
  /** Base id → head id, for nodes in renamed files. */
  renamed: Record<NodeId, NodeId>;
  /** Edges only the head has, and edges only the base had (base edges use head ids where renamed). */
  edges: { added: Edge[]; removed: Edge[] };
  /** Changed files under the scanned folder (paths relative to it). */
  files: { path: string; status: "added" | "modified" | "deleted" | "renamed"; from?: string; additions: number; deletions: number }[];
  /** The scanned folder is a folder of the repository: the changed files elsewhere in it (`../api/server.ts`). */
  outside?: SnapshotDiff["files"];
  /**
   * Claude's changes in a conversation (the Claude panel): the working tree against the project as it
   * was when the conversation started (`at`). Shown like a comparison, but the view is still the
   * working tree (never saved; not a "compare" view). `compared` is a commit no ref points to.
   */
  session?: { at: string };
}

export interface SnapshotIndexEntry {
  file: string;
  createdAt: string;
  rootDir: string;
  framework: Framework;
  nodeCount: number;
  edgeCount: number;
  durationMs: number;
  /** The snapshot's `scanVersion`: how it was built (absent: before that was recorded). */
  scanVersion?: string;
  /** Which view of the project it is: the folder (working tree), a branch's newest commit, or a comparison. Absent on entries written before it was recorded. */
  kind?: "worktree" | "branch" | "diff";
  /** Diff snapshots: what they compare (refs and short shas), how many nodes changed, and how. */
  diff?: { base: string; head: string; changes: number; worktree?: boolean; against?: "merge-base" | "base" };
  /** Read from a branch's commit rather than the folder (the latest from origin): which. */
  commit?: { ref: string; sha: string };
}

/**
 * A scan as seen by a UI (NDJSON lines from POST /api/scan): progress, the structure snapshot as
 * soon as it's written, then the typed snapshot replacing the same file.
 */
export type ScanEvent =
  /**
   * Progress. `parse`: files parsed out of those found so far (more may be found as imports are
   * followed); `types`: files typed out of the total, `loading` while TypeScript loads the project.
   */
  | { type: "progress"; stage: "discover" | "parse" | "graph" | "types"; done?: number; total?: number; loading?: boolean }
  /** The structure snapshot is written; `typesPending` → a `types` event follows. */
  | { type: "result"; file: string; stdout: string; ms: number; warnings: string[]; typesPending: boolean }
  /** The typed snapshot replaced `file`. `typed: false` → the type pass failed (see warnings). */
  | { type: "types"; file: string; ms: number; typed: boolean; warnings: string[] }
  | { type: "error"; message: string }
  /** Stopped on request. A structure snapshot already written stays (untyped). */
  | { type: "cancelled" }
  | { type: "done" };

/**
 * A Claude Code session working on the open project (POST /api/agent → NDJSON of these).
 * Text arrives as `delta`s while it is written, then once whole as `text`. Only the main agent's
 * messages are sent; a subagent's file edits still come as `file` events.
 */
/** Tokens one turn used: input (fresh), cache read / written, output. */
export interface AgentTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** One usage-limit meter of a claude.ai plan. */
export interface AgentLimit {
  /** The meter: `session`, `weekly_all`, `weekly_scoped` (usage endpoint) or a rate-limit type (`five_hour`, `seven_day`, `seven_day_opus`…). */
  kind: string;
  /** How people read it: "Session", "Week · all models", "Week · Opus". */
  label: string;
  /** Its group, shown as a heading: "session", "weekly", "other". */
  group: string;
  /** Share of the window used, 0–100. */
  percent: number;
  /** When the window resets (ISO 8601). */
  resetsAt?: string;
  /** The server's grading: normal, warning, critical. */
  severity?: string;
  /** The meter a single-value indicator shows (the server's pick). */
  active?: boolean;
}

/**
 * A question from an assistant, or a field of an MCP server's form. Only Claude's own questions keep
 * their answers in the conversation (`permission_done`): Codex's and a form's may hold secrets.
 */
export interface AgentQuestion {
  id: string;
  header: string;
  question: string;
  isSecret: boolean;
  isOther: boolean;
  /** Several options may be picked. */
  multiSelect?: boolean;
  /** May be left without an answer. */
  optional?: boolean;
  /** What is typed, when it isn't plain text. */
  input?: "number" | "integer" | "email" | "url" | "date" | "datetime-local";
  /** The smallest and largest number, or the shortest and longest text. */
  min?: number;
  max?: number;
  /** Filled in to start with (an option's label, several, or text). */
  initial?: string | string[];
  /** `preview`: Markdown or ASCII art shown while the option is picked. */
  options: { label: string; description: string; preview?: string }[];
}

/** An MCP server asks (elicitation): its name, what it says, and a page to open when it isn't a form. */
export interface AgentForm {
  server: string;
  message: string;
  url?: string;
}

/** "Always allow", as Claude Code offers it: the rules it would add, kept in the project or until the turn ends. */
export interface AgentAlways {
  scope: "project" | "turn";
  rules: string[];
}

export type AgentEvent =
  /** The session started (or resumed): its id continues it later (`resume`). */
  | { type: "session"; sessionId: string; model: string; cwd: string; permissionMode: string; agent?: string }
  /** The commands of the MCP servers the session has now (all of them, each time they change). */
  | { type: "mcp_commands"; commands: McpCommand[] }
  | { type: "delta"; text: string }
  | { type: "text"; text: string }
  /** Claude Code summarised the conversation to free up context: by itself (`auto`) or by /compact; tokens before and after, when it says. */
  | { type: "compacted"; auto: boolean; before?: number; after?: number }
  /** A tool call: `summary` is a short, readable form of its input (a path, a command). */
  | { type: "tool"; id: string; name: string; summary: string }
  | { type: "tool_result"; id: string; error: boolean }
  /** A file Claude created or changed (`path` relative to the project folder; `absPath` as is). */
  | { type: "file"; path: string; absPath: string; tool: string }
  /**
   * Claude asks to run a tool the permission mode doesn't allow by itself: answer with POST
   * /api/agent/permission. `input` is the whole call (a Bash command as is, else its JSON) so the user
   * sees everything they allow; `truncated`: chars left out past `PERMISSION_INPUT_MAX` (very rare).
   */
  | { type: "permission"; id: string; tool: string; summary: string; input: string; truncated?: number; blockedPath?: string; questions?: AgentQuestion[]; /** Words can answer it: a typed message in place of picking, or what to do instead of the refused call. */ freeReply?: boolean; form?: AgentForm; always?: AgentAlways }
  /** The permission was answered (here or elsewhere), or the session ended while it was waiting. `answers`: what was picked, a line a question (one line: a typed message). */
  | { type: "permission_done"; id: string; allowed: boolean; answers?: string[] }
  /**
   * The open snapshot (`snapshot` in the request) was read again into the same file: reload it.
   * `files`: what changed since the last refresh (paths relative to the project). `typed`: with the
   * type pass (the last refresh of a turn); otherwise unchanged files keep their cached types.
   */
  | { type: "refresh"; file: string; files: string[]; typed: boolean; ms: number; nodeCount: number; diff?: SnapshotDiff }
  /**
   * The conversation's baseline (the project as it was before Claude's first edit): send its `id` as
   * `baseline` with the next turns, and every refresh carries Claude's changes since then (`diff`).
   * `sha`: the working tree then, as a commit (absent outside git: no code diffs).
   */
  | { type: "baseline"; id: string; at: string; sha?: string }
  /**
   * Every file changed since the conversation's baseline (project-relative; the new path of a rename),
   * read from git (the baseline commit against the working tree, untracked files too, whitespace too):
   * also what Bash changed (formatters, codegen, mv, sed). Sent after tool results and at the turn's end
   * when the list changed; only with a git baseline. The page merges it with the `file` events' list.
   */
  | { type: "changes"; files: string[] }
  | { type: "refresh_error"; message: string }
  /** The turn ended: Claude's final text, what it cost, and the tokens its main loop used (`tokens`, when Claude Code says). */
  | { type: "result"; ok: boolean; text: string; sessionId: string; turns: number; costUsd: number; ms: number; tokens?: AgentTokens }
  /**
   * The claude.ai plan's usage limits (subscription logins only): every meter Claude Code knows of,
   * as the usage endpoint gives them (after a turn), or the one a rate-limit notice named (during one).
   */
  | { type: "limits"; rows: AgentLimit[]; complete: boolean }
  /** Commands and agents Claude left running in the background (all of them, in words). After a `result` they hold the turn open: Claude goes on by itself when they end. */
  | { type: "background"; tasks: string[] }
  /** What this turn did that a flow's file events wait for (`fileRules` in the request), once it ended well. */
  | { type: "flow_files"; hits: FlowFileHit[] }
  | { type: "error"; message: string }
  | { type: "cancelled" }
  /** Claude finished planning (plan mode's ExitPlanMode): the plan, shown as a card; the turn then ends as "Plan ready". */
  | { type: "plan"; id: string; text: string }
  /** Claude's task list (TodoWrite), whole each time. */
  | { type: "todos"; items: AgentTodo[] }
  | { type: "done" };

/** How a turn may act: Ask (read only), Plan (plan mode), Edit (edits in the project go ahead). */
/**
 * How Claude may act (Claude Code's permission modes, plus a read-only one): `ask` read only, `plan`
 * plan mode, `default` ask before edits, `edit` accept edits, `auto` the classifier decides, `bypass`
 * no permission checks.
 */
export type AgentMode = "ask" | "plan" | "default" | "edit" | "auto" | "bypass";
export const AGENT_MODES: readonly AgentMode[] = ["ask", "plan", "default", "edit", "auto", "bypass"];

/** A subagent Claude Code can run: a built-in of the app, or a `.claude/agents/<name>.md` file (project or user). */
export interface AgentDef {
  name: string;
  /** What the user calls it, in any words; absent: its `name`, which stays what the assistants and flows know it by. */
  title?: string;
  description: string;
  source: "builtin" | "project" | "user";
  model?: string;
  tools?: string[];
  /** Skills it works with, by name: Claude Code's own `skills`, for the others a line at the end of its instructions. */
  skills?: string[];
  /** Codex's agents: `sandbox_mode = "read-only"`. */
  readOnly?: boolean;
  prompt: string;
  /** The file it was read from (project and user ones). */
  file?: string;
  /** Frontmatter keys kept as written (not a single-line value the form can edit): shown read-only, never rewritten. */
  locked?: string[];
  /** Codex's and Gemini's: the file as the user reads it (`.codex/agents/x.toml`, `~/…`). */
  place?: string;
  /** The file's name without its ending (project and user agents): what Edit and Delete address, whatever `name` says. */
  id?: string;
  /** Why the app can't ask the assistant for it by this name (not offered, never sent); absent when it can. */
  invalid?: string;
}

/** A skill (`.claude/skills/<name>/SKILL.md`, project or user). */
export interface SkillDef {
  name: string;
  /** What the user calls it, in any words; absent: its `name`, which stays what the assistants and flows know it by. */
  title?: string;
  description: string;
  /** `builtin`: the app's own (it has no file). */
  source: "builtin" | "project" | "user";
  file: string;
  body?: string;
  /** Codex's and Gemini's: the file as the user reads it. */
  place?: string;
  /** Its folder's name: what Edit and Delete address, whatever `name` says. */
  id?: string;
  /** Why the app can't switch it off by this name (no switch, never sent); absent when it can. */
  invalid?: string;
}

// ── Loop graphs (`.claude/loops/<name>.json`, scanner/src/agentLoops.ts, viewer lib/loopGraph.ts) ──

/** When a connection is taken: always, or on the step's pass / fail outcome. */
export type LoopWhen = "always" | "pass" | "fail";
/** A step of a loop graph: an agent turn, a package.json script, a checkpoint (waits for the owner), the contracts or an end. */
export type LoopNode =
  | {
      id: string;
      kind: "agent";
      label: string;
      /** A Library agent's name; "" = Default. */
      agent: string;
      /** A skill the step starts with, by name (version 8). */
      skill?: string;
      instructions: string;
      /** Runs in mode "ask". */
      readOnly?: boolean;
      /** A new session every round. */
      fresh?: boolean;
      /** Verdict words (default DONE / CHANGES). */
      verdict?: { pass: string; fail: string };
      /** A file name in the handoff folder; "{round}" becomes this step's round. */
      writes?: string;
      /** The parallel group this step is a branch of (x, y are then relative to the group). */
      group?: string;
      /** A branch that edits the project in its own copy (a git worktree), merged back when the group ends (version 3). */
      tree?: true;
      x: number;
      y: number;
    }
  | { id: string; kind: "script"; label: string; script: string; x: number; y: number }
  | { id: string; kind: "human"; label: string; /** Shown on the card. */ instructions: string; x: number; y: number }
  /** The project's contracts, held against what the flow did. Nothing to set: its connections say what happens next. */
  | { id: string; kind: "contracts"; label: string; x: number; y: number }
  /** Something that happens in the project. As a start it can run the flow by itself; later on the flow waits for it. Nothing to set, but a schedule's times (`every`, only with "schedule"). */
  | { id: string; kind: "event"; label: string; on: FlowEventKind; every?: FlowSchedule; /** A file event's settings (version 9). */ files?: FlowFiles; x: number; y: number }
  /** Something the app does in git itself: done, or not (refused, declined, failed). Nothing to set. */
  | { id: string; kind: "action"; label: string; do: FlowGitAction; x: number; y: number }
  /** A notification in the app (version 12). It has no result: one connection, always, and what came before it goes on past it. */
  | { id: string; kind: "action"; label: string; do: "notify"; /** One line; `{step}` and `{branch}` are filled in. */ text: string; tone: FlowTone; x: number; y: number }
  | { id: string; kind: "end"; label: string; x: number; y: number }
  /** A parallel group: its branches (the agent steps naming it) run at once; `join` decides when it has pass / fail connections. */
  | { id: string; kind: "parallel"; label: string; join: "all" | "any"; x: number; y: number };
export interface LoopEdge {
  id: string;
  from: string;
  to: string;
  when: LoopWhen;
  /** 1–10: how many times it may be taken in one run. */
  max?: number;
}
export interface LoopGraph {
  /** 1, 2 when the graph has a parallel group, 3 when a branch edits its own copy, 4 when it checks the contracts, 5 when it has an event or an action, 6 for the events beyond commit, push, request and merged, 7 for a schedule, more than one start or a time limit, 8 when a step names a skill, 9 for an event about files, 10 for one about the architecture, 11 for a manual start, 12 for a notification (the lowest version that can hold it). */
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
  /** = the file name. */
  name: string;
  /** What the user calls it, in any words; absent: its `name`, which stays what it is saved and found by. */
  title?: string;
  description?: string;
  /** 1–10: how many times one step may run. */
  max: number;
  layout: "LR" | "TB";
  start: string;
  /** A project-relative folder the steps write their files in (named in prompts only). */
  handoff?: string;
  /** Minutes of work after which a run outside the chat stops (absent: 30). Waiting doesn't count. */
  limit?: number;
  nodes: LoopNode[];
  edges: LoopEdge[];
}
/** Whether you start it yourself, with your message as its task: it has a manual start, or begins with no event at all. */
export const startsByHand = (g: Pick<LoopGraph, "nodes" | "edges" | "start">): boolean => {
  const first = g.nodes.find((n) => n.id === g.start);
  return !!first && (first.kind !== "event" || flowStarts(g).some((n) => n.on === "manual"));
};
/** The event steps a flow starts on: its start, and every other event nothing leads to that leads somewhere (scanner/src/agentLoops.ts and viewer lib/loopGraph.ts). */
export function flowStarts(g: Pick<LoopGraph, "nodes" | "edges" | "start">): Extract<LoopNode, { kind: "event" }>[] {
  const events = g.nodes.filter((n): n is Extract<LoopNode, { kind: "event" }> => n.kind === "event");
  const first = events.filter((n) => n.id === g.start);
  return [...first, ...events.filter((n) => n.id !== g.start && !g.edges.some((e) => e.to === n.id) && g.edges.some((e) => e.from === n.id))];
}
/** Where a loop, agent or skill is saved: the project's `.claude` or the user's `~/.claude` (every project). */
export type LibraryScope = "project" | "user";
/** GET /api/agent/loops: the project's loop files, then the user's (`steps` = the nodes that are not end steps or groups). */
export interface LoopList {
  /** `scope` absent: the project's (an older server). */
  loops: ({ name: string; scope?: LibraryScope; steps: number; graph: LoopGraph } | { name: string; scope?: LibraryScope; invalid: string })[];
  truncated?: boolean;
}

/** The longest `title` of an agent, a skill or a flow. */
export const TITLE_MAX = 80;

/** What a new skill can start from. */
export interface SkillTemplate {
  /** As the form offers it. */
  label: string;
  name: string;
  description: string;
  body: string;
}

/** GET /api/agent/library: the agents and skills an assistant has in a project. */
export interface AgentLibrary {
  agents: AgentDef[];
  skills: SkillDef[];
  /** Starting points for a new skill. */
  skillTemplates?: SkillTemplate[];
  /** Some entries were left out (over 200 of a kind, or a file over 256 KB). */
  truncated?: boolean;
}

/** One entry of Claude's task list. */
export interface AgentTodo {
  text: string;
  status: "pending" | "in_progress" | "completed";
}

/**
 * One conversation with Claude about a project, as kept with the project (GET / PUT
 * /api/agent/history). `items` are the Claude panel's entries (the viewer's AgentItem), opaque here.
 */
export interface AgentConversationRecord {
  id: string;
  /** When its first message was sent (ISO); when it was put in the history. */
  startedAt: string;
  endedAt?: string;
  /** Its first message, short: how the history lists it. */
  title: string;
  items: unknown[];
  sessionId?: string;
  /** Whose session it is (none: Claude's). */
  engine?: AgentEngine;
  /** How hard the assistant thinks in it (none: as the AI settings say). */
  effort?: string;
  baseline?: { id: string; at: string; sha?: string };
  changed?: string[];
  /** Claude's last task list. */
  todos?: AgentTodo[];
  /** Parallel steps' own transcripts (the viewer's lanes), opaque here. */
  lanes?: Record<string, unknown>;
  /** Saved while a turn ran: which one, how many of its events are in it, and whether its last item is text still being written. */
  turn?: { id: string; seen: number; draft?: boolean; answered?: boolean; background?: string[] };
}

/** A project's conversations: the one going on, and the ones before it (newest first). */
export interface AgentHistory {
  current?: AgentConversationRecord;
  past: AgentConversationRecord[];
}

/** One writer of a fork (scanner/src/forks.ts): its branch and, once the fork is closed, what became of its work. */
export interface ForkLane {
  lane: string;
  label?: string;
  branch: string;
  /** "handoff": only its handoff file comes back (its edits die with its copy). */
  carry: "all" | "handoff";
  writes?: string;
  outcome?: "merged" | "unchanged" | "conflict" | "kept" | "discarded" | "lost";
  /** Project-relative files it changed (at most 200). */
  files?: string[];
  /** Repo-relative files it changed outside the project (a subfolder project: they land in the repo too). */
  outside?: string[];
  conflicts?: string[];
  /** Whose changes it clashed with: earlier steps' labels, or "your changes". */
  with?: string;
  /** Its work as a commit (conflict / kept). */
  sha?: string;
  handoffMissing?: boolean;
  /** Its copy is gone (an open fork listed after a crash). */
  missing?: boolean;
}
/** A loop's parallel step whose branches edit: one base, a copy per writer (POST /api/threads/fork, /fork/finish, GET /forks). */
export interface ForkRecord {
  id: string;
  rootDir: string;
  thread: string;
  group: string;
  loop?: string;
  createdAt: string;
  /** The snapshot commit every copy started from (the host's uncommitted files included). */
  base: string;
  handoff?: string;
  state: "open" | "closed";
  closedBy?: "merge" | "keep" | "discard";
  /** When it was closed (a closed fork is listed for a day after). */
  closedAt?: string;
  lanes: ForkLane[];
}

/** The assistants the app can work with: each is a built-in plugin (plugins/<id>) that turns it on or off. */
export type AgentEngine = "claude" | "codex" | "gemini";
export const AGENT_ENGINES: readonly AgentEngine[] = ["claude", "codex", "gemini"];
export const ENGINE_NAME: Record<AgentEngine, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini" };

/** Whether an assistant's command line tool is here: the executable, or why not. */
export interface EngineStatus {
  path: string | null;
  error?: string;
}

/** What an MCP server is, the same for every assistant: each keeps it in its own format (scanner/src/mcp). */
export interface McpDef {
  /** `http`: at an address (streamable HTTP), `sse`: at an address, the older way, `command`: a program started here. */
  type: "http" | "sse" | "command";
  url?: string;
  /** `$NAME` reads a variable. A value kept in the file that isn't one is never sent: `MCP_KEPT` stands for it. */
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}
/** Stands for a header's or variable's value the file holds: sent back unchanged, it stays as it is. */
export const MCP_KEPT = "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022";
/** Where a server is kept: `user` every project, `project` with the repository, `local` this project but only you (Claude). */
export type McpPlace = "user" | "project" | "local";
/** A server in one assistant's file. */
export interface McpEntry {
  assistant: AgentEngine;
  place: McpPlace;
  /** The file, whole and as the user reads it (`~/.codex/config.toml`, `.mcp.json`). */
  file: string;
  shown: string;
  /** None: a kind the app doesn't edit (`why`). */
  def?: McpDef;
  why?: string;
  /** Settings of it the app doesn't show, kept when it's changed. */
  extra: string[];
  /** Turned off in the assistant's own settings. */
  off?: boolean;
  /** From a folder above the project: shown, changed there. */
  above?: boolean;
  /** What differs from the first assistant's: "address", "command", "arguments", "headers", "variables". */
  differs?: string[];
  /** Claude, a server that came with the repository: whether you let it be used. */
  use?: "ask" | "yes" | "no";
}
/** One row: a server's name in one place, with every assistant that has it there. */
export interface McpServer {
  name: string;
  place: McpPlace;
  entries: McpEntry[];
}
/** An assistant's side of it: whether it's here, where it writes, what stops it. */
export interface McpAssistant {
  assistant: AgentEngine;
  installed: boolean;
  files: { user: string; project: string };
  /** A file that can't be read: its servers aren't listed and nothing is written to it. */
  broken?: { place: McpPlace; file: string; shown: string; line?: number; message: string }[];
  /** The assistant doesn't trust the project's folder: Codex leaves out the project's servers, Gemini all of them. */
  untrusted?: boolean;
}
/** GET /api/mcp */
export interface McpList {
  assistants: McpAssistant[];
  servers: McpServer[];
}
/** POST /api/mcp/save: each change on its own; what's in `was` is where it's moved from. */
export interface McpChange {
  assistant: AgentEngine;
  place: McpPlace;
  /** None: taken out. */
  def?: McpDef;
  was?: McpPlace;
  /** Only when it has no server of that name there. */
  add?: boolean;
  /** Whose file the held values (`MCP_KEPT`) come from, when not its own. */
  from?: AgentEngine;
}
export interface McpSaved {
  results: { assistant: AgentEngine; error?: string }[];
}
/** A command an MCP server offers Claude (its "prompts"): `name` is what's typed after the slash. */
export interface McpCommand {
  name: string;
  server: string;
  description: string;
}
export type McpState = "connected" | "sign-in" | "failed" | "off" | "waiting" | "unchecked";
/** POST /api/mcp/check: what each assistant says when it tries its servers. */
export interface McpChecked {
  results: { assistant: AgentEngine; name: string; state: McpState; message?: string }[];
  /** An assistant that couldn't say. */
  errors: { assistant: AgentEngine; message: string }[];
  /** Servers it has from elsewhere (a claude.ai account, a plugin): shown, not changed here. */
  elsewhere: { assistant: AgentEngine; name: string; address: string; state: McpState }[];
}

/** A turn a reloaded page can take back (POST /api/agent/attach). */
export interface HeldTurn {
  id: string;
  /** The project and thread, as the page sent them. */
  root: string;
  thread: string;
  /** A page has it. */
  attached?: boolean;
}

/** GET /api/agent: whether Claude Code can be started here. */
export interface AgentStatus {
  /** The `claude` executable used, or null when none was found (see `error`). */
  claude: string | null;
  error?: string;
  /** The other assistants' tools, for those asked about (`?engines=codex,gemini`). */
  engines?: Partial<Record<AgentEngine, EngineStatus>>;
  /** The turns running now: the project and the thread of each (several threads may work at once). */
  running?: { root: string; thread: string; /** A loop's parallel step running in the thread. */ lane?: string; /** A writer lane's fork. */ fork?: string }[];
  /** The turns whose events are kept for a page that reloads. */
  turns?: HeldTurn[];
  /** The most turns that may run at once. */
  limit?: number;
  /** The fake agent answers (PERVIDERE_FAKE_AGENT=1, for tests): no Claude Code is started. */
  fake?: boolean;
}

/** An uncommitted change in a project folder (GET /api/git/changes): what "Revert all changes" would undo. */
export interface ProjectChange {
  /** Relative to the project folder. */
  path: string;
  /** `new`: untracked (not ignored), removed by a revert. */
  status: "modified" | "added" | "deleted" | "renamed" | "new";
}

/** GET /api/git?path=…: the repo a folder is in, and its branches (for diff scans). */
export interface GitOverview {
  /** Null when the folder isn't in a repo (or git is missing: see `error`). */
  repo: GitRepo | null;
  /** Local and remote-tracking branches, most recent first. */
  branches: GitBranch[];
  error?: string;
  /** Local branches created from a plugin ticket (`git config branch.<name>.pervidereissue`), by branch name. */
  issues?: Record<string, import("./plugins.ts").BranchIssue>;
}

/**
 * POST /api/git/worktrees {paths}: the Projects panel's list (Bart 2026-12-18). Each folder the app knows,
 * grouped by repository (its common git dir), with every worktree git lists for that repository.
 */
export interface WorktreeList {
  repos: WorktreeRepo[];
  /** Each asked folder: the repository it belongs to (`WorktreeRepo.key`), or none (no git / missing). */
  folders: { path: string; repo?: string; sub?: string; missing?: boolean; pkg?: PackageLabel }[];
  error?: string;
}
/** A folder's package.json name and version (version left out when it is 0.0.0). */
export interface PackageLabel {
  name?: string;
  version?: string;
}
export interface WorktreeRepo {
  /** The common git dir (real path): one per repository, shared by all its worktrees. */
  key: string;
  /** The main worktree's top folder. */
  top: string;
  remote?: GitRepo["remote"];
  defaultBranch?: string;
  worktrees: WorktreeInfo[];
  /** More worktrees than were read (only the first ones are listed). */
  more?: number;
}
export interface WorktreeInfo {
  /** The worktree's top folder. */
  tree: string;
  /** Where Claude works in a thread's copy; else the tree (the viewer adds a folder's `sub` for a monorepo package). */
  dir: string;
  /** main: the repository's own checkout; thread: a Claude thread's copy; parallel: a parallel step's copy; worktree: any other (the app's or the user's). */
  kind: "main" | "thread" | "parallel" | "worktree";
  branch?: string;
  /** The checked-out commit (short). */
  head?: string;
  detached?: boolean;
  locked?: boolean;
  /** Its folder is gone (git can prune it). */
  missing?: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  /** Changed files (staged, unstaged and untracked), when read. */
  changed?: number;
  /** A merge, rebase, cherry-pick, revert or bisect in progress. */
  operation?: string;
  /** Its branch's ticket (`branch.<name>.pervidereissue`). */
  issue?: import("./plugins.ts").BranchIssue;
  /** A thread's copy: its project and thread. */
  thread?: { rootDir: string; id: string; title: string };
  /** Made by the app (Start work / New worktree), in its worktrees folder. */
  app?: boolean;
  /** Asked for in a chat: that chat's title (`branch.<name>.perviderechat`). */
  chat?: string;
}

/** The language of the block an assistant's answer asks for a worktree in (scanner/src/worktreeRule.ts, viewer lib/chatWorktree.ts). */
export const WORKTREE_FENCE = "pervidere-worktree";

/** The environment files a checkout lacks (or has), and where they come from: the main checkout, or the project's example file. */
export interface SetupEnv {
  from: "main" | "example" | "here";
  files: string[];
  /** `from: "example"`: the file copied. */
  example?: string;
  done: boolean;
}

/** What a folder needs before it runs (POST /api/git/setup, the Welcome tab). A step missing here doesn't apply. */
export interface SetupInfo {
  dir: string;
  /** main: a repository's own checkout; worktree: another checkout of it; thread: Claude's copy; folder: not in git. */
  kind: "main" | "worktree" | "thread" | "folder";
  /** A worktree's folder in the main checkout. */
  mainDir?: string;
  branch?: string;
  /** The default branch, and how many of its commits HEAD doesn't have. */
  base?: string;
  behind?: number;
  /** `github.com/acme/web-app`. */
  remote?: string;
  /** "Next.js 15", "React 19". */
  stack: string[];
  install?: { command: string; done: boolean };
  env?: SetupEnv;
  dev?: { script: string; command: string };
  readme?: string;
}

/** A package a folder asks for in another version than the one in node_modules. */
export interface PackageChange {
  name: string;
  /** The version installed; missing: it isn't. */
  have?: string;
  /** The lockfile's version, or package.json's range when the lockfile doesn't follow it yet. */
  want: string;
  /** package.json was edited and the lockfile wasn't. */
  unlocked?: true;
  /** The package.json files that ask for it (folders relative to the install's; "" is its own), and its line in the first. */
  in: string[];
  line?: number;
}
/** One install (a lockfile and the workspaces it covers) whose node_modules is behind. */
export interface PackageFolder {
  /** Where the install runs. */
  dir: string;
  /** Relative to the project ("" is the project itself). */
  path: string;
  manager: PackageManager;
  command: string;
  /** Its name; undefined when it's outside the project (the project is one workspace of a bigger repository) or there is none. */
  lockfile?: string;
  changes: PackageChange[];
  /** How many more differ that no package.json here names: what the packages use themselves. */
  others: number;
  /** The names of those. */
  otherNames?: string[];
}
/** What is installed against what package.json and the lockfile ask for (POST /api/git/packages): only the folders that differ. */
export interface PackagesInfo {
  dir: string;
  folders: PackageFolder[];
  /** The project's own folder when nothing was ever installed in it, with all its package.json asks for. No notice: it explains a script that failed. */
  never?: PackageFolder;
}

export interface GitRepo {
  /** The repo's top folder (real path). */
  root: string;
  /** The checked-out commit, and branch (undefined when detached). */
  head: string;
  branch?: string;
  /** origin's default branch (`origin/HEAD`), else `main` / `master` when they exist. */
  defaultBranch?: string;
  /**
   * `provider`: the host the remote is on, from the per-remote setting (`setting`, git config
   * `remote.<name>.pervidereprovider`) or else the URL (github / gitlab in it). A host only gh / glab knows
   * (self-hosted GitLab, GitHub Enterprise) is found by GET /api/git/tools (`GitTools.provider`).
   */
  remote?: { name: string; url: string; provider?: "github" | "gitlab"; setting?: ProviderSetting; providerFrom?: "setting" | "url" };
  /** Uncommitted changes to tracked files (a diff compares commits: they aren't in it). */
  dirty?: boolean;
}

/** A file in the Changes view: the working tree against HEAD or the base branch. */
export interface GitStatusFile {
  /** Relative to the project folder (the new path for renames). */
  path: string;
  /** `untracked`: new, not yet known to git (and not ignored). */
  status: "added" | "modified" | "deleted" | "renamed" | "untracked";
  /** Renamed: the old path. */
  from?: string;
  additions: number;
  deletions: number;
}

/**
 * What the Changes view lists (GET /api/git/status): the project folder's working tree, uncommitted
 * and untracked files included, against `HEAD` or the base branch (from the merge-base, as a pull
 * request would show it). Read only: nothing in the repo changes.
 */
export interface GitStatus {
  repo: GitRepo | null;
  against: "head" | "base";
  /**
   * The commit compared with: `HEAD`, or the base branch's name and the merge-base's sha. `unborn`: the
   * repository has no commit yet (`sha` is git's empty tree, every file is new).
   */
  compared?: { ref: string; sha: string; unborn?: true };
  files: GitStatusFile[];
  /** The project is a folder of the repository: the changed files elsewhere in it (`../api/server.ts`). Only looked at: Commit and Revert take `files`. */
  outside?: GitStatusFile[];
  error?: string;
}

export interface GitBranch {
  name: string;
  /** refs/heads/x or refs/remotes/origin/x. */
  ref: string;
  sha: string;
  remote: boolean;
  subject: string;
  date: string;
  /** Who wrote its newest commit. */
  author?: string;
}

/** An open pull / merge request, from the refs GitHub (refs/pull/N/head) and GitLab (refs/merge-requests/N/head) publish. */
export interface GitRequest {
  number: number;
  provider: "github" | "gitlab";
  ref: string;
  sha: string;
  /** Listed by the GitHub / GitLab CLI (git's refs don't carry these): */
  title?: string;
  author?: string;
  headBranch?: string;
  /** The branch it merges into: the diff's natural base. */
  baseBranch?: string;
  draft?: boolean;
  /** Git can't tell; the CLIs list open ones (a commit's requests may be merged or closed). */
  state?: "open" | "merged" | "closed";
  url?: string;
  updatedAt?: string;
  /** Who listed it: git (`ls-remote`), `gh` or `glab`. */
  source?: Exclude<RequestSource, "auto">;
}

/** Where pull / merge requests are listed from. `auto`: the host's CLI when installed and logged in, else git. */
export type RequestSource = "auto" | "git" | "gh" | "glab";

/** A remote's provider as set by the user (git config `remote.<name>.pervidereprovider`); unset = Auto. */
export type ProviderSetting = "github" | "gitlab" | "none";
export const PROVIDER_SETTINGS: readonly ProviderSetting[] = ["github", "gitlab", "none"];

/** A host CLI here: installed (where, which version), and logged in to the repo's host. */
export interface GitToolStatus {
  installed: boolean;
  path?: string;
  version?: string;
  authed?: boolean;
  /** The CLI has the host in its config (`auth status` names it) though it couldn't log in: a host of its kind. */
  configured?: boolean;
  /** Why it can't be used (what to run). */
  error?: string;
}

/** GET /api/git/tools?path=…: the CLIs, and what `auto` picks for the repo. */
export interface GitTools {
  host?: string;
  /** The remote asked about (origin). */
  remote?: string;
  /**
   * The remote's host kind: the setting, else the URL, else the CLI logged in to (or configured for)
   * the host (`providerFrom` "login": glab first, then gh). Undefined: unknown, or the setting is none.
   */
  provider?: "github" | "gitlab";
  providerFrom?: "setting" | "url" | "login";
  /** The per-remote setting, when there is one (none: no requests are asked for at all). */
  setting?: ProviderSetting;
  /** What Auto (no setting) finds: by the URL, or by a CLI's login. The Provider menu's "Auto (GitLab via glab)". */
  detected?: { provider: "github" | "gitlab"; from: "url" | "login" };
  gh: GitToolStatus;
  glab: GitToolStatus;
  auto: Exclude<RequestSource, "auto">;
  /** The fake CLIs answer (PERVIDERE_FAKE_HOST=1): the UI shows "Test data". */
  fake?: true;
}

/** GET /api/git/requests?path=…&source=…: the requests, and the source that listed them. */
export interface GitRequestList {
  requests: GitRequest[];
  source: Exclude<RequestSource, "auto">;
  error?: string;
  /** Auto fell back to git: why (not installed, not logged in, the CLI failed). */
  fallback?: string;
}

// ---- the Git workspace's Merge requests pane (GT3: GET /api/git/mrs, /api/git/mr) ----------------

/** A check's (or the whole CI's) state, as both hosts' words map onto it. */
export type HostCiState = "passed" | "failed" | "running" | "pending" | "canceled" | "skipped";

/** An open pull / merge request as the pane lists it: the list's fields plus who reviews, CI, comments. */
export interface HostRequestRow extends GitRequest {
  /** Who is asked to review (logins / usernames; teams as `team:<slug>`). */
  reviewers?: string[];
  /** The head commit's CI, when the list carries it (gh: statusCheckRollup; GitLab's list doesn't). */
  ci?: HostCiState;
  /** Comments (gh: the conversation's; GitLab: user notes). */
  comments?: number;
  createdAt?: string;
}

/** What a flow's event step stands for (viewer/src/lib/flowEvents.ts). */
export type FlowEventKind = "commit" | "push" | "request" | "merged" | "ciFailed" | "feedback" | "reviewAsked" | "mainMoved" | "testsFailed" | "contractBroken" | "appError" | "ticket" | "schedule" | "manual" | FlowFileEventKind;
/** What happened to files: they only start a flow, and each has settings (`files`). */
export type FlowFileEventKind = "folderAdded" | "fileAdded" | "fileChanged" | "fileOver" | "importForbidden" | "ruleLoosened" | "importCycle" | "packageAdded" | "apiChanged";
/** Those about the project's structure: a flow's file holds them from version 10. */
export const ARCHITECTURE_KINDS: readonly FlowFileEventKind[] = ["importForbidden", "ruleLoosened", "importCycle", "packageAdded", "apiChanged"];
/** Those about the import rules in the contracts: `rules` chooses some. */
export const RULE_KINDS: readonly FlowFileEventKind[] = ["importForbidden", "ruleLoosened"];
export const FILE_EVENT_KINDS: readonly FlowFileEventKind[] = ["folderAdded", "fileAdded", "fileChanged", "fileOver", ...ARCHITECTURE_KINDS];
/** What is counted in a file: its lines, its functions and methods, the methods of one class, the lines of one function, the project's files it imports, those that import it. */
export type FlowMeasure = "lines" | "functions" | "methods" | "functionLines" | "imports" | "importedBy";
export const FLOW_MEASURES: readonly FlowMeasure[] = ["lines", "functions", "methods", "functionLines", "imports", "importedBy"];
/** A file event's settings. It is never told of a change you made by hand: an assistant's finished work, or what a commit or a push holds. */
export interface FlowFiles {
  /** Which files, or folders for "folderAdded": a path from the project's folder; `*` a name, `**` any depth. */
  where: string;
  /** When it is looked at: an assistant finished, a commit, a push. */
  after: "turn" | "commit" | "push";
  /** "folderAdded": only a folder with no contract of its own. */
  uncovered?: true;
  /** "fileOver": what is counted, and the most there may be. */
  measure?: FlowMeasure;
  limit?: number;
  /** "importForbidden", "ruleLoosened": only these import rules, by their IDs in the contracts; absent: every one. */
  rules?: string[];
  /** "importCycle": folders that import each other in a circle, instead of files. */
  folders?: true;
  /** "packageAdded": devDependencies too. */
  dev?: true;
}
export interface FlowFileRule extends FlowFiles {
  on: FlowFileEventKind;
}
/** Why a file event's settings can't be used, in a sentence. */
export function flowFilesProblem(on: FlowFileEventKind, f: Partial<FlowFiles> | undefined): string | undefined {
  const w = f?.where;
  // oxlint-disable-next-line no-control-regex -- deliberately matching control characters
  if (typeof w !== "string" || !w.trim() || w.length > 200 || /[\0-\x1f\x7f\\]/.test(w)) return "Say which files: a path of up to 200 characters.";
  if (w.startsWith("/") || /^[a-zA-Z]:/.test(w) || w.split("/").some((s) => s === "" || s === "." || s === "..")) return "Start the path from the project's folder, with no . or .. and no / at its ends.";
  if (f!.after !== "turn" && f!.after !== "commit" && f!.after !== "push") return "Say when to look: after an assistant's work, at a commit or at a push.";
  if (f!.rules !== undefined && (!Array.isArray(f!.rules) || !f!.rules.length || f!.rules.length > 50 || !f!.rules.every((r) => typeof r === "string" && /^[A-Z][A-Z0-9-]{0,60}$/.test(r)))) return "Choose at least one rule, or every rule.";
  if (on !== "fileOver") return undefined;
  if (!FLOW_MEASURES.includes(f!.measure as FlowMeasure)) return "Say what to count.";
  return Number.isInteger(f!.limit) && f!.limit! >= 1 && f!.limit! <= 100_000 ? undefined : "The limit is a whole number from 1 to 100000.";
}
/** An event about the architecture, or a limit on imports: a flow's file holds them from version 10. */
export const needsVersion10 = (n: LoopNode): boolean => n.kind === "event" && (ARCHITECTURE_KINDS.includes(n.on as FlowFileEventKind) || n.files?.measure === "imports" || n.files?.measure === "importedBy");
/** Events that only start a flow: nothing leads to them. */
export const onlyStarts = (on: FlowEventKind): boolean => on === "schedule" || on === "manual" || (FILE_EVENT_KINDS as readonly string[]).includes(on);
/** What a rule found. Folders end with no slash; `name`: the class or function that is over. */
export interface FlowFileHit {
  rule: FlowFileRule;
  files: FlowFileFound[];
  /** What the server compares with when it looks again (`/still`). */
  base?: string;
}
export interface FlowFileFound {
  /** The file or folder; for a loosened rule its contract. */
  file: string;
  before?: number;
  now?: number;
  name?: string;
  /** An import: its line, and what it leads to. */
  line?: number;
  to?: string;
  /** The import rule: its ID, what it says, and the contract it is in. */
  rule?: string;
  text?: string;
  source?: string;
  /** What changed, in words. */
  note?: string;
  /** A circle of imports, from this file or folder back to it. */
  cycle?: string[];
}
/** POST /api/agent/flow-files/preview: what a rule's place holds now. */
export interface FlowFilesPreview {
  total: number;
  /** The first of them. */
  files: string[];
  /** "fileOver": those over the limit already, the furthest first. */
  over?: { file: string; now: number; name?: string }[];
  /** The import rules there are, with how many imports break each now. */
  rules?: { id: string; text: string; file: string; broken: number; unchecked?: string }[];
  /** "importCycle": the circles there are already, the shortest first. */
  cycles?: string[][];
  /** "packageAdded": how many packages each package.json lists. */
  packages?: { file: string; count: number }[];
  /** "apiChanged": how many exports each file has. */
  exports?: { file: string; count: number }[];
}
/** When a schedule starts a flow, in this computer's time. `missed`: what happens when the app was closed then (absent: one run when it opens). */
export type FlowSchedule = ({ every: "hours"; hours: 1 | 2 | 3 | 4 | 6 | 8 | 12 } | { every: "day"; at: string } | { every: "weekdays"; at: string } | { every: "week"; /** 0 = Sunday. */ day: number; at: string }) & { missed?: "skip" };
/** What someone else wrote on your request: a comment, a review, or one that asks for changes. */
export interface RequestWord {
  id: string;
  what: "comment" | "review" | "changes";
  by: string;
  body: string;
  url?: string;
}
/** An open request of yours (its CI, what others wrote), or one your review is asked on. */
export interface RequestNews {
  number: number;
  provider: "github" | "gitlab";
  title: string;
  sha: string;
  headBranch: string;
  baseBranch: string;
  url?: string;
  author?: string;
  mine: boolean;
  asked: boolean;
  ci?: HostCiState;
  /** The failed checks' names. */
  failed: string[];
  /** By people with a say in the repository only, oldest first. */
  words: RequestWord[];
}
/** GET /api/git/request-news?path=… */
export interface RequestsNews {
  requests: RequestNews[];
  me?: string;
  error?: string;
  unavailable?: string;
}
/** GET /api/git/failed-logs?path=…&number=N: the end of each failed check's log, where it can be read. */
export interface FailedCheckLogs {
  checks: { name: string; url?: string; log?: string }[];
  error?: string;
}
/** GET /api/git/remote-main?path=…&known=<sha>: the remote's main branch now; the rest when it isn't `known`. */
export interface RemoteMain {
  sha?: string;
  main?: string;
  remote?: string;
  branch?: string;
  /** Its commits the checked-out branch doesn't have, newest first (the first 20), and how many there are. */
  commits?: { sha: string; subject: string }[];
  total?: number;
  /** Files a merge into the checked-out branch would conflict in. */
  conflicts?: string[];
  error?: string;
}
/** What a flow's action step does (viewer/src/lib/flowActions.ts). */
export type FlowActionKind = FlowGitAction | "notify";
export type FlowGitAction = "commit" | "push" | "request";
/** What kind of news a flow's notification is: its card's icon and colour. */
export type FlowTone = "done" | "info" | "warning" | "failed";
export const FLOW_TONES: readonly FlowTone[] = ["done", "info", "warning", "failed"];
/** The longest text of a flow's notification. */
export const NOTIFY_MAX = 200;
export const isNotify = (n: LoopNode | undefined): n is Extract<LoopNode, { do: "notify" }> => n?.kind === "action" && n.do === "notify";
/** POST /api/git/open-request {check: true}: the pull / merge request that would be opened. */
export interface RequestPlan {
  provider: "github" | "gitlab";
  head: string;
  base: string;
  title: string;
  body: string;
  commits: number;
  /** The branch has one open already. */
  open?: { number: number; url?: string };
}
/** One entry of a ref's reflog: where it went, when (seconds), git's own note ("commit: …", "update by push"), the commit's subject. */
export interface GitMove {
  sha: string;
  at: number;
  what: string;
  subject: string;
}
/** GET /api/git/moves?path=…: how HEAD and the branch's copy on the remote moved lately, newest first. */
export interface GitMoves {
  /** The server's clock when it was read (seconds). */
  now: number;
  branch?: string;
  defaultBranch?: string;
  remoteName?: string;
  /** Local branches. */
  branches: string[];
  head: GitMove[];
  remote: GitMove[];
  error?: string;
}

/** GET /api/git/mrs?path=…: the open requests of the repository's origin, through gh / glab. */
export interface HostRequestRows {
  requests: HostRequestRow[];
  provider?: "github" | "gitlab";
  source?: "gh" | "glab";
  host?: string;
  /** The logged-in user (Mine / Review requested are filtered against it). */
  me?: string;
  /** The list couldn't be read (the CLI failed): why. */
  error?: string;
  /** No CLI can be asked (missing, not logged in, no remote, provider None): why, and what to run. */
  unavailable?: string;
  /** The fake CLIs answered (PERVIDERE_FAKE_HOST=1). */
  fake?: true;
}

export interface HostRequestFile {
  path: string;
  /** A rename's old path. */
  from?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions?: number;
  deletions?: number;
}
export interface HostRequestCheck {
  name: string;
  state: HostCiState;
  url?: string;
}
export interface HostRequestComment {
  author?: string;
  body: string;
  createdAt?: string;
  url?: string;
}

/** GET /api/git/mr?path=…&number=N: one request's description, changed files, CI and comments. */
export interface HostRequestDetail {
  request?: HostRequestRow & { body?: string; additions?: number; deletions?: number; mergedAt?: string };
  files: HostRequestFile[];
  /** More files than were read (the host's page). */
  filesMore?: boolean;
  checks: HostRequestCheck[];
  comments: HostRequestComment[];
  error?: string;
  source?: "gh" | "glab";
}

// ---- the Git panel: history, refs, commits (/api/git/log, /refs, /commit, /resolve, /locate…) -----

/** A ref label on a commit. `head`: the checked-out branch (name), or a detached HEAD (name "HEAD"). */
export interface GitRefLabel {
  kind: "head" | "local" | "remote" | "tag";
  name: string;
}

export interface GitCommit {
  /** 40 or 64 hex. */
  sha: string;
  parents: string[];
  author: string;
  email: string;
  /** ISO 8601 with offset (git's %aI / %cI). */
  authorDate: string;
  commitDate: string;
  subject: string;
  refs?: GitRefLabel[];
  /** In a followed file's history: the file's (project-relative) name in this commit, when it differs (before a rename). */
  path?: string;
}

/** GET /api/git/log */
export interface GitLogPage {
  commits: GitCommit[];
  /** More commits follow this page. */
  more: boolean;
  /** Names the refs' state the page was read at; sent back as `fp` with later pages. */
  fingerprint: string;
  /** `fp` didn't match: the refs changed; read again from skip 0. */
  stale?: boolean;
  /** An author / text / date / path filter is on: parents may be missing from the list (no graph). */
  filtered: boolean;
  /** Not in a repository. */
  repo?: null;
  error?: string;
  /** `bad_ref`: `ref`, one of the asked refs, doesn't exist (deleted, pruned); the client drops it from its filter. */
  code?: "bad_ref";
  ref?: string;
}

export interface GitRefBranch extends GitBranch {
  current?: boolean;
  /** "origin/feat/x" */
  upstream?: string;
  /** Against the upstream. */
  ahead?: number;
  behind?: number;
  /** The upstream is configured but no longer exists. */
  gone?: boolean;
  /** Against the base (default) branch (git ≥ 2.41). */
  base?: { ahead: number; behind: number };
}

export interface GitTag {
  name: string;
  /** The commit (an annotated tag's target, not the tag object). */
  sha: string;
  annotated: boolean;
  date?: string;
  subject?: string;
}

/** GET /api/git/refs */
export interface GitRefs {
  repo: GitRepo | null;
  head?: { sha: string; branch?: string };
  local: GitRefBranch[];
  remote: GitRefBranch[];
  tags: GitTag[];
  /** A list was cut at its cap (2,000 local, 5,000 remote, 2,000 tags). */
  truncated?: { local?: true; remote?: true; tags?: true };
  /** The branch ahead / behind counts are against (its name). */
  base?: string;
  fingerprint?: string;
  /** `git config user.name` (the "Me" filter). */
  me?: string;
  error?: string;
}

export type GitCommitFile = GitStatusFile & {
  /** Not under the opened project folder (the path starts with `../`). */
  outside?: true;
};

/** GET /api/git/commit */
export interface GitCommitDetails {
  commit?: GitCommit & { body: string; committer: string; committerEmail: string };
  /** The parent the files are against (the first by default; absent for a root commit). */
  against?: string;
  files: GitCommitFile[];
  /** The real count when more than the cap changed. */
  filesTruncated?: number;
  /** Local and remote branches containing it (first 20). */
  branches: string[];
  branchesMore?: boolean;
  error?: string;
}

/** One commit named by a blame (GET /api/git/blame). The all-zero sha is "Not committed yet". */
export interface GitBlameCommit {
  sha: string;
  author: string;
  email: string;
  /** Author date, ISO 8601. */
  date: string;
  summary: string;
  /** Lines not in any commit yet (the working tree's own). */
  uncommitted?: true;
  /** The commit before it and the file's name there ("Annotate previous revision"). */
  previous?: { sha: string; path: string };
}

/** GET /api/git/blame: who last changed each line of a file in the working tree. */
export interface GitBlame {
  /** The file as asked (project-relative). */
  file: string;
  /** HEAD when it was read (the cache's key, with the file's size and time). */
  head?: string;
  commits: GitBlameCommit[];
  /** Per line (1-based line n → lines[n - 1]): an index into `commits`. */
  lines: number[];
  error?: string;
}

/**
 * GET /api/git/blame-origin: the pull / merge request a commit came in with. `via`: `host` (gh / glab
 * asked), `merge` (the merge commit's message, "Merge pull request #N" / "See merge request !N"),
 * `subject` (a squash's "… (#N)"), or none found.
 */
export interface GitBlameOrigin {
  requests: GitRequest[];
  via?: "host" | "merge" | "subject";
  /** The merge commit that brought it in (via `merge`). */
  merge?: string;
  /** Why the host wasn't asked or failed (shown quietly). */
  note?: string;
  error?: string;
}

/** GET /api/git/resolve */
export interface GitResolve {
  matches: { kind: "commit" | "branch" | "remote" | "tag"; name?: string; commit: GitCommit }[];
  ambiguous?: boolean;
  error?: string;
}

/** One commit a sync brought in (GET /api/git/synced). */
export interface GitSyncedCommit extends GitCommit {
  /** The message after the subject line (may be empty). */
  body: string;
  /** Changed files (repo-relative), at most 100 listed; `fileCount` counts them all. */
  files: { path: string; additions: number; deletions: number }[];
  fileCount: number;
  additions: number;
  deletions: number;
}

/**
 * GET /api/git/synced: the commits a pull / merge / rebase / fast-forward brought in from the target
 * branch: reachable from the new HEAD and from the target, not from the old HEAD. Newest first.
 */
export interface GitSynced {
  /** The target branch measured against, e.g. `origin/master`. */
  target?: string;
  commits: GitSyncedCommit[];
  /** More commits than listed. */
  more: boolean;
  error?: string;
}

/** GET /api/git/locate */
/** GET /api/git/ancestor: whether `older` is an ancestor of `newer` (`merge-base --is-ancestor`). */
export interface GitAncestor {
  ancestor?: boolean;
  error?: string;
}

export interface GitLocate {
  index: number;
  /** Not within the first LOCATE_MAX (10,000) commits. */
  beyond?: boolean;
  error?: string;
}

/** GET /api/git/branch-flow: where a branch forked from its base, and the commit that merged it. */
export interface GitBranchFlow {
  forkPoint?: GitCommit;
  mergedBy?: GitCommit;
  /** The tip is on the base's first-parent line: it arrived by fast-forward (or was made there), no merge commit. */
  inBase?: true;
  /** The base it was measured against (a name). */
  base?: string;
  error?: string;
}

/** GET /api/git/switch-check: what switching to a branch would do. */
export interface GitSwitchCheck {
  /** Files that differ between HEAD and the branch. */
  files: number;
  /** Uncommitted changes to tracked files. */
  dirty: string[];
  /** Files on disk that git doesn't track here but the branch does (git would overwrite them). */
  clobber: string[];
  /** A remote branch asked for (`origin/main`): the local branch checked out instead (`main`). */
  local?: string;
  /** `local` doesn't exist yet: it is made at the remote branch's commit, tracking it. */
  create?: true;
  /** `local` exists and the remote branch has this many commits it doesn't. */
  behind?: number;
  error?: string;
}

// ---- review comments of a pull / merge request (/api/git/review) ----------------------------------

export interface ReviewComment {
  author?: string;
  /** As written (Markdown), shown as plain text. */
  body: string;
  createdAt?: string;
  /** The comment on the host's page (a pull / merge request link with its anchor). */
  url?: string;
}

/** A review thread on a line of a file in the request's diff. */
export interface ReviewThread {
  id: string;
  /** The file, relative to the opened folder (Snapshot.rootDir). */
  path: string;
  /** The line it's on, in the head (`new`) or the base (`old`); none when the code moved on (outdated). */
  line?: number;
  side: "new" | "old";
  resolved: boolean;
  outdated?: boolean;
  comments: ReviewComment[];
}

/** GET /api/git/review?path=…&provider=…&number=…: the request's line comments, read through gh / glab. */
export interface ReviewThreadList {
  threads: ReviewThread[];
  source?: "gh" | "glab";
  error?: string;
}

// ---- package.json scripts (scanner/src/scripts.ts, /api/scripts) ----------------------------------

export type PackageManager = "bun" | "pnpm" | "yarn" | "npm";

/**
 * The built-in "install" entry listed before a folder's own scripts: its dependencies installed with
 * its package manager (`npm install`, `bun install`, `pnpm install`, `yarn install`). A name no
 * package.json uses (theirs can have an `install` lifecycle script of its own).
 */
export const INSTALL_SCRIPT = "(install)";

export interface ScriptsInfo {
  /** The folder holding the package.json. */
  dir: string;
  /** package.json's `name` and `version`, when they are non-empty strings (the Projects panel shows them). */
  name?: string;
  version?: string;
  manager: PackageManager;
  /** Script name → its command, in package.json's order. */
  scripts: Record<string, string>;
}

export interface RunSummary {
  id: string;
  dir: string;
  script: string;
  command: string;
  /** `stopped`: ended by Stop (or the app quitting), not by itself. */
  status: "running" | "exited" | "failed" | "stopped";
  exitCode: number | null;
  startedAt: number;
  endedAt: number | null;
  /** A local address it printed (a dev server): the first http://localhost:… / 127.0.0.1 one. */
  url: string | null;
  /** Every local server address it printed, in order, one per origin (a script may start several: a backend and its UI's dev server). */
  urls?: string[];
  /**
   * The signal that ended it (`SIGTERM`…): its own, or the one a wrapper reported (`bun run` / npm /
   * pnpm print "terminated by signal" and may still exit 0). Such a run failed unless Stop sent it.
   */
  signal?: string;
  /** Started with the Node inspector on (Debug): its processes' breakpoints work. */
  debug?: true;
  /** It runs in a terminal of its own (its id is the run's, on the terminals' stream): it can be typed into. */
  terminal?: true;
  /** It waits for an answer now (a question, a list to pick from). */
  asks?: true;
  /** It has waited for one at some time: its screen says more than its log. */
  asked?: true;
  /** The inspector addresses its Node processes printed (`ws://127.0.0.1:…`). */
  inspectors?: string[];
}

/** A process listening on a TCP port (the Scripts console's "free the port"). */
export interface PortListener {
  pid: number;
  command: string;
}

/** A piece of output; `seq` counts pieces from the run's start (old ones are dropped past `LOG_LIMIT`). */
export type RunEvent =
  /** `up`: the last lines of the output (the unfinished one too) that this takes the place of: a prompt or a spinner drawn again. */
  | { type: "out"; seq: number; text: string; stream: "stdout" | "stderr"; up?: number }
  /** It began or stopped waiting for an answer. */
  | { type: "asks"; run: RunSummary }
  | { type: "exit"; run: RunSummary };

/** A run's output with one more piece of it. */
export function addOutput(log: string, e: { text: string; up?: number }): string {
  if (!e.up) return log + e.text;
  let at = log.length;
  for (let i = 0; i < e.up && at >= 0; i++) at = at === 0 ? -1 : log.lastIndexOf("\n", at - 1);
  return log.slice(0, at + 1) + e.text;
}

/** A shell the Terminal tab shows, running in a folder (scanner/src/terminal.ts). */
export interface TerminalInfo {
  id: string;
  /** The project it was opened in (its root folder): its tab shows with that project. */
  project: string;
  /** Where it started. */
  cwd: string;
  /** The shell's name (`zsh`). */
  shell: string;
  startedAt: number;
  /** A script's own terminal, not a shell of the Terminal tab: the script's name (its screen is in the Scripts tab). */
  script?: string;
  /** An assistant's own program (`claude`, `codex`, `gemini`), not a shell of the Terminal tab: a chat of the assistants' panel shows it. */
  assistant?: TerminalAssistant;
  /** Set once the shell ended: its status, null when a signal ended it. */
  exitCode?: number | null;
}
export interface TerminalAssistant {
  engine: AgentEngine;
  /** The chat it is: its project and thread. */
  root: string;
  thread: string;
  /** The conversation it goes on with, or began, when the program lets it be named. */
  session?: string;
  /** Said when it ended: that conversation is kept, so the chat can go on with it. */
  kept?: boolean;
  /** It's connected to the editor: its edits come as `ProposedEdit`s, what's included is sent to it. */
  linked?: boolean;
}
/** An edit an assistant's own program asks about, shown as a diff to accept, change or reject (scanner/src/editorLink.ts). */
export interface ProposedEdit {
  id: string;
  /** Within the project's folder, else a full path. */
  file: string;
  before: string;
  after: string;
  /** The file isn't there yet. */
  isNew?: boolean;
}
/** The terminals' one stream: what's there (with each one's kept output), then what changes. */
export type TerminalEvent =
  | { type: "hello"; terminals: (TerminalInfo & { output: string; edits?: ProposedEdit[] })[] }
  | { type: "edit"; id: string; edit: ProposedEdit }
  | { type: "edit-gone"; id: string; edit: string }
  | { type: "open"; terminal: TerminalInfo }
  | { type: "out"; id: string; text: string }
  | { type: "exit"; terminal: TerminalInfo }
  | { type: "gone"; id: string }
  | { type: "ping" };

/*
 * Live preview (scanner/src/preview): the app's own dev server, through a proxy that adds a script to
 * its pages. The script reports the components on screen (`PreviewFromPage`) to the viewer, which
 * matches them to the snapshot and answers with what to mark (`PreviewToPage`). postMessage both ways.
 */

/** Where a component's JSX was written (its caller's file and line), as the page's source maps say. */
export interface PreviewSite {
  /** Project-relative when the frame resolved inside the project; else a path or URL path as found. */
  file: string;
  /** 1-based; none when only the file is known (webpack's eval'd modules). */
  line?: number;
  col?: number;
  /** The function the frame is in (the component that wrote the JSX). */
  owner?: string;
}

/** A component instance on screen. */
export interface PreviewItem {
  id: number;
  name: string;
  /** A server component (React's `_debugInfo`): no fiber of its own, drawn over what it returned. */
  server?: boolean;
  at?: PreviewSite;
  /** The nearest enclosing instance. */
  parent?: number;
}

export interface PreviewMark {
  id: number;
  label: string;
  change?: "added" | "changed";
}

/** A login saved for a dev address, as listed (never its password). `project`: saved in another project on the same address. */
export interface PreviewLogin {
  id: string;
  username: string;
  project?: string;
}

export type PreviewFromPage =
  /** An error of the page: uncaught, a rejected promise, or what it wrote with console.error. */
  | { pv: "preview"; type: "problem"; href: string; text: string; stack?: string }
  | { pv: "preview"; type: "ready"; href: string }
  /**
   * `react`: React's build in the page (`prod` has no names or call sites to match), `none` when no React reported in.
   * `lang`: the page's `<html lang>` (a locale a proxy filled in may show only there).
   */
  | { pv: "preview"; type: "tree"; href: string; items: PreviewItem[]; react: "dev" | "prod" | "none"; lang?: string }
  | { pv: "preview"; type: "pick"; id: number }
  /** A right-click on a component: the viewer's menu for it, at that point in the frame. */
  | { pv: "preview"; type: "menu"; id: number; x: number; y: number }
  /** The component under the pointer while picking, its box in the frame (none: left): the viewer's tooltip. */
  | { pv: "preview"; type: "hover"; id?: number; rect?: { left: number; top: number; width: number; bottom: number } }
  /**
   * A screenshot step done (`PreviewShotStep`). `begin`: the region to capture in page coordinates
   * (none: nothing of it on the page), the page's scroll and its viewport (CSS px). `scroll`: where the
   * page really is now (it can't scroll past its end). `end`: put back.
   */
  | { pv: "preview"; type: "shot"; req: number; region?: PreviewBox; scroll: { x: number; y: number }; view: { w: number; h: number } }
  /** Debug on: the live values of the watched instances, after each commit that rendered them (and once when watched). */
  | { pv: "preview"; type: "values"; items: LiveInstance[] }
  /** Debug on: how many times each instance on screen has rendered since it mounted (only the ones that changed). */
  | { pv: "preview"; type: "renders"; counts: [id: number, renders: number][] }
  /** The answer to an `expand` (`value` none: the instance or the path is gone). */
  | { pv: "preview"; type: "expanded"; req: number; value?: LiveValue }
  /** The answer to a `setProps` / `setState`: `error` when React refused (production build, gone, not editable). */
  | { pv: "preview"; type: "applied"; req: number; error?: string }
  /** The answer to a `fill`: which fields were filled in (neither: the page shows no sign-in form). */
  | { pv: "preview"; type: "filled"; req: number; username: boolean; password: boolean; error?: string };

/*
 * Debug values (the live preview with Debug on). The page turns a value into this tree with caps
 * (depth, keys, items, string length); a branch cut short is `more` and is fetched on demand
 * (`expand` with its path). Nothing in it is code: functions, elements and DOM nodes are only named.
 */
export type LiveValue =
  | { t: "string"; v: string; cut?: number }
  | { t: "number"; v: number | "NaN" | "Infinity" | "-Infinity" }
  | { t: "bigint"; v: string }
  | { t: "boolean"; v: boolean }
  | { t: "null" }
  | { t: "undefined" }
  | { t: "symbol"; v: string }
  | { t: "function"; name: string }
  /** A React element (`<Badge />`). */
  | { t: "element"; name: string }
  /** A DOM node (`<div>`). */
  | { t: "dom"; name: string }
  | { t: "date"; v: string }
  /** An array (`len`: its full length), a plain object or a class instance (`name`: its constructor), a Map, a Set. */
  | { t: "array"; len: number; items: LiveValue[] }
  | { t: "object"; name?: string; entries: [string, LiveValue][]; more?: number }
  | { t: "map"; size: number; entries: [LiveValue, LiveValue][] }
  | { t: "set"; size: number; items: LiveValue[] }
  | { t: "promise" }
  /** Seen above on the same path. */
  | { t: "cycle" }
  /** Not sent (too deep): `expand` it with its path. `hint`: what it is (`Object(3)`, `Array(12)`). */
  | { t: "more"; hint: string; ref?: string };

/*
 * The debugger (desktop app: Chrome DevTools Protocol on the live preview's page; scanner/src/debugger).
 * Breakpoints are set on source lines (project paths) and bound through the page's source maps; values
 * come as LiveValue, an object as `more` with `ref` (fetched when opened: `properties`).
 */
export interface DebugBreakpoint {
  id: string;
  /** Project-relative path and 1-based line. */
  file: string;
  line: number;
  enabled: boolean;
  /** Pause only when this is truthy. */
  condition?: string;
  /** A logpoint: these expressions (comma-separated, as DevTools) are logged and it never pauses. */
  log?: string;
}

/** A breakpoint as the page took it: where it really is (a blank line moves down), or why not. */
export interface DebugBinding {
  id: string;
  /** Bound in at least one script of the page. */
  bound: boolean;
  /** The line it ended up on, when not the one asked. */
  line?: number;
  hits: number;
}

export interface DebugScope {
  /** `local`, `closure`, `block`, `script`, `module`, `global`, `catch`, `with`. */
  type: string;
  name?: string;
  value: LiveValue;
}

export interface DebugFrame {
  /** CDP's call frame id (evaluate in it). */
  id: string;
  name: string;
  file?: string;
  line?: number;
  col?: number;
  /** The script's URL (when no source file is known: a library, a bundle). */
  url: string;
  scopes: DebugScope[];
  /** `this` in the frame. */
  self?: LiveValue;
  /** A library's or the bundler's code (not the project's): folded in the call stack. */
  library?: boolean;
}

export interface DebugPaused {
  /** `breakpoint`, `step`, `exception`, `debugCommand` (the Pause button), `other`. */
  reason: string;
  frames: DebugFrame[];
  /** The breakpoint hit (its id). */
  breakpoint?: string;
  exception?: LiveValue;
  /** A frame from an async parent (`await`, a timer): shown after a separator. */
  asyncFrom?: number;
  /** Paused in a Node process of the dev server (option C), not in the preview's page. */
  where?: "server";
  /** Which server process, when there's more than one worth naming. */
  label?: string;
}

export interface DebugConsoleEntry {
  seq: number;
  level: "log" | "info" | "warn" | "error" | "debug" | "result";
  args: LiveValue[];
  /** A logpoint's line (its breakpoint id): told apart from the page's own logs by a badge. */
  logpoint?: string;
  at?: { file: string; line: number };
  time: number;
  /** Written by a Node process of the dev server (option C), not by the page. */
  source?: "server";
  sourceLabel?: string;
}

/** A Node process of the dev server the debugger is attached to (its inspector). */
export interface DebugServer {
  /** `s1`, `s2`… (call frame ids and refs of its pauses start with it). */
  key: string;
  /** Its inspector's WebSocket address. */
  url: string;
  /** Scripts of the project it has loaded (0: a helper process, a package manager). */
  scripts: number;
}

export interface DebugStatus {
  /** A browser to debug through: the desktop app, or PERVIDERE_CDP. Else why not. */
  available: boolean;
  why?: string;
  /** Attached to the preview's page. */
  attached: boolean;
  paused?: DebugPaused;
  bindings: DebugBinding[];
  pauseOnExceptions: "none" | "uncaught" | "all";
  /** The dev server's Node processes being debugged (a script run with Debug). */
  servers?: DebugServer[];
}

export type DebugEvent =
  | { type: "status"; status: DebugStatus }
  | { type: "paused"; paused: DebugPaused }
  | { type: "resumed" }
  | { type: "bindings"; bindings: DebugBinding[] }
  | { type: "console"; entry: DebugConsoleEntry };

/** One of a function component's hooks as React keeps it: what it holds, by its shape. */
export interface LiveHook {
  /** `state`: useState / useReducer (editable); `ref`; `memo`: useMemo / useCallback; `effect`: an effect's deps; `other`. */
  kind: "state" | "ref" | "memo" | "effect" | "other";
  /** Its index among the component's hooks (what `setState` names). */
  index: number;
  value: LiveValue;
}

/** A watched instance's values. */
export interface LiveInstance {
  id: number;
  /** Its props (a server component's: as React passed them down, read only); none when the page has none. */
  props?: LiveValue;
  /** A class component's `this.state`. */
  state?: LiveValue;
  hooks?: LiveHook[];
  renders: number;
  /** Props whose value changed in the last render (by identity). */
  changed?: string[];
  /** Hooks (their index) whose state changed in the last render. */
  changedHooks?: number[];
  /** The last render came from an edit in the viewer (Edit: props or state set). */
  byEdit?: boolean;
  /** A context it reads changed in the last render. */
  contextChanged?: boolean;
  /** The contexts it reads (useContext / use), with their values now. */
  contexts?: { name: string; value: LiveValue }[];
  /** Props set from the viewer (Edit props) still in effect: the parent hasn't rendered it again since. */
  overridden?: string[];
  /** Why it can't be edited (a server component, a production build). */
  readOnly?: string;
  /** A server component: rendered on the server (no render count, hooks or state here), its props read only. */
  server?: boolean;
}

/** A path into an instance's values: its section, then keys and indexes (a Map's entry: its index). */
export interface LivePath {
  section: "props" | "state" | "hooks" | "contexts";
  keys: (string | number)[];
}

/** A box in CSS px. */
export interface PreviewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The viewer takes a screenshot of the page in steps: `begin` (what: the visible area, the whole page,
 * instances by id; `outline`: the only marks drawn meanwhile, the changed components'), then `scroll`
 * to each slice of a region taller than the viewport, then `end` (the page's scroll, fixed elements
 * and marks as they were). The pixels come from the viewer's own capture of the window.
 */
export type PreviewShotStep =
  | { op: "begin"; what: "view" | "page" | "ids"; ids?: number[]; outline?: PreviewMark[] }
  /** `first`: the whole page's top slice, which keeps fixed and sticky elements (later ones hide them). */
  | { op: "scroll"; y: number; first: boolean }
  | { op: "end" };

export type PreviewToPage =
  /** `labels`: names on changed components only, on every one, or on none (hover still names one). */
  | { pv: "preview"; type: "marks"; marks: PreviewMark[]; inspect: boolean; labels: "changed" | "all" | "none" }
  /** The address bar's Back / Forward: the page's own history. */
  | { pv: "preview"; type: "history"; go: -1 | 1 }
  /** The ⋯ menu's "Clear cookies and storage": the page's cookies (HttpOnly too, through the proxy), localStorage and sessionStorage, then a reload. */
  | { pv: "preview"; type: "clear" }
  /** Fills a saved login into the page's sign-in form: the page gets it from the proxy for this one-time ticket. Answered by `filled`. */
  | { pv: "preview"; type: "fill"; req: number; ticket: string }
  /** Flashes instances: `tone: "change"` in the diff colour (Claude's edits), `scroll: false` leaves the page where it is. */
  | { pv: "preview"; type: "highlight"; ids: number[]; tone?: "change"; scroll?: boolean }
  /** The element shown in the details: its instances outlined until another (none: `[]`). */
  | { pv: "preview"; type: "select"; ids: number[] }
  /** A screenshot's step (answered by a `shot` with the same `req`). */
  | ({ pv: "preview"; type: "shot"; req: number } & PreviewShotStep)
  /** Debug on / off; `watch`: the instances whose values are sent after each commit (the one shown in the details). */
  | { pv: "preview"; type: "debug"; on: boolean; watch: number[] }
  /** A value cut short (`more`): sent whole from its path down (answered by `expanded`). */
  | { pv: "preview"; type: "expand"; req: number; id: number; path: LivePath }
  /**
   * Edit props (applied on Save): each prop set to its new value or (`remove`) taken out, through React's
   * DevTools overrides; it lasts until the parent renders the component again. Answered by `applied`.
   */
  | { pv: "preview"; type: "setProps"; req: number; id: number; props: Record<string, unknown>; remove?: string[] }
  /** A useState / useReducer hook's (by index) or a class's state set. Answered by `applied`. */
  | { pv: "preview"; type: "setState"; req: number; id: number; hook?: number; value: unknown };

/** A Claude thread's state, as the panel's tabs and the status bar's summary show it. */
export type ThreadState = "idle" | "working" | "needs-input" | "done" | "failed";

/**
 * A Claude thread of a project (scanner/src/threads.ts). Main (`id: "main"`) works in the project's
 * folder; an isolated one in its own linked git worktree on its own `pervidere/…` branch.
 */
export interface ThreadRecord {
  id: string;
  rootDir: string;
  title: string;
  createdAt: string;
  isolated: boolean;
  /** Claude's cwd inside the tree (the project's folder in it). */
  dir?: string;
  /** The worktree's root. */
  tree?: string;
  branch?: string;
  /** The commit it started from. */
  base?: string;
  /** The branch's tip as the app last set it (compare-and-swap for Keep / Discard). */
  tip?: string;
  /** `closed`: a chat in the project's folder put away; its conversation is in Main's History. */
  archived?: "applied" | "kept" | "discarded" | "lost" | "closed";
  /** A flow's run outside the chat: shown in the Flows view, not among the threads, with a limit of its own. */
  flow?: true;
}

// ── Clone a repository from the user's GitHub / GitLab logins (G2) ──────────────────────────────

export type CloneProvider = "github" | "gitlab";
export type CloneProtocol = "https" | "ssh";

/** One host a CLI knows (`gh auth status` / `glab auth status`), and whether its repositories could be listed. */
export interface CloneHost {
  host: string;
  provider: CloneProvider;
  tool: "gh" | "glab";
  /** ok: listed; signed-out: in the CLI's config but not logged in; error: the listing failed. */
  state: "ok" | "signed-out" | "error";
  /** The account logged in, when the CLI says. */
  account?: string;
  /** The protocol the CLI is set up to clone with (gh / glab `git_protocol`). */
  protocol: CloneProtocol;
  /** What went wrong, with what to run (`gh auth login`, `glab auth login --hostname H`). */
  error?: string;
  /** How many repositories were listed (before the search). */
  count?: number;
  /** The list stopped at the page limit: a search asks the host. */
  truncated?: boolean;
}

/** A repository the user can clone. */
export interface CloneRepo {
  host: string;
  provider: CloneProvider;
  /** The repository's own name. */
  name: string;
  /** owner/name (GitHub), group/…/project (GitLab). */
  fullPath: string;
  description?: string;
  visibility: "public" | "private" | "internal";
  defaultBranch?: string;
  /** ISO time of the last push / activity. */
  updatedAt?: string;
  httpsUrl: string;
  sshUrl?: string;
  /** The page on the host. */
  webUrl?: string;
  archived?: boolean;
  fork?: boolean;
}

/** GET /api/clone/repos[?q=&refresh=1]: every host a CLI knows and what it lists. */
export interface CloneListing {
  hosts: CloneHost[];
  repos: CloneRepo[];
  /** The tools that aren't installed (so the dialog can say how to get them). */
  missing: ("gh" | "glab")[];
  /** Where clones go unless the user picked a folder: ~/Projects when it exists, else home. */
  defaultParent: string;
  /** The fake CLIs answered (PERVIDERE_FAKE_HOST=1). */
  fake?: true;
}

/** POST /api/clone {url, parentDir, folderName}: NDJSON, one of these per line. */
export type CloneEvent =
  | { type: "started"; dest: string }
  | { type: "progress"; phase: string; percent?: number; detail?: string; overall: number }
  | { type: "done"; path: string }
  | { type: "error"; message: string }
  | { type: "cancelled" };

/** A newer release of the desktop app (GitHub releases, scanner/src/appUpdate.ts). */
export interface AppRelease {
  version: string;
  /** Its page on GitHub: the installer, when the app can't replace itself. */
  page: string;
  /** Bytes of the update's archive. */
  size: number;
  /** CHANGELOG.md as of that release; absent when it couldn't be read. */
  changelog?: string;
}

/** GET /api/app-update and every POST /api/app-update/<check|download|cancel|install>. */
export interface AppUpdateState {
  /** False outside the packaged macOS app (the web version, from source): nothing to offer. */
  supported: boolean;
  phase: "idle" | "checking" | "available" | "downloading" | "verifying" | "ready";
  /** The running version. */
  version?: string;
  release?: AppRelease;
  /** Bytes downloaded so far (phase "downloading"). */
  received?: number;
  /** When GitHub last answered a check (ms). */
  checkedAt?: number;
  /** Why the app can't replace itself where it is (then the release's page is offered). */
  blocked?: string;
  /** What went wrong last: the check, the download, or the replacement on the previous quit. */
  error?: string;
}

/**
 * A backend of the project, in another repository: an entry of `.pervidere/backends.json`, kept in git with
 * the project. Where the repository is on this computer is never in it.
 */
export interface Backend {
  name: string;
  /** The repository's address (no password or token in it). Without one, everyone chooses its folder. */
  git?: string;
  /** The branch it's usually on; the copy on disk is what's read, whatever its branch. */
  branch?: string;
  /** The server's folder in its repository. */
  folder?: string;
  /** Its OpenAPI file, for a server in another language; found by its usual name when it isn't said. */
  openapi?: string;
  /**
   * What the addresses of the requests it answers start with: `{API_URL}`, `https://api.shop.pl`, `/api`;
   * `*`: every address no other backend takes, but one with another server's name written in it.
   */
  answers: string[];
  /** The endpoint picked for a request that several could answer: `GET {API_URL}/x` → `GET /v1/x`. */
  picks?: Record<string, string>;
}

/**
 * A backend connector: what a request is, where the code alone can't tell (`GET {input}` in a function every
 * call shares). An entry of `.pervidere/connectors.json`, kept in git with the project. It hangs on the
 * function the request is one definite request in (`from`) and stands for the request sent in `sends`
 * whenever the way there goes through `from`. Never used where the code itself tells the address.
 */
export interface Connector {
  /** The function it hangs on: its file in the project and its name, a class's method as `Class.method`. */
  from: ConnectorPlace;
  /** The function that sends the request the code can't tell. */
  sends: ConnectorPlace;
  /** The request it stands for: `GET`, `/bookings/{id}` (an address as the code would write it, a base in braces before it or none). */
  request: { method: string; path: string };
  /** The backend that answers it, by its name in `.pervidere/backends.json`; without one, its address says which. */
  backend?: string;
  /** The endpoint that answers it, as the backend has it: `GET /v1/bookings/:id`. */
  endpoint?: string;
  /** The lines of the project's code it rests on, quoted. */
  because?: ConnectorProof[];
  /** In a sentence, why. */
  why?: string;
  /** Who said so: you, or an assistant. */
  by: "hand" | AgentEngine;
  /** `suggested`: told by an assistant and not looked at yet; `confirmed`: accepted, or set by hand. */
  state: "suggested" | "confirmed";
  /** `from`'s code when it was written (its hash in the snapshot): changed since, the connector may be out of date. */
  seen?: string;
}
export interface ConnectorPlace {
  file: string;
  name: string;
}
export interface ConnectorProof {
  file: string;
  line: number;
  /** The line as it's written, or a part of it. */
  text: string;
}
/** GET /api/backends/connectors?path= */
export interface ConnectorList {
  connectors: Connector[];
  /** The ones (`from > sends`, as the file keys them) whose quoted lines aren't in the code as quoted any more. */
  moved?: string[];
  /** Why the file couldn't be read. */
  error?: string;
}

/** A request the code doesn't tell, as an assistant is asked about it: who sends it, and the ways there. */
export interface ConnectorWork {
  sends: ConnectorPlace;
  /** As the code leaves it: `GET {input}`. */
  method: string;
  address: string;
  /** Where in `sends` it's sent. */
  line: number;
  /** The functions on the ways to the sender, the nearest last; a connector hangs on one of them. */
  ways: ConnectorPlace[][];
}
/** A backend's endpoints, as an assistant may name them. */
export interface ConnectorBackendWork {
  name: string;
  endpoints: { key: string; file?: string; line?: number }[];
}
/** Connectors an assistant proposes: checked against the code, and nothing of it kept until some are accepted. */
export interface ConnectorsDraft {
  id: string;
  state: "working" | "ready" | "failed";
  engine: AgentEngine;
  /** When it was asked (ms). */
  at: number;
  /** How many requests it was asked about. */
  asked: number;
  /** What it does now. */
  doing?: string;
  /** What it proposes, each with its proof found in the code as quoted. */
  proposals: Connector[];
  /** What was left out, and why. */
  left: string[];
  error?: string;
}

/** GET /api/backends?path= */
export interface BackendList {
  backends: Backend[];
  /** The file can't be read as it is: nothing is written over it. */
  error?: string;
  /** Copies on this computer the app knows already (projects opened in it), by the backend's name. */
  known: Record<string, string>;
  /** Backends of the other projects opened in the app that this one doesn't have. */
  elsewhere?: BackendElsewhere[];
}
export interface BackendElsewhere {
  /** The other project: its name and folder. */
  project: string;
  root: string;
  backend: Backend;
  /** Its copy on this computer, when the app knows one. */
  dir?: string;
}

/** GET /api/backends/folder?dir= : what a picked folder says about itself, to fill in the form. */
export interface BackendFolderInfo {
  /** The repository's own folder, or the picked one when it's in none. */
  dir: string;
  /** The picked folder in the repository, when it isn't its top. */
  folder?: string;
  /** Its repository's address, without a sign-in; none: not in git, or no origin others could reach. */
  git?: string;
  branch?: string;
}

/** GET /api/backends/check?dir=&git=&folder= : whether a folder is that repository; without `git`, that it's there. */
export interface BackendFolder {
  ok: boolean;
  error?: string;
  /** The repository's own folder, when a folder inside it was picked. */
  dir?: string;
  branch?: string;
}

/** POST /api/backends/read {dir, folder} */
export interface BackendRead {
  snapshot: Snapshot;
  branch?: string;
}

/** GET /api/backends/callers?path= : projects opened in the app whose file names this repository. */
export interface BackendCaller {
  /** The project's folder name. */
  name: string;
  dir: string;
  /** Its whole list, and which entry is this repository. */
  backends: Backend[];
  as: string;
}
