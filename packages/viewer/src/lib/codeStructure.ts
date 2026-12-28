import { syntaxTree } from "@codemirror/language";
import { type EditorState, RangeSetBuilder } from "@codemirror/state";
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { StructureKind } from "./codeHighlight.ts";

/*
 * What the highlighting tags can't tell, read from the syntax tree of a script: a function or
 * method's name where it's defined (object methods, class methods, `const f = () => …`), the
 * parameters where they're declared, type parameters (`<T>`), and a member's name in quotes
 * (`"a.b": 1`), which the tags only know as a string. Drawn as `pv-sx-*` marks
 * (codeHighlight.ts `STRUCTURE_CLASSES`) in the editor and in the settings' previews. The checker
 * adds where parameters and module-level variables are used (codeMirror.ts `semanticField`).
 */

type Tree = ReturnType<typeof syntaxTree>;
type SyntaxNode = ReturnType<Tree["resolveInner"]>;

export interface StructureMark {
  from: number;
  to: number;
  kind: StructureKind;
}

const FUNCTION_VALUES = new Set(["ArrowFunction", "FunctionExpression"]);

/** What has a member whose name may be in quotes: objects, patterns, classes, types. */
const MEMBERS = new Set(["Property", "PatternProperty", "PropertyDeclaration", "MethodDeclaration", "PropertyType", "MethodType"]);
/** What follows a member's name, and never its value. */
const AFTER_NAME = new Set([":", "Optional", "TypeAnnotation", "Equals", "ParamList", "TypeParamList"]);

/** The parameter names a pattern declares (`{ a, b: [c] }`, `...rest`, `x = 1`). */
function patternNames(node: SyntaxNode, out: SyntaxNode[]) {
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.name === "VariableDefinition") out.push(c);
    else if (c.name === "ObjectPattern" || c.name === "ArrayPattern" || c.name === "PatternProperty" || c.name === "AssignmentPattern") patternNames(c, out);
  }
}

/** The marks of a tree's nodes that touch from–to (the whole tree when left out). */
export function structureMarks(tree: Tree, from = 0, to = tree.length): StructureMark[] {
  const out: StructureMark[] = [];
  tree.iterate({
    from,
    to,
    enter: (ref) => {
      const n = ref.node;
      switch (n.name) {
        case "PropertyDefinition": {
          // a method: `name(…) {` in an object or a class (a key with a value stays a property)
          const next = n.nextSibling;
          if ((n.parent?.name === "Property" || n.parent?.name === "MethodDeclaration") && (next?.name === "ParamList" || next?.name === "TypeParamList")) out.push({ from: n.from, to: n.to, kind: "def" });
          break;
        }
        case "String": {
          const p = n.parent?.name;
          const next = n.nextSibling?.name;
          if (p && next && MEMBERS.has(p) && AFTER_NAME.has(next)) out.push({ from: n.from, to: n.to, kind: (p === "Property" || p === "MethodDeclaration") && next.endsWith("ParamList") ? "def" : "key" });
          break;
        }
        case "VariableDefinition": {
          const p = n.parent;
          // `const f = () => …` / `= function () {…}`: a function's definition
          if (p?.name === "VariableDeclaration") {
            let v = n.nextSibling;
            while (v && (v.name === "TypeAnnotation" || v.name === "Equals")) v = v.nextSibling;
            if (v && FUNCTION_VALUES.has(v.name)) out.push({ from: n.from, to: n.to, kind: "def" });
          }
          break;
        }
        case "ParamList": {
          const names: SyntaxNode[] = [];
          patternNames(n, names);
          for (const v of names) out.push({ from: v.from, to: v.to, kind: "param" });
          break;
        }
        case "TypeParamList": {
          for (let c = n.firstChild; c; c = c.nextSibling) if (c.name === "TypeDefinition") out.push({ from: c.from, to: c.to, kind: "tparam" });
          break;
        }
      }
    },
  });
  // (iterate visits parents first, so a pattern's names may come after later siblings)
  out.sort((a, b) => a.from - b.from || a.to - b.to);
  return out;
}

const marks: Record<StructureKind, Decoration> = {
  def: Decoration.mark({ class: "pv-sx-def" }),
  param: Decoration.mark({ class: "pv-sx-param" }),
  tparam: Decoration.mark({ class: "pv-sx-tparam" }),
  global: Decoration.mark({ class: "pv-sx-global" }),
  key: Decoration.mark({ class: "pv-sx-key" }),
};

function build(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  const tree = syntaxTree(view.state);
  let last = -1;
  for (const r of view.visibleRanges)
    for (const m of structureMarks(tree, r.from, r.to)) {
      // (visible ranges can share a node: once each)
      if (m.from < last) continue;
      b.add(m.from, m.to, marks[m.kind]);
      last = m.from;
    }
  return b.finish();
}

const treeOf = (s: EditorState) => syntaxTree(s);

/** The editor's structure marks, over what's on screen. */
export const structureHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || treeOf(u.startState) !== treeOf(u.state)) this.decorations = build(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);
