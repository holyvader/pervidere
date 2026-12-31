---
name: scanner
description: Work on the @pervidere/scanner (Bun CLI that statically analyzes React/Next.js repos into graph snapshots) — adding extraction features, condition kinds, node/edge kinds, type info via TypeScript 7 (tsgo), fixing classification or resolution, and keeping it fast. Use whenever editing packages/scanner or packages/schema, or when a snapshot looks wrong.
---

# Scanner (`packages/scanner`)

Performance is the top requirement. Never introduce ts-morph, the JS `typescript` compiler API, Babel or other JS-based parsers.

## Pipeline

```
discoverProject (project.ts)      dir → glob source files │ file → single entry; detects next-app / next-pages / react
  → collectFiles (collect.ts)     BFS over local imports; small batches inline, else Bun Worker pool (workers/extract.worker.ts)
      → extractFile (extract/)    oxc-parser AST → FileExtract (imports/exports/decls/JSX/hooks/calls) + oxc-resolver
  → applyTypes (types/tsgo.ts)    TypeScript 7 Go checker over async IPC — only for types, at offsets oxc found
  → buildGraph (graph.ts)         cross-file symbol linking → nodes + edges, then the framework adapters'
                                  passes (frameworks/: boundaries, routes, rendering, middleware…)
  → mergeSingleExportModules      (merge.ts, default on; --no-merge / mergeSingleExport: false) files declaring
                                  exactly one thing, exported, collapse into it
  → writeSnapshot (scan.ts)       <out>/<ISO>.json + index.json
```

`runScanJob` (job.ts) is structure, then types; when the cache has every type (`alreadyTyped`) there is no second pass (`typesPending: false`). The app's server calls it through `apart.ts`, on its own thread.

**Never write into the scanned project** on the app's own account (Bart). The CLI's default `<out>` is the dev server's folder (`PERVIDERE_SNAPSHOTS`, else this repo's `.explorer/snapshots`).

Incremental cache (`cache.ts`): `<system cache folder>/dev.pervidere.app/projects/<name>-<hash of root>/extract-v<EXTRACT_VERSION>.json` (`PERVIDERE_CACHE_DIR` overrides; tests get a temp one from `packages/scanner/test/preload.ts`), keyed by mtime+size. Up to 0.8.5 it was `<root>/.explorer/cache`: read once if there, then removed; anything else in an old `.explorer` stays, which is why file lists, git and watchers still skip that name. Types are re-queried when `typesKey` changes (own stamp + direct deps' stamps).

## Framework adapters (`src/frameworks/`)

Everything framework-specific sits behind an adapter, so the core (discovery, parsing, linking, types,
diffs) stays framework-free and a new framework (Remix, Vue, Svelte…) is a new adapter folder:

- `frameworks/types.ts` — `FrameworkAdapter`: `detect(probe)` → features (plain data, kept on
  `ProjectInfo.frameworks`), `label` (snapshot `framework`), `snapshot` (snapshot-level fields such as
  `next`), `roleOf` (a file's role), `decl` (fields on declaration nodes, e.g. `next.cache`), `boundaries`
  (server / client / shared; first active adapter wins), `graph` (its nodes and edges, after the core's).
- `frameworks/index.ts` — the registry `ADAPTERS` (order = precedence: next, react-router, tanstack-router, react-router-code, wouter, expo-router, angular, react),
  `ADAPTERS_VERSION` (part of `SCAN_VERSION`: bump an adapter's `version` when its output changes).
- `frameworks/extract.ts` — `EXTRACT_HOOKS`, the adapters' parts of per-file extraction, called by
  `extract/index.ts` (`exportedDecl`, `moduleVar` (true = claimed, not a declaration), `declBody`).
  They run for every file in the worker threads, whatever the project: cheap, synchronous, plain data.
  Changing what they extract still bumps `EXTRACT_VERSION`.
- Adapters today: `next/` (project detection, roles, App Router routes + navigations, rendering,
  Cache Components, middleware matchers, "use cache" + invalidations, boundaries; extraction of
  segment config, matchers, request-time APIs, cacheLife/cacheTag), `tanstack-router/` (file routes),
  `react-router/` (React Router v7 framework mode + Remix v2: `app/routes.ts` read as written into
  `FileExtract.routeConfig` (route / index / layout / prefix / flatRoutes()), else flat routes of app/routes;
  route ids `route:<module path under app/ without ext>`, `route:root`; URLs in React Router syntax
  `:id`, `*`, `:lang?` (segment kind `optional`); resource routes (no default export) are `api` with
  loader → GET, action → POST; navigation Link/NavLink `to`, navigate(), Form action, fetcher.load/submit;
  `.server` files server, route modules shared),   `code-routes/` (routes written in code, always active: React Router
  as a library — `createBrowserRouter([…])` and its kind, `useRoutes()`, `<Routes>`, v5's `<Switch>` — and wouter;
  read as written into `FileExtract.codeRoutes`, lists in any file by name (`lists`), linked and nested in the graph;
  route ids `route:<url>`, a pathless one `route:<url> (<its component>)`, `loc` = the line it's written on,
  `RouteInfo.in` = the component whose JSX holds it (none: a router object); `files` are component ids; `<Routes>` in the
  component of a `x/*` route, or of a v5 route without `exact`, go under it), `expo-router/` (files of `app/`, found by a
  `_layout` importing expo-router; `+api` = endpoints on the server), `angular/` (always active: decorated classes → `DeclExtract.angular`;
  a template, inline or `templateUrl`, is read once per file into a `TemplateExtract` (tree + `uses`: what its code calls) and
  linked in the graph pass: selectors → `renderTree` targets and `renders` edges, `field.method()` → `invokes` with
  `EdgeCall.file`; `JsxNode.file` when the template is another file; the router's lists go through code-routes/),
  `database/` (always active, unlisted: `extract.ts` keeps a query as written, `DeclExtract.dbCalls`; `index.ts` finds its
  table and fields from `schema.prisma` (read from disk, the monorepo's too) or Drizzle's tables → `GraphNode.dbCalls`,
  `Snapshot.tables`; what only the run knows is `more` / `unknown`, never dropped), `react/` (fallback label + client-app boundaries), `data/` (extraction only: fetch, Hono RPC, tRPC,
  HTTP clients, React Query). React's component model (`ComponentModel` in frameworks/extract.ts: components, hooks, wrappers, factory components, render trees in react/jsx.ts, props parameter, module-level JSX) is `frameworks/react/extract.ts`.
- Schema v3: a file's role is `role` (`FileRole`; v2 `nextRole`, upgraded by the viewer's `normalizeSnapshot`), the snapshot lists its adapters in `frameworks` (`{ id, name }`), `frameworkName(label)` gives a label in words.
- Schema v4: Next.js-only details live under `next`: `GraphNode.next` (`NextNodeInfo`: dynamicApis, cache, invalidates, middleware matchers; set only when the Next adapter is active) and `RouteInfo.next` (`NextRouteInfo`: rendering, middleware). v3 had them top-level; `normalizeSnapshot` moves them. A new framework puts its own details under its own key the same way.
- **Golden snapshots** (`test/golden.test.ts`, JSON in `test/golden/`): whole scans of 12 projects
  covering every framework rule. Any change to what a scan holds fails there. After an intended change:
  `PERVIDERE_UPDATE_GOLDEN=1 bun test packages/scanner/test/golden.test.ts` and review the JSON diff.

**Component files** (`frameworks/componentFile.ts`): a `.vue` file is read as a script in place (everything else blanked, so
offsets hold), reshaped into what the core knows (`<script setup>` → a function, an options object → a class) and then
given its props and template (`finish`). `loadedFunctions` tells which of its functions run on load. They have no types
(tsgo doesn't read them). A `.svelte` file is read the same way
(`svelte/`: SvelteKit's `+` files are a route per folder). A new kind of file is a new reader there plus `COMPONENT_EXT`.
Aliases a framework gives without writing them (`$lib`, Nuxt's `~/`) are `conventionPath` in resolve.ts. `vue/index.ts` links the tags no
script names, Nuxt's files and `autoImports`; `serverFile` marks the server's files in a browser app.

**Templates** (`src/markup/`): `parse.ts` is our own small reader of tags, blocks and expressions for Angular, Vue and
Svelte (no framework compiler: they're slow to load and JS-based); it was compared with the official parsers over 1,700
real templates, so do that again after a change. `expressions.ts` reads a template's code with oxc in one parse. An `.html`
file is extracted only when a component names it (`ImportRecord.template`), and `affectsScan` follows it.

## Key files
- `packages/schema/src/index.ts` is the snapshot contract shared with the viewer. Bump `SCHEMA_VERSION` on breaking changes.
- `extract/index.ts`: directives, imports/exports, decl candidates, classification (component/hook/serverAction/function), props/params, hooks, calls.
- `extract/jsx.ts`: render tree with the **condition stack**: `&&`, `||/??`, ternary, `if`/early return, `switch`, `.map`, render props, JSX-in-props, Suspense/ErrorBoundary, and JSX in local variables (followed one level deep).
  **Slots**: where a component renders a prop of its own — `{header}`, `{children}`, `{props.footer}`, `this.props.x`, or handed on to a component (`<Bar title={header} />`) — is a placeholder node (`JsxNode.slot` = the prop's name, tag `{header}`, no target; locals mapped back from destructuring renames). The viewer puts what the caller hands as that prop there (render tree order).
- `graph.ts`: `resolveLocal` → `resolveExport` (follows re-exports and `export *`); ids are `<relPath>` for modules (including assets and missing files), `<relPath>#<local>` for decls, `ext:<specifier>` for packages. (Old snapshots may still have `asset:<rel>` externals; the viewer tolerates them.)
- MCP servers (not part of the scan; both servers route `/api/mcp*` to `mcp/servers.ts`): read from and written to the assistants' own files, never kept by the app (`.contracts/mcp.md`). `mcp/files.ts` where they are and the one safe write (only the server's keys, read back and compared, else refused; `~/.claude.json` under Claude Code's own lock), `mcp/toml.ts` edits Codex's table in place, `mcp/format.ts` the three formats ↔ `McpDef` and the held-back values (`MCP_KEPT`), `mcp/approval.ts` a repository's `.mcp.json`: an SDK session starts those without asking, so a turn sends the unanswered ones as `disabledMcpjsonServers`; `mcp/commands.ts` the commands servers offer Claude (heard in each turn, or asked: it starts them); `mcp/check.ts` asks the tools (`claude mcp list`, `gemini mcp list`, Codex's `mcpServerStatus/list`): a change there needs a try with the real tools.
- Assistants (not part of the scan): `agent.ts` runs a turn with an engine shaped like the Agent SDK's `query` (it yields SDK messages): Claude's own, `codexQuery.ts` (`codex app-server`) or `geminiQuery.ts` (`gemini --acp`), both over `jsonRpc.ts`, one process a turn, resumed by session id. `engines.ts` finds the tools and holds the mode rules. What the SDK's options say only to Claude Code goes to the others in `EngineTurn`: the role (`roleFor`, agentLibrary.ts), the skills named with `/` and those off, and a parallel step's limits (`lane`, `denied`), checked before every edit is answered. Their agents and skills are in their own folders (`PLACES`; Codex's agents are TOML, codexRole.ts). `test/engines.test.ts` runs them against small stand-in scripts; a protocol change needs a try with the real tool. Assistant plugins are accepted only from the built-in folder.
- Plugins (not part of the scan; both servers route `/api/plugins*` here): `plugins.ts` (manifest validation incl. `network.userHosts` slots and `scheme: "basic"` secrets, the routes), `pluginNet.ts` (the proxy: effective hosts = `network.hosts` + saved slot hosts, the Basic header, scrub forms incl. the token alone), `keychain.ts` (`PluginSecrets.savedHost`: the one validity rule; save order index-out → keychain → index-in), `fakeNet.ts` + `fakeJira.ts` (the `PERVIDERE_FAKE_NET=1` worlds: Linear, Jira, hostile hosts).
- Tests (`@pervidere/scanner/tests`, both servers route `/api/tests*` through `testsRequest`): `testsDetect.ts` (packages and runner: vitest / jest / bun / node, command from scripts), `testsDiscover.ts` (oxc parse of test files → suites/tests with lines, cache by mtime, `linkTests` source ↔ test), `testsRun.ts` (argv only, detached process group, name patterns, run registry on `globalThis.__pvTestRuns`, debug via the inspector with holdOnLoad), `testsReporters.ts` (vitest custom reporter lines, jest JSON, bun junit), `fakeTests.ts` (`PERVIDERE_FAKE_TESTS=1`, the deterministic runner for e2e). Types and `mergeResults` / `templateRe` / `pathMatches` (template-aware at every level: `describe.each`) live in schema/src/tests.ts. A folder can hold a unit runner and an e2e entry (Playwright / Cypress, same `dir`): `planRun` runs the unit one, test files of the e2e entry carry `e2e: true`. Both servers call `testsGate` (404 · 405 · 415) before reading a body; a run reserves its root synchronously (`reserveRoot`) before any await; a run-time id (an `.each` case) maps to the static test it expands. **Coverage** (stage 2): `testsCoverage.ts` reads istanbul `coverage-final.json` / lcov into `CoverageFileData` (`fromIstanbul`, `fromLcov` in schema/src/coverage.ts, the mapping library: `lineStates`, `rollup`, `functionOf`, `missingOf`, `lineMapOf` / `remapCoverage`), `testsCoverageStore.ts` keeps snapshots on disk under `<dataDir>/coverage/<sha1(realpath root)[:20]>/` (0700 / 0600, write-then-rename; per package 10 unpinned + 5 pinned, texts dropped over 20 MB, 200 MB per root counted in bytes, report read capped at 100 MB; a broken snapshot file is "no such run", orphan files older than 5 min are collected). `fileCoverage` places a file changed since the run on the disk's text once (`placeCoverage`: the line diff from the kept run text, `\r\n` read as `\n`; `staleLines` = what it couldn't place; no text kept → all stale), so no view remaps. `lineMapOf` has no size cap (head / tail, then LCS on a small middle, patience anchors on a big one). `hashOf` is cached by mtime / ctime / size / inode (not for a file modified in the last 2 s). Paths of a report are made relative between real paths (a project opened through a symlink). Snapshot `scope` keeps the `files` / `tests` asked for (Run again). Routes `/api/tests/coverage`, `/coverage/snapshots`, `/coverage/files`, `/coverage/pin`, `/coverage/delete`, `/coverage/clear-all` (no path: every project, Clear user data) on both servers through `testsRequest` (snapshot ids checked by regex and index membership, never joined from the request). The fake runner writes Appendix C coverage (`coverage.fake.json`, `lcov`, `missing`).
- `types/tsgo.ts`: `typescript/async` API. **The sync API does not work under Bun** because it reads Node-internal `_handle.fd`.

## Rules
1. **Bump `EXTRACT_VERSION` in `cache.ts`** whenever the `FileExtract` shape or semantics change, or users get stale cache data. (36: `RawRef.event` / `ApiCall.event` → `Edge.event` / `EdgeCall.event`: a component's or hook's call made in an event handler, `useCallback`, `useMutation` (`runsOnEvent` in extract/util.ts); a project class's `Foo.get(id)` is no longer read as an HTTP client call. (34: `Condition.at` / `side` — where a render condition is decided — and `Edge.col` / `EdgeCall.col`, the call's column, for the coverage lens.)
   Bump `GRAPH_VERSION` (`src/version.ts`) when building the graph changes what a snapshot holds (graph.ts, merge.ts, resolve.ts, diff.ts) without an extraction change. Both feed `SCAN_VERSION`, stamped on every snapshot and index entry as `scanVersion` and reported by both servers with `GET /api/snapshots`: the viewer reads a project again, with progress, when what it has cached was built another way (an "outdated" read). Forget to bump and old snapshots stay on screen as they were.
2. oxc offsets are UTF-16 and match what tsgo positions expect. Pass `node.start` directly.
3. tsgo prints types with `FORMAT` (TypeScript's defaults + `NoTruncation`: no `... N more ...`), clipped at `MAX_TYPE` (2000).
3a. Props / params keep their annotation as written in `written` (and `signature.returnWritten`): the type
   pass fills `type` / `returnType` but never these (`mergeProps` carries them over). Diffs (`annotations: true`)
   compare signatures by them — the checker may print an unchanged annotation expanded (an import moved).
3c. `signature.returnHash`: a hash of a function's `return` statements (not nested functions'), or an
   arrow's expression body — a diff marks "return value changed" when it differs but the type doesn't.
3b. tsgo: collect all positions per file and send **one** `checker.getTypeAtPosition(file, positions[])`. Pipeline follow-ups with `Promise.all`; never `await` in a per-node loop. Clip type strings (`MAX_TYPE`).
4. Keep the extractor syntactic and worker-safe: plain serializable output, no closures, no class instances.
5. **Type declarations** (interface / type alias / enum) are declarations of kind `type`. `typeText`
   is the declaration as written (`SourceText.raw`, the UI's preview) and `typeKind` says which kind.
   Every declaration records `typeRefs` (names in its annotations → node ids, resolved through
   imports) and `usesType` edges to type nodes. The tsgo pass skips `type` declarations.
   Generics: `typeParams` (`{ name, constraint?, default? }`, as written) on types and functions;
   interfaces also keep `extends` (as written), and their extends clauses count as type references.
6. **Next.js App Router routes** (frameworks/next/routes.ts `addAppRoutes`): one `route` node per app/ directory with
   special files. The id is `route:/<dir under app>` (groups and slots stay distinct) and the name is
   the URL (groups and slots also show their segment). `RouteInfo` holds the URL, segment kind,
   params, kind (page / api / segment), files by role, API methods and the parent route. Edges:
   `routeChild` and `routeFile`. Each declaration's `navigations` (Link/`<a>` href, router.push /
   replace, redirect, fetch, revalidatePath; in-app "/…" paths only, template parts → `[…]`) are
   matched to routes, most specific first, and become `navigates` / `fetches` / `revalidates` edges.
   A `[…]` only fills dynamic segments. Intercepting routes (`(.)x` anywhere on the way, often on a
   parent folder) get segment kind `intercept`, are named as Next prints them (`/(.)photos/[id]`) and
   are never link targets. Middleware (`middleware.ts` / `proxy.ts`, root or src/): `config.matcher`
   is read as written (strings, arrays, `{ source, has, missing }`) onto the module's `middleware`.
   `matcherRegex` (path-to-regexp `:p` `:p?` `:p*` `:p+`, raw `(…)` groups) is tested against
   `samplePaths` of each page / API route (intercepting ones included). Matches get `runsBefore` edges
   and `route.next.middleware` (with the matcher and has/missing conditions). No matcher means every route.
   `NextResponse.redirect` / `rewrite(new URL("/x", …))` are navigations. Checks inside the function
   aren't evaluated. **Rendering** (`addRendering`, matches `next build`'s ○ / ● / ƒ): segment config
   (`dynamic`, `revalidate`) of the route's layouts and own file (the innermost wins); dynamic segments
   need `generateStaticParams` (→ `ssg`); route handlers are dynamic by default; any `next.dynamicApis`
   (`cookies()`, `headers()`, `draftMode()`, `connection()`, `noStore()`, `fetch … no-store`, a page
   reading `searchParams`) reached from the route's files via renders / invokes / usesHook makes it
   dynamic. Server actions aren't followed. `reasons` say why. Checked against next-shop-demo's
   `next build`: 16/16 routes agree. **Cache Components** (`cacheComponents` / `dynamicIO` / `useCache`
   in next.config → `snapshot.next.cacheComponents`): `addCacheComponentsRendering`. Request-time
   data (`cookies()`, `headers()`, `connection()`, `searchParams`, uncached `fetch()`, `params`
   without generateStaticParams) inside `<Suspense>` (a `renders` edge with a `suspense` condition) or
   under a loading.tsx is `ppr` (◐). A loading.tsx covers its page and the segments below, layouts
   included, but not its own layout; the root layout is covered by nothing. Outside a boundary it's
   `dynamic` + `blocking` (next build fails) unless `export const instant = false`. Route files are
   entered through their exports; client components and server actions aren't followed; `"use cache"`
   scopes (`next.cache` on the node: variant, function or file scope, cacheLife profile or object → seconds,
   cacheTag) stop the walk and their shortest revalidate / expire becomes the route's. `revalidateTag`
   / `updateTag` → `invalidates` edges to the tagged scopes. Verified against next-shop-demo's build
   (cacheComponents on): 18/18 routes and the 1h/1d and 1m/10m intervals agree. Pages Router isn't
   modelled (by choice). A real-world test project:
   ~/IdeaProjects/next-shop-demo (every route kind, API methods, navigation, generics).
7. **Only packages are external**: imports resolved into node_modules, Node built-ins, and bare names
   that match no tsconfig alias. They become `external` nodes and are never scanned. Everything else
   is the project's own:
   - local non-source files are `module` nodes with `asset: true`;
   - imports that don't resolve but are relative, or match the file's tsconfig `paths`/`baseUrl`, are
     `module` nodes with `missing: true` (+ `specifier`), placed where the alias points (e.g. generated
     files that aren't built). `resolve.ts` reads aliases itself (`parseJsonc`, relative `extends`,
     `references`), because oxc-resolver doesn't say why a lookup failed.
   - Each file resolves with its **nearest tsconfig** (oxc `tsconfig: "auto"`), so monorepo packages and
     Vite-style `tsconfig.app.json` references keep their own aliases. Only an explicit `--tsconfig`
     applies to all files.
   - The project root is a **real path** (`realpathSync`): the resolver returns real paths, and a
     symlinked root (macOS `/var` → `/private/var`) turned ids into `../../…`.
   - Changing what extraction records means bumping `EXTRACT_VERSION` (cache.ts): caches keep each
     file's resolved imports.
6. Adding a new schema field: schema → extract (worker output) → graph (node/edge mapping) → viewer display → test.

## Relations: what counts as a use (test/relations.test.ts)
Found by re-reading real projects with oxc and comparing every use with the snapshot (Nov 2026); each is a test:
- **Declarations** are functions, classes, functions wrapped in `memo` / `forwardRef` / `cache` / `unstable_cache` (WRAPPERS), **object constants with functions in them** (`const api = { get: async () => … }`, kind function: their members' code is theirs), and **factory-made components**: a PascalCase (not ALL_CAPS) constant from a component-making callee (`wrapComponent`, `createComponent`, `styled`) or `Object.assign(Root, { … })` — also onto a component a call makes (`Menu = Object.assign(wrapComponent(MantineMenu), { Item })`) — or any call handed a function rendering JSX (`createPolymorphicWrapper('Button', (props, ref) => <MantineButton …/>)`, `forwardRef(memo(…))`), or a tagged template (`` styled.div`…` ``) — `Object.keys(…)`, `createContext()` aren't. A factory component renders what it wraps, through `Object.assign` and nested calls; a JSX-rendering function it's handed is its render tree and gives its props. (Missing these made `<Button>` resolve to its file: noesis's design system, 124 → 23 file-resolved JSX elements, the rest contexts' Providers.)
- **Watching** (`src/watch.ts`, export `@pervidere/scanner/watch`): one native recursive `fs.watch` per project (`followProject` shares it between viewers), batched (quiet 400 ms, at most 3 s), filtered by `affectsScan` to what a scan reads differently — sources outside DEFAULT_EXCLUDE's folders, not tests / stories / `.d.ts` / `*.config.*`, plus `package.json`, `tsconfig*.json`, `next.config.*`. Change it with DEFAULT_EXCLUDE. Bump `EXTRACT_VERSION` (cache.ts) whenever extraction changes, or unchanged files keep their old extract.
- **TanStack Router file routes** (`fileRouteOf` in frameworks/tanstack-router/extract.ts → `FileExtract.fileRoute`, `addFileRoutes` in frameworks/tanstack-router/index.ts; routes in code, `createRoute({ getParentRoute })`, join them through `FileExtract.tanstackRoutes`; an index route is never a parent): `export const Route = createFileRoute('/_shell/wiki')({ component, pendingComponent, errorComponent, notFoundComponent })`, `createLazyFileRoute`, `createRootRoute…` become route nodes `route:<id>` (`route:__root__`), `router: "tanstack"`, name = the id as written, URL without pathless `_x` / `(group)` segments, `$param`s as params, parent = longest id prefix (else the root). Its component is `files.layout` when routes sit under it, else `files.page` (component ids, not modules: merge.ts remaps them); `component: withHOC(Page)` → page = Page, `route.wrapper` = withHOC.
- **Calls into libraries** are kept on the node (`libraryCalls`: name, package node, line), not as edges (the diagram stays as it was). A hook on a module-level constant a library's function made (`route = getRouteApi(…)`; `route.useParams()`: `FileExtract.madeBy`) resolves to that library.
- **Requests through shared functions** (test: viewer/test/sharedRequests.test.ts): a function inside the same body that sends what it's given (`send("get", "/user")`) becomes a request at each call. Across functions: a call's loose arguments are `RawRef.given`; `fillRequests` in graph.ts keeps as `EdgeCall.named` only those whose parameter ends in a request's address or method (`addressParams`: `{path}`, not the `{id}` of `/users/{id}`), and the call tree fills them in (`argsEnv`). `ApiCall.methodFrom`: the method is that parameter. `ApiCall.base`: `axios.create({ baseURL })`, kept apart from the path. `api.users.list()`: functions of an object in an object or a class are named `users.list`.
- **API calls and React Query** (`dataCallsIn` in extract/index.ts → node `apiCalls`, `queries`, `invalidatesQueries`; schema `ApiCall`, `QueryUse`): `fetch(url, { method })`, a typed RPC client's chain (`api.users[':id'].$get(…)`, Hono: segments = path), an HTTP client's method by its name (`axios|ky|api|client|http|…Api|…Client|…Service` `.get('/x')`, a path-like string), tRPC procedures (`trpc.a.b.useQuery()`). Also `this.http.get(…)`, any `…Instance` / `…Api` client with a computed URL, `axios({ url, method })`, `client.request({ url })`, `window.fetch`. **URLs keep names in braces** (`{API_URL}/x`, `{ENDPOINTS.ONGOING}`, `{url}`): module string constants (and object members, URL-builder arrows) are `FileExtract.consts`, filled in across files by `resolveText` in graph.ts; a call's URL arguments are `RawRef.args` → `EdgeCall.args`, and the viewer's call tree fills a helper's parameter (`fetchWithAuth(url)`) from each call site (`fillUrl`). **Services**: `const x = new Foo()` / `export default new Foo()` alias the class; a class's `superClass` gives inherited methods (`ownerOf`); `this.m()` / `super.m()` inside a class are calls (own ones → `GraphNode.selfCalls`). Test: viewer/test/callTreeServices.test.ts. **A service in any shape** (viewer/test/callTreeShapes.test.ts): an object's methods are its `functions` (so `Api.get()` is only that method's calls), `throughMember` in graph.ts finds a method through names (`{ getStatus }`: `FileExtract.members`), a file (`export * as Api`) or the call that makes the service (`withLog(new Impl())`, `Impl.getInstance()`, `createApi()`: `wraps`, `madeBy`); one that still can't be told is a `libraryCalls` entry whose `lib` is the file, a row that isn't followed: **never drop a call silently**. **URL objects** read as their address (`urlReader`: `new URL(path, base)`, `url.toString()`, `url.href`, `new Request(url)`), names through the nearest function's variables. A helper's calls with different URLs are kept apart (`EdgeCall.args`). **An API call is a leaf: the API may be another repo or language, so nothing behind it is followed** (the user's rule). Query keys as written (`{expr}` for computed parts); `invalidateQueries` / `refetchQueries` / `resetQueries` keys (a key matches every query it prefixes).
- **A factory component's wrapped component is its render tree's one element** (`wrapComponent(MantineAppShell)` → `<MantineAppShell>`), so views name it by tag.
- **Renders**: the render tree, plus every JSX tag anywhere in the declaration (its own helpers, callbacks: `const row = (x) => <Row/>`), plus a **call to a component** (`{markIconOf(x)}`) or a component passed as a value.
- **Values are uses** (`isValueUse`): an identifier passed as an argument, in an array or object, a variable's / assignment's value, a condition's branch, returned, a JSX attribute or child — `items.map(format)`, `useReducer(reducer)`, `{ listTags, createTag }`.
- **Module-level code is the module's, callbacks included** (IIFEs, `describe(…, () => …)`, `createFileRoute(…)({ loader })`, `columns = [{ render }]`); a declaration's own code (`declarationNodes`) is its own. Exported constants' JSX counts too.
- A call to an export that isn't a declaration (`export const dayjsUtc = dayjs.utc`) is an `invokes` of its **file** (`usesExportOf`).
- **`export *` barrels**: follow only a re-exported file that exports the name (`exportsName`); `resolveExport` falls back to the file and never says "not here", so the first `export *` used to win every name.
- `f.aliases` is a plain object: look up with `Object.hasOwn` (an export named `valueOf` / `toString` found `Object.prototype`'s).

## Merging single-export files (`merge.ts`)
A module whose only declaration is exported (no private helpers, no extra types) is replaced by that
declaration, **under the module's id** (`app/page.tsx`, not `app/page.tsx#HomePage`), so imports,
`route.files`, middleware links and render-tree targets keep resolving. The node keeps the file's
`role`, `moduleType`, directives, `next` (dynamicApis, cache, invalidates, middleware, merged); it gets `file: true` and
`fileName`. Its `declares` edge goes; edges and ids pointing at the declaration are renamed; duplicates
collapse. `snapshot.options.mergeSingleExport` records the choice. Assets and missing files never merge.
The viewer treats `file: true` nodes as files (`isFileNode` / `fileIdOf` in graph/drawn.ts): folder
frames, route frames, the tree (a decl row where the file was) and the card's role / boundary badges.
Tests that check file → declaration structure pass `mergeSingleExport: false`.

## Diff mode (`git.ts`, `diff.ts`, `diffScan.ts`)
`pervidere-scan <dir> --base main [--head feature] [--against-tip]` / `scanDiff(dir, { base, head })`:
the head's snapshot with `snapshot.diff` (`SnapshotDiff` in schema).
- **Plain git only** (no gh / glab): `for-each-ref` (branches), `ls-remote origin refs/pull/*/head
  refs/merge-requests/*/head` (GitHub PRs / GitLab MRs, no titles), `fetch origin <that ref>` (into
  FETCH_HEAD only), `merge-base`, `diff -z -M --name-status/--numstat`. Arguments as a list, refs
  checked with `rev-parse --verify --end-of-options`. **Never change the user's repo**: no checkout,
  worktree, branch or ref.
- Each commit is exported with a temporary index (`read-tree` + `checkout-index --prefix`) into
  `$TMPDIR/pv-trees/<sha>` (reused). Its node_modules are the checkout's, linked package by package;
  workspace links (into the repo, outside node_modules) become **relative** links into the exported
  tree, so a monorepo's own packages are read at that commit and get the same ids as a normal scan.
- Compared against the merge-base by default (what the PR / MR shows): **always through `forkPoint` / `splitFrom` (git.ts), never `mergeBase` of a local branch** (GIT-6: a local main is often behind; a request's target is fetched). The base is scanned without
  types. When the head is the checked-out commit, `absPath`s point at the checkout.
- Changes: ids match (after git's renames map `old#X` → `new#X`); `changed` = different `hash`
  (declaration source; for files and merged nodes the whole file) or kind / boundary / role / route
  rendering. Edges compare by kind + ends + importType. Removed nodes are kept in `diff.removed`.
- **A project in a folder of its repository** (GIT-8): `GitStatus.files` / `SnapshotDiff.files` are its own (Commit, Revert, badges); the rest of the repository is `outside`, as `../…` (`fromRepo`, repoPath.ts). The viewer joins them with `everyFile` for All changes / Compare only (IDE-207).
- **Whitespace never changes an element**: hashes are `codeHash` (extract/util.ts: the text without whitespace) so a
  re-indented file is listed (GIT-7: `changedFiles` with `whitespace`, as GitHub / GitLab list it) with nothing in it marked. Assets
  (CSS, images: no hash) are `changed` when git lists their file as modified / renamed.
- With types on, **both sides are typed** (the base's type pass runs beside the head's): inferred
  types (return types without an annotation) can be compared; the diff is rebuilt from both typed sides.
- UIs: `runScanJob(dir, { diff: { base, head | request, against } })` streams it like a scan (the untyped
  diff snapshot, then the typed one with the **same diff** — computed from both sides untyped, so types
  never show as changes). `--request refs/pull/N/head` fetches a PR / MR first. The checkout (`HEAD`)
  is named by its branch.
- `gitApi.ts` (Node- and Bun-safe: `git()` is `execFile`): `gitOverview` (repo, dirty, branches) and
  `gitRequests` (ls-remote, 20s timeout) behind `GET /api/git` and `/api/git/requests` in both the
  desktop server and the Vite dev plugin; `parseDiffRequest` checks a scan body's `diff` (refs never
  start with `-`: the dev plugin passes them to the CLI as `--base=<ref>`). Types: `GitOverview`,
  `GitRepo`, `GitBranch`, `GitRequest` in @pervidere/schema.
- **The Git panel's API** (`gitLog.ts`, one router `gitLogRequest` for both servers): `GET /api/git/refs`, `/log` (paged, `fp` fingerprint → `stale`), `/commit`, `/resolve`, `/locate`, `/branch-flow`, `/commit-requests` (`gh` / `glab` via hostCli). Every command runs under `readOnlyGit`, as arrays, user values only inside one `--key=value` argument or after `--` as **literal pathspecs** (`GIT_LITERAL_PATHSPECS=1`); everything is validated before a process starts. Its writes (`gitWrite.ts`, router `gitWriteRequest`): `GET /api/git/switch-check?path&branch|sha` (read only: files that differ, dirty files, files on disk git doesn't track that the target does — git overwrites ignored ones silently), `POST /api/git/branch-at {path, name, sha, switch?}` (`git branch --no-track`) and `POST /api/git/switch {path, branch}` (`git switch --no-guess`, only with a clean tree and nothing in the way); guards shared with `gitBranch.ts` (`repoFor`, `operationIn`; busy while Claude works anywhere in the repository, a scan runs or a thread is being finished), never to a `pervidere/…` branch, `NOHOOKS`, the clobber check also counts an untracked file where the target needs a folder (any parent of a path); **one write at a time per repository**: `repoLock.ts` `withRepoLock(repo, fn)` wraps guards + write of branch-at / switch, the plugin's Create branch, Update project (pull), the reverts, a thread's Apply and a parallel step's merge, so add any new working-tree write inside it. `/log` with `follow` reads from the top and slices (git's `--follow` breaks with `--skip`); a gone filter ref answers `code: "bad_ref", ref`. `/resolve` also takes HEAD / `name~N` / `name^`. names via `isBranchName` + `branchNameProblem` (@pervidere/schema/plugins). Test harness: `test/gitFixture.ts` (deterministic repo, `bun packages/scanner/test/gitFixture.ts <dir>`), `fakeHost.ts` (`PERVIDERE_FAKE_HOST=1` + `PERVIDERE_FAKE_HOST_FILE`: fake gh / glab with modes ok / missing / unauthed / offline / timeout), `PERVIDERE_FAKE_NO_GIT=1`.
- Finding git (`gitPath`): `PERVIDERE_GIT`, Homebrew (`/opt/homebrew/bin`, `/usr/local/bin`), PATH, then
  `/usr/bin/git` — on macOS only when the Command Line Tools / Xcode are installed (else that shim
  pops up their installer). Missing → `GIT_MISSING` (what to install), shown in the scan dialog; the
  desktop server logs `git: <path>`. Finder-started apps get PATH=/usr/bin:/bin:…, hence the list.
- `worktree: true` (`--worktree`): the head is the checkout with uncommitted changes, scanned in place;
  `changedFiles(root, base)` diffs against the working tree and adds untracked (not ignored) files.
- Exported commits are pruned on each new export (`pruneTrees`): unused for 7 days, past the 12 most
  recently used, or half-done for over an hour; reuse touches a tree's mtime.
- GitLab: verified on gitlab.com (ls-remote ~0.7s for 1.6k MRs; fetching one ~4s). Request refs list
  open **and** closed requests (git can't tell); the dialog says so.
- **Host CLIs** (`hostCli.ts`, optional): `gh` / `glab` list **open** PRs / MRs with title, author,
  draft, target branch, link (`gh pr list -R host/owner/repo --json …`, `glab mr list -R https://host/path
  --output json`); commits are still fetched with git. Found like git (`PERVIDERE_GH` / `PERVIDERE_GLAB`, Homebrew,
  PATH); `toolStatus` = installed + `auth status --hostname <host>` (cached 60s; `refreshTools()`).
  `gitRequests(path, source)`: `auto` (default) = the provider's CLI (github → gh, gitlab → glab) when
  installed and logged in, else git with `fallback` saying why — Auto's git listing only for a known
  provider, and only that provider's kind of refs (unknown host: no requests, `fallback`
  `unknownHostMessage`: "<host> isn't a known GitHub or GitLab host. Log in with glab/gh, or set the
  provider.", spec F9.6); `git`; or an explicit CLI (errors reported, no fallback). `GET /api/git/tools`,
  `/api/git/requests?source=`.
- **The provider of a remote** (self-hosted GitLab / GitHub Enterprise, Bart 2026-12-16), in order:
  the setting `remote.<name>.pervidereprovider` (github | gitlab | none; read by `repoOf` → `remoteProvider`,
  written by `gitSetProvider` in gitBranch.ts, `POST /api/git/provider`, outside readOnlyGit like the
  ticket link) > the URL (`urlProvider`: github / gitlab in it) > a CLI logged in to the host
  (`gitTools` → `loginProvider`: glab authed, gh authed, then a host only in glab's / gh's config —
  `toolStatus` sets `configured` when `auth status --hostname H` prints H alone on a line, `namesHost`)
  > unknown. Statuses come from `cachedStatus` (per tool and host, 60 s, `refreshTools()`; auth status
  15 s timeout); the host itself is never probed. `GitTools` carries `provider`, `providerFrom`,
  `setting`, `detected` (Auto's answer, the setting aside). None: `gitRequests` / `gitCommitRequests` /
  `gitReviewThreads` / `writeReview` ask nothing (`PROVIDER_NONE`).
- **The host goes to the CLIs**: every call names it (`--hostname`, gh `-R host/owner/repo`, glab `-R
  https://host/path`) and `run(…, host)` also sets `hostEnv` (gh `GH_HOST`, glab `GITLAB_HOST`).
  Verified with glab 1.140 / gh 2.89 against an unreachable host: `glab mr list -R https://h/qt/ca/demo`
  → `https://h/api/v4/projects/qt%2Fca%2Fdemo/merge_requests`, `glab api --hostname h` and
  `GITLAB_HOST=h glab api` → `https://h/api/v4/…`, `gh api` with `GH_HOST` → `https://h/api/v3/…`.
  `failureLine` skips glab's "ERROR" banner and deprecation warnings. Review writes use the remote's
  own host, never one from the request. `isRequestUrl(url, {host, provider, path})` (review threads'
  links): only the project's own host, project and kind of path; without `only` (a scan's
  `requestInfo`) any https PR / MR page, as before.
- Fake hosts: a fake tool is logged in to its public host plus world `hosts: {glab: [...], gh: [...]}`
  / `PERVIDERE_FAKE_HOST_HOSTS` ("h" = glab, "gh:h"); `configured` hosts fail auth but are named; calls pick
  the host like the CLIs (`fakeCallHost`) and fail for one not logged in; `hostLog` records
  `{tool, host, env, args}`. Fixture `--provider selfhosted` (https://repo.example.test/qt/ca/demo.git
  through insteadOf, glab logged in there). Tests: test/hostProvider.test.ts.
  The host comes from `remote.origin.url` as configured (not `insteadOf`-rewritten). The request's
  title / author / link travel as `diff.requestInfo` (cleaned by `parseDiffRequest`; links must pass
  `isRequestUrl`: https PR / MR pages) → `diff.head.request`. The desktop `/api/open` also opens
  `isRequestUrl` links. Verified with real gh on pmndrs/zustand (3 PRs listed in ~0.9s, a PR diffed in ~1.8s).
- **Latest from origin** (`latestScan.ts`, `--latest`, `runScanJob(dir, { latest: true })`, scan body `latest`):
  `fetchBranch` gets origin's default branch tip into FETCH_HEAD only, `exportCommit` exports it, the
  folder is scanned there; `finish` sets `rootDir` back to the folder asked for and records
  `snapshot.commit` (`origin/main`, sha, subject, date). The checkout is never touched. Ignored with a diff.
- Tests: `test/diff.test.ts` builds real temp repos (branch, rename, delete, a bare "host" with request
  refs, a monorepo with a workspace link).

## Adding things
- **New condition kind**: add to `ConditionKind` (schema) → push in `JsxAnalyzer` → `formatCondition` / `CONDITION_LABEL` in `packages/viewer/src/lib/conditions.ts` → test.
- Relations: `imports`, `declares`, `renders`, `usesHook`, `invokes` (calls, `new`, handler references, module-level calls), `invokesAction` (invokes a server action). Schema v1 called the last two `calls`/`callsAction`; the viewer upgrades old snapshots in `normalizeSnapshot`.
- **New edge kind**: add to `EdgeKind` → `addEdge` in graph.ts → viewer `EDGE_GROUP_OF`, `CHILD_KINDS` (relations.ts), `edgeLook` (components/canvas/edges.ts).
- **New Next.js file convention**: `APP_ROLES` / `nextRoleOf` in frameworks/next/project.ts.
- **New framework**: a folder in `frameworks/` with a `FrameworkAdapter` (and, for its files' extraction, `ExtractHooks` in `EXTRACT_HOOKS`); register it in `ADAPTERS`; add a golden project for it.

## Verify
```bash
bun test packages/scanner                       # fixture tests (types on + --no-types)
bun run scan packages/fixtures/next-app --stats # phase timings
tsc -p packages/scanner --noEmit                # tsc is TS 7 (Go)
```
Fixtures live in `packages/fixtures/{next-app,react-app}`. Add a fixture file for every new feature and assert on edges/nodes in `packages/scanner/test/scanner.test.ts`.

Perf check on a big repo: shallow-clone one into the scratchpad (e.g. `shadcn-ui/ui`, apps/v4 ≈ 3.6k files) and run `--no-cache --stats --out <scratch>`. Baseline: parse ≈ 0.4s, types ≈ 1.0s, graph ≈ 0.1s, warm rescan with cache ≈ a few ms. Profile with `bun --cpu-prof`.

## Contracts (`src/contracts.ts`)

`contractsInfo(root)` reads every `.contracts/*.md` and checks its import rules against the files on disk (not a snapshot): its own fast pass over `import` / `export … from` / `import("…")` with oxc-parser's module record, cached per file by mtime and size, resolved with `createResolver`. `require()` isn't read. Paths in a contract start at its folder, else at the nearest folder above where they lead somewhere; `only … imports:` covers the package the contract is in. Imports made by test files never break a rule. A project without `.contracts` costs one file listing. `contractsCheck(root, env, held)` is the same check with the contract texts given instead of the ones on disk (the chat's check after a turn), plus the texts on disk, a stamp of the files and the test files' times; it keeps nothing between calls. Fixture: `packages/fixtures/contracts-app`, a small shop whose tests really run (`bun test`).

## Servers (frameworks/backend)

Endpoints of Express, Fastify, Hono, Koa and routers shaped like them. `extract.ts` runs before the core reads a file (the
`prepare` hook): it keeps each router and the calls made on it (`FileExtract.server`), and turns a handler written in place into
a declaration named by what it serves (`GET /users`). `index.ts` joins routers across files (mounts, prefixes, functions handed a
router) into `route` nodes of kind `api` with `loc`, `files.route` (and `member` for a class's method) and `files.middleware…`.
`extract/commonjs.ts` rewrites `require()` / `module.exports` as imports and exports first. Tests: `test/backendFixtures.ts`.

NestJS (`frameworks/nest`) makes the same `api` routes from decorated classes. A call on an injected field (`this.users.find()`) is
linked in graph.ts: the field's class (or that of a class it extends, `fieldOf`), then what the container gives for it (`provides`).
Tables that are classes and the calls on them: `database/models.ts` reads them, `modelCalls.ts` finds tables and fields; paths go
through relations (`author.name`). A new library of that kind adds its decorators or calls there.

Electron (`frameworks/electron`): a channel is an `api` route (`INVOKE`, `SEND`, `EVENT`), and a send on it is an `invokes` edge to
its handler. What `exposeInMainWorld` gives the page is a declaration per function (`api.files.save`), which the page's
`window.api.files.save()` calls.

tRPC (`frameworks/trpc`): a procedure is an `api` route by its path (`QUERY posts.list`); the client's calls (`apiCalls` via `trpc`)
point there. Solid (`frameworks/solid`) uses the React component model with its control flow read as conditions (`react/jsx.ts`),
Solid Router through `code-routes`, SolidStart's files in its own adapter.
A handler taken out of its place by a `prepare` hook is no longer under `program`: a pass over the whole file walks `moved` too.
- The app's own skill `write-contracts` (`contractSkill.ts`, listed as `builtin` by `readLibrary`): one of the project's or user's with that name replaces it everywhere. The Contracts view runs it outside the chat (`contractsDraft.ts`: `askOnce` with `reads`, the answer checked by `contractsCheck`, sent back once, saved only on /draft/save); in a conversation its text goes along (`withBuiltinSkills`). A change of the contract format changes `CONTRACT_FORMAT` too.
- What a turn did for flows' file events (`flowFiles.ts`): `takeMark` as it starts, `turnHits` at each answer that ended well. The edit tools' files are the assistant's; once it ran a command, every changed file is, but those you saved in the app (`handWrites.ts`: a new route that writes for the user calls `byHand`) and none if HEAD moved by a checkout or a pull.
- `contractsCheck(root, env, held, {files, imports, tests: false})` checks contracts against the project at another moment (a commit, before a turn): `architecture.ts` compares two such moments. `readImports` (parsed, cached by stamp) and `edgesOf` (resolved) are its two halves.
- A role's skills (`AgentDef.skills`): Claude Code's own `skills` field; Codex and Gemini have none (Gemini refuses a file with an unknown field), so theirs is the last line of the instructions (`roleSkills.ts`). A flow's step may name one (`skill`, file version 8): its prompt starts with `/name`. A new flow file version is raised in `agentLoops.ts`, `loopGraph.ts` and `loopFiles.ts` (`isGraph`).
- Java, Kotlin and C# (`languages/`): not part of `scan`. `withLanguages(snapshot, dir)` adds them to a backend's snapshot when its folder is read (`backends.ts`, before `withOpenApi`). Each language's reader (`java.ts`, `kotlin.ts`, `csharp.ts`, tree-sitter through `grammars.ts`) gives the same `FileModel` (`model.ts`); `index.ts` alone decides what is an endpoint, a handler, a call or a table, in the shapes the TypeScript scan gives (a class is a `function` with `functions`, calls are `invokes` edges with `calls`, `selfCalls`, `dbCalls`). Only what an endpoint reaches becomes a node. A new framework is a rule in `index.ts`; a new language is a grammar file, a reader and its entry in `LANG_OF`. MediatR's `Send(new X.Command())` links to the class with `IRequestHandler<Command, …>` (`handlers`, `resolveIn` for classes written in another); `IRepository<Order>` is the Order table only when Order is an entity the code declares. Kotlin's grammar reads the annotations above some classes as expressions: `notesAt` reads those from the text.
