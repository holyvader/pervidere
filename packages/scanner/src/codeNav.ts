import { appSent } from "@pervidere/schema/say";
import { Worker as SearchWorker } from "node:worker_threads";
import { atomicText, projectFile, under } from "./projectAccess.ts";
import { CONTRACTS_DIR } from "@pervidere/schema/contracts";
import { execFile } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { SyntaxKind } from "typescript/ast";
import { getNameOfDeclaration } from "typescript/ast/utils";
import { API, type Project, type Signature as TsSignature, SignatureKind, TypeFlags, type Snapshot as TsSnapshot, type Symbol as TsSymbol, SymbolFlags, type Type as TsType, TypeFormatFlags } from "typescript/async";
import { type CompletionGroup, rankCompletions } from "@pervidere/schema/match";
import { byHand } from "./handWrites.ts";
import { formatterFor, formatText } from "./formatter.ts";
import { isOpenableFile, isReadableSource } from "./gitApi.ts";
import { legacyConfigLayer } from "./tsconfigCompat.ts";
import { tsgoPath } from "./types/tsgo.ts";

/*
 * The Code view's IDE operations (go to declaration, find usages), answered by TypeScript 7 (tsgo)
 * through its API: one checker per project folder, kept while it's used, closed after IDLE_MS.
 * Positions are 1-based lines and 0-based UTF-16 columns (what an editor shows), never offsets:
 * the viewer's lines have no `\r`.
 */

const IDLE_MS = 10 * 60_000;

/** A place in the code: a file (relative to the project folder, `/`-separated; absolute when outside it). */
export interface CodeLocation {
  file: string;
  line: number;
  col: number;
  endCol: number;
  /** The line's text (for lists). */
  text: string;
  /** Outside the project folder (a library's types, node_modules). */
  outside?: boolean;
  /** For usages: how the name is used there. */
  role?: "declaration" | "import" | "usage";
}

export interface CodeNavAnswer {
  /** The name at the position asked about, when there is one. */
  name?: string;
  locations: CodeLocation[];
  error?: string;
}

interface Session {
  api: API;
  snapshot?: TsSnapshot;
  /** The viewer's snapshot this checker last saw: another one means files changed. */
  rev?: string;
  timer?: ReturnType<typeof setTimeout>;
  queue: Promise<unknown>;
  /** Completion requests made: one overtaken by a newer before its turn isn't run (the editor dropped it). */
  asked?: number;
  /** Parameter hint requests made: the same. */
  hinted?: number;
  /** Unsaved buffers (absolute path → text), as the Code view's editor has them. */
  buffers: Map<string, string>;
  /** Every path ever given a buffer: the checker keeps a layer over them, so it's always given all
   *  of them (a buffer, else the file as on disk now) — a layer, once set, would hide later edits. */
  layered: Set<string>;
  /** Bumped by each buffer change; the checker's snapshot has `applied`. */
  version: number;
  /** Configs that set `baseUrl`, rewritten for TypeScript 7 (read again with each new snapshot). */
  configs: Record<string, string>;
  applied: number;
}

const sessions = new Map<string, Session>();

function sessionFor(root: string): Session {
  let s = sessions.get(root);
  if (!s) {
    const exe = tsgoPath();
    s = { api: new API({ cwd: root, ...(exe ? { tsserverPath: exe } : {}) }), queue: Promise.resolve(), buffers: new Map(), layered: new Set(), version: 0, applied: 0, configs: {} };
    sessions.set(root, s);
  }
  clearTimeout(s.timer);
  const session = s;
  s.timer = setTimeout(() => closeSession(root, session), IDLE_MS);
  s.timer.unref?.();
  return s;
}

function closeSession(root: string, s: Session) {
  if (sessions.get(root) === s) sessions.delete(root);
  clearTimeout(s.timer);
  void s.api.close().catch(() => {});
}

/** Closes every checker (the server stopping). */
export function closeCodeNav() {
  for (const [root, s] of sessions) closeSession(root, s);
}

/** Lines' starts of a text, `\r\n` or `\n`. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

const texts = new Map<string, { text: string; starts: number[] }>();
/** Unsaved buffers of every project, by absolute path: positions are in their text. */
const allBuffers = new Map<string, string>();
/** A file as the editor has it: its unsaved text, else the disk's. */
export function openText(path: string): string | undefined {
  try {
    return allBuffers.get(path) ?? readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}
function fileText(path: string): { text: string; starts: number[] } {
  const known = texts.get(path);
  if (known) return known;
  const text = allBuffers.get(path) ?? readFileSync(path, "utf8");
  const t = { text, starts: lineStarts(text) };
  texts.set(path, t);
  return t;
}

function lineAt(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * A checker's path inside the project: relative to `root` (with `/`), or undefined when it's outside
 * (or under node_modules). The checker lower-cases paths on a case-insensitive disk: both sides are
 * compared as the disk spells them (symlinks too: a temp folder under /var is /private/var).
 */
function inProject(root: string, checkerPath: string): string | undefined {
  const rel = relative(onDisk(resolve(root)), onDisk(checkerPath));
  if (rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).includes("node_modules")) return undefined;
  return rel.split(sep).join("/");
}

/** A checker's path as the editor opens it: the project's own as written there, else the disk's. */
function editorPath(root: string, checkerPath: string): string {
  const real = onDisk(checkerPath);
  if (onDisk(resolve(root)) === resolve(root)) return real;
  // the root came through a symlink (/var → /private/var): keep the files under it as given
  const rel = relative(onDisk(resolve(root)), real);
  return rel.startsWith("..") || isAbsolute(rel) ? real : join(resolve(root), rel);
}

function locate(root: string, checkerPath: string, start: number, end: number): CodeLocation {
  // as the disk spells it, or a file in the project reads as outside it (and its buffer isn't found)
  const path = editorPath(root, checkerPath);
  const { text, starts } = fileText(path);
  const n = lineAt(starts, start);
  const lineStart = starts[n]!;
  const lineEnd = n + 1 < starts.length ? starts[n + 1]! - 1 : text.length;
  const lineText = text.slice(lineStart, lineEnd).replace(/\r$/, "");
  const inside = inProject(root, path);
  const rel = relative(resolve(root), path);
  const outside = !inside;
  return {
    file: rel.startsWith("..") || isAbsolute(rel) ? path : rel.split(sep).join("/"),
    line: n + 1,
    col: start - lineStart,
    endCol: Math.min(end, lineEnd) - lineStart,
    text: lineText,
    ...(outside ? { outside: true } : {}),
  };
}

type TsNode = {
  kind: number;
  pos: number;
  end: number;
  parent?: TsNode;
  text?: string;
  getStart(sf?: unknown): number;
  forEachChild<T>(cb: (n: TsNode) => T): T | undefined;
};

/** The innermost node at `offset` (an identifier, usually). */
function nodeAt(sf: TsNode, offset: number): TsNode {
  let found = sf;
  const visit = (n: TsNode): true | undefined => {
    if (n.getStart(sf) <= offset && offset < n.end) {
      found = n;
      n.forEachChild(visit);
      return true;
    }
    return undefined;
  };
  sf.forEachChild(visit);
  return found;
}

/** A node's own text span (no leading trivia): identifiers by their text, else its start. */
function span(n: TsNode, sf: TsNode): [number, number] {
  if (typeof n.text === "string" && (n.kind === SyntaxKind.Identifier || n.kind === SyntaxKind.PrivateIdentifier)) return [n.end - n.text.length, n.end];
  return [n.getStart(sf), n.end];
}

const IMPORT_KINDS = new Set<number>([SyntaxKind.ImportSpecifier, SyntaxKind.ImportClause, SyntaxKind.NamespaceImport, SyntaxKind.ExportSpecifier, SyntaxKind.ImportEqualsDeclaration]);

/** Opens (or refreshes) the checker on the file, and finds the node at the position. */
/** Completions also list exports not imported yet (with their module), and come with their symbols. */
const PREFERENCES = { includeCompletionsForModuleExports: true, includeCompletionsWithInsertText: true };

async function prepare(root: string, file: string, line: number, col: number, rev: string | undefined, autoImports = false) {
  // typing goes on while the checker takes a text in: asked again until it holds the text the
  // position is read in (else `abc.` is answered on the text before the dot, with every name in scope)
  for (let i = 0; ; i++) {
    const ready = await prepareOnce(root, file, line, col, rev, autoImports);
    if (ready.s.applied === ready.s.version || i >= 4) return ready;
  }
}

async function prepareOnce(root: string, file: string, line: number, col: number, rev: string | undefined, autoImports: boolean) {
  const s = sessionFor(root);
  const path = isAbsolute(file) ? file : join(root, file);
  // completions: the auto-import data for this file, prepared in an update of its own after the
  // text is in (prepared in the same update as a text change, it answers for the text before it)
  const prep = autoImports ? { prepareAutoImports: path } : {};
  // the version the layer below holds: a change made while the checker reads it isn't in it
  const version = s.version;
  const layer = () => {
    const files: Record<string, string> = { ...s.configs };
    for (const p of s.layered) {
      const t = s.buffers.get(p) ?? s.configs[p];
      if (t !== undefined) files[p] = t;
      else
        try {
          files[p] = readFileSync(p, "utf8");
        } catch {
          // deleted: left to the disk
        }
    }
    return Object.keys(files).length ? { fileSystem: { kind: "layer" as const, files } } : {};
  };
  if (!s.snapshot || s.rev !== rev) {
    // files changed (another snapshot): read them again
    texts.clear();
    // configs once rewritten stay in the layer: given as on disk now if they no longer need it
    for (const p of Object.keys(s.configs)) s.layered.add(p);
    s.configs = legacyConfigLayer(root);
    s.snapshot = s.snapshot
      ? await s.snapshot.update({ openFiles: [path], fileNotifications: { invalidateAll: true }, userPreferences: PREFERENCES, ...layer() })
      : await s.api.createSnapshot({ openFiles: [path], userPreferences: PREFERENCES, ...layer() });
    s.rev = rev;
    s.applied = version;
  } else if (s.applied !== s.version) {
    // a buffer changed: the checker reads the layer again
    s.snapshot = await s.snapshot.update({ openFiles: [path], fileNotifications: { changed: [...s.layered] }, ...layer() });
    s.applied = version;
  } else if (!(await s.snapshot.getDefaultProjectForFile(path))) {
    s.snapshot = await s.snapshot.update({ openFiles: [path] });
  }
  if (autoImports) s.snapshot = await s.snapshot.update({ ...prep });
  const project = await s.snapshot.getDefaultProjectForFile(path);
  if (!project) throw new Error(`No TypeScript project holds ${file}`);
  const sf = (await project.program.getSourceFile(path)) as unknown as TsNode | undefined;
  if (!sf) throw new Error(`TypeScript doesn't know ${file}`);
  const { starts, text } = fileText(path);
  const offset = Math.min((starts[line - 1] ?? text.length) + col, text.length);
  const node = nodeAt(sf, offset);
  return { s, project, sf, node, offset, path };
}

/**
 * The editor's unsaved text of a file (`null`: saved or closed, the disk's again). Every question
 * after it is answered on that text: problems while typing, completions, navigation.
 */
export function setBuffer(root: string, file: string, text: string | null) {
  const s = sessionFor(root);
  const path = isAbsolute(file) ? file : join(root, file);
  if (text === null) {
    if (!s.buffers.delete(path)) return;
    allBuffers.delete(path);
  } else {
    if (s.buffers.get(path) === text) return;
    s.buffers.set(path, text);
    allBuffers.set(path, text);
    s.layered.add(path);
  }
  texts.delete(path);
  s.version++;
}

/**
 * Saves the editor's text to disk (atomically), unless the file changed there since the editor read
 * it (`expected`: a hash of the text it was loaded with) — the editor then says so instead.
 */
export function saveFile(root: string, file: string, text: string, expected?: string): { saved: boolean; conflict?: boolean; error?: string } {
  try {
    const path = projectFile(root, file, true);
    if (expected !== undefined) {
      let now = "";
      try {
        now = readFileSync(path, "utf8");
      } catch {
        // a new file
      }
      if (textHash(now) !== expected) return { saved: false, conflict: true };
    }
    atomicText(path, text);
    byHand(path);
    setBuffer(root, file, null);
    return { saved: true };
  } catch (e) {
    return { saved: false, error: (e as Error).message };
  }
}

/**
 * A project file deleted from the file tree: moved to the Trash (macOS; it can be put back), else
 * removed. Only a file (not a folder) inside the project, its real path too (no link leading out).
 */
export function deleteFile(root: string, file: string, trash = process.platform === "darwin" ? join(homedir(), ".Trash") : undefined): { deleted: boolean; trashed?: boolean; error?: string } {
  const top = resolve(root);
  const path = join(top, file);
  try {
    const st = lstatSync(path);
    if (!st.isFile() && !st.isSymbolicLink()) return { deleted: false, error: "Only a file can be deleted here" };
    if (!actionPath(file)) return { deleted: false, error: "Not a project file" };
    const realTop = realpathSync(top);
    const realDir = realpathSync(dirname(path));
    if (realDir !== realTop && !under(realTop, realDir)) return { deleted: false, error: "The file isn't inside the project" };
    let trashed = false;
    {
      if (trash && existsSync(trash)) {
        const name = basename(path);
        const dot = name.lastIndexOf(".");
        let to = join(trash, name);
        for (let i = 2; existsSync(to); i++) to = join(trash, dot > 0 ? `${name.slice(0, dot)} ${i}${name.slice(dot)}` : `${name} ${i}`);
        try {
          renameSync(path, to);
          trashed = true;
        } catch (e) {
          // only on another volume is it removed instead; anything else (no permission): said, kept
          if ((e as NodeJS.ErrnoException).code !== "EXDEV") return { deleted: false, error: `Couldn't move it to the Trash: ${(e as Error).message}` };
        }
      }
    }
    if (!trashed) unlinkSync(path);
    setBuffer(root, file, null);
    return { deleted: true, trashed };
  } catch (e) {
    return { deleted: false, error: (e as Error).message };
  }
}

export type FileAction = "new-file" | "new-folder" | "rename" | "copy" | "delete";
export const FILE_ACTIONS: readonly FileAction[] = ["new-file", "new-folder", "rename", "copy", "delete"];

/** A relative path inside the project that file actions may touch (no `..`, not absolute, never .git or credential folders). */
const actionPath = (p: unknown): p is string => typeof p === "string" && !!p && !isAbsolute(p) && !p.split(/[\\/]/).includes("..") && isOpenableFile(p);

/** The real path of `path`'s nearest existing folder stays inside the project's (no link leading out). */
function insideProject(top: string, path: string): boolean {
  const realTop = realpathSync(top);
  let dir = dirname(path);
  while (!existsSync(dir) && dir !== dirname(dir)) dir = dirname(dir);
  const real = realpathSync(dir);
  return path !== top && (real === realTop || under(realTop, real));
}

/** The Trash (macOS) or removed: a file or a whole folder. */
function trashOrRemove(path: string, trash = process.platform === "darwin" ? join(homedir(), ".Trash") : undefined): boolean {
  if (trash && existsSync(trash)) {
    const name = basename(path);
    const dot = name.lastIndexOf(".");
    let to = join(trash, name);
    for (let i = 2; existsSync(to); i++) to = join(trash, dot > 0 ? `${name.slice(0, dot)} ${i}${name.slice(dot)}` : `${name} ${i}`);
    try {
      renameSync(path, to);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw new Error(`Couldn't move it to the Trash: ${(e as Error).message}`);
    }
  }
  rmSync(path, { recursive: true, force: true });
  return false;
}

/**
 * The file tree's file actions (IDE-style): a new empty file or folder, rename / move (`to`), copy
 * (`to`, a file or a whole folder), delete (a file or a folder: to the Trash on macOS, else removed).
 * Paths are relative to the project; nothing outside it, nothing over an existing path.
 * `from`: another project (a worktree, say) the copied or moved item comes from; `file` is relative to that one then.
 */
export function fileAction(root: string, action: FileAction, file: unknown, to?: unknown, opts: { trash?: string; from?: string } = {}): { ok: boolean; path?: string; trashed?: boolean; error?: string } {
  const top = resolve(root);
  if (!actionPath(file)) return { ok: false, error: "A path inside the project is required" };
  if (opts.from !== undefined && action !== "copy" && action !== "rename") return { ok: false, error: "Only a copy or a move can come from another project" };
  const source = opts.from === undefined ? top : resolve(opts.from);
  const path = join(source, file);
  try {
    if (!insideProject(source, path)) return { ok: false, error: "That isn't inside the project" };
    if (action === "new-file" || action === "new-folder") {
      if (existsSync(path)) return { ok: false, error: `${file} already exists` };
      byHand(path);
      mkdirSync(action === "new-folder" ? path : dirname(path), { recursive: true });
      if (action === "new-file") writeFileSync(path, "", { flag: "wx" });
      return { ok: true, path: file };
    }
    if (!existsSync(path) && !lstatSync(path, { throwIfNoEntry: false })) return { ok: false, error: `${file} doesn't exist` };
    if (action === "delete") {
      if (path === top) return { ok: false, error: "The project itself can't be deleted here" };
      const folder = lstatSync(path).isDirectory();
      byHand(path);
      const trashed = trashOrRemove(path, "trash" in opts ? opts.trash : undefined);
      if (!folder) setBuffer(root, file, null);
      return { ok: true, path: file, trashed };
    }
    if (!actionPath(to)) return { ok: false, error: "A destination inside the project is required" };
    const dest = join(top, to);
    if (!insideProject(top, dest)) return { ok: false, error: "The destination isn't inside the project" };
    if (dest === path) return { ok: false, error: "That's the same place" };
    if (lstatSync(dest, { throwIfNoEntry: false })) return { ok: false, error: `${to} already exists` };
    if (lstatSync(path).isDirectory() && (dest + sep).startsWith(path + sep)) return { ok: false, error: "A folder can't go inside itself" };
    byHand(dest);
    mkdirSync(dirname(dest), { recursive: true });
    // (from another project a link inside a folder keeps leading where it says, not back into that project)
    const copy = () => cpSync(path, dest, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: source !== top });
    if (action === "rename") {
      if (source !== top) byHand(path);
      try {
        renameSync(path, dest);
      } catch (e) {
        // the other project is on another disk: copied whole, then removed there
        if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
        try {
          copy();
        } catch (failed) {
          // (nothing half copied stays; the original is untouched)
          rmSync(dest, { recursive: true, force: true });
          throw failed;
        }
        rmSync(path, { recursive: true, force: true });
      }
      setBuffer(source, file, null);
    } else copy();
    return { ok: true, path: to };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** The hash the editor and the server compare (FNV-1a over UTF-16 units, hex): equal texts, equal hashes. */
export function textHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${text.length.toString(16)}-${h.toString(16)}`;
}

export interface CodeCompletion {
  label: string;
  kind?: string;
  /** TypeScript's sortText. */
  sort?: string;
  insert?: string;
  /** Your code, a library, the language's globals: the list's sections. */
  group: CompletionGroup;
  /** In scope here; else a global, or a name `import` would bring in. */
  scope: boolean;
  /** Where it's declared: a path from this file, a package, `lib.dom`. */
  source?: string;
  /** Not imported yet: the module picking it imports it from. */
  import?: string;
  /** That module's default export: `import Name from`. */
  importDefault?: boolean;
  /** A JSX attribute's value, by its type: `name=""` (strings), `name={}`, or the name alone (a boolean). */
  attr?: "string" | "expr" | "bare";
  /** A function's parameters (`<T>(key: string, initial: T)`) and what it returns. */
  params?: string;
  type?: string;
  deprecated?: boolean;
  /** Declared by the receiver's own type (after `.`), beside inherited members. */
  own?: boolean;
}

const COMPLETION_KINDS: Record<number, string> = { 17: "file", 19: "folder", 2: "method", 3: "function", 4: "function", 5: "property", 6: "variable", 7: "class", 8: "interface", 9: "namespace", 10: "property", 13: "enum", 14: "keyword", 20: "enum", 21: "constant", 22: "type", 25: "type" };
/** Sent at most; past it the list is `incomplete` and the editor asks again as you type. */
const COMPLETIONS_MAX = 200;
/** A member list or a string's values: sent whole up to this, the editor narrowing them. */
const VALUES_MAX = 3000;
/** Rows given their signature, type and deprecation (about a screen and a half). */
const DETAIL_MAX = 40;
const TYPE_MAX = 160;

/** A path as the disk spells it (the checker's are lower-cased on a case-insensitive disk). */
const realCase = new Map<string, string>();
function onDisk(p: string): string {
  let r = realCase.get(p);
  if (r === undefined) {
    try {
      r = realpathSync.native(p);
    } catch {
      r = p;
    }
    realCase.set(p, r);
  }
  return r;
}

/** Where a declaration is, for a completion row: `../store.ts`, `react`, `lib.dom`, nothing in this very file. */
function sourceOf(root: string, from: string, path: string): { source?: string; group: CompletionGroup } {
  const lib = /(?:^|[\\/])lib\.([\w.]+?)\.d\.ts$/.exec(path);
  if (lib && /typescript|tsgo|native-preview|bundled:/.test(path)) return { source: `lib.${lib[1]!.split(".")[0]}`, group: "global" };
  const nm = path.lastIndexOf("node_modules/");
  if (nm >= 0) {
    const parts = path.slice(nm + "node_modules/".length).split("/");
    let pkg = parts[0]!.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0]!;
    if (pkg.startsWith("@types/")) pkg = pkg.slice("@types/".length);
    return { source: pkg, group: "library" };
  }
  if (lib) return { source: `lib.${lib[1]!.split(".")[0]}`, group: "global" };
  if (onDisk(path) === onDisk(from)) return { group: "project" };
  if (inProject(root, path) === undefined) return { source: path.split(/[\\/]/).pop(), group: "library" };
  let rel = relative(join(onDisk(from), ".."), onDisk(path)).split(sep).join("/");
  if (!rel.startsWith(".")) rel = `./${rel}`;
  // far away (another package): its last folder and file
  if (rel.startsWith("../../")) rel = `…/${rel.split("/").slice(-2).join("/")}`;
  return { source: rel, group: "project" };
}

/** `<T>(a: A) => R` → params `<T>(a: A)`, returns `R`; undefined for anything else. */
export function splitFunctionType(t: string): { params: string; returns: string } | undefined {
  if (!t.startsWith("(") && !t.startsWith("<")) return undefined;
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "(" || c === "<" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}" || (c === ">" && t[i - 1] !== "=")) depth--;
    else if (depth === 0 && c === "=" && t[i + 1] === ">") return { params: t.slice(0, i).trim(), returns: t.slice(i + 2).trim() };
  }
  return undefined;
}

/** A completion's kind from its symbol (`useState` is a function, though imported as a name). */
function kindOfSymbol(flags: number): string | undefined {
  if (flags & SymbolFlags.Class) return "class";
  if (flags & SymbolFlags.Function) return "function";
  if (flags & SymbolFlags.Method) return "method";
  if (flags & SymbolFlags.Interface) return "interface";
  if (flags & SymbolFlags.TypeAlias) return "type";
  if (flags & SymbolFlags.Enum) return "enum";
  if (flags & SymbolFlags.Property) return "property";
  return undefined;
}

/** An overloaded function's type, `{ (a: A): R; (): S; }`, as its call signatures written as arrows. */
export function overloadsOf(t: string): string[] | undefined {
  if (!t.startsWith("{ ") || !t.endsWith(" }")) return undefined;
  const body = t.slice(2, -2);
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "(" || c === "<" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}" || (c === ">" && body[i - 1] !== "=")) depth--;
    else if (c === ";" && depth === 0) {
      parts.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (body.slice(start).trim()) parts.push(body.slice(start).trim());
  // call signatures only: `(…): R` or `<T>(…): R`, made `(…) => R`
  const sigs = parts.filter((x) => x.startsWith("(") || x.startsWith("<"));
  if (!sigs.length || sigs.length !== parts.length) return undefined;
  return sigs.map((x) => {
    let depth = 0;
    for (let i = 0; i < x.length; i++) {
      const c = x[i];
      if (c === "(" || c === "<" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}" || (c === ">" && x[i - 1] !== "=")) depth--;
      else if (c === ":" && depth === 0) return `${x.slice(0, i)} => ${x.slice(i + 1).trim()}`;
    }
    return x;
  });
}

const cut = (t: string) => (t.length > TYPE_MAX ? `${t.slice(0, TYPE_MAX - 1)}…` : t);

/**
 * Completions at a position (the unsaved text's) for the word typed before it: TypeScript's entries
 * matched and ranked (`rankCompletions`: your code, libraries, globals; prefix, camel humps, a word
 * inside), names not imported yet with their module, the first rows with signature and type.
 * `more` (⌃Space again): globals and names to import match by humps too.
 */
/**
 * A symbol's identity by its declarations: one interface can come as two symbols (lib.dom's
 * `interface HTMLElement` merged with its `var`: the type's symbol isn't its members' parent).
 */
const declKeys = (sym: TsSymbol) => (sym.declarations ?? []).map((d) => `${d.path}\u0000${d.index}`);

/**
 * After `.`: the receiver's type (each part of a union / intersection) as declarations, its members'
 * parents' when they're its own; and its name, what usage is counted under (`Array`, `Props`).
 */
async function receiverOf(project: Awaited<ReturnType<typeof prepare>>["project"], sf: TsNode, path: string, dot: number): Promise<{ ids: Set<string>; name?: string; types: TsType[] }> {
  const ids = new Set<string>();
  const types: TsType[] = [];
  let n: TsNode | undefined = nodeAt(sf, dot);
  while (n && n.kind !== SyntaxKind.PropertyAccessExpression) n = n.parent;
  const recv = (n as { expression?: TsNode } | undefined)?.expression;
  if (!recv) return { ids, types };
  const t = await project.checker.getNonNullableType(await project.checker.getTypeAtLocation(recv as never));
  const parts = t.isUnionType() || t.isIntersectionType() ? await t.getTypes() : [t];
  let name = (await t.getAliasSymbol())?.name;
  for (const p of parts) {
    const apparent = await project.checker.getApparentType(p);
    types.push(apparent);
    const sym = await apparent.getSymbol();
    if (!sym) continue;
    for (const k of declKeys(sym)) ids.add(k);
    if (!name && !sym.name.startsWith("__")) name = sym.name;
  }
  // an object literal's type: the receiver as written (`props`)
  if (!name) name = fileText(path).text.slice(recv.getStart(sf), recv.end).slice(0, 60);
  return { ids, name, types };
}

/** How a prop of this type is written in JSX: strings `=""`, booleans alone, anything else `={}`. */
async function attrStyle(project: Awaited<ReturnType<typeof prepare>>["project"], type: TsType): Promise<"string" | "expr" | "bare"> {
  const t = await project.checker.getNonNullableType(type);
  const parts = t.isUnionType() ? await t.getTypes() : [t];
  if (parts.every((p) => p.flags & TypeFlags.BooleanLike)) return "bare";
  if (parts.every((p) => p.flags & TypeFlags.StringLike)) return "string";
  return "expr";
}

/** A program's files by their path without extension (and `/index`), by their last part: per file list. */
let fileIndex: { key: string; byLast: Map<string, { bare: string; file: string }[]> } | undefined;
async function filesByLastPart(project: Awaited<ReturnType<typeof prepare>>["project"]) {
  const all = await project.program.getSourceFileNames();
  // (the program changes with each edit; its files rarely: known by their count and ends)
  const key = `${all.length}\u0000${all[0]}\u0000${all[all.length - 1]}`;
  if (fileIndex?.key !== key) {
    const byLast = new Map<string, { bare: string; file: string }[]>();
    for (const file of all) {
      const bare = file.replace(/\.(?:d\.)?[cm]?[jt]sx?$/, "").replace(/\/index$/, "");
      // (lower-cased: the checker's paths are, on a case-insensitive disk)
      const last = bare.slice(bare.lastIndexOf("/") + 1).toLowerCase();
      let list = byLast.get(last);
      if (!list) byLast.set(last, (list = []));
      list.push({ bare, file });
    }
    fileIndex = { key, byLast };
  }
  return fileIndex.byLast;
}

/**
 * A project module's exports, found by the path an import from `path` names it (`./btn`,
 * `@/components/Button`); a package's or one not found: none.
 */
async function moduleExports(project: Project, path: string, mod: string): Promise<ReadonlyMap<string, TsSymbol> | undefined> {
  try {
    const byLast = await filesByLastPart(project);
    // `./btn` from this file's folder; an alias (`@/x`, `#/x`, `~/x`): its path after the alias
    const tail = mod.startsWith(".") ? join(dirname(path), mod).split(sep).join("/") : `/${mod.replace(/^(?:@|#|~)\//, "")}`;
    const found = (byLast.get(tail.slice(tail.lastIndexOf("/") + 1).toLowerCase()) ?? []).find(({ bare }) => (mod.startsWith(".") ? bare === tail || onDisk(bare) === tail : bare.endsWith(tail)));
    if (!found) return undefined;
    const sym = await project.checker.getSymbolOfSourceFile(found.file);
    return sym ? ((await sym.getExports()) as ReadonlyMap<string, TsSymbol>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Names to import that are their module's default export (`export default function FancyButton`):
 * the project's modules only, found by the path the module names (`./btn`, `@/components/Button`).
 */
async function markDefaultImports(project: Awaited<ReturnType<typeof prepare>>["project"], path: string, rows: CodeCompletion[]) {
  const wanted = rows.filter((r) => r.import && r.group === "project");
  if (!wanted.length) return;
  const exportsOf = new Map<string, Promise<ReadonlyMap<string, TsSymbol> | undefined>>();
  for (const mod of new Set(wanted.map((r) => r.import!))) exportsOf.set(mod, moduleExports(project, path, mod));
  for (const r of wanted) {
    const ex = await exportsOf.get(r.import!);
    if (ex && !ex.has(r.label) && ex.has("default")) r.importDefault = true;
  }
}

const JSX_TAGS = new Set<number>([SyntaxKind.JsxOpeningElement, SyntaxKind.JsxSelfClosingElement, SyntaxKind.JsxElement, SyntaxKind.JsxOpeningFragment]);

export function completionsAt(root: string, file: string, line: number, col: number, rev?: string, word = "", more = false): Promise<{ items: CodeCompletion[]; owner?: string; incomplete?: boolean; tag?: boolean; error?: string }> {
  const s = sessionFor(root);
  const ticket = (s.asked = (s.asked ?? 0) + 1);
  return serial(root, async () => {
    try {
      if (ticket !== s.asked) return { items: [], incomplete: true };
      const prepared = await prepare(root, file, line, col, rev);
      let { project, sf } = prepared;
      const { path, offset } = prepared;
      const dot = offset - word.length - 1;
      // inside a string: the values its contextual type allows (`t("home.title")`, `size="sm"`), a module path's files
      const lit = nodeAt(sf, offset);
      const inString = (lit.kind === SyntaxKind.StringLiteral || lit.kind === SyntaxKind.NoSubstitutionTemplateLiteral) && lit.getStart(sf) < offset;
      const member = !inString && fileText(path).text[dot] === ".";
      // names to import (prepared after an edit, the slow part): only where they're listed
      let imports = !inString && !member && (!!word || more);
      const withImports = async () => {
        prepared.s.snapshot = await prepared.s.snapshot!.update({ prepareAutoImports: path });
        project = (await prepared.s.snapshot.getDefaultProjectForFile(path)) ?? project;
        sf = ((await project.program.getSourceFile(path)) as unknown as TsNode | undefined) ?? sf;
      };
      if (imports) await withImports();
      let info;
      try {
        info = await project.languageService.getCompletionsAtPosition(path, offset, { includeSymbol: true });
      } catch (e) {
        // some places list names to import with nothing typed (a JSX tag after `<`): prepared, asked again
        if (imports || !/not prepared for auto-imports/.test((e as Error).message)) throw e;
        imports = true;
        await withImports();
        info = await project.languageService.getCompletionsAtPosition(path, offset, { includeSymbol: true });
      }
      // a JSX tag's name (`<|`, `<Tod|`): components and HTML elements only, no keywords or plain values
      const lt = offset - word.length - 1;
      let tagAt: TsNode | undefined = !inString && /\.[jt]sx$/i.test(path) && fileText(path).text[lt] === "<" ? nodeAt(sf, lt) : undefined;
      for (let up = 0; tagAt && up < 3 && !JSX_TAGS.has(tagAt.kind); up++) tagAt = tagAt.parent;
      const tag = !!tagAt && JSX_TAGS.has(tagAt.kind);
      const entries = (info?.entries ?? []).filter((e) => !tag || (e.kind !== 14 && (/^[A-Z_$]/.test(e.name) || COMPLETION_KINDS[e.kind as number] === "property" || !!(e.symbol && e.symbol.flags & SymbolFlags.Alias))));
      const receiver = member ? await receiverOf(project, sf, path, dot).catch(() => undefined) : undefined;
      // a member list (after `.`) or nothing typed yet with no names to import: everything; else
      // names to import only once something is typed (thousands of them)
      const candidates: (CodeCompletion & { symbol?: TsSymbol })[] = [];
      const seen = new Set<string>();
      for (const e of entries) {
        const toImport = e.sortText === "16" || (!e.symbol && !!e.labelDetails?.description && e.kind !== 14);
        if (toImport && !word && !more) continue;
        // (`node:stream/web` and `stream/web` are one module)
        const key = `${e.name}\u0000${(e.labelDetails?.description ?? "").replace(/^node:/, "")}`;
        if (seen.has(key)) continue;
        seen.add(key);
        // an imported name: the declaration it stands for (its file, its type, its kind)
        let symbol = e.symbol;
        if (symbol && symbol.flags & SymbolFlags.Alias) symbol = (await project.checker.getAliasedSymbol(symbol).catch(() => undefined)) ?? symbol;
        // (a module path's folders and files keep their kind)
        // (`</` + `section>`: the closing tag's name)
        // (an HTML element is a property of JSX.IntrinsicElements; `motion` is a value)
        const kind = (tag && !/^[A-Z_$]/.test(e.name) && COMPLETION_KINDS[e.kind as number] === "property" && !(e.symbol && e.symbol.flags & SymbolFlags.Alias)) || e.name.endsWith(">") ? "tag" : inString && e.kind !== 17 && e.kind !== 19 ? "string" : (symbol && kindOfSymbol(symbol.flags)) ?? (e.kind !== undefined ? COMPLETION_KINDS[e.kind as number] : undefined);
        const decl = symbol?.declarations?.[0];
        let where: { source?: string; group: CompletionGroup };
        if (toImport) {
          const mod = e.labelDetails?.description ?? "";
          // relative, or the project's own aliases (`#/…` subpath imports, `@/…`, `~/…`)
          where = { source: mod, group: /^(?:\.|\/|#|@\/|~\/)/.test(mod) ? "project" : "library" };
        } else if (decl?.path) where = sourceOf(root, path, onDisk(decl.path));
        else where = { group: e.sortText && e.sortText < "15" ? "project" : "global" };
        // a global is a global wherever it's declared (`process` in @types/node)
        if (!toImport && e.sortText && e.sortText.replace(/^z/, "") >= "15") where.group = "global";
        // a tag's name: a global (`Map`, `URL`, lib.dom's `Attr`) is no component, nor a type (`ButtonProps`,
        // an enum); an imported object is (`motion` for `<motion.div>`), a plain imported function isn't
        if (tag && where.group === "global" && kind !== "tag") continue;
        if (tag && symbol && !(symbol.flags & SymbolFlags.Value)) continue;
        if (tag && (kind === "interface" || kind === "type" || kind === "enum")) continue;
        if (tag && !/^[A-Z_$]/.test(e.name) && kind !== "tag" && symbol && symbol.flags & (SymbolFlags.Function | SymbolFlags.Class)) continue;
        candidates.push({
          label: e.name,
          ...(kind ? { kind } : {}),
          ...(e.sortText ? { sort: e.sortText } : {}),
          ...(e.insertText && e.insertText !== e.name ? { insert: e.insertText } : {}),
          group: where.group,
          scope: !toImport && !!e.sortText && e.sortText < "15",
          ...(where.source ? { source: where.source } : {}),
          ...(toImport ? { import: e.labelDetails?.description } : {}),
          symbol,
        });
      }
      // the receiver's own members (its type's, not a base's); marked only beside inherited ones
      if (receiver?.ids.size) {
        // (no parent: not a member — `Symbol`, offered for `[Symbol.iterator]` — neither own nor inherited)
        const own = await Promise.all(
          candidates.map(async (c) => {
            const parent = await c.symbol?.getParent().catch(() => undefined);
            return parent ? declKeys(parent).some((k) => receiver.ids.has(k)) : undefined;
          }),
        );
        if (own.includes(true) && own.includes(false)) candidates.forEach((c, i) => own[i] && (c.own = true));
      }
      const ranked = rankCompletions(candidates, word, more);
      // a member list or a string's values whole (the editor narrows them as you type); else the best
      const max = member || inString ? VALUES_MAX : COMPLETIONS_MAX;
      const shown = ranked.slice(0, max).map((r) => r.item);
      // signature, type and @deprecated for the first rows (the rest show name and source)
      const detailed = shown.slice(0, DETAIL_MAX).filter((c) => c.symbol && c.kind !== "keyword");
      const values = detailed.filter((c) => c.symbol!.flags & SymbolFlags.Value && !(c.symbol!.flags & SymbolFlags.Class));
      const types = values.length ? await project.checker.getTypeOfSymbol(values.map((c) => c.symbol!)) : [];
      // a JSX element's attributes: how each prop's value is written, from its type
      let jsx: TsNode | undefined = nodeAt(sf, Math.max(0, offset - 1));
      const TAG = [SyntaxKind.JsxAttributes, SyntaxKind.JsxOpeningElement, SyntaxKind.JsxSelfClosingElement];
      for (let up = 0; jsx && up < 3 && !TAG.includes(jsx.kind); up++) jsx = jsx.parent;
      const inJsx = !inString && !member && !!jsx && TAG.includes(jsx.kind);
      for (let i = 0; i < values.length; i++) {
        const t = types[i];
        if (!t) continue;
        if (inJsx && values[i]!.kind === "property") values[i]!.attr = await attrStyle(project, t).catch(() => undefined);
        const text = await project.checker.typeToString(t, undefined, TypeFormatFlags.UseAliasDefinedOutsideCurrentScope);
        // a class declared as a value (`declare var Foo: { new (): Foo; prototype… }`): a class
        if (/^\{ new\b/.test(text) || text.startsWith("typeof ")) {
          values[i]!.kind = "class";
          continue;
        }
        const overloads = overloadsOf(text);
        const fn = splitFunctionType(overloads?.[0] ?? text);
        if (fn) {
          values[i]!.params = cut(fn.params) + (overloads && overloads.length > 1 ? ` +${overloads.length - 1}` : "");
          values[i]!.type = cut(fn.returns);
        } else values[i]!.type = cut(text);
      }
      const tags = await Promise.all(detailed.map((c) => project.checker.getJsDocTagsOfSymbol(c.symbol!).catch(() => [])));
      detailed.forEach((c, i) => tags[i]!.some((x) => x.name === "deprecated") && (c.deprecated = true));
      // a default export to import: `import Name from "…"`, not `{ Name }`
      await markDefaultImports(project, path, shown.slice(0, DETAIL_MAX)).catch(() => {});
      return {
        items: shown.map((c) => {
          const { symbol, ...row } = c;
          void symbol;
          return row;
        }),
        ...(receiver?.name ? { owner: receiver.name } : {}),
        ...(tag ? { tag: true } : {}),
        // cut here, or TypeScript's own answer was partial (names to import come over several requests)
        // (nothing typed: the names to import come once something is)
        ...(ranked.length > max || info?.isIncomplete || (!inString && !member && !word && !more) ? { incomplete: true } : {}),
      };
    } catch (e) {
      return { items: [], error: (e as Error).message };
    }
  });
}

/**
 * The docs panel of a completion row: the name as it would be at the caret (resolved there), its
 * full type, docs and tags, and where it's declared. A name not imported yet has none: its module.
 */
export function completionDetail(root: string, file: string, line: number, col: number, name: string, rev?: string, from?: string): Promise<CodeHover & { source?: string }> {
  return serial(root, async () => {
    try {
      const { project, path, offset, sf } = await prepare(root, file, line, col, rev);
      // after a `.`: the receiver's member of that name (not a local the name would resolve to)
      const text = fileText(path).text;
      const dot = offset - (/[\w$]*$/.exec(text.slice(Math.max(0, offset - 200), offset))?.[0].length ?? 0) - 1;
      let sym: TsSymbol | undefined;
      if (text[dot] === ".") {
        const recv = await receiverOf(project, sf, path, dot).catch(() => undefined);
        for (const t of recv?.types ?? []) if ((sym = await project.checker.getPropertyOfType(t, name))) break;
      } else if (from) {
        // one to import: its module's export (or its default, `export default function Name`)
        const ex = await moduleExports(project, path, from);
        sym = ex?.get(name) ?? ex?.get("default");
      } else sym = await project.checker.resolveName(name, SymbolFlags.Value | SymbolFlags.Type | SymbolFlags.Namespace, { document: path, position: offset } as never);
      if (!sym) return { name };
      if (sym.flags & SymbolFlags.Alias) sym = (await project.checker.getAliasedSymbol(sym)) ?? sym;
      const d = await describeSymbol(project, sym);
      const props = await componentProps(project, sym, name).catch(() => undefined);
      const decl = sym.declarations?.[0]?.path;
      return { name, ...d, ...(props ? { props } : {}), ...(decl ? { source: sourceOf(root, path, onDisk(decl)).source ?? "this file" } : {}) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  });
}

/** One request at a time per project: the checker's snapshot is shared. */
function serial<T>(root: string, run: () => Promise<T>): Promise<T> {
  const s = sessionFor(root);
  const next = s.queue.then(run, run);
  s.queue = next.catch(() => {});
  return next;
}

function nameOf(node: TsNode): string | undefined {
  return node.kind === SyntaxKind.Identifier || node.kind === SyntaxKind.PrivateIdentifier ? node.text : undefined;
}

/** Where the name at a position is declared (through imports: the declaration itself, not the import). */
export function findDefinition(root: string, file: string, line: number, col: number, rev?: string): Promise<CodeNavAnswer> {
  return serial(root, async () => {
    try {
      const { project, node, path } = await prepare(root, file, line, col, rev);
      // a module path (`from "#/shared/box.tsx"`, `import("./x")`): the file it names
      if (node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral) return { locations: await moduleFile(root, project, node, path) };
      const name = nameOf(node);
      if (!name) return { locations: [] };
      let sym = await project.checker.getSymbolAtLocation(node as never);
      if (sym && sym.flags & SymbolFlags.Alias) sym = (await project.checker.getAliasedSymbol(sym)) ?? sym;
      // a shorthand property (`{ value }`): the value it stands for
      if (node.parent?.kind === SyntaxKind.ShorthandPropertyAssignment) sym = (await project.checker.getShorthandAssignmentValueSymbol(node.parent as never)) ?? sym;
      if (!sym) return { name, locations: [] };
      const locations: CodeLocation[] = [];
      for (const d of sym.declarations) {
        const decl = (await d.resolve(project)) as unknown as TsNode | undefined;
        if (!decl) continue;
        const declSf = await sourceFileOf(project, d.path);
        if (!declSf) continue;
        const target = (getNameOfDeclaration(decl as never) as unknown as TsNode | undefined) ?? decl;
        const [start, end] = span(target, declSf);
        locations.push(locate(root, d.path, start, end));
      }
      return { name, locations };
    } catch (e) {
      return { locations: [], error: (e as Error).message };
    }
  });
}

async function sourceFileOf(project: Project, path: string): Promise<TsNode | undefined> {
  return (await project.program.getSourceFile(path)) as unknown as TsNode | undefined;
}

/** Every place the name at a position is used, its declaration and imports marked as such. */
export function findUsages(root: string, file: string, line: number, col: number, rev?: string): Promise<CodeNavAnswer> {
  return serial(root, async () => {
    try {
      const { project, node, offset } = await prepare(root, file, line, col, rev);
      const name = nameOf(node);
      if (!name) return { locations: [] };
      const entries = await project.languageService.getReferencedSymbolsForNode(node as never, offset);
      const seen = new Set<string>();
      const locations: CodeLocation[] = [];
      const defs = new Set<string>();
      for (const entry of entries) {
        const def = (await entry.definition.resolve(project)) as unknown as TsNode | undefined;
        const defSf = def && (await sourceFileOf(project, entry.definition.path));
        if (def && defSf) {
          const target = (getNameOfDeclaration(def as never) as unknown as TsNode | undefined) ?? def;
          defs.add(`${entry.definition.path}:${span(target, defSf)[0]}`);
        }
      }
      for (const entry of entries) {
        for (const h of entry.references) {
          const ref = (await h.resolve(project)) as unknown as TsNode | undefined;
          const refSf = ref && (await sourceFileOf(project, h.path));
          if (!ref || !refSf) continue;
          const [start, end] = span(ref, refSf);
          const key = `${h.path}:${start}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const loc = locate(root, h.path, start, end);
          let p = ref.parent;
          // `import { a as b }`: the name sits in the specifier
          while (p && p.kind === SyntaxKind.Identifier) p = p.parent;
          loc.role = p && IMPORT_KINDS.has(p.kind) ? "import" : defs.has(key) ? "declaration" : "usage";
          locations.push(loc);
        }
      }
      locations.sort((a, b) => (a.outside === b.outside ? 0 : a.outside ? 1 : -1) || a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col);
      return { name, locations };
    } catch (e) {
      return { locations: [], error: (e as Error).message };
    }
  });
}

/** A call's signature for parameter hints: its parameters as written, with their docs. */
export interface CodeSignature {
  name: string;
  params: { label: string; docs?: string }[];
  returns?: string;
  docs?: string;
}

/** Parameter hints at a position: the call's signatures (its overloads), the one that applies, the argument the caret is in. */
export interface CodeSignatureHelp {
  signatures?: CodeSignature[];
  active?: number;
  param?: number;
  /** Where the call's arguments start (its `(`), for the hint to stay put while typing. */
  line?: number;
  col?: number;
  error?: string;
}

const SIGNATURES_MAX = 12;

/**
 * The call (or `new`) whose parentheses hold a position, innermost first; not its callee. A function
 * body on the way out ends the search (inside `useEffect(() => { … })` the hint is the body's
 * calls', not useEffect's), unless asked for by hand (`explicit`).
 */
function callAt(sf: TsNode, text: string, offset: number, explicit = false): (TsNode & { expression: TsNode; arguments?: { pos: number; end: number } & readonly TsNode[] }) | undefined {
  let n: TsNode | undefined = nodeAt(sf, Math.max(0, offset - 1));
  for (; n; n = n.parent) {
    if (n.kind === SyntaxKind.Block && !explicit && n.getStart(sf) < offset) return undefined;
    if (n.kind !== SyntaxKind.CallExpression && n.kind !== SyntaxKind.NewExpression) continue;
    const call = n as TsNode & { expression: TsNode; arguments?: { pos: number; end: number } & readonly TsNode[] };
    const args = call.arguments;
    if (!args || offset < args.pos) continue;
    // up to its `)`; one not closed yet (still typing): to its end and the spaces after it
    const closed = text[call.end - 1] === ")";
    if (closed ? offset < call.end : !text.slice(call.end, offset).trim()) return call;
  }
  return undefined;
}

/**
 * Parameter hints (VS Code's signature help, WebStorm's parameter info): the call around the caret,
 * the overload TypeScript picked for it and the others, each parameter as `name?: type`, docs from
 * the function's JSDoc and its `@param` tags, and which argument the caret is in.
 */
export function signatureHelp(root: string, file: string, line: number, col: number, rev?: string, explicit = false): Promise<CodeSignatureHelp> {
  const s = sessionFor(root);
  const ticket = (s.hinted = (s.hinted ?? 0) + 1);
  return serial(root, async () => {
    try {
      // overtaken before its turn: the editor asked again (it dropped this one)
      if (ticket !== s.hinted) return {};
      const { project, sf, offset, path } = await prepare(root, file, line, col, rev);
      const { text, starts } = fileText(path);
      const call = callAt(sf, text, offset, explicit);
      if (!call?.arguments) return {};
      // the argument: one more for each comma after an argument before the caret
      let param = 0;
      call.arguments.forEach((a, i) => {
        if (a.end <= offset && text.slice(a.end, offset).trimStart().startsWith(",")) param = i + 1;
      });
      const { checker } = project;
      const resolved = await checker.getResolvedSignature(call as never).catch(() => undefined);
      const calleeType = await checker.getTypeAtLocation(call.expression as never).catch(() => undefined);
      const all = calleeType ? await checker.getSignaturesOfType(calleeType, call.kind === SyntaxKind.NewExpression ? SignatureKind.Construct : SignatureKind.Call) : [];
      const known = resolved && !(await checker.isUnknownSignature(resolved));
      // the overloads, the resolved one in place of its uninstantiated self (`useState<number>`; by
      // its target: TypeScript's error candidate, a mix of the overloads, is no one's)
      const sigs: TsSignature[] = all.slice(0, SIGNATURES_MAX);
      let active = known ? sigs.findIndex((x) => x.id === resolved.id || x.id === resolved.target) : -1;
      if (active >= 0) sigs[active] = resolved!;
      else if (known && !sigs.length) {
        sigs.push(resolved!);
        active = 0;
      }
      // none applies yet (`ov(` typed: TypeScript's error candidate, a mix of them): the first long enough
      if (active < 0) {
        const counts = await Promise.all(sigs.map(async (x) => (x.hasRestParameter ? Infinity : (await x.getParameters()).length)));
        active = Math.max(0, counts.findIndex((c) => c > param));
      }
      if (!sigs.length) return {};
      // the callee's name and docs (`useState`, `router.push`: `push`)
      let callee: TsNode | undefined = call.expression;
      while (callee && callee.kind === SyntaxKind.PropertyAccessExpression) callee = (callee as TsNode & { name: TsNode }).name;
      const name = (callee && nameOf(callee)) ?? text.slice(call.expression.getStart(sf), call.expression.end).slice(0, 40);
      let sym = callee ? await checker.getSymbolAtLocation(callee as never).catch(() => undefined) : undefined;
      if (sym && sym.flags & SymbolFlags.Alias) sym = (await checker.getAliasedSymbol(sym).catch(() => undefined)) ?? sym;
      const docs = (sym && (await checker.getDocumentationCommentOfSymbol(sym).catch(() => ""))) || undefined;
      const paramDocs = new Map<string, string>();
      for (const t of sym ? await checker.getJsDocTagsOfSymbol(sym).catch(() => []) : []) {
        const m = t.name === "param" && t.text ? /^\s*(?:\{[^}]*\}\s*)?\[?([\w$.]+)[^\s]*\s*(?:-\s*)?([\s\S]*)$/.exec(t.text) : null;
        if (m && m[2]) paramDocs.set(m[1]!, m[2].trim());
      }
      const fmt = (t: TsType | undefined) => (t ? checker.typeToString(t, undefined, TypeFormatFlags.UseAliasDefinedOutsideCurrentScope).then(cut) : Promise.resolve("any"));
      const signatures = await Promise.all(
        sigs.map(async (sig): Promise<CodeSignature> => {
          const ps = await sig.getParameters();
          const types = ps.length ? await checker.getTypeOfSymbol([...ps]) : [];
          // `?` and `...` from the signature as TypeScript would write it (resolving each parameter's
          // own declaration pulls a whole lib.dom.d.ts across: a second for `addEventListener(`)
          type ParamNode = TsNode & { questionToken?: unknown; initializer?: unknown; dotDotDotToken?: unknown; name?: TsNode };
          const written = (await checker.signatureToSignatureDeclaration(sig, SyntaxKind.MethodSignature).catch(() => undefined)) as unknown as { parameters?: readonly ParamNode[] } | undefined;
          const params = await Promise.all(
            ps.map(async (p, i) => {
              // a destructured one (`__0`): its own declaration, for the pattern as written
              const decl: ParamNode | undefined = !written?.parameters || p.name.startsWith("__") ? (p.valueDeclaration && ((await p.valueDeclaration.resolve(project).catch(() => undefined)) as unknown as ParamNode | undefined)) : written.parameters[i];
              const rest = !!decl?.dotDotDotToken || (sig.hasRestParameter && i === ps.length - 1);
              const optional = !!decl?.questionToken || !!decl?.initializer;
              // a destructured parameter by its pattern (`{ key, enabled }`), not TypeScript's `__0`
              const pattern = (decl as { name?: TsNode } | undefined)?.name;
              const label = pattern && (pattern.kind === SyntaxKind.ObjectBindingPattern || pattern.kind === SyntaxKind.ArrayBindingPattern) ? await patternText(project, p, pattern) : p.name;
              // (`b?: string`, not `b?: string | undefined`)
              const type = await fmt(types[i]);
              return { label: `${rest ? "..." : ""}${label}${optional ? "?" : ""}: ${optional ? type.replace(/ \| undefined$/, "") : type}`, ...(paramDocs.get(p.name) ? { docs: paramDocs.get(p.name) } : {}) };
            }),
          );
          return { name, params, returns: await fmt(await sig.getReturnType().catch(() => undefined)), ...(docs ? { docs } : {}) };
        }),
      );
      // the same overload declared twice (lib.es2015's and lib.es2015.iterable's `Map`): once
      const key = (x: CodeSignature) => `${x.params.map((q) => q.label).join(",")}=>${x.returns}`;
      const activeKey = key(signatures[active]!);
      const unique = signatures.filter((x, i) => i === active || (signatures.findIndex((y) => key(y) === key(x)) === i && key(x) !== activeKey));
      active = unique.indexOf(signatures[active]!);
      const open = lineAt(starts, call.arguments.pos);
      return { signatures: unique, active, param, line: open + 1, col: call.arguments.pos - starts[open]! };
    } catch (e) {
      return { error: (e as Error).message };
    }
  });
}

/** A binding pattern as written (`{ key, enabled }`), one line, cut when long. */
async function patternText(project: Project, p: TsSymbol, pattern: TsNode): Promise<string> {
  try {
    const path = p.valueDeclaration?.path;
    const sf = path ? ((await project.program.getSourceFile(path)) as unknown as TsNode | undefined) : undefined;
    if (!sf || !path) return p.name;
    const t = fileText(onDisk(path)).text.slice(pattern.getStart(sf), pattern.end).replace(/\s+/g, " ");
    return t.length > 60 ? `${t.slice(0, 59)}…` : t;
  } catch {
    return p.name;
  }
}

/** What a name is: its declaration as TypeScript prints it (`const x: Foo`, `function f(a: string): void`), its docs and tags. */
export interface CodeHover {
  name?: string;
  /** What kind of thing it is: `function`, `const`, `interface`, `property`… */
  kind?: string;
  type?: string;
  docs?: string;
  tags?: { name: string; text?: string }[];
  /** A component's props (its first parameter's own properties): required first. */
  props?: CodeProp[];
  error?: string;
}

export interface CodeProp {
  name: string;
  type: string;
  optional?: boolean;
  docs?: string;
}

const PROPS_MAX = 12;

/**
 * A component's props as the docs beside the list show them: its first parameter's properties
 * declared in the project (not React's or the DOM's), required first.
 */
async function componentProps(project: Project, sym: TsSymbol, name: string): Promise<CodeProp[] | undefined> {
  if (!/^[A-Z]/.test(name) || !(sym.flags & (SymbolFlags.Function | SymbolFlags.Variable | SymbolFlags.Class))) return undefined;
  const { checker } = project;
  const t = await checker.getTypeOfSymbol(sym);
  if (!t) return undefined;
  const sig = (await checker.getSignaturesOfType(t, sym.flags & SymbolFlags.Class ? SignatureKind.Construct : SignatureKind.Call))[0];
  const param = sig && (await sig.getParameters())[0];
  if (!param) return undefined;
  let pt = await checker.getTypeOfSymbol(param);
  if (pt) pt = (await checker.getNonNullableType(pt)) ?? pt;
  if (!pt || !(pt.flags & TypeFlags.Object || pt.flags & TypeFlags.Intersection)) return undefined;
  const own = (await checker.getPropertiesOfType(pt)).filter((p) => (p.declarations ?? []).some((d) => !d.path.includes("/node_modules/")));
  if (!own.length) return undefined;
  const types = await checker.getTypeOfSymbol([...own]);
  const props = await Promise.all(
    own.map(async (p, i): Promise<CodeProp> => {
      const ty = types[i];
      const text = ty ? await checker.typeToString(ty, undefined, TypeFormatFlags.UseAliasDefinedOutsideCurrentScope) : "any";
      // (tsgo gives a property signature no docs: its declaration's own `/** … */`, from the text)
      let docs = await checker.getDocumentationCommentOfSymbol(p).catch(() => "");
      const decl = !docs && p.declarations?.find((d) => !d.path.includes("/node_modules/"));
      if (decl) {
        const node = (await decl.resolve(project).catch(() => undefined)) as TsNode | undefined;
        const m = node && /^\s*\/\*\*([\s\S]*?)\*\//.exec(fileText(decl.path).text.slice(node.pos, node.end));
        if (m) docs = m[1]!.replace(/^\s*\* ?/gm, "").trim();
      }
      docs = docs.split("\n")[0] ?? "";
      const optional = !!(p.flags & SymbolFlags.Optional);
      return { name: p.name, type: cut(optional ? text.replace(/ \| undefined$/, "") : text), ...(optional ? { optional } : {}), ...(docs ? { docs } : {}) };
    }),
  );
  return props.sort((a, b) => Number(!!a.optional) - Number(!!b.optional)).slice(0, PROPS_MAX);
}

/**
 * A prop as the live preview's Edit props form needs it: how to edit its value (`kind`) and, for a
 * union of literals (`"info" | "warn"`, `1 | 2`), the values it may take (`null` among them when it's
 * nullable). Aliases are looked through: `tone: Tone` lists Tone's members.
 */
export interface CodePropShape {
  name: string;
  type: string;
  optional?: boolean;
  docs?: string;
  kind: "string" | "number" | "boolean" | "enum" | "function" | "node" | "array" | "object" | "other";
  values?: (string | number | boolean | null)[];
  /** An object's properties, one level (what a JSON value is checked against); an array's item, as one field named `[]`. */
  fields?: CodePropShape[];
  /** Declared by a package (`react`'s DOM attributes), not the project. */
  from?: string;
}

const SHAPES_MAX = 60;

async function shapeOf(project: Project, type: TsType, text: string, deep = 2): Promise<Pick<CodePropShape, "kind" | "values" | "fields">> {
  const { checker } = project;
  const all = type.isUnionType() ? await type.getTypes() : [type];
  const nullable = all.some((p) => p.flags & TypeFlags.Null);
  const parts = all.filter((p) => !(p.flags & (TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void)));
  if (!parts.length) return { kind: "other" };
  if (parts.every((p) => p.flags & TypeFlags.BooleanLike)) return { kind: "boolean" };
  if (parts.every((p) => p.isStringLiteralType() || p.isNumberLiteralType() || p.isBooleanLiteralType())) {
    const values = parts.map((p) => (p as unknown as { value: string | number | boolean }).value);
    return { kind: "enum", values: nullable ? [...values, null] : values };
  }
  if (parts.every((p) => p.flags & TypeFlags.StringLike)) return { kind: "string" };
  if (parts.every((p) => p.flags & TypeFlags.NumberLike)) return { kind: "number" };
  if (/\b(?:ReactNode|ReactElement|JSX\.Element)\b/.test(text)) return { kind: "node" };
  const sigs = await Promise.all(parts.map((p) => checker.getSignaturesOfType(p, SignatureKind.Call)));
  if (sigs.every((x) => x.length)) return { kind: "function" };
  if (/\[\]$|^(?:readonly )?\w*Array</.test(text)) {
    const item = deep > 0 && parts.length === 1 ? await parts[0]!.getNumberIndexType().catch(() => undefined) : undefined;
    return item ? { kind: "array", fields: [await fieldShape(project, "[]", item, false, deep - 1)] } : { kind: "array" };
  }
  if (parts.every((p) => p.flags & TypeFlags.Object || p.flags & TypeFlags.Intersection)) {
    if (deep <= 0 || parts.length !== 1) return { kind: "object" };
    const props = (await checker.getPropertiesOfType(parts[0]!)).slice(0, 40);
    const types = props.length ? await checker.getTypeOfSymbol([...props]) : [];
    const fields = await Promise.all(props.map((p, i) => (types[i] ? fieldShape(project, p.name, types[i]!, !!(p.flags & SymbolFlags.Optional), deep - 1) : { name: p.name, type: "any", kind: "other" as const })));
    return { kind: "object", fields };
  }
  return { kind: "other" };
}

/** A property's shape (inside an object prop, `deep` levels further). */
async function fieldShape(project: Project, name: string, type: TsType, optional: boolean, deep: number): Promise<CodePropShape> {
  const raw = await project.checker.typeToString(type, undefined, TypeFormatFlags.UseAliasDefinedOutsideCurrentScope);
  const text = optional ? raw.replace(/ \| undefined$/, "") : raw;
  return { name, type: cut(text), ...(optional ? { optional } : {}), ...(await shapeOf(project, type, text, deep)) };
}

/** The props of the component named at a position, for the Edit props form (own first, then a package's). */
export function propShapes(root: string, file: string, line: number, col: number, rev?: string): Promise<{ props?: CodePropShape[]; error?: string }> {
  return serial(root, async () => {
    try {
      const { project, node } = await prepare(root, file, line, col, rev);
      const { checker } = project;
      let sym = await checker.getSymbolAtLocation(node as never);
      if (sym && sym.flags & SymbolFlags.Alias) sym = (await checker.getAliasedSymbol(sym)) ?? sym;
      if (!sym) return { error: "no component here" };
      const t = await checker.getTypeOfSymbol(sym);
      const sig = t && (await checker.getSignaturesOfType(t, sym.flags & SymbolFlags.Class ? SignatureKind.Construct : SignatureKind.Call))[0];
      const param = sig && (await sig.getParameters())[0];
      if (!param) return { props: [] };
      let pt = await checker.getTypeOfSymbol(param);
      if (pt) pt = (await checker.getNonNullableType(pt)) ?? pt;
      if (!pt) return { props: [] };
      const list = (await checker.getPropertiesOfType(pt)).slice(0, 400);
      const types = list.length ? await checker.getTypeOfSymbol([...list]) : [];
      const out = await Promise.all(
        list.map(async (p, i): Promise<CodePropShape> => {
          const ty = types[i];
          const optional = !!(p.flags & SymbolFlags.Optional);
          const raw = ty ? await checker.typeToString(ty, undefined, TypeFormatFlags.UseAliasDefinedOutsideCurrentScope) : "any";
          const text = optional ? raw.replace(/ \| undefined$/, "") : raw;
          const pkg = (p.declarations ?? []).every((d) => d.path.includes("/node_modules/")) ? ([...(p.declarations?.[0]?.path ?? "").matchAll(/node_modules\/((?:@[^/]+\/)?[^/]+)/g)].at(-1)?.[1] ?? "lib") : undefined;
          const docs = ((await checker.getDocumentationCommentOfSymbol(p).catch(() => "")) || "").split("\n")[0] || undefined;
          return { name: p.name, type: cut(text), ...(optional ? { optional } : {}), ...(docs ? { docs } : {}), ...(ty ? await shapeOf(project, ty, text) : { kind: "other" as const }), ...(pkg ? { from: pkg.replace(/^@types\//, "") } : {}) };
        }),
      );
      // every own prop; a package's (DOM attributes: hundreds) up to SHAPES_MAX
      const own = out.filter((p) => !p.from);
      return { props: [...own, ...out.filter((p) => p.from).slice(0, SHAPES_MAX)] };
    } catch (e) {
      return { error: (e as Error).message };
    }
  });
}

const KIND_NAMES: [number, string][] = [
  [SymbolFlags.Class, "class"],
  [SymbolFlags.Interface, "interface"],
  [SymbolFlags.TypeAlias, "type"],
  [SymbolFlags.Enum, "enum"],
  [SymbolFlags.EnumMember, "enum member"],
  [SymbolFlags.Function, "function"],
  [SymbolFlags.Method, "method"],
  [SymbolFlags.Property, "property"],
  [SymbolFlags.Module, "module"],
  [SymbolFlags.TypeParameter, "type parameter"],
  [SymbolFlags.BlockScopedVariable, "let"],
  [SymbolFlags.FunctionScopedVariable, "var"],
];

const HOVER_MAX = 1200;

/** The type and docs of the name at a position (the editor's hover). */
export function hoverInfo(root: string, file: string, line: number, col: number, rev?: string): Promise<CodeHover> {
  return serial(root, async () => {
    try {
      const { project, node } = await prepare(root, file, line, col, rev);
      const name = nameOf(node);
      if (!name) return {};
      let sym = await project.checker.getSymbolAtLocation(node as never);
      if (!sym) return { name };
      if (sym.flags & SymbolFlags.Alias) sym = (await project.checker.getAliasedSymbol(sym)) ?? sym;
      return { name, ...(await describeSymbol(project, sym, node)) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  });
}

/** What a symbol is, for a hover or a completion's docs: kind, type (at `node` when given), docs, tags. */
async function describeSymbol(project: Project, sym: TsSymbol, node?: TsNode): Promise<Omit<CodeHover, "name">> {
  const isType = !!(sym.flags & (SymbolFlags.Interface | SymbolFlags.TypeAlias | SymbolFlags.TypeParameter)) && !(sym.flags & SymbolFlags.Value);
  const t = isType ? await project.checker.getDeclaredTypeOfSymbol(sym) : node ? await project.checker.getTypeOfSymbolAtLocation(sym, node as never) : await project.checker.getTypeOfSymbol(sym);
  const type = t ? await project.checker.typeToString(t, undefined, TypeFormatFlags.NoTruncation | TypeFormatFlags.UseAliasDefinedOutsideCurrentScope) : undefined;
  // a `const` is block scoped too: told apart by its declaration's flags
  let kind = KIND_NAMES.find(([f]) => sym.flags & f)?.[1];
  if (kind === "let") {
    const decl = sym.valueDeclaration && ((await sym.valueDeclaration.resolve(project)) as unknown as TsNode | undefined);
    const list = decl?.parent as (TsNode & { flags?: number }) | undefined;
    if (list && typeof list.flags === "number" && list.flags & 2 /* NodeFlags.Const */) kind = "const";
  }
  if (kind === "var" || kind === "let") {
    // a parameter (or a name destructured from one) is a function-scoped variable too
    let d = sym.valueDeclaration && ((await sym.valueDeclaration.resolve(project)) as unknown as TsNode | undefined);
    while (d && (d.kind === SyntaxKind.BindingElement || d.kind === SyntaxKind.ObjectBindingPattern || d.kind === SyntaxKind.ArrayBindingPattern)) d = d.parent;
    if (d?.kind === SyntaxKind.Parameter) kind = "parameter";
  }
  const docs = (await project.checker.getDocumentationCommentOfSymbol(sym)) || undefined;
  const tags = (await project.checker.getJsDocTagsOfSymbol(sym)).map((x) => ({ name: x.name, ...(x.text ? { text: x.text } : {}) }));
  return { kind, type: type && type.length > HOVER_MAX ? `${type.slice(0, HOVER_MAX - 1)}…` : type, docs, ...(tags.length ? { tags } : {}) };
}

/**
 * The file a module path names, as TypeScript resolves it (tsconfig `paths`, package `imports`,
 * relative); a path it only knows through a wildcard declaration (`*.module.css`), or not at all,
 * is looked up on disk beside the importing file. Not a module path: nothing.
 */
async function moduleFile(root: string, project: Project, node: TsNode, from: string): Promise<CodeLocation[]> {
  const p = node.parent;
  const isSpecifier =
    p && (p.kind === SyntaxKind.ImportDeclaration || p.kind === SyntaxKind.ExportDeclaration || p.kind === SyntaxKind.ExternalModuleReference || p.kind === SyntaxKind.CallExpression || p.kind === SyntaxKind.LiteralType);
  if (!isSpecifier) return [];
  const spec = (node as TsNode & { text?: string }).text ?? "";
  const sym = await project.checker.getSymbolAtLocation(node as never).catch(() => undefined);
  for (const d of sym?.declarations ?? []) {
    const decl = (await d.resolve(project)) as unknown as TsNode | undefined;
    // a file, not `declare module "*.css"`
    if (decl?.kind === SyntaxKind.SourceFile) return [locate(root, d.path, 0, 0)];
  }
  if (spec.startsWith(".")) {
    const target = resolve(join(from, ".."), spec);
    try {
      if (statSync(target).isFile()) return [locate(root, target, 0, 0)];
    } catch {
      // not on disk
    }
  }
  return [];
}

/** Where the type of the name at a position is declared (`user` → `interface User`). */
export function findTypeDefinition(root: string, file: string, line: number, col: number, rev?: string): Promise<CodeNavAnswer> {
  return serial(root, async () => {
    try {
      const { project, node } = await prepare(root, file, line, col, rev);
      const name = nameOf(node);
      if (!name) return { locations: [] };
      const t = await project.checker.getTypeAtLocation(node as never);
      // `User | null` → User; then `User[]`, `Promise<User>`: the type arguments when the outer one is a library's
      const outer = await project.checker.getNonNullableType(t);
      const members = outer.isUnionType() ? ((await outer.getTypes()) ?? [outer]) : [outer];
      const candidates = [...members];
      for (const m of members) if (m.isTypeReference()) for (const arg of await project.checker.getTypeArguments(m as never).catch(() => [] as never[])) candidates.push(arg as typeof t);
      const locations: CodeLocation[] = [];
      for (const c of candidates) {
        const sym = (await c.getAliasSymbol()) ?? (await c.getSymbol());
        for (const d of sym?.declarations ?? []) {
          const decl = (await d.resolve(project)) as unknown as TsNode | undefined;
          const declSf = decl && (await sourceFileOf(project, d.path));
          if (!decl || !declSf) continue;
          const target = (getNameOfDeclaration(decl as never) as unknown as TsNode | undefined) ?? decl;
          const [start, end] = span(target, declSf);
          locations.push(locate(root, d.path, start, end));
        }
      }
      // the project's own first; a library's only when there's nothing else
      if (locations.some((l) => !l.outside)) locations.splice(0, locations.length, ...locations.filter((l) => !l.outside));
      return { name, locations: locations.filter((l, i) => locations.findIndex((o) => o.file === l.file && o.line === l.line && o.col === l.col) === i) };
    } catch (e) {
      return { locations: [], error: (e as Error).message };
    }
  });
}

/** A problem TypeScript reports in a file (errors and warnings; suggestions left out). */
export interface CodeProblem {
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  message: string;
  code: number;
  severity: "error" | "warning";
}

type TsDiagnostic = { startPosition?: { line: number; character: number }; endPosition?: { line: number; character: number }; code: number; category: number; text: string; messageChain?: TsDiagnostic[]; reportsUnnecessary?: boolean; reportsDeprecated?: boolean };

const HINTS_MAX = 300;

/** Code TypeScript only hints at: unused (faded), deprecated (struck through). Not a problem. */
export interface CodeHint {
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  message: string;
  code: number;
  tag: "unused" | "deprecated";
}

/**
 * What the checker knows about a name that its spelling doesn't tell (drawn over the editor's
 * colours): a parameter, a type parameter, a module-level variable (not a function), where it's
 * declared and wherever it's used.
 */
export interface CodeSemantic {
  line: number;
  col: number;
  len: number;
  kind: "param" | "tparam" | "global";
}

const SEMANTIC_MAX = 6000;

type AstNode = TsNode & { name?: AstNode; initializer?: AstNode; declarationList?: { declarations?: AstNode[] }; elements?: AstNode[]; tagName?: AstNode };

const FUNCTION_KINDS = new Set<number>([SyntaxKind.ArrowFunction, SyntaxKind.FunctionExpression]);
const JSX_TAG_PARENTS = new Set<number>([SyntaxKind.JsxOpeningElement, SyntaxKind.JsxSelfClosingElement, SyntaxKind.JsxClosingElement]);

/** The identifiers a binding name declares (`a`, `{ a, b: [c] }`). */
function bindingNames(n: AstNode | undefined, out: AstNode[]) {
  if (!n) return;
  if (n.kind === SyntaxKind.Identifier) out.push(n);
  else if (n.kind === SyntaxKind.ObjectBindingPattern || n.kind === SyntaxKind.ArrayBindingPattern) for (const e of n.elements ?? []) bindingNames(e.name, out);
}

/** A file's parameters, type parameters and module-level variables, declared and used (one checker call). */
async function semanticTokens(project: Project, sf: TsNode, path: string): Promise<CodeSemantic[]> {
  const ids: AstNode[] = [];
  const decl = { param: [] as AstNode[], tparam: [] as AstNode[], global: [] as AstNode[] };
  // module level: `const x = …` / `let` / `var`, unless it holds a function (that's a function's colour)
  sf.forEachChild((st) => {
    const s = st as AstNode;
    if (s.kind !== SyntaxKind.VariableStatement) return undefined;
    for (const d of s.declarationList?.declarations ?? []) if (!d.initializer || !FUNCTION_KINDS.has(d.initializer.kind)) bindingNames(d.name, decl.global);
    return undefined;
  });
  const visit = (n: TsNode): undefined => {
    if (ids.length >= SEMANTIC_MAX) return undefined;
    const a = n as AstNode;
    if (a.kind === SyntaxKind.Identifier) ids.push(a);
    else if (a.kind === SyntaxKind.Parameter) bindingNames(a.name, decl.param);
    else if (a.kind === SyntaxKind.TypeParameter && a.name) decl.tparam.push(a.name);
    n.forEachChild(visit);
    return undefined;
  };
  sf.forEachChild(visit);
  if (!ids.length) return [];
  const syms = await project.checker.getSymbolAtLocation(ids as never[]);
  const symOf = new Map<AstNode, TsSymbol | undefined>(ids.map((n, i) => [n, syms[i]]));
  const kindOf = new Map<number, CodeSemantic["kind"]>();
  for (const k of ["global", "tparam", "param"] as const)
    for (const n of decl[k]) {
      const sym = symOf.get(n);
      if (sym) kindOf.set(sym.id, k);
    }
  if (!kindOf.size) return [];
  const { starts } = fileText(path);
  const out: CodeSemantic[] = [];
  for (const n of ids) {
    const sym = symOf.get(n);
    const kind = sym && kindOf.get(sym.id);
    if (!kind) continue;
    // a JSX tag keeps the component's colour
    if (kind === "global" && n.parent && JSX_TAG_PARENTS.has(n.parent.kind) && (n.parent as AstNode).tagName === n) continue;
    const [from, to] = span(n, sf);
    const line = lineAt(starts, from);
    out.push({ line: line + 1, col: from - starts[line]!, len: to - from, kind });
  }
  return out;
}

const chainText = (d: TsDiagnostic, depth = 0): string => [`${"  ".repeat(depth)}${d.text}`, ...(d.messageChain ?? []).map((c) => chainText(c, depth + 1))].join("\n");

/** The file's errors and warnings (syntax and types), as the editor's squiggles. */
export function fileProblems(root: string, file: string, rev?: string): Promise<{ problems: CodeProblem[]; hints?: CodeHint[]; semantic?: CodeSemantic[]; error?: string }> {
  return serial(root, async () => {
    try {
      const { project, path, sf } = await prepare(root, file, 1, 0, rev);
      const all = [...(await project.program.getSyntacticDiagnostics(path)), ...(await project.program.getSemanticDiagnostics(path))] as unknown as TsDiagnostic[];
      const problems: CodeProblem[] = [];
      for (const d of all) {
        if (!d.startPosition || (d.category !== 0 && d.category !== 1)) continue;
        const end = d.endPosition ?? d.startPosition;
        problems.push({
          line: d.startPosition.line + 1,
          col: d.startPosition.character,
          endLine: end.line + 1,
          endCol: end.character,
          message: chainText(d),
          code: d.code,
          severity: d.category === 1 ? "error" : "warning",
        });
      }
      problems.sort((a, b) => a.line - b.line || a.col - b.col);
      // unused names and imports, deprecated APIs: drawn faded / struck through
      const hints: CodeHint[] = [];
      for (const d of ((await project.program.getSuggestionDiagnostics(path).catch(() => [])) as unknown as TsDiagnostic[])) {
        if (!d.startPosition || (!d.reportsUnnecessary && !d.reportsDeprecated)) continue;
        // (a generated file can have thousands: the first are enough)
        if (hints.length >= HINTS_MAX) break;
        const end = d.endPosition ?? d.startPosition;
        hints.push({ line: d.startPosition.line + 1, col: d.startPosition.character, endLine: end.line + 1, endCol: end.character, message: chainText(d), code: d.code, tag: d.reportsDeprecated ? "deprecated" : "unused" });
      }
      // the checker's colours: parameters, type parameters, module-level variables
      const semantic = await semanticTokens(project, sf, path).catch(() => []);
      return { problems, ...(hints.length ? { hints } : {}), ...(semantic.length ? { semantic } : {}) };
    } catch (e) {
      return { problems: [], error: (e as Error).message };
    }
  });
}

const SEARCH_MAX = 2000;
const FILES_LIST_MAX = 2000;
const SEARCH_FILE_MAX = 1_000_000;
const SKIP_DIRS = new Set(["node_modules", ".git", ".explorer", "dist", "build", ".next", "out", "coverage", ".turbo"]);

/** The project's files: git's (tracked and untracked, ignored left out), else a walk past the usual build folders. */
export async function projectFiles(root: string): Promise<string[]> {
  try {
    const { stdout } = await promisify(execFile)("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
    const files = stdout.split("\0").filter(Boolean);
    if (files.length) return files.filter((f) => !f.split("/").some((part) => SKIP_DIRS.has(part)));
  } catch {
    // not a repo: walk it
  }
  const out: string[] = [];
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && (!e.name.startsWith(".") || e.name === CONTRACTS_DIR)) walk(join(dir, e.name), rel ? `${rel}/${e.name}` : e.name);
      } else if (e.isFile()) out.push(rel ? `${rel}/${e.name}` : e.name);
      if (out.length > 50_000) return;
    }
  };
  walk(root, "");
  return out;
}

/** The images `/api/code/raw` serves, by extension, with their type. */
const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml", ico: "image/x-icon", bmp: "image/bmp" };
const RAW_MAX = 20 * 1024 * 1024;

/**
 * A file's bytes, served as is, with the headers that keep it inert: no sniffing, and a sandboxing
 * CSP (an SVG opened on its own runs no script on the app's origin).
 */
export interface RawFile {
  bytes: Uint8Array;
  type: string;
  headers: Record<string, string>;
}

/**
 * An image of the project (by extension: png, jpg, gif, webp, avif, svg, ico, bmp), from the working
 * tree or a commit (`rev`): only inside the project (its real path too), never `.git` or a
 * credential folder, at most 20 MB.
 */
export async function rawImage(root: string, file: string, rev?: string): Promise<RawFile | { status: number; error: string }> {
  if (!file || isAbsolute(file) || file.includes("\0") || file.split(/[\\/]/).includes("..")) return { status: 400, error: appSent("file", "inside the project") };
  if (!isOpenableFile(file)) return { status: 403, error: "Not a file the code view opens" };
  const type = IMAGE_TYPES[file.slice(file.lastIndexOf(".") + 1).toLowerCase()];
  if (!type) return { status: 415, error: "Not an image" };
  const headers = { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "Cache-Control": "no-cache" };
  try {
    let bytes: Uint8Array;
    if (rev) {
      const { stdout } = await promisify(execFile)("git", ["show", `${rev}:./${file.split(sep).join("/")}`], { cwd: root, encoding: "buffer", maxBuffer: RAW_MAX + 1 });
      bytes = stdout;
    } else {
      const real = realpathSync(join(root, file));
      const rel = relative(realpathSync(root), real);
      if (!rel || !isOpenableFile(rel) || rel.startsWith("..") || isAbsolute(rel)) return { status: 403, error: "Outside the project folder" };
      const st = statSync(real);
      if (!st.isFile()) return { status: 404, error: "Not a file" };
      if (st.size > RAW_MAX) return { status: 413, error: "Too large" };
      bytes = readFileSync(real);
    }
    return { bytes, type, headers };
  } catch {
    return { status: 404, error: "Not found" };
  }
}

const TREE_MAX = 20_000;
const DIR_MAX = 5_000;

export interface TreeFiles {
  files: string[];
  /** Files .gitignore ignores (listed one by one where git does: not inside an ignored folder). */
  ignoredFiles: string[];
  /** Ignored folders (node_modules, .next, the app's own .explorer), listed whole: their contents load when opened (`/api/code/dir`). */
  ignoredDirs: string[];
  truncated?: boolean;
}

/**
 * Every file of the project for the file tree: git's (tracked and untracked), then what .gitignore
 * ignores (files, and folders whole: node_modules isn't walked); or a commit's (`rev`); outside a
 * repository, a walk past the usual build folders (`SKIP_DIRS`, listed whole as ignored), dotfiles
 * listed. Never `.git` itself; the app's own `.explorer` is an ignored folder.
 */
export async function treeFiles(root: string, rev?: string): Promise<TreeFiles> {
  const run = async (args: string[]) => (await promisify(execFile)("git", args, { cwd: root, maxBuffer: 64 * 1024 * 1024 })).stdout.split("\0").filter(Boolean);
  const explorer = !rev && existsSync(join(root, ".explorer")) ? [".explorer"] : [];
  const done = (files: string[], ignoredFiles: string[], ignoredDirs: string[]): TreeFiles => ({
    files: files.slice(0, TREE_MAX),
    ignoredFiles: ignoredFiles.slice(0, TREE_MAX),
    ignoredDirs: [...new Set([...ignoredDirs, ...explorer])],
    ...(files.length > TREE_MAX || ignoredFiles.length > TREE_MAX ? { truncated: true } : {}),
  });
  const own = (f: string) => !f.startsWith(".explorer/") && f !== ".explorer/";
  try {
    if (rev) return done((await run(["ls-tree", "-r", "--name-only", "-z", rev])).filter(own), [], []);
    // (deleted but still tracked: listed by ls-files, gone from the disk)
    const files = [...new Set(await run(["ls-files", "-co", "--exclude-standard", "-z"]))].filter((f) => own(f) && existsSync(join(root, f)));
    if (files.length) {
      const ignored = (await run(["ls-files", "-oi", "--exclude-standard", "--directory", "-z"]).catch(() => [] as string[])).filter(own);
      return done(
        files,
        ignored.filter((f) => !f.endsWith("/")),
        ignored.filter((f) => f.endsWith("/")).map((f) => f.slice(0, -1)),
      );
    }
  } catch {
    // not a repo: walk it
  }
  const out: string[] = [];
  const skipped: string[] = [];
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (out.length > TREE_MAX) return;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (e.name === ".git") continue;
        if (SKIP_DIRS.has(e.name)) skipped.push(path);
        else walk(join(dir, e.name), path);
      } else if (e.isFile()) out.push(path);
    }
  };
  walk(root, "");
  return done(out, [], skipped);
}

const IGNORED_MAX = 10_000;
/** Ignored folders nobody looks for a file in: installed packages, a tool's cache. Quick open leaves their contents out. */
const NOT_SEARCHED = new Set(["node_modules", "bower_components", ".pnpm-store", ".yarn", ".git", ".explorer", ".next", ".nuxt", ".output", ".svelte-kit", ".angular", ".turbo", ".cache", ".parcel-cache", ".vite", ".gradle", ".venv", "venv", "__pycache__"]);

/**
 * The files .gitignore ignores, for quick open: `.env.local`, and what's inside ignored folders
 * (generated code, `dist`), the ones nearest the root first. Left out: `NOT_SEARCHED` folders, and a
 * checkout of its own inside the project (a worktree kept in an ignored folder: every file twice).
 */
export async function ignoredFiles(root: string, signal?: AbortSignal): Promise<{ files: string[]; truncated?: boolean }> {
  const { ignoredFiles: single, ignoredDirs } = await treeFiles(root);
  const searched = (path: string) => isOpenableFile(path) && !path.split("/").some((part) => NOT_SEARCHED.has(part));
  // (git lists a link to a folder as a file: a worktree's `node_modules` linked to the main one's)
  const files = single.filter((f) => searched(f) && !lstatSync(join(root, f), { throwIfNoEntry: false })?.isSymbolicLink());
  const dirs = ignoredDirs.filter(searched);
  for (let i = 0; i < dirs.length && files.length <= IGNORED_MAX && !signal?.aborted; i++) {
    const dir = dirs[i]!;
    const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(() => []);
    if (entries.some((e) => e.name === ".git")) continue;
    for (const e of entries) {
      const path = `${dir}/${e.name}`;
      if (!searched(path)) continue;
      if (e.isDirectory()) dirs.push(path);
      else if (e.isFile()) files.push(path);
    }
  }
  return { files: files.slice(0, IGNORED_MAX), ...(files.length > IGNORED_MAX ? { truncated: true } : {}) };
}

/**
 * One level of a project folder (an ignored one the tree opens: node_modules, build output): its
 * files and folders by name. Only inside the project (its real path too), never `.git` or a
 * credential folder.
 */
export function listDir(root: string, dir: string): { files: string[]; dirs: string[]; truncated?: boolean } | { error: string } {
  if (!dir || isAbsolute(dir) || dir.split(/[\\/]/).includes("..")) return { error: appSent("dir", "a folder inside the project") };
  if (!isOpenableFile(dir)) return { error: "Not a folder the tree opens" };
  try {
    const realRoot = realpathSync(root);
    const real = realpathSync(join(root, dir));
    const rel = relative(realRoot, real);
    if (!rel || !isOpenableFile(rel) || rel.startsWith("..") || isAbsolute(rel)) return { error: "Outside the project folder" };
    const files: string[] = [];
    const dirs: string[] = [];
    const entries = readdirSync(real, { withFileTypes: true });
    for (const e of entries.slice(0, DIR_MAX)) {
      if (e.name === ".git") continue;
      // (a link: what it points to, when that's a folder)
      const isDir = e.isDirectory() || (e.isSymbolicLink() && (() => {
        try {
          return statSync(join(real, e.name)).isDirectory();
        } catch {
          return false;
        }
      })());
      (isDir ? dirs : files).push(e.name);
    }
    return { files: files.sort(), dirs: dirs.sort(), ...(entries.length > DIR_MAX ? { truncated: true } : {}) };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export interface SearchOptions {
  regex?: boolean;
  caseSensitive?: boolean;
  word?: boolean;
  /** Only paths containing this (a folder, an extension). */
  include?: string;
}

// No query or file contents become source code. Isolate the regexp engine so the
// request can be cancelled even while it is matching a single long line.
const searchProgram = String.raw`
  const { parentPort } = require("node:worker_threads");
  parentPort.on("message", ({ batch, source, flags, limit }) => {
    const found = [];
    const re = new RegExp(source, flags);
    for (const [file, text] of batch) {
      const lines = text.split("\n");
      for (let i=0; i<lines.length; i++) {
        const line = lines[i].replace(/\r$/, "");
        re.lastIndex = 0;
        for (let m = re.exec(line); m; m = re.exec(line)) {
          if (!m[0]) { re.lastIndex++; continue; }
          found.push({ file, line: i+1, col: m.index, endCol: m.index+m[0].length, text: line.slice(0,400) });
          if (found.length >= limit) return parentPort.postMessage(found);
        }
      }
    }
    parentPort.postMessage(found);
  });
`;
let searches = 0;

/** Find in files: every match of `query` in the project's text files (capped at SEARCH_MAX). */
export async function searchFiles(root: string, query: string, opts: SearchOptions = {}, signal?: AbortSignal): Promise<{ locations: CodeLocation[]; truncated?: boolean; error?: string }> {
  if (!query) return { locations: [] };
  let re: RegExp;
  try {
    const src = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    re = new RegExp(opts.word ? `\\b(?:${src})\\b` : src, opts.caseSensitive ? "g" : "gi");
  } catch (e) {
    return { locations: [], error: `Not a valid regular expression: ${(e as Error).message}` };
  }
  const locations: CodeLocation[] = [];
  if (signal?.aborted) return { locations, error: "Search cancelled" };
  if (searches >= 4) return { locations, error: "Too many searches. Please retry." };
  const worker = new SearchWorker(searchProgram, { eval: true });
  searches++;
  const deadline = Date.now() + 8_000;
  let batch: [string, string][] = [];
  let bytes = 0;
  let failure: Error | undefined;
  const fail = (error: Error) => { failure = error; };
  worker.on("error", fail);
  const flush = async () => {
    signal?.throwIfAborted();
    if (!batch.length) return;
    if (failure) throw failure;
    const matches = await new Promise<CodeLocation[]>((ok,no) => {
      const timer = setTimeout(() => finish(undefined, new Error("Search timed out. Narrow the search.")), Math.max(0, deadline - Date.now()));
      const abort = () => finish(undefined, new Error("Search cancelled"));
      signal?.addEventListener("abort", abort, { once: true });
      const result = (m: CodeLocation[]) => finish(m);
      const error = (e: Error) => finish(undefined,e);
      function finish(m?: CodeLocation[], e?: Error) {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        worker.off("error", error);
        worker.off("message", result);
        if (e) no(e);
        else ok(m ?? []);
      }
      worker.once("error", error);
      worker.once("message", result);
      worker.postMessage({ batch, source: re.source, flags: re.flags, limit: SEARCH_MAX - locations.length });
    });
    batch = [];
    bytes = 0;
    locations.push(...matches);
  };
  try {
    const base = resolve(root);
    for (const rel of await projectFiles(base)) {
      signal?.throwIfAborted();
      if (Date.now() >= deadline) return { locations, truncated: true };
      if (opts.include && !rel.includes(opts.include)) continue;
      try {
        const path = projectFile(base, rel);
        const size = statSync(path).size;
        if (size > SEARCH_FILE_MAX) continue;
        const text = readFileSync(path, "utf8");
        if (text.includes("\0")) continue;
        bytes += size;
        batch.push([rel,text]);
      } catch { continue; }
      if (batch.length >= 100 || bytes >= 1024*1024) await flush();
      if (locations.length >= SEARCH_MAX) return { locations, truncated: true };
    }
    await flush();
    return { locations, ...(locations.length >= SEARCH_MAX ? { truncated: true } : {}) };
  } catch (e) {
    return { locations, error: (e as Error).message };
  } finally {
    searches--;
    void worker.terminate();
  }
}

// ---- go to implementation -------------------------------------------------------------------

const CLASS_LIKE = new Set<number>([SyntaxKind.ClassDeclaration, SyntaxKind.ClassExpression, SyntaxKind.InterfaceDeclaration]);

/**
 * Go to implementation: for an interface, a type or a class, what implements or extends it (classes
 * and interfaces by their heritage, objects declared or `satisfies`-checked as it); for a member of
 * one, the members of the same name in those; anything else (a function, a variable) has one
 * implementation, its declaration. The checker's API has no implementation search, so it's built on
 * its references.
 */
export function findImplementations(root: string, file: string, line: number, col: number, rev?: string): Promise<CodeNavAnswer> {
  return serial(root, async () => {
    try {
      const { project, node, offset } = await prepare(root, file, line, col, rev);
      const name = nameOf(node);
      if (!name) return { locations: [] };
      let sym = await project.checker.getSymbolAtLocation(node as never);
      if (sym && sym.flags & SymbolFlags.Alias) sym = (await project.checker.getAliasedSymbol(sym)) ?? sym;
      if (!sym) return { name, locations: [] };
      const isTypeLike = !!(sym.flags & (SymbolFlags.Interface | SymbolFlags.Class | SymbolFlags.TypeAlias));
      const isMember = !!(sym.flags & (SymbolFlags.Method | SymbolFlags.Property)) && !!(await project.checker.getParentOfSymbol(sym));
      const declarationsOf = async (target: typeof sym) => {
        const out: CodeLocation[] = [];
        for (const d of target!.declarations) {
          const decl = (await d.resolve(project)) as unknown as TsNode | undefined;
          const declSf = decl && (await sourceFileOf(project, d.path));
          if (!decl || !declSf) continue;
          const nameNode = (getNameOfDeclaration(decl as never) as unknown as TsNode | undefined) ?? decl;
          out.push(locate(root, d.path, ...span(nameNode, declSf)));
        }
        return out;
      };
      if (!isTypeLike && !isMember) return { name, locations: await declarationsOf(sym) };

      // the type whose implementations are looked for: the symbol, or a member's owner
      const owner = isMember ? (await project.checker.getParentOfSymbol(sym))! : sym;
      const ownerDecl = owner.declarations[0];
      const ownerNode = ownerDecl && ((await ownerDecl.resolve(project)) as unknown as TsNode | undefined);
      const ownerName = ownerNode && ((getNameOfDeclaration(ownerNode as never) as unknown as TsNode | undefined) ?? undefined);
      if (!ownerNode || !ownerName || !ownerDecl) return { name, locations: await declarationsOf(sym) };
      const ownerSf = await sourceFileOf(project, ownerDecl.path);
      const entries = await project.languageService.getReferencedSymbolsForNode(ownerName as never, span(ownerName, ownerSf!)[0]);
      const locations: CodeLocation[] = [];
      const seen = new Set<string>();
      const add = (path: string, n: TsNode, nSf: TsNode) => {
        const [start, end] = span(n, nSf);
        const key = `${path}:${start}`;
        if (seen.has(key)) return;
        seen.add(key);
        locations.push(locate(root, path, start, end));
      };
      for (const entry of entries) {
        for (const h of entry.references) {
          const ref = (await h.resolve(project)) as unknown as TsNode | undefined;
          const refSf = ref && (await sourceFileOf(project, h.path));
          if (!ref || !refSf) continue;
          let p = ref.parent;
          // `implements Foo` / `extends Foo<T>` → the class or interface (TypeScript 7 parses the
          // heritage as a type reference, 5 as an expression with type arguments)
          const heritage = (p?.kind === SyntaxKind.ExpressionWithTypeArguments || p?.kind === SyntaxKind.TypeReference) && p.parent?.kind === SyntaxKind.HeritageClause;
          if (heritage && p!.parent!.parent && CLASS_LIKE.has(p!.parent!.parent.kind)) {
            const impl: TsNode = p!.parent!.parent!;
            if (isMember) {
              // the member of the same name in it
              let member: TsNode | undefined;
              impl.forEachChild((c) => {
                const n = getNameOfDeclaration(c as never) as unknown as TsNode | undefined;
                if (n && nameOf(n) === sym!.name) member = n;
                return undefined;
              });
              if (member) add(h.path, member, refSf);
            } else {
              const implName = getNameOfDeclaration(impl as never) as unknown as TsNode | undefined;
              add(h.path, implName ?? impl, refSf);
            }
            continue;
          }
          // `const x: Foo = …`, `… satisfies Foo`: that object
          if (p?.kind === SyntaxKind.TypeReference && p.parent?.kind !== SyntaxKind.HeritageClause) {
            const holder = p.parent;
            if (holder?.kind === SyntaxKind.VariableDeclaration && !isMember) {
              const varName = getNameOfDeclaration(holder as never) as unknown as TsNode | undefined;
              if (varName) add(h.path, varName, refSf);
            } else if (holder?.kind === SyntaxKind.SatisfiesExpression && !isMember) add(h.path, holder, refSf);
          }
        }
      }
      void offset;
      // nothing implements it: its own declaration (a class is its own implementation)
      if (!locations.length) return { name, locations: await declarationsOf(sym) };
      return { name, locations };
    } catch (e) {
      return { locations: [], error: (e as Error).message };
    }
  });
}

// ---- rename -----------------------------------------------------------------------------------

const IDENT_RE = /^[A-Za-z_$][\w$]*$/;
const RESERVED = new Set("break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await".split(" "));

export interface RenameEdit {
  file: string;
  line: number;
  col: number;
  endCol: number;
  /** The line as it is, and the text replacing [col, endCol). */
  text: string;
  insert: string;
}

export interface RenamePlan {
  name?: string;
  edits: RenameEdit[];
  /** Why it can't be renamed (a library's, a keyword, not a name). */
  refused?: string;
  /** Written: how many places in how many files. */
  applied?: { places: number; files: number };
  error?: string;
}

/**
 * Rename the name at a position everywhere TypeScript finds it (imports and re-exports too). A
 * shorthand property `{ value }` keeps its key (`{ value: renamed }`), or its value when the
 * property itself is renamed. `apply`: write the files (each once, atomically), else only the plan.
 * Only names declared inside the project folder (never node_modules) can be renamed.
 */
export function renameSymbol(root: string, file: string, line: number, col: number, newName: string, apply: boolean, rev?: string): Promise<RenamePlan> {
  return serial(root, async () => {
    try {
      if (!IDENT_RE.test(newName) || RESERVED.has(newName)) return { edits: [], refused: `"${newName}" isn't a valid name` };
      const s = sessionFor(root);
      const { project, node, offset } = await prepare(root, file, line, col, rev);
      const name = nameOf(node);
      if (!name) return { edits: [], refused: "Put the caret on a name to rename it" };
      let sym = await project.checker.getSymbolAtLocation(node as never);
      const local = sym;
      if (sym && sym.flags & SymbolFlags.Alias) sym = (await project.checker.getAliasedSymbol(sym)) ?? sym;
      if (!sym) return { name, edits: [], refused: `TypeScript doesn't know what ${name} is` };
      for (const d of sym.declarations) {
        if (inProject(root, d.path) === undefined) return { name, edits: [], refused: `${name} is declared outside the project (a library's or TypeScript's own types): it can't be renamed here` };
      }
      void local;
      const renamingProperty = !!(sym.flags & SymbolFlags.Property);
      let entries = await project.languageService.getReferencedSymbolsForNode(node as never, offset);
      // a local taken from an object (`const { value } = …`, `({ value }) =>`): only the local is
      // renamed (`{ value: renamed }`), not the property it was read from
      const decl0 = sym.declarations[0];
      const declNode = decl0 && ((await decl0.resolve(project)) as unknown as (TsNode & { propertyName?: unknown }) | undefined);
      if (declNode?.kind === SyntaxKind.BindingElement && !declNode.propertyName && !renamingProperty) {
        const own = [];
        for (const e of entries) {
          const def = (await e.definition.resolve(project)) as unknown as TsNode | undefined;
          if (e.definition.path === decl0!.path && def && (def === declNode || def.parent === declNode || (def.pos === declNode.pos && def.end === declNode.end))) own.push(e);
        }
        if (own.length) entries = own;
      }
      const edits: RenameEdit[] = [];
      const seen = new Set<string>();
      for (const entry of entries) {
        for (const h of entry.references) {
          const ref = (await h.resolve(project)) as unknown as TsNode | undefined;
          const refSf = ref && (await sourceFileOf(project, h.path));
          if (!ref || !refSf || nameOf(ref) !== name) continue;
          if (inProject(root, h.path) === undefined) continue;
          const [start, end] = span(ref, refSf);
          const key = `${h.path}:${start}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const loc = locate(root, h.path, start, end);
          const shorthand = ref.parent?.kind === SyntaxKind.ShorthandPropertyAssignment || (ref.parent?.kind === SyntaxKind.BindingElement && !(ref.parent as TsNode & { propertyName?: unknown }).propertyName && ref.parent.parent?.kind === SyntaxKind.ObjectBindingPattern);
          const insert = shorthand ? (renamingProperty ? `${newName}: ${name}` : `${name}: ${newName}`) : newName;
          edits.push({ file: loc.file, line: loc.line, col: loc.col, endCol: loc.endCol, text: loc.text, insert });
        }
      }
      edits.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col);
      if (!apply) return { name, edits };
      // write: per file, from the end so earlier offsets hold; the file must still read as planned
      const byFile = new Map<string, RenameEdit[]>();
      for (const e of edits) byFile.set(e.file, [...(byFile.get(e.file) ?? []), e]);
      for (const [rel, list] of byFile) {
        const path = projectFile(root, rel, true);
        const text = readFileSync(path, "utf8");
        const starts = lineStarts(text);
        let out = text;
        for (const e of [...list].sort((a, b) => b.line - a.line || b.col - a.col)) {
          const at = starts[e.line - 1]! + e.col;
          if (out.slice(at, at + (e.endCol - e.col)) !== name) throw new Error(`${rel} changed since it was read: open it again and retry`);
          out = out.slice(0, at) + e.insert + out.slice(at + (e.endCol - e.col));
        }
        atomicText(path, out);
        byHand(path);
      }
      // the checker reads the files again on the next question
      texts.clear();
      if (s.snapshot) s.snapshot = await s.snapshot.update({ fileNotifications: { changed: [...byFile.keys()].map((f) => join(root, f)) } });
      s.rev = undefined; // and everything again on the next question: the watcher's snapshot follows
      return { name, edits, applied: { places: edits.length, files: byFile.size } };
    } catch (e) {
      return { edits: [], error: (e as Error).message };
    }
  });
}

/** One handler for `/api/code/*` in both servers: an operation at a position, a file's problems, or a search. */
export async function codeRequest(op: string, q: URLSearchParams, method = "GET", body?: unknown, signal?: AbortSignal): Promise<{ status: number; body: unknown; raw?: RawFile }> {
  const root = q.get("path");
  if (op === "raw") {
    // an image of the project, as bytes (the Markdown preview's relative images)
    const file = q.get("file") ?? "";
    if (!root) return { status: 400, body: { error: "path is required" } };
    const rev = q.get("rev");
    if (rev && !/^[0-9a-f]{40,64}$/.test(rev)) return { status: 400, body: { error: appSent("rev", "a commit sha") } };
    const r = await rawImage(resolve(root), file, rev ?? undefined);
    return "error" in r ? { status: r.status, body: { error: r.error } } : { status: 200, body: undefined, raw: r };
  }
  if (op === "buffer" || op === "save") {
    // the editor's text: a JSON body, POST only
    if (method !== "POST") return { status: 405, body: { error: "POST only" } };
    const b = (body ?? {}) as { path?: unknown; file?: unknown; text?: unknown; expected?: unknown };
    if (typeof b.path !== "string" || typeof b.file !== "string" || !b.file || b.file.split(/[\\/]/).includes("..") || isAbsolute(b.file)) return { status: 400, body: { error: "path and a file inside it are required" } };
    // (any project file edits, as text; never git's own store or a credential folder)
    if (!isOpenableFile(b.file)) return { status: 403, body: { error: "Not a file the code view edits" } };
    if (b.text !== null && typeof b.text !== "string") return { status: 400, body: { error: appSent("text", "a string (or null for a buffer)") } };
    if (op === "buffer") {
      setBuffer(resolve(b.path), b.file, b.text as string | null);
      return { status: 200, body: { ok: true } };
    }
    if (typeof b.text !== "string") return { status: 400, body: { error: "text is required" } };
    const r = saveFile(b.path, b.file, b.text, typeof b.expected === "string" ? b.expected : undefined);
    return { status: r.conflict ? 409 : r.error ? 500 : 200, body: r };
  }
  if (op === "delete") {
    if (method !== "POST") return { status: 405, body: { error: "POST only" } };
    const b = (body ?? {}) as { path?: unknown; file?: unknown };
    if (typeof b.path !== "string" || typeof b.file !== "string" || !b.file || b.file.split(/[\\/]/).includes("..") || isAbsolute(b.file)) return { status: 400, body: { error: "path and a file inside it are required" } };
    const r = deleteFile(b.path, b.file);
    return { status: r.error ? 400 : 200, body: r };
  }
  if (op === "file") {
    // the file tree's actions: new file / folder, rename, copy, delete (POST only)
    if (method !== "POST") return { status: 405, body: { error: "POST only" } };
    const b = (body ?? {}) as { path?: unknown; action?: unknown; file?: unknown; to?: unknown; from?: unknown };
    if (typeof b.path !== "string" || !FILE_ACTIONS.includes(b.action as FileAction)) return { status: 400, body: { error: "path and an action are required" } };
    if (b.from !== undefined && (typeof b.from !== "string" || !b.from)) return { status: 400, body: { error: appSent("from", "a project folder") } };
    const r = fileAction(b.path, b.action as FileAction, b.file, b.to, b.from === undefined ? {} : { from: b.from });
    return { status: r.ok ? 200 : 400, body: r };
  }
  if (op === "formatter" || op === "format") {
    // the project's formatter: which one and its indentation (GET); a text linted (safe fixes) and formatted with it (POST)
    const b = (op === "format" ? (body ?? {}) : { path: root, file: q.get("file") }) as { path?: unknown; file?: unknown; text?: unknown };
    if (op === "format" && method !== "POST") return { status: 405, body: { error: "POST only" } };
    if (typeof b.path !== "string" || typeof b.file !== "string" || !b.file || b.file.split(/[\\/]/).includes("..") || isAbsolute(b.file)) return { status: 400, body: { error: "path and a file inside it are required" } };
    let abs: string;
    try { abs = projectFile(b.path, b.file, true); }
    catch { return { status: 403, body: { error: "Not a project file" } }; }
    if (op === "formatter") return { status: 200, body: formatterFor(b.path, abs) };
    if (typeof b.text !== "string") return { status: 400, body: { error: "text is required" } };
    return { status: 200, body: await formatText(b.path, abs, b.text) };
  }
  if (op === "rename") {
    // a preview is a GET; writing the files only a POST
    const p = parseCodeNavQuery(q);
    if ("error" in p) return { status: 400, body: p };
    const apply = q.get("apply") === "1";
    if (apply && method !== "POST") return { status: 405, body: { error: "POST to rename" } };
    return { status: 200, body: await renameSymbol(resolve(p.root), p.file, p.line, p.col, q.get("to") ?? "", apply, p.rev) };
  }
  if (op === "search") {
    if (!root) return { status: 400, body: { error: "path is required" } };
    const flag = (k: string) => q.get(k) === "1";
    return { status: 200, body: await searchFiles(root, q.get("q") ?? "", { regex: flag("regex"), caseSensitive: flag("case"), word: flag("word"), include: q.get("include") || undefined }, signal) };
  }
  if (op === "files") {
    // the project's files with these extensions, imported or not (plugin languages in quick open, A16)
    const ext = (q.get("ext") ?? "").split(",").filter(Boolean);
    if (!root) return { status: 400, body: { error: "path is required" } };
    if (!ext.length || ext.length > 20 || !ext.every((e) => /^\.[a-z0-9]{1,12}$/.test(e))) return { status: 400, body: { error: appSent("ext", "1–20 extensions like .graphql") } };
    try {
      if (!statSync(resolve(root)).isDirectory()) throw new Error();
    } catch {
      return { status: 400, body: { error: `Not a folder: ${root}` } };
    }
    // only files the code view can then read (gitApi's list): others would open as empty tabs
    const all = (await projectFiles(resolve(root))).filter((f) => ext.some((e) => f.toLowerCase().endsWith(e)) && isReadableSource(f));
    return { status: 200, body: { files: all.slice(0, FILES_LIST_MAX), ...(all.length > FILES_LIST_MAX ? { truncated: true } : {}) } };
  }
  if (op === "tree") {
    // every file of the project, for the file tree (scanned or not): the working tree's, or a commit's (`rev`)
    if (!root) return { status: 400, body: { error: "path is required" } };
    const rev = q.get("rev");
    if (rev && !/^[0-9a-f]{40,64}$/.test(rev)) return { status: 400, body: { error: appSent("rev", "a commit sha") } };
    try {
      if (!statSync(resolve(root)).isDirectory()) throw new Error();
    } catch {
      return { status: 400, body: { error: `Not a folder: ${root}` } };
    }
    return { status: 200, body: await treeFiles(resolve(root), rev ?? undefined) };
  }
  if (op === "ignored") {
    // what .gitignore ignores, inside ignored folders too (quick open)
    if (!root) return { status: 400, body: { error: "path is required" } };
    try {
      if (!statSync(resolve(root)).isDirectory()) throw new Error();
    } catch {
      return { status: 400, body: { error: `Not a folder: ${root}` } };
    }
    return { status: 200, body: await ignoredFiles(resolve(root), signal) };
  }
  if (op === "dir") {
    if (!root) return { status: 400, body: { error: "path is required" } };
    const r = listDir(resolve(root), q.get("dir") ?? "");
    return { status: "error" in r ? 400 : 200, body: r };
  }
  if (op === "problems") {
    // (answered on the buffer when there is one: problems while typing)
    const file = q.get("file");
    if (!root || !file) return { status: 400, body: { error: "path and file are required" } };
    if (file.split(/[\\/]/).includes("..")) return { status: 400, body: { error: appSent("file", "inside the project") } };
    if (!q.get("rev")) {
      try { projectFile(root, file, true); }
      catch { return { status: 403, body: { error: "Not a project file" } }; }
    }
    return { status: 200, body: await fileProblems(resolve(root), file, q.get("rev") ?? undefined) };
  }
  if (op === "completions" || op === "completionDetail") {
    // the typed word (matched on the server), ⌃Space again; the docs panel: a name
    const p = parseCodeNavQuery(q);
    if ("error" in p) return { status: 400, body: p };
    if (op === "completions") return { status: 200, body: await completionsAt(resolve(p.root), p.file, p.line, p.col, p.rev, (q.get("word") ?? "").slice(0, 100), q.get("more") === "1") };
    const name = q.get("name");
    if (!name) return { status: 400, body: { error: "name is required" } };
    return { status: 200, body: await completionDetail(resolve(p.root), p.file, p.line, p.col, name, p.rev, q.get("from") ?? undefined) };
  }
  if (op === "propShapes") {
    const p = parseCodeNavQuery(q);
    if ("error" in p) return { status: 400, body: p };
    return { status: 200, body: await propShapes(resolve(p.root), p.file, p.line, p.col, p.rev) };
  }
  if (op === "signature") {
    const p = parseCodeNavQuery(q);
    if ("error" in p) return { status: 400, body: p };
    return { status: 200, body: await signatureHelp(resolve(p.root), p.file, p.line, p.col, p.rev, q.get("explicit") === "1") };
  }
  if (!isCodeOp(op)) return { status: 404, body: { error: "Not found" } };
  const p = parseCodeNavQuery(q);
  if ("error" in p) return { status: 400, body: p };
  return { status: 200, body: await CODE_OPS[op](resolve(p.root), p.file, p.line, p.col, p.rev) };
}

/** `/api/code/<op>`: the operations by name. */
export const CODE_OPS = { definition: findDefinition, usages: findUsages, hover: hoverInfo, typeDefinition: findTypeDefinition, implementation: findImplementations, completions: completionsAt } as const;
export type CodeOp = keyof typeof CODE_OPS;
export const isCodeOp = (op: string): op is CodeOp => Object.hasOwn(CODE_OPS, op);

/** Parses `/api/code/<op>` query parameters. */
export function parseCodeNavQuery(q: URLSearchParams): { root: string; file: string; line: number; col: number; rev?: string } | { error: string } {
  const root = q.get("path");
  const file = q.get("file");
  const line = Number(q.get("line"));
  const col = Number(q.get("col"));
  if (!root || !file) return { error: "path and file are required" };
  if (!Number.isInteger(line) || line < 1 || !Number.isInteger(col) || col < 0) return { error: "line (from 1) and col (from 0) are required" };
  if (file.split(/[\\/]/).includes("..")) return { error: appSent("file", "inside the project") };
  if (!q.get("rev")) {
    try { projectFile(root, file, true); }
    catch { return { error: "Not a project file" }; }
  }
  return { root, file, line, col, rev: q.get("rev") ?? undefined };
}
