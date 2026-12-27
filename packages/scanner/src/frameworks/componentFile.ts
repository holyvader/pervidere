import type { PropDef } from "@pervidere/schema";
import type { DeclExtract, FileExtract, RawJsxNode, RawRef } from "../extract/types.ts";
import type { N, SourceText } from "../extract/util.ts";

/*
 * Files that are one component each (`.vue`, `.svelte`): their script is read as any other, in its place in the
 * file, after being given the shape the core knows (a function or a class); then their template adds
 * what it renders and calls. One reader per kind of file.
 */


export interface ComponentFile {
  /** The scripts alone, everything else blanked: places are the file's own. */
  code: string;
  lang: "ts" | "tsx";
  /** Gives the parsed script its shape: the component as a declaration, exported as the default. */
  shape(program: N): void;
  /** Names the template calls while it renders. */
  called(out: FileExtract): Iterable<string>;
  /** The component's declaration, once the core read its script: its props and its template. */
  finish(decl: DeclExtract, out: FileExtract, t: ComponentTools): void;
}

export interface ComponentTools {
  src: SourceText;
  /** The members of an object type (`{ a: string }`, `Props`) as props. */
  propsOfType(type: N): PropDef[] | undefined;
}

/** A function that is the component, made of statements: `<script setup>`'s. */
export function setupFunction(name: string, body: N[], end: number, isAsync = false): N {
  return { type: "FunctionDeclaration", id: { type: "Identifier", name, start: 0, end: 0 }, params: [], async: isAsync, generator: false, body: { type: "BlockStatement", body, start: 0, end }, start: 0, end, component: true };
}
export const exportDefault = (declaration: N): N => ({ type: "ExportDefaultDeclaration", declaration, start: 0, end: declaration.end });

/** The same text with everything outside some ranges blanked, line breaks kept. */
export function only(text: string, ranges: [number, number][]): string {
  let out = "";
  let at = 0;
  const blank = (s: string) => s.replace(/[^\n\r]/g, " ");
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    out += blank(text.slice(at, a)) + text.slice(a, b);
    at = b;
  }
  return out + blank(text.slice(at));
}

/** The components a tree names, each with the conditions down to it. */
export function rendersIn(tree: RawJsxNode[]): RawRef[] {
  const out: RawRef[] = [];
  const walk = (list: RawJsxNode[], above: { kind: RawJsxNode["conditions"][number]["kind"]; expr: string }[]) => {
    for (const n of list) {
      const here = [...above, ...n.conditions.map((c) => ({ kind: c.kind, expr: c.expr }))];
      if (n.ref) out.push({ ...n.ref, conditions: here });
      walk(n.children, here);
    }
  };
  walk(tree, []);
  return out;
}
