import type { GraphNode, Snapshot } from "@pervidere/schema";
import { isFiltered, type LibraryFilter, packageOf } from "./packages.ts";
import { insideProject, isStyleFile, opensInCode } from "../lib/codeFiles.ts";
import { languagesVersion } from "../lib/pluginLanguages.ts";
import { routeLabel } from "../lib/preview.ts";
import { nodesOf, nodesOfKind, perProject } from "./perProject.ts";

/*
 * The scanned model as a tree, for the picker: folders → files → their declarations, then the
 * libraries, nested by package (`next` → `link`, `navigation`). Folder chains holding a single folder
 * are one row (`src/components`), as on the canvas.
 */

/** `group`: rows whose names start alike (graph/nameGroups.ts), nothing on disk. `package`: a package's group of imported paths (`next` → `next/link`…) when the bare package isn't imported itself. */
export type TreeKind = "folder" | "group" | "file" | "decl" | "libraries" | "package" | "library" | "routes" | "route";

export interface TreeNode {
  key: string;
  kind: TreeKind;
  name: string;
  /** What the row reads as in its name group: the name without the words the group has. */
  short?: string;
  /** Path for folders/files, specifier for libraries. */
  path: string;
  /** Snapshot node id (files, declarations, libraries). */
  id?: string;
  /** A declaration standing for its whole file (merged scan): it sits where the file would, and its path matches. */
  file?: boolean;
  /** A project file the scan didn't model (a README, `.gitignore`, a YAML config, an image): no `id`, opened by its path. */
  plain?: boolean;
  /** What .gitignore ignores (a file, or a folder: node_modules, build output), shown dimmed. */
  ignored?: boolean;
  /** An ignored folder whose contents are read when it's opened (lib/projectFiles.ts `loadDir`). */
  lazy?: boolean;
  /** The row standing in for a lazy folder's contents while they're read (or why they can't be). */
  placeholder?: boolean;
  children: TreeNode[];
}

/** Every file of the project for the tree (lib/projectFiles.ts), with the ignored folders read so far. */
export interface TreeFiles {
  files: readonly string[];
  ignoredFiles?: readonly string[];
  ignoredDirs?: readonly string[];
  /** An ignored folder's contents, by its path, once read. */
  loaded?: Readonly<Record<string, { files: string[]; dirs: string[]; truncated?: boolean; error?: string }>>;
}

/** Names in the reader's order: `localeCompare`, many times faster over thousands of rows. */
const byName = new Intl.Collator();

/** The key of a file row the scan didn't model (`plain`): its path. */
export const plainFileKey = (path: string) => `file:${path}`;

/**
 * The whole tree: the routes, the project's folders and files, its libraries.
 * `files`: every file of the project; those the scan didn't model are listed too, as `plain` rows,
 * and what .gitignore ignores dimmed (`ignored`; a folder `lazy`: its contents once read).
 */
export function buildTree(s: Snapshot, filter: LibraryFilter, files?: TreeFiles): TreeNode[] {
  const routes = routeRows(s);
  const libraries = libraryRows(s, filter);
  return [
    ...(routes.length ? [{ key: "routes", kind: "routes" as const, name: "Routes", path: "", children: routes }] : []),
    ...allAtOnce(filesWork(s, filter, files)),
    ...(libraries.length ? [{ key: "libraries", kind: "libraries" as const, name: "Libraries", path: "", children: libraries }] : []),
  ];
}

/** One section of it, without working out the others. */
export function treeSection(s: Snapshot, section: "files" | "routes" | "libraries", filter: LibraryFilter, files?: TreeFiles): TreeNode[] {
  return section === "routes" ? routeRows(s) : section === "libraries" ? libraryRows(s, filter) : allAtOnce(filesTreeWork(s, filter, files));
}

/** Work that can stop between its steps, done in one go. */
function allAtOnce<T>(work: Iterator<unknown, T>): T {
  for (;;) {
    const r = work.next();
    if (r.done) return r.value;
  }
}

interface MadeFiles {
  filter: LibraryFilter;
  files?: TreeFiles;
  languages: number;
  rows: TreeNode[];
}
/** Each project's files as last worked out: a tree drawn after `filesTreeWork` ran for it finds them here. */
const madeFiles = new WeakMap<Snapshot, MadeFiles>();
const sameFilter = (a: LibraryFilter, b: LibraryFilter) =>
  a === b || (a.hideAll === b.hideAll && !!a.showAssets === !!b.showAssets && a.excluded.size === b.excluded.size && [...a.excluded].every((x) => b.excluded.has(x)));
const sameFiles = (a: TreeFiles | undefined, b: TreeFiles | undefined) =>
  a === b || (!!a && !!b && a.files === b.files && a.ignoredFiles === b.ignoredFiles && a.ignoredDirs === b.ignoredDirs && a.loaded === b.loaded);

/** The Files section, a bit at a time (lib/inSlices.ts); at once when it was worked out already. The rows are shared: never change them. */
export function* filesTreeWork(s: Snapshot, filter: LibraryFilter, files?: TreeFiles): Generator<void, TreeNode[]> {
  // which files open in Code depends on the plugin languages that are on
  const languages = languagesVersion();
  const made = madeFiles.get(s);
  if (made && made.languages === languages && sameFilter(made.filter, filter) && sameFiles(made.files, files)) return made.rows;
  const rows = yield* filesWork(s, filter, files);
  madeFiles.set(s, { filter, files, languages, rows });
  return rows;
}

/** What the filter's chips pick: an element kind, or `style` (CSS-like files, apart from the script files). */
export type FilterKind = GraphNode["kind"] | "style";
/** The kinds the filter can offer: what the project has. */
export const kindsIn = perProject((nodes: Record<string, GraphNode>): ReadonlySet<FilterKind> => {
  const out = new Set<FilterKind>();
  for (const n of nodesOf(nodes)) out.add(n.kind === "module" && isStyleFile(n.filePath) ? "style" : n.kind);
  return out;
});

/** Elements looked at between two chances to stop. */
const STEP = 200;

function* filesWork(s: Snapshot, filter: LibraryFilter, files?: TreeFiles): Generator<void, TreeNode[]> {
  const root: TreeNode = { key: "dir:", kind: "folder", name: "", path: "", children: [] };
  const folders = new Map<string, TreeNode>([["", root]]);
  const folderFor = (dir: string): TreeNode => {
    const known = folders.get(dir);
    if (known) return known;
    const slash = dir.lastIndexOf("/");
    const parent = folderFor(slash < 0 ? "" : dir.slice(0, slash));
    const node: TreeNode = { key: `dir:${dir}`, kind: "folder", name: dir.slice(slash + 1), path: dir, children: [] };
    parent.children.push(node);
    folders.set(dir, node);
    return node;
  };

  const declsOf = new Map<string, TreeNode[]>();
  const nodes = nodesOf(s.nodes);
  let done = 0;
  for (const n of nodes) {
    if (++done % STEP === 0) yield;
    if (n.kind !== "external" && n.kind !== "module" && n.moduleId) {
      const list = declsOf.get(n.moduleId) ?? [];
      list.push({ key: n.id, kind: "decl", name: n.name, path: n.filePath, id: n.id, children: [] });
      declsOf.set(n.moduleId, list);
    }
  }
  // the files listed (a file with its declarations, or merged into one), so a plain row isn't added twice
  const listed = new Set<string>();
  for (const n of nodes) {
    if (++done % STEP === 0) yield;
    // (a stylesheet or JSON file the Code view opens is listed whatever the diagram's asset setting)
    if ((n.kind !== "module" && !n.file) || (isFiltered(n, filter) && !(n.asset && opensInCode(n)))) continue;
    // a file outside the scanned folder (a monorepo sibling the scan followed) isn't the project's
    if (!insideProject(n.filePath)) continue;
    const slash = n.filePath.lastIndexOf("/");
    const parent = slash < 0 ? root : folderFor(n.filePath.slice(0, slash));
    const decls = (declsOf.get(n.id) ?? []).sort((a, b) => byName.compare(a.name, b.name) || (s.nodes[a.id!]?.loc?.line ?? 0) - (s.nodes[b.id!]?.loc?.line ?? 0));
    listed.add(n.filePath);
    if (n.file) parent.children.push({ key: n.id, kind: "decl", name: n.name, path: n.filePath, id: n.id, file: true, children: [] });
    else parent.children.push({ key: n.id, kind: "file", name: n.name, path: n.filePath, id: n.id, children: decls });
  }
  const plainFile = (f: string, ignored: boolean) => {
    if (listed.has(f) || !insideProject(f)) return;
    listed.add(f);
    const slash = f.lastIndexOf("/");
    const parent = slash < 0 ? root : folderFor(f.slice(0, slash));
    parent.children.push({ key: plainFileKey(f), kind: "file", name: f.slice(slash + 1), path: f, plain: true, ...(ignored ? { ignored: true } : {}), children: [] });
  };
  for (const [list, ignored] of [[files?.files, false], [files?.ignoredFiles, true]] as const)
    for (const f of list ?? []) {
      if (++done % STEP === 0) yield;
      plainFile(f, ignored);
    }
  // an ignored folder: one row, its contents (files, and folders lazy in turn) once read
  const lazyFolder = (dir: string) => {
    if (!insideProject(dir)) return;
    const node = folderFor(dir);
    node.ignored = true;
    node.lazy = true;
    const got = files?.loaded?.[dir];
    if (!got || got.error) {
      if (!node.children.some((c) => c.placeholder)) node.children.push({ key: `loading:${dir}`, kind: "file", name: got?.error ? `Couldn't read it: ${got.error}` : "Loading…", path: "", placeholder: true, children: [] });
      return;
    }
    for (const d of got.dirs) lazyFolder(`${dir}/${d}`);
    for (const f of got.files) plainFile(`${dir}/${f}`, true);
  };
  for (const d of files?.ignoredDirs ?? []) lazyFolder(d);

  // (a file's declarations are sorted with their file: only folders are merged and sorted here)
  function* compress(node: TreeNode): Generator<void, TreeNode> {
    let cur = node;
    while (cur.kind === "folder" && cur !== root && !cur.lazy && cur.children.length === 1 && cur.children[0]!.kind === "folder") {
      const only = cur.children[0]!;
      cur = { ...only, name: `${cur.name}/${only.name}` };
    }
    yield;
    const children: TreeNode[] = [];
    for (const c of cur.children) children.push(c.kind === "folder" ? yield* compress(c) : c);
    cur.children = children.sort((a, b) => (a.kind === "folder") === (b.kind === "folder") ? byName.compare(a.name, b.name) : a.kind === "folder" ? -1 : 1);
    return cur;
  }
  return (yield* compress(root)).children;
}

/**
 * The routes, nested like the route tree (a route is an element of its own); under its parent a route is
 * named by its own part (`reservations`, `[id]`, `(list)`), never the whole URL again: that's in its `path`.
 */
const routeRows = perProject((s: Snapshot): TreeNode[] => {
  const routeNodes = nodesOfKind(s, "route");
  const rows = new Map(routeNodes.map((n) => [n.id, { key: n.id, kind: "route" as const, name: n.route?.parent && s.nodes[n.route.parent] ? routeLabel(s, n) : n.name, path: n.route?.url ?? n.name, id: n.id, children: [] as TreeNode[] }]));
  const roots: TreeNode[] = [];
  for (const n of routeNodes) {
    const parent = n.route?.parent ? rows.get(n.route.parent) : undefined;
    (parent ? parent.children : roots).push(rows.get(n.id)!);
  }
  const sortRoutes = (list: TreeNode[]) => {
    list.sort((a, b) => byName.compare(a.name, b.name));
    for (const r of list) sortRoutes(r.children);
  };
  sortRoutes(roots);
  return roots;
});

/** The libraries the filter leaves, by package. */
function libraryRows(s: Snapshot, filter: LibraryFilter): TreeNode[] {
  return nestLibraries(
    nodesOfKind(s, "external")
      .filter((n) => !n.id.startsWith("asset:") && !isFiltered(n, filter))
      .map((n) => ({ key: n.id, kind: "library", name: n.name, path: n.filePath, id: n.id, children: [] })),
  );
}

/**
 * Libraries by package: a package imported by one path is a row of its own; several paths
 * (`next/link`, `next/navigation`) go under the package's row — the bare import's own node when
 * it's imported too, else a `package` group — named by what follows the package (`link`).
 */
function nestLibraries(libraries: TreeNode[]): TreeNode[] {
  const byPackage = new Map<string, TreeNode[]>();
  for (const l of libraries) {
    const pkg = packageOf(l.path);
    byPackage.set(pkg, [...(byPackage.get(pkg) ?? []), l]);
  }
  const rows: TreeNode[] = [];
  for (const [pkg, list] of byPackage) {
    if (list.length === 1) {
      rows.push(list[0]!);
      continue;
    }
    const own = list.find((l) => l.path === pkg);
    const sub = list
      .filter((l) => l !== own)
      .map((l) => ({ ...l, name: l.path.startsWith(`${pkg}/`) ? l.path.slice(pkg.length + 1) : l.path.startsWith(`${pkg}:`) ? l.path.slice(pkg.length + 1) : l.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    rows.push(own ? { ...own, children: sub } : { key: `pkg:${pkg}`, kind: "package", name: pkg, path: pkg, children: sub });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Only what a diff touched (`changed`: an element, or a file git lists), with the folders and files
 * down to it; folder chains left with a single folder are merged again (`src/lib`).
 */
export function changesTree(roots: TreeNode[], changed: (n: TreeNode) => boolean): TreeNode[] {
  const walk = (list: TreeNode[]): TreeNode[] =>
    list.flatMap((n) => {
      const children = walk(n.children);
      if (!children.length && !changed(n)) return [];
      if (n.kind === "folder" && children.length === 1 && children[0]!.kind === "folder") return [{ ...children[0]!, name: `${n.name}/${children[0]!.name}` }];
      return [{ ...n, children }];
    });
  return walk(roots);
}

/** Every row key in a tree that has children (to open it all). */
export function openKeys(roots: TreeNode[]): Set<string> {
  const keys = new Set<string>();
  const walk = (list: TreeNode[]) => {
    for (const n of list)
      if (n.children.length) {
        keys.add(n.key);
        walk(n.children);
      }
  };
  walk(roots);
  return keys;
}

export interface TreeRow {
  node: TreeNode;
  depth: number;
  open: boolean;
}

/** Most rows rendered at once; refine the filter for more. */
export const MAX_ROWS = 400;

/** What a filter (text and kinds) says of a row. */
export interface Matcher {
  /** The row itself matches. */
  hits: (n: TreeNode) => boolean;
  /** A row hit stands for everything in it (a filter by text alone; by kind, only for itself). */
  whole: boolean;
}

/** The filter's matcher, as `visibleRows` reads it; undefined without a filter. */
export function matcherOf(query: string, accept?: (n: TreeNode) => boolean): Matcher | undefined {
  const text = query.trim().toLowerCase();
  if (!text && !accept) return undefined;
  const textHit = (n: TreeNode) => !text || n.name.toLowerCase().includes(text) || ((n.kind !== "decl" || !!n.file) && n.path.toLowerCase().includes(text));
  return { hits: (n) => textHit(n) && (!accept || accept(n)), whole: !accept };
}

/**
 * The elements a row stands for when it's ticked: itself and everything it holds; under a filter only
 * what matches (a folder of twelve files with "price" typed: the ones shown). A route is only itself:
 * the routes under it are ticked on their own.
 */
export function idsUnder(n: TreeNode, m?: Matcher): string[] {
  if (n.kind === "route") return n.id && (!m || m.hits(n)) ? [n.id] : [];
  const hit = !m || m.hits(n);
  if (hit && (!m || m.whole)) return [...(n.id ? [n.id] : []), ...n.children.flatMap((c) => idsUnder(c))];
  return [...(hit && n.id ? [n.id] : []), ...n.children.flatMap((c) => idsUnder(c, m))];
}

/** How many elements (not folders or groups) a filter found. */
export function countMatches(roots: readonly TreeNode[], m: Matcher): number {
  return roots.reduce((sum, n) => sum + (n.id && m.hits(n) ? 1 : 0) + countMatches(n.children, m), 0);
}

/**
 * Rows to show: without a query, what the open folders reveal; with one, every match with the
 * line of folders down to it (opened). `keep` hides nodes (e.g. already drawn in quick add).
 * `accept` narrows what matches (the filter's kinds: only components…); like a query, the folders
 * holding a match open — unless closed by hand while filtering (`closed`).
 */
export function visibleRows(roots: TreeNode[], open: ReadonlySet<string>, query: string, keep: (n: TreeNode) => boolean = () => true, accept?: (n: TreeNode) => boolean, closed?: ReadonlySet<string>) {
  const text = query.trim().toLowerCase();
  // filtering at all: by text, or by kind
  const q = text || (accept ? " " : "");
  const rows: TreeRow[] = [];
  let truncated = false;
  const textMatches = (n: TreeNode) => !text || n.name.toLowerCase().includes(text) || ((n.kind !== "decl" || n.file) && n.path.toLowerCase().includes(text));
  const matches = (n: TreeNode) => textMatches(n) && (!accept || accept(n));
  // Whether a node or anything under it is shown.
  const memo = new Map<TreeNode, boolean>();
  const relevant = (n: TreeNode): boolean => {
    const known = memo.get(n);
    if (known !== undefined) return known;
    const below = n.children.some(relevant);
    const self = keep(n) && (matches(n) || (!!q && below));
    const r = n.children.length ? self || below : self;
    memo.set(n, r);
    return r;
  };
  // A node matching the query itself, or anything inside it doing so.
  const below = new Map<TreeNode, boolean>();
  const matchesBelow = (n: TreeNode): boolean => {
    const known = below.get(n);
    if (known !== undefined) return known;
    const r = (keep(n) && matches(n)) || n.children.some(matchesBelow);
    below.set(n, r);
    return r;
  };
  const walk = (nodes: TreeNode[], depth: number) => {
    for (const n of nodes) {
      if (rows.length >= MAX_ROWS) {
        truncated = true;
        return;
      }
      if (!relevant(n)) continue;
      // With a query, anything with matches inside opens, so they're all in sight.
      const isOpen = n.children.length > 0 && !closed?.has(n.key) && (open.has(n.key) || (!!q && n.children.some((c) => keep(c) && matchesBelow(c))));
      rows.push({ node: n, depth, open: isOpen });
      if (isOpen) walk(n.children, depth + 1);
    }
  };
  walk(roots, 0);
  return { rows, truncated };
}
