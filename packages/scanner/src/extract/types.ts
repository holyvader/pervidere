import type { TemplateUse } from "../markup/expressions.ts";
import type { Condition, ImportType, JsxProp, Loc, ParamDef, PropDef, TypeParam, Navigation, MiddlewareMatcher, ApiCall, QueryUse } from "@pervidere/schema";

/** Result of resolving an import specifier. */
export type Resolved =
  | { kind: "local"; path: string }
  | { kind: "asset"; path: string }
  | { kind: "external"; specifier: string }
  /** The project's own file that doesn't exist (a relative import or an alias pointing at nothing). */
  | { kind: "missing"; path: string; specifier: string };

export interface ImportName {
  /** Imported name: `default`, `*` (namespace) or the named export. */
  imported: string;
  local: string;
}

export interface ImportRecord {
  specifier: string;
  type: ImportType;
  names: ImportName[];
  /** A template the file names (`templateUrl`): read as one of the project's files. */
  template?: true;
  resolved?: Resolved;
}

export interface ExportRecord {
  /** Name under which it's exported (`default` for default). `*` for `export * from`. */
  exported: string;
  /** Local binding name (for local exports). */
  local?: string;
  /** For re-exports: source specifier index into `imports`, and the imported name (`*` = namespace). */
  from?: number;
  imported?: string;
}

/** JSX node before cross-file linking: references a local binding instead of a NodeId. */
export interface RawJsxNode {
  tag: string;
  native: boolean;
  /** Root identifier of the tag (e.g. `UI` for `<UI.Button>`), and member path. */
  ref?: { local: string; member?: string };
  props: JsxProp[];
  conditions: Condition[];
  loc: Loc;
  children: RawJsxNode[];
  /** Where the component renders this prop of its own (`{header}`): a placeholder, see JsxNode.slot. */
  slot?: string;
}

export interface RawHook {
  hook: string;
  local: string;
  member?: string;
  args: string[];
  assignedTo?: string;
  loc: Loc;
  /** Offsets of identifiers in the binding pattern (for type queries). */
  bindingPositions: number[];
  bindingNames: string[];
  /** Whether the binding pattern is an array pattern (tuple-like result). */
  arrayPattern: boolean;
  /** Offset of the callee identifier (fallback type query). */
  calleePos: number;
  returnType?: string;
}

export interface RawFn {
  name: string;
  isAsync: boolean;
  params: ParamDef[];
  returnType?: string;
  loc: Loc;
  /** Class methods: their last line. */
  endLine?: number;
  pos: number;
}

export interface RawRef {
  local: string;
  member?: string;
  conditions?: Condition[];
  /** Calls: the line of the first call (where the call tree points). */
  line?: number;
  /** Its 1-based column: a real call only (not a value use). */
  col?: number;
  /** Calls made in a class: the method (or field) they're made from. */
  in?: string;
  /** A call through an instance (`repo.find()`, `this.repo.find()`): the variable or field it went through; `local` is then the class. */
  via?: string;
  /** Calls: the arguments that are URLs (data/extract.ts; `""` for the others), so the call tree can fill in a wrapper's URL parameter. */
  args?: string[];
  /** Calls: the arguments that may hold a request's address or method, by place: a text, or an object's texts by key (the graph keeps those the callee puts in a request). */
  given?: (string | Record<string, string>)[];
  /** `api.users.list()`: `member` is `users.list`, a function of an object kept in one. */
  nested?: true;
  /**
   * Calls in a component or hook: every call of it runs on an event (a handler, `useCallback`,
   * `useMutation`'s function) rather than on load (render, effects, queries). See `runsOnEvent`.
   */
  event?: true;
}

export type DeclKind = "component" | "hook" | "serverAction" | "function" | "type";

export interface DeclExtract {
  local: string;
  kind: DeclKind;
  isAsync: boolean;
  loc: Loc;
  /** Offset of the name identifier (or the function start) for type queries. */
  pos: number;
  /** Last line of the declaration, and a hash of its source (a diff compares them). */
  endLine: number;
  hash: string;
  params: ParamDef[];
  returnType?: string;
  /** The return type annotation as written (the type pass fills `returnType`). */
  returnWritten?: string;
  /** A hash of its `return` statements' code (or an arrow's expression body). */
  returnHash?: string;
  props?: PropDef[];
  hooks: RawHook[];
  functions: RawFn[];
  calls: RawRef[];
  /** A class's `extends` (a name: local or imported); a method it doesn't have is looked up there. */
  superClass?: string;
  renders: RawRef[];
  renderTree: RawJsxNode[];
  directives: string[];
  /** Type declarations: the declaration as written (the preview), and what kind of declaration. */
  typeText?: string;
  typeKind?: "interface" | "type" | "enum";
  /** Names of types this declaration refers to in its type annotations (resolved in the graph). */
  typeRefs?: string[];
  /** Generic type parameters, as written. */
  typeParams?: TypeParam[];
  /** Interfaces: their `extends` clauses, as written. */
  extends?: string[];
  dbCalls?: RawDbCall[];
  angular?: AngularClass;
  nest?: NestClass;
  entity?: RawEntity;
  /** `extends Repository<User>`: User. */
  repositoryOf?: string;
  modelCalls?: RawModelCall[];
  sqlCalls?: RawSqlCall[];
  /** A class's fields that are instances: field → class (`repo` → `UserRepository`), and the token asked for when the type says nothing (`@Inject("USERS")`). */
  fields?: Record<string, string>;
  injects?: Record<string, string>;
  /** Request-time APIs it calls (`cookies()`, `headers()`, `searchParams`, `fetch … no-store`, plain `fetch()`…). */
  dynamicApis?: string[];
  /** cacheLife / cacheTag calls in its body ("use cache" scopes). */
  cacheLife?: string;
  cacheTags?: string[];
  /** revalidateTag / updateTag calls. */
  invalidates?: { via: "revalidateTag" | "updateTag"; tag: string }[];
  /** Segment config `export const instant = false` lives on the file; see FileExtract.segmentConfig. */
  /** Where it navigates or sends requests (in-app paths only), as written. */
  navigations?: { via: Navigation["via"]; href: string }[];
  /** API calls, React Query queries / mutations, invalidated keys (see schema ApiCall, QueryUse). */
  apiCalls?: ApiCall[];
  /** Classes it makes with a base address (`new BookingApi(new Configuration({ basePath }))`): the class's name here → the address. */
  bases?: Record<string, string>;
  queries?: QueryUse[];
  invalidatesQueries?: string[][];
}

export interface FileExtract {
  absPath: string;
  stamp: string;
  /** Hash of the file's text (diffs tell changed files by it). */
  hash: string;
  /** How many lines the file has. */
  lines: number;
  directives: string[];
  serverOnly: boolean;
  clientOnly: boolean;
  imports: ImportRecord[];
  exports: ExportRecord[];
  decls: DeclExtract[];
  /** Route segment config: `export const dynamic = "…"`, `export const revalidate = n | false`. */
  segmentConfig?: { dynamic?: string; revalidate?: number | false; instant?: boolean };
  /** `export const config = { matcher }` (middleware / proxy), as written; undefined when there's none. */
  matcher?: MiddlewareMatcher[];
  /** JSX rendered at module level (outside declarations). */
  moduleRenders?: RawRef[];
  /** Declarations invoked by module-level code. */
  moduleCalls?: RawRef[];
  moduleTree?: RawJsxNode[];
  /**
   * TanStack Router's file route: `export const Route = createFileRoute('/_shell/wiki')({ component, … })`
   * (`createLazyFileRoute`, `createRootRoute…` too). `id` as written (`__root__` for the root); the
   * components it names, by role, as local bindings.
   */
  fileRoute?: {
    id: string;
    root: boolean;
    lazy: boolean;
    components: Partial<Record<"component" | "pendingComponent" | "errorComponent" | "notFoundComponent", string>>;
    /** `component: withViewHeader(WikiView)`: the higher-order component around it (WikiView is the component). */
    wrapper?: string;
    /** `component: lazyRouteComponent(() => import("./About"))`. */
    lazyComponent?: { specifier: string; name?: string };
  };
  /**
   * React Router's route config (`app/routes.ts`, a file importing `@react-router/dev/routes`): the
   * routes as written, module files relative to the app directory. `flat`: `flatRoutes()` adds the
   * file-named routes of its folder there.
   */
  routeConfig?: RouteConfigEntry[];
  /** Drizzle's tables by the constant's name, and relations: table → relation → other table. */
  tables?: Record<string, RawTable>;
  tableRelations?: { of: string; relations: Record<string, string> }[];
  /** Mongoose's schemas, Mongoose's and Sequelize's models by the constant's (or class's) name, and how models are related. */
  schemas?: Record<string, Pick<RawEntity, "fields" | "line">>;
  models?: Record<string, RawModel>;
  associations?: { of: string; to: string; as: string; line: number }[];
  /** Kysely: the types that list a database's tables, and interfaces as fields. */
  databaseTypes?: string[];
  shapes?: Record<string, Pick<RawEntity, "fields" | "line">>;
  /** `export const users = dataSource.getRepository(User)`: users → User. */
  repositories?: Record<string, string>;
  /** Constants that read as a query's part (`const userSelect = { id: true }`). */
  dbArgs?: Record<string, DbArg>;
  /** A file that is a template (Angular's `.html`), read by whoever names it. */
  template?: TemplateExtract;
  /** What a container puts in place of a class (`ref`) or a token: `{ provide, useClass }`. */
  provides?: { ref?: string; token?: string; use: string }[];
  /** tRPC: routers and procedures by the constant's name (frameworks/trpc). */
  trpc?: Record<string, TrpcItem>;
  /** Electron: channels answered and sent on, and the API given to the page (frameworks/electron). */
  ipc?: IpcExtract;
  /** NestJS: lists of controllers by name. */
  nestLists?: Record<string, CodeRef[]>;
  /** NestJS: the app's settings, and modules put under a path. */
  nestApp?: { prefix?: string; exclude?: string[]; versioned?: string; version?: string[]; global?: CodeRef[]; modules?: { path: string; module: string }[] };
  /** A server's routers and endpoints as written (frameworks/backend). */
  server?: ServerExtract;
  /** Routes written in code (`createBrowserRouter([…])`, `<Routes>`, `useRoutes()`, wouter's `<Route>`): see CodeRoute. */
  codeRoutes?: {
    /** Where a router is handed its routes. `in`: the declaration whose JSX or hook holds them (`<Routes>` in App; "": the file's own code); none: a router object. */
    used: { router: "react-router" | "wouter" | "angular" | "vue-router" | "solid-router"; in?: string; routes: CodeRouteItem[] }[];
    /** Module-level constants that look like lists of routes, by name (`default`: the default export): used only where a router names them. */
    lists?: Record<string, CodeRouteItem[]>;
  };
  /** TanStack Router's routes written in code: `createRoute({ getParentRoute: () => rootRoute, path, component })` by the constant's name. */
  tanstackRoutes?: Record<string, TanstackCodeRoute>;
  /** HTTP clients made with a base address: `axios.create({ baseURL })`, by the constant's name. */
  clients?: Record<string, string>;
  /** Module-level string constants a URL may be built from, as URLs (`API_URL`, `ENDPOINTS.ONGOING`; data/extract.ts). */
  consts?: Record<string, string>;
  /** local alias → decl local (e.g. `const Memo = memo(Stats)`, an instance `const api = new Api()`). */
  aliases: Record<string, string>;
  /** An object constant's members that are names (`export const Api = { getStatus, cancel: cancelIt }`; `default`: the default export's): member → local. */
  members?: Record<string, Record<string, string>>;
  /** What a call that makes a constant is about (`withLog(new Api())`, `withLog(Api)`, `Api.getInstance()`): names that may be its class or object. */
  wraps?: Record<string, string[]>;
  /** Module-level constants a call makes, by the function called (`route` ← `getRouteApi`, `Route` ← `createFileRoute`): a hook on them (`route.useParams()`) is that function's library's. */
  madeBy?: Record<string, string>;
  errors: string[];
  /** Key of the inputs used for type info (own stamp + direct deps); set by the types pass. */
  typesKey?: string;
}

/** A value of a query's arguments as written: `true`, an object, a name to look up, or something only known when it runs. */
export type DbArg = true | false | "?" | { ref: string } | { text: string } | { o: Record<string, DbArg>; spread?: DbArg[] } | { list: DbArg[] };
/** A name's member (`users.id`): maybe a table's column. */
export interface DbColumn {
  of: string;
  field?: string;
}

/** A database call as written, before the graph finds its table. */
export interface RawDbCall {
  via: "prisma" | "drizzle";
  op: string;
  /** What it's called on (`prisma`, `this.prisma`, `db`, `tx`). */
  root: string;
  /** Prisma: the model's property (`article`); Drizzle: the table's name in the file, or `query.<name>`'s. */
  target?: string;
  args?: DbArg;
  /** Drizzle: columns picked, written, looked for; tables joined. */
  picks?: DbColumn[];
  sets?: DbArg;
  where?: DbColumn[];
  joins?: string[];
  line: number;
  col: number;
  event?: true;
}

/** A class that is a table (TypeORM's `@Entity()`), or that a table's class extends (no `table`). */
export interface RawEntity {
  /** Whose, when not TypeORM's. */
  via?: "mongoose" | "sequelize";
  table?: string;
  line: number;
  /** `to`: a relation's class; `key`: kept as a key in this table; `hidden`: not read unless asked for. */
  fields: { name: string; type: string; line: number; to?: string; eager?: true; key?: true; hidden?: true }[];
}
/** A call on a table's class or its repository, as written. Paths are from the main table, through relations (`author.name`). */
/** A model that is a constant (Mongoose, Sequelize): its fields, or the schema that has them. */
export interface RawModel {
  name: string;
  via: "mongoose" | "sequelize";
  line: number;
  schema?: string;
  fields?: RawEntity["fields"];
}
export interface RawInclude {
  model?: string;
  as?: string;
  selects?: string[];
  includes?: RawInclude[];
}
/** A query that names its tables and columns as text (Kysely): `tables`, by the name the query gives them, the main one first. */
export interface RawSqlCall {
  op: string;
  kind: "read" | "write" | "remove";
  tables: Record<string, string>;
  reads?: string[];
  /** Tables read whole ("": all of the query's). */
  all?: string[];
  filters?: string[];
  sets?: DbArg;
  /** Names the query makes itself (`with("recent", …)`). */
  derived?: string[];
  more?: true;
  line: number;
  col: number;
  event?: true;
}
export interface RawModelCall {
  /** The library it's read for, when not TypeORM. */
  for?: "mongoose" | "sequelize";
  /** Fields left out; a relation's fields picked (`author.name`); models read along (Sequelize); a write that hands the row back. */
  omits?: string[];
  populated?: string[];
  includes?: RawInclude[];
  rows?: true;
  op: string;
  root: string;
  /** The class or the constant it's made on, by its name in the file (`this`: the class around it). */
  target?: string;
  /** It's a repository for sure; else only if the graph says the name is one. */
  sure: boolean;
  kind: "read" | "write" | "remove" | "count";
  select?: DbArg;
  selects?: string[];
  selectMore?: true;
  relations?: DbArg;
  joins?: string[];
  where?: DbArg[];
  wheres?: string[];
  byId?: true;
  sets?: DbArg;
  setNames?: string[];
  setMore?: true;
  /** A query builder: whether it hands rows back, or only a count. */
  gets?: true;
  counts?: true;
  line: number;
  col: number;
  event?: true;
}

/** Drizzle: `pgTable("users", { id: serial("id") })`. */
export interface RawTable {
  name: string;
  line: number;
  fields: { name: string; type: string; line: number }[];
}

/** A template read on its own (framework adapters): its elements, before anyone says which are components, and what its code calls. */
export interface TemplateExtract {
  tree: RawJsxNode[];
  uses: (Omit<TemplateUse, "start"> & Loc)[];
  /** In-app links written in it (`routerLink="/users"`). */
  links?: string[];
  /** Angular: the pipes its expressions go through. */
  pipes?: string[];
}

/** An Angular class: what its decorator says. */
export interface AngularClass {
  type: "component" | "directive" | "pipe" | "injectable" | "module";
  /** Components, directives: `app-user, [appUser]`; a pipe's name. */
  selector?: string;
  /** `templateUrl`, as an import's specifier. */
  templateUrl?: string;
  /** `template: "…"`. */
  template?: TemplateExtract;
  /** A module's `imports` and `bootstrap`. */
  imports?: string[];
  bootstrap?: string[];
  /** What its fields are (`userService: UserService`): field → class. */
  fields: Record<string, string>;
}

/** A server's routers in a file, by a key of the file's own, and the calls made on them. */
export interface ServerExtract {
  routers: Record<string, RawRouter>;
  calls: RawServerCall[];
  /** Module-level constants (and classes' fields: `App.router`) that are routers. */
  vars?: Record<string, string>;
  /** Functions that give a router back. */
  returns?: Record<string, string>;
  /** Functions with routers among their parameters: the keys, by parameter. */
  params?: Record<string, string[]>;
  /** `const list = createRoute({ method, path })`. */
  specs?: Record<string, { methods: string[]; path: string }>;
}
export interface RawRouter {
  /** The library whose it is, when the file says so. */
  lib?: string;
  /** Another file's (or function's: `made`) router. */
  from?: CodeRef;
  made?: true;
  /** A function's parameter. */
  param?: number;
  prefix?: string;
  /** Part of another router, below a path (`router.route("/x")`, `app.basePath("/api")`). */
  on?: string;
  at?: string;
  /** One of its handlers takes a request: it's a server's for sure. */
  serves?: true;
}
/** What a handler or a middleware is: the first of these that is the project's own code. */
export interface ServerHandler {
  refs: CodeRef[];
}
/** What's put on a router: another router, or a function handed this one as its argument `arg`. */
export interface ServerTarget {
  key?: string;
  ref?: CodeRef;
  /** `register(import("./users"))`. */
  file?: string;
  arg?: number;
}
/** A call on a router: an endpoint (`methods`), or something put on it (`mount`, `uses`: whichever it turns out to be). */
export interface RawServerCall {
  on: string;
  line: number;
  col: number;
  paths: string[];
  methods?: string[];
  spec?: CodeRef;
  handlers?: ServerHandler[];
  mount?: ServerTarget;
  uses?: ServerHandler;
}

/** A name in a file (`Users`, `Pages.Users`). */
export interface CodeRef {
  local: string;
  member?: string;
  /** A list by that name, spread out. */
  all?: true;
}

/** Something in a tRPC router: a procedure that answers, another router, one by its name; or a procedure others are built on. */
export type TrpcItem =
  | { kind: "QUERY" | "MUTATION" | "SUBSCRIPTION"; handler?: CodeRef; base?: CodeRef; uses?: CodeRef[]; line: number; col: number }
  | { items: Record<string, TrpcItem>; spread?: TrpcItem[] }
  | { ref: CodeRef }
  | { procedure: true; base?: CodeRef; uses?: CodeRef[] };

/** What a file says between Electron's processes. `INVOKE`, `SEND`: to the main process; `EVENT`: to a window. */
export interface IpcExtract {
  /** It runs in the main process. */
  main?: true;
  answers: { kind: "INVOKE" | "SEND" | "EVENT"; channel: string; handler?: CodeRef; line: number; col: number }[];
  sends: { kind: "INVOKE" | "SEND" | "EVENT"; channel: string; line: number; col: number; event?: true }[];
  /** `exposeInMainWorld("api", { files: { save } })`: the page's name → each function's path → its name in the file ("": the whole). */
  gives?: Record<string, Record<string, string>>;
  /** The page's calls: `window.api.files.save("x")`. */
  uses: { path: string[]; text?: string; line: number; col: number; event?: true }[];
}

/** A NestJS class (frameworks/nest): what its methods answer, and what runs before them. */
export interface NestClass {
  /** `messages`: a class with message handlers and no decorator of its own that says so. */
  type: "controller" | "resolver" | "gateway" | "module" | "messages";
  endpoints: { methods: string[]; paths: string[]; versions?: string[]; member: string; line: number; col: number; uses?: CodeRef[] }[];
  paths?: string[];
  versions?: string[];
  /** A resolver's type. */
  of?: string;
  /** Guards, interceptors and pipes on the class. */
  uses?: CodeRef[];
  /** A module's: its controllers, the app-wide guards it provides, the middlewares it puts on paths. */
  controllers?: CodeRef[];
  global?: CodeRef[];
  middlewares?: NestMiddleware[];
}
export interface NestMiddleware {
  uses: CodeRef[];
  routes: ({ path: string; method?: string } | { controller: string })[];
  exclude?: string[];
}

/**
 * A route as written in code. `path`: names in braces (`{paths.users}/:id`, filled in by the graph);
 * none: pathless. `chain`: its component, from the outermost (`<Auth><Users /></Auth>`: Auth, Users).
 */
export interface CodeRoute {
  path?: string;
  index?: true;
  /** v5 without `exact`: it also shows at every path below its own. */
  open?: true;
  line: number;
  col: number;
  chain?: CodeRef[];
  /** `lazy: () => import("./users")`: the file, and the export it takes when it says one. */
  lazy?: { specifier: string; name?: string };
  /** Angular: `loadChildren`: a file of routes, or a module that has some. */
  below?: { specifier: string; name?: string };
  redirect?: string;
  /** Vue Router: its name, which links may use (`name:user`). */
  name?: string;
  /** Angular: what decides whether it opens (`canActivate`…), and what it loads first (`resolve`). */
  guards?: CodeRef[];
  resolvers?: CodeRef[];
  error?: CodeRef;
  loading?: CodeRef;
  loader?: CodeRef;
  action?: CodeRef;
  children?: CodeRouteItem[];
}
/** A route, or a list of routes by its name (`...adminRoutes`, `children: adminRoutes`). */
export type CodeRouteItem = CodeRoute | { ref: string };

export interface TanstackCodeRoute {
  root?: true;
  /** The parent's constant (`getParentRoute: () => layoutRoute`). */
  parent?: string;
  path?: string;
  /** A pathless route's `id`. */
  id?: string;
  components: NonNullable<FileExtract["fileRoute"]>["components"];
  wrapper?: string;
  /** `component: lazyRouteComponent(() => import("./About"), "About")`: the file and the export. */
  lazy?: { specifier: string; name?: string };
  /** Its component is written in place: a page with no component of its own. */
  inline?: true;
  line: number;
  col: number;
}

/** One entry of a React Router route config (see FileExtract.routeConfig). */
export type RouteConfigEntry =
  | { kind: "route" | "index" | "layout"; path?: string; file: string; id?: string; children?: RouteConfigEntry[] }
  | { kind: "flat"; rootDirectory?: string; ignored?: string[] };
