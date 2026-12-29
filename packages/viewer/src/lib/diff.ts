import type { ChangeKind, Edge, GraphNode, Snapshot } from "@pervidere/schema";
import { typeLines } from "./syntax.ts";

/*
 * A diff snapshot (`snapshot.diff`, see @pervidere/scanner's diffScan) is the head's graph plus what
 * changed against the base. On load, what only the base had (removed nodes and edges) is put into
 * the graph as ghosts, so everything (tree, canvas, details, relations) can show it; the diff
 * overlay hides them again when it's off.
 */

const ghostNodes = new WeakSet<GraphNode>();
const changedAssets = new WeakSet<GraphNode>();
const edgeChanges = new WeakMap<Edge, "added" | "removed">();

const edgeKey = (e: Edge) => `${e.kind}|${e.from}|${e.to}|${e.importType ?? ""}`;

/** Puts a diff's removed nodes and edges into the snapshot (as ghosts) and marks added edges. Idempotent. */
export function applyDiff(s: Snapshot): Snapshot {
  for (const work = diffWork(s); !work.next().done; );
  return s;
}

/** `applyDiff` a bit at a time (lib/inSlices.ts). */
export function* diffWork(s: Snapshot): Generator<void, void> {
  const d = s.diff;
  if (!d) return;
  let done = 0;
  for (const [id, n] of Object.entries(d.removed)) {
    if (s.nodes[id]) continue; // a head node took its id (a new file where a renamed one was)
    s.nodes[id] = n;
    ghostNodes.add(n);
  }
  // assets the diff touched are shown with the overlay even while the Assets toggle is off
  for (const id of Object.keys(d.nodes)) {
    const n = s.nodes[id];
    if (n && (n.asset || n.id.startsWith("asset:"))) changedAssets.add(n);
  }
  const added = new Set(d.edges.added.map(edgeKey));
  const known = new Set<string>();
  for (const e of s.edges) {
    if (++done % 1000 === 0) yield;
    const key = edgeKey(e);
    known.add(key);
    if (added.has(key)) edgeChanges.set(e, "added");
  }
  for (const e of d.edges.removed) {
    if (known.has(edgeKey(e)) || !s.nodes[e.from] || !s.nodes[e.to]) continue;
    s.edges.push(e);
    edgeChanges.set(e, "removed");
  }
}

/** The open snapshot is a comparison view (two commits), not the working tree with Claude's changes on it. */
export const isComparison = (s: Pick<Snapshot, "diff"> | undefined): boolean => !!s?.diff && !s.diff.session;

/** A node only the base had: drawn as a ghost (dashed, faded) while the diff overlay is on. */
export const isGhost = (n: GraphNode | undefined) => !!n && ghostNodes.has(n);
/** An asset (CSS, image…) the diff added, changed or removed. */
export const isChangedAsset = (n: GraphNode | undefined) => !!n && changedAssets.has(n);
/** Whether a relation is new in the head, or gone from it. */
export const edgeChange = (e: Edge): "added" | "removed" | undefined => edgeChanges.get(e);
/** How a node changed in the snapshot's diff. */
export const changeOf = (s: Snapshot | undefined, id: string): ChangeKind | undefined => s?.diff?.nodes[id];

export const CHANGE_LETTER: Record<ChangeKind, string> = { added: "A", changed: "M", removed: "D" };
export const CHANGE_WORD: Record<ChangeKind, string> = { added: "added", changed: "changed", removed: "removed" };

/** Most changes put on the canvas when a diff opens (declarations first, then files). */
export const CHANGES_ON_OPEN = 60;

/** The file holding a changed (added, removed) declaration of a diff snapshot, when it's a file node of its own. */
export function fileOfChange(s: Snapshot, id: string): string | undefined {
  if (!s.diff?.nodes[id]) return undefined;
  const m = s.nodes[id]?.moduleId;
  return m && s.nodes[m] ? m : undefined;
}

/**
 * Ids to add with the files holding the changed declarations among them: in a diff, a changed
 * declaration is always drawn inside its file, for context. Each file comes right after the first
 * declaration it holds.
 */
/** The file a declaration is in (not for files, merged files, libraries or routes). */
export function fileOf(s: Snapshot, id: string): string | undefined {
  const n = s.nodes[id];
  if (!n || n.kind === "module" || n.kind === "external" || n.kind === "route" || n.file || !n.moduleId) return undefined;
  return s.nodes[n.moduleId] ? n.moduleId : undefined;
}

/** `ids` with the file of each declaration in them: a declaration is drawn as a row of its file. */
export function withFiles(s: Snapshot, ids: readonly string[]): string[] {
  const out = new Set<string>();
  for (const id of ids) {
    const file = fileOf(s, id);
    if (file) out.add(file);
    out.add(id);
  }
  return [...out];
}

export function withFilesOfChanges(s: Snapshot, ids: readonly string[]): string[] {
  if (!s.diff) return [...ids];
  const out = new Set<string>();
  for (const id of ids) {
    out.add(id);
    const file = fileOfChange(s, id);
    if (file) out.add(file);
  }
  return [...out];
}

/**
 * What a diff opens with: its changed, added and removed elements — declarations, each with the file
 * holding it (as a frame, for context), then other changed files — without libraries. A change in a
 * route's file (its page, layout…) brings that route too, so it's drawn inside its route's frame, and
 * changed routes come last. At most `limit` ids; a declaration never comes without its file. The
 * Changes panel lists them all: past `limit`, its "Show on canvas" adds the rest.
 */
export function changesToShow(s: Snapshot, limit = CHANGES_ON_OPEN): string[] {
  const d = s.diff;
  if (!d) return [];
  // route files → their route (graph/drawn.ts has the same; it imports this file)
  const routeOfFile = new Map<string, string>();
  for (const n of Object.values(s.nodes)) for (const [role, f] of Object.entries(n.route?.files ?? {})) if (f && !role.startsWith("middleware")) routeOfFile.set(f, n.id);
  const routeOf = (id: string) => {
    const n = s.nodes[id];
    return n ? routeOfFile.get(n.kind === "module" || n.file ? id : (n.moduleId ?? "")) : undefined;
  };
  const decls: string[] = [];
  const files: string[] = [];
  const routes: string[] = [];
  for (const id of Object.keys(d.nodes)) {
    const n = s.nodes[id];
    if (!n || n.kind === "external") continue;
    (n.kind === "route" ? routes : n.kind === "module" ? files : decls).push(id);
  }
  const out = new Set<string>();
  /** Adds these together, or none of them when they don't all fit. */
  const add = (ids: (string | undefined)[]) => {
    const fresh = [...new Set(ids.filter((x): x is string => !!x && !out.has(x)))];
    if (out.size + fresh.length > limit) return false;
    for (const x of fresh) out.add(x);
    return true;
  };
  for (const id of decls) {
    const file = fileOfChange(s, id);
    // the declaration and its file; its route if there's room for it too
    if (!add([id, file])) break;
    add([routeOf(id)]);
  }
  for (const f of files) {
    if (out.size >= limit) break;
    if (add([f])) add([routeOf(f)]);
  }
  for (const r of routes) if (out.size < limit) add([r]);
  return [...out];
}

/** A side of the diff in short: `main 1a2b3c4`, a request ref as `#12`, the working tree as `main + uncommitted`. */
export function sideLabel(ref: string, sha: string, worktree?: boolean): string {
  if (worktree) return `${ref.startsWith(sha.slice(0, 4)) ? sha.slice(0, 7) : ref} + uncommitted`;
  if (sha.startsWith(ref)) return sha.slice(0, 7);
  const m = ref.match(/^refs\/(pull|merge-requests)\/(\d+)\/head$/);
  const name = m ? `${m[1] === "pull" ? "#" : "!"}${m[2]}` : ref;
  return `${name} ${sha.slice(0, 7)}`;
}

/** A prop or parameter on one side of a change: its name, type and whether it's optional. */
export interface ParamSide {
  name: string;
  type?: string;
  optional?: boolean;
  /** The annotation as written (diff snapshots that record them). */
  written?: string;
}

/** A change to an element's signature: a prop / parameter added, removed or retyped, or its return type. */
export type SignatureChange =
  | { kind: "param"; what: "added" | "removed" | "changed"; isProp: boolean; from?: ParamSide; to?: ParamSide }
  | { kind: "return"; from: string; to: string }
  /** The same return type, but the code it returns changed (`return` statements, an arrow's body). */
  | { kind: "returned"; type: string };

/**
 * The named type a component takes its props as (its first parameter's annotation: `ButtonProps`,
 * `Props<T>`), as written when known; undefined for inline objects (`{ … }`) and non-components.
 */
export function propsTypeName(n: GraphNode): string | undefined {
  if (n.kind !== "component") return undefined;
  const p = n.signature?.params?.[0];
  const text = (p?.written ?? p?.type)?.trim();
  return text && !text.startsWith("{") && !text.includes("\n") ? text : undefined;
}

/**
 * What changed in an element's signature — props or parameters (added, removed, a different type or
 * optionality) and its return type — for the details' "In this diff". The rest (body, boundary,
 * role…) is the code diff's to show. Types are compared as displayed: whitespace, and the
 * `| undefined` TypeScript adds to optional ones, don't count; and only when both sides have a type
 * (the base is compared without the type pass, so a type on the head alone isn't a change).
 */
export function signatureChanges(before: GraphNode, after: GraphNode, { annotations = false }: { annotations?: boolean } = {}): SignatureChange[] {
  const isProp = !!(after.props ?? before.props);
  const list = (n: GraphNode): ParamSide[] =>
    (n.props ?? n.signature?.params ?? []).map((p) => ({ name: p.name, type: p.type, optional: !!p.optional, ...(p.written !== undefined ? { written: p.written } : {}) }));
  const was = new Map(list(before).map((p) => [p.name, p]));
  const now = new Map(list(after).map((p) => [p.name, p]));
  const shown = (t: string | undefined, optional?: boolean) => (t === undefined ? undefined : typeLines(t, { flat: true, optional }).join(""));
  const differs = (a?: string, b?: string, optional?: boolean) => a !== undefined && b !== undefined && shown(a, optional) !== shown(b, optional);
  // With annotations (`written`), what the code says is compared — the same as the code diff: the
  // checker may print an unchanged annotation differently (an import changed, an alias expanded).
  // Annotated on one side only: a change; on neither: the inferred types (both sides are typed).
  const typeDiffers = (a: ParamSide, b: ParamSide, optional?: boolean) => {
    if (!annotations) return differs(a.type, b.type, optional);
    if (a.written !== undefined || b.written !== undefined) return a.written === undefined || b.written === undefined || differs(a.written, b.written, optional);
    return differs(a.type, b.type, optional);
  };
  // shown as written when known (else as the checker printed it)
  const asShown = (p: ParamSide): ParamSide => (annotations && p.written !== undefined ? { ...p, type: p.written } : p);
  const out: SignatureChange[] = [];
  for (const [name, to] of now) {
    const from = was.get(name);
    if (!from) out.push({ kind: "param", what: "added", isProp, to: asShown(to) });
    else if (from.optional !== to.optional || typeDiffers(from, to, from.optional && to.optional)) out.push({ kind: "param", what: "changed", isProp, from: asShown(from), to: asShown(to) });
  }
  for (const [name, from] of was) if (!now.has(name)) out.push({ kind: "param", what: "removed", isProp, from: asShown(from) });
  if (annotations) {
    const a = before.signature?.returnWritten;
    const b = after.signature?.returnWritten;
    const ra = before.signature?.returnType;
    const rb = after.signature?.returnType;
    if (a !== undefined || b !== undefined) {
      // annotated (on a side at least): as written; a side without one shows what was inferred
      if (a === undefined || b === undefined || differs(a, b)) out.push({ kind: "return", from: a ?? ra ?? "(inferred)", to: b ?? rb ?? "(inferred)" });
    } else if (differs(ra, rb)) out.push({ kind: "return", from: ra!, to: rb! });
  } else {
    const ret = (n: GraphNode) => n.signature?.returnType;
    if (differs(ret(before), ret(after))) out.push({ kind: "return", from: ret(before)!, to: ret(after)! });
  }
  // the type stayed, what's returned didn't
  const ha = before.signature?.returnHash;
  const hb = after.signature?.returnHash;
  if (!out.some((c) => c.kind === "return") && ha && hb && ha !== hb) {
    const type = after.signature?.returnWritten ?? after.signature?.returnType ?? before.signature?.returnWritten ?? before.signature?.returnType;
    out.push({ kind: "returned", type: type ?? "(inferred)" });
  }
  return out;
}

/** Which version of the file the snapshot describes: a diff's head, a scanned commit, else the working tree. */
export function sourceOf(s: Snapshot): { sha: string; label: string } {
  if (s.diff?.session) return { sha: "worktree", label: "working tree" };
  if (s.diff) return { sha: s.diff.head.worktree ? "worktree" : s.diff.head.sha, label: sideLabel(s.diff.head.ref, s.diff.head.sha, s.diff.head.worktree) };
  if (s.commit) return { sha: s.commit.sha, label: sideLabel(s.commit.ref, s.commit.sha) };
  return { sha: "worktree", label: "working tree" };
}
