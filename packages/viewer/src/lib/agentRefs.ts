import type { Snapshot } from "@pervidere/schema";
import { FOLDER_PREFIX, isFolder } from "../graph/drawn.ts";
import { displayName } from "./displayName.ts";
import { KIND_META } from "./kinds.tsx";

/*
 * "Ask Claude about this": elements of the diagram attached to a message, so Claude knows exactly
 * what the user points at — a declaration's file and lines, a file, a folder.
 */

export interface AgentRef {
  /** The diagram element's id. */
  id: string;
  /** What it is, in words: "component", "hook", "file", "folder"… */
  kind: string;
  /** Its name as the diagram shows it. */
  label: string;
  /** Project-relative path (a folder's ends with `/`). */
  path: string;
  /** A declaration's lines in its file. */
  lines?: [number, number];
}

/** The reference for a diagram element, or undefined for what Claude can't open (a library, a ghost of a deleted file). */
export function refOf(s: Snapshot, id: string): AgentRef | undefined {
  if (isFolder(id)) {
    const path = id.slice(FOLDER_PREFIX.length);
    return { id, kind: "folder", label: path.split("/").at(-1) || path, path: `${path}/` };
  }
  const n = s.nodes[id];
  if (!n || n.kind === "external" || n.missing) return undefined;
  if (s.diff?.nodes[id] === "removed") return undefined;
  const whole = n.kind === "module";
  const kind = whole ? "file" : KIND_META[n.kind].label.toLowerCase();
  const lines: [number, number] | undefined = !whole && n.loc ? [n.loc.line, n.endLine ?? n.loc.line] : undefined;
  return { id, kind, label: displayName(n), path: n.filePath, ...(lines ? { lines } : {}) };
}

/** The references for some elements, each once, in order (files of attached declarations aren't repeated). */
export function refsOf(s: Snapshot, ids: readonly string[]): AgentRef[] {
  const seen = new Set<string>();
  const out: AgentRef[] = [];
  for (const id of ids) {
    const r = refOf(s, id);
    if (!r || seen.has(id)) continue;
    seen.add(id);
    out.push(r);
  }
  return out;
}

const where = (r: AgentRef) => (r.lines ? `${r.path}:${r.lines[0]}${r.lines[1] !== r.lines[0] ? `-${r.lines[1]}` : ""}` : r.path);

/** The message Claude gets: the user's words, then what they pointed at. */
export function withRefs(text: string, refs: readonly AgentRef[]): string {
  if (!refs.length) return text;
  const list = refs.map((r) => `- ${r.kind === "file" || r.kind === "folder" ? `${r.kind} ${where(r)}` : `${r.kind} \`${r.label}\` in ${where(r)}`}`).join("\n");
  return `${text}\n\nThe user pointed at these parts of the project in React App Explorer's diagram:\n${list}`;
}

/**
 * The diagram element a path Claude mentions stands for: the file (a module, or a declaration standing
 * for its file), by its project-relative path, an absolute one inside the project, or `path:line`.
 * Undefined for what the diagram doesn't have (a deleted file, a README, a path outside the project).
 */
export function elementForPath(s: Snapshot, mention: string): string | undefined {
  let path = mention.trim().replace(/^\.\//, "").replace(/:\d+(?:[-:]\d+)?$/, "");
  const root = s.rootDir.endsWith("/") ? s.rootDir : `${s.rootDir}/`;
  if (path.startsWith(root)) path = path.slice(root.length);
  if (!path || path.startsWith("/") || path.includes(" ")) return undefined;
  for (const n of Object.values(s.nodes)) {
    if (n.filePath !== path || (n.kind !== "module" && !n.file)) continue;
    if (s.diff?.nodes[n.id] === "removed") return undefined;
    return n.id;
  }
  return undefined;
}

/** The most selected elements sent along as context (a marquee can select hundreds). */
export const SELECTION_MAX = 20;

/** A selection as one key: what "leave this selection out" remembers. */
export const selectionKey = (ids: readonly string[]) => [...ids].sort().join("\n");

/** The selection's references, minus those already attached: what goes with the next message. */
export function selectionRefs(s: Snapshot, selection: readonly string[], attached: readonly AgentRef[]): AgentRef[] {
  const have = new Set(attached.map((r) => r.id));
  return refsOf(s, selection).filter((r) => !have.has(r.id));
}
