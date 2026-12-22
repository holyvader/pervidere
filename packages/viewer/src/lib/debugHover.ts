import type { EditorState } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import type { DebugFrame, DebugPaused, LiveValue } from "@pervidere/schema";

/*
 * Values on hover while paused (D1): the Code view's hover also shows what a name holds when the
 * debugger is paused in that file. The hovered name, or a plain member chain ending at it (`a.b.c`,
 * `this.x`, `a?.b`: no calls, no `[…]`), is evaluated in the frame of the paused stack that is in
 * this file (the selected frame when it is; else the topmost one there) — silently, and refused when
 * it would change anything (V8's side-effect check). One request per name per pause: the answers are
 * kept until the next step or resume (a new pause), and nothing is asked when not paused.
 */

/** Syntax nodes whose name is a value in scope (not a type, a key in an object literal, a JSX tag). */
const VALUE_NAME = new Set(["VariableName", "VariableDefinition"]);
const CHAIN = /^(?:this|[A-Za-z_$][\w$]*)(?:\s*\??\.\s*[A-Za-z_$][\w$]*)*$/;
const MAX_CHAIN = 200;

/** The expression to evaluate for a hover at `pos`: the name there, or the member chain ending at it. */
export function hoverExpression(state: EditorState, pos: number): { from: number; to: number; expr: string } | undefined {
  const tree = syntaxTree(state);
  // the name under the pointer (or just before it: the pointer at its end)
  let node = tree.resolveInner(pos, 1);
  if (!VALUE_NAME.has(node.name) && node.name !== "PropertyName") node = tree.resolveInner(pos, -1);
  if (VALUE_NAME.has(node.name)) return { from: node.from, to: node.to, expr: state.sliceDoc(node.from, node.to) };
  if (node.name !== "PropertyName" || node.parent?.name !== "MemberExpression") return undefined;
  const member = node.parent;
  if (node.to - member.from > MAX_CHAIN) return undefined;
  const text = state.sliceDoc(member.from, node.to);
  if (!CHAIN.test(text)) return undefined;
  return { from: node.from, to: node.to, expr: text.replace(/\s+/g, "") };
}

/** The frame to evaluate in for a file: the selected one if it's in that file, else the topmost one that is. */
export function frameFor(paused: DebugPaused | undefined, selected: number, file: string): DebugFrame | undefined {
  if (!paused) return undefined;
  const sel = paused.frames[selected];
  if (sel?.file === file) return sel;
  return paused.frames.find((f) => f.file === file);
}

export type HoverAnswer = { value?: LiveValue; error?: string };

/** Answers per pause: a new pause (a step, a resume and pause again) drops them all. */
export class HoverValueCache {
  private pause: object | undefined;
  private answers = new Map<string, Promise<HoverAnswer>>();
  get size() {
    return this.answers.size;
  }
  get(pause: object, frame: string, expr: string, ask: () => Promise<HoverAnswer>): Promise<HoverAnswer> {
    if (pause !== this.pause) {
      this.pause = pause;
      this.answers.clear();
    }
    const key = `${frame}\u0000${expr}`;
    let p = this.answers.get(key);
    if (!p) {
      p = ask().catch((e: Error) => ({ error: e.message }));
      this.answers.set(key, p);
    }
    return p;
  }
  clear() {
    this.pause = undefined;
    this.answers.clear();
  }
}

/** What the hover says for an answer: a value, a refusal worth saying, or nothing (not in scope). */
export function hoverShows(a: HoverAnswer): { value: LiveValue } | { note: string } | undefined {
  if (a.value) return { value: a.value };
  if (a.error && /side.?effect/i.test(a.error)) return { note: "Not evaluated: reading it could change something (a getter)" };
  return undefined;
}
