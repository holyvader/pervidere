import type { Condition, JsxProp } from "@pervidere/schema";
import type { RawJsxNode, TemplateExtract } from "../../extract/types.ts";
import type { SourceText } from "../../extract/util.ts";
import { readTemplateCode, type TemplateCode } from "../../markup/expressions.ts";
import { type MarkupBlock, type MarkupElement, type MarkupNode, parseMarkup } from "../../markup/parse.ts";

/**
 * An Angular template: its elements as a render tree (which are components is told in the graph, by
 * their selectors) and what its code calls. `@if` / `@for` / `@switch` / `@defer` blocks and `*ngIf` /
 * `*ngFor` are conditions; `<ng-content>` is a slot; a structural directive of the project's
 * (`*ifAllowed="…"`) is an element around the one it's on.
 */
export function readAngularTemplate(text: string, src: SourceText, start = 0, end = text.length): TemplateExtract {
  const pieces: TemplateCode[] = [];
  const scopes: ReadonlySet<string>[] = [];
  const pipes = new Set<string>();
  const links = new Set<string>();
  const code = (c: string, at: number, scope: ReadonlySet<string>, event = false) => {
    if (!c.trim()) return;
    pieces.push({ code: event ? c : withoutPipes(c, pipes), start: at, ...(event ? { event: true as const } : {}) });
    scopes.push(scope);
  };
  const clip = (s: string) => {
    const t = s.replace(/\s+/g, " ").trim();
    return t.length > 160 ? `${t.slice(0, 159)}…` : t;
  };

  const visit = (nodes: MarkupNode[], outer: Condition[], scope: ReadonlySet<string>, out: RawJsxNode[]) => {
    let names = scope;
    // the `@if`s before an `@else`; a `@switch`'s value
    let before: string[] = [];
    // (template references are the whole template's: `#panel` … `panel.toggle()`)
    const refs = nodes.flatMap((n) => (n.type === "element" ? n.attrs.flatMap((a) => (a.name.startsWith("#") ? [a.name.slice(1)] : a.name.startsWith("let-") ? [a.name.slice(4)] : [])) : []));
    if (refs.length) names = new Set([...names, ...refs]);
    for (const n of nodes) {
      if (n.type === "expression") {
        code(n.code, n.codeStart, names);
        if (n.name === "let") names = new Set([...names, /@let\s+([\w$]+)/.exec(text.slice(n.start, n.codeStart))?.[1] ?? ""]);
      } else if (n.type === "block") {
        before = block(n, outer, names, out, before);
      } else element(n, outer, names, out);
    }
  };

  const block = (b: MarkupBlock, outer: Condition[], scope: ReadonlySet<string>, out: RawJsxNode[], before: string[]): string[] => {
    const at = src.loc(b.start);
    const parts = splitTop(b.params, b.paramsStart);
    let names = scope;
    const conds = [...outer];
    let next: string[] = before;
    switch (b.name) {
      case "if":
      case "else if": {
        const test = parts[0]!;
        code(test.text, test.start, scope);
        const as = parts.slice(1).map((p) => /^\s*as\s+([\w$]+)/.exec(p.text)?.[1]).find(Boolean);
        if (as) names = new Set([...scope, as]);
        conds.push({ kind: "if", expr: clip(test.text), at, side: 0 });
        next = b.name === "if" ? [clip(test.text)] : [...before, clip(test.text)];
        break;
      }
      case "else":
        conds.push({ kind: "if", expr: `!(${before.join(" || ")})`, at, side: 1 });
        break;
      case "for": {
        const m = /^\s*([\w$]+)\s+of\s+/.exec(parts[0]!.text);
        const list = m ? parts[0]!.text.slice(m[0].length) : "";
        if (m) code(list, parts[0]!.start + m[0].length, scope);
        const lets = parts.slice(1).flatMap((p) => (/^\s*let\s/.test(p.text) ? [...p.text.matchAll(/([\w$]+)\s*=/g)].map((x) => x[1]!) : []));
        names = new Set([...scope, m?.[1] ?? "", ...lets, "$index", "$count", "$first", "$last", "$even", "$odd"]);
        for (const p of parts.slice(1)) {
          const t = /^\s*track\s+/.exec(p.text);
          if (t) code(p.text.slice(t[0].length), p.start + t[0].length, names);
        }
        conds.push({ kind: "map", expr: clip(list), at });
        next = [clip(list)];
        break;
      }
      case "empty":
        conds.push({ kind: "if", expr: `!(${before.at(-1) ?? ""}).length`, at });
        break;
      case "switch":
        code(b.params, b.paramsStart, scope);
        // (its cases are its children)
        for (const c of b.children) {
          if (c.type !== "block") continue;
          if (c.name === "case") code(c.params, c.paramsStart, scope);
          visit(c.children, [...outer, { kind: "switch-case", expr: c.name === "case" ? `${clip(b.params)} === ${clip(c.params)}` : `${clip(b.params)}: default`, at: src.loc(c.start) }], scope, out);
        }
        return [];
      case "defer":
        for (const p of parts) {
          const w = /^\s*(?:prefetch\s+|hydrate\s+)?when\s+/.exec(p.text);
          if (w) code(p.text.slice(w[0].length), p.start + w[0].length, scope);
        }
        conds.push({ kind: "suspense", expr: b.params.trim() ? `@defer (${clip(b.params)})` : "@defer" });
        break;
      case "placeholder":
      case "loading":
      case "error":
        conds.push({ kind: b.name === "error" ? "error-boundary" : "suspense", expr: `@${b.name}` });
        break;
    }
    visit(b.children, conds, names, out);
    return next;
  };

  const element = (el: MarkupElement, outer: Condition[], scope: ReadonlySet<string>, out: RawJsxNode[]) => {
    let names = scope;
    const props: JsxProp[] = [];
    let conds = outer;
    const around: RawJsxNode[] = [];
    const loc = src.loc(el.start);
    for (const a of el.attrs) {
      const value = a.value ?? "";
      if (a.name.startsWith("*")) {
        const s = structural(a.name.slice(1), value, a.valueStart, names);
        names = s.names;
        if (s.condition) conds = [...conds, { ...s.condition, at: src.loc(a.start) }];
        // (one of the project's, told in the graph: it stands around the element)
        else around.push({ tag: a.name, native: false, props: [{ name: a.name.slice(1), value: clip(value) }], conditions: [], loc: src.loc(a.start), children: [] });
        continue;
      }
      if (a.name.startsWith("#") || a.name.startsWith("let-")) continue;
      const event = /^\((.+)\)$/.exec(a.name) ?? /^on-(.+)$/.exec(a.name);
      const both = /^\[\((.+)\)\]$/.exec(a.name) ?? /^bindon-(.+)$/.exec(a.name);
      const bound = both ?? /^\[(.+)\]$/.exec(a.name) ?? /^bind-(.+)$/.exec(a.name);
      if (event) code(value, a.valueStart, new Set([...names, "$event"]), true);
      else if (bound) code(value, a.valueStart, names);
      else for (const m of value.matchAll(/\{\{([\s\S]*?)\}\}/g)) code(m[1]!, a.valueStart + m.index + 2, names);
      if (/^\[?(routerLink|href)\]?$/.test(a.name)) {
        const href = bound ? commands(value) : value.replace(/\{\{[\s\S]*?\}\}/g, "[…]");
        if (href?.startsWith("/") && !href.startsWith("//")) links.add(href.replace(/[?#].*$/, "") || "/");
      }
      const name = (both ?? event ?? bound)?.[1] ?? a.name;
      props.push({ name, ...(a.value === undefined ? {} : { value: event || bound ? clip(value) : JSON.stringify(clip(value)) }) });
    }
    if (el.tag === "ng-content") {
      const select = props.find((p) => p.name === "select")?.value?.replace(/^"|"$/g, "");
      const slot = select ?? "children";
      out.push({ tag: select ? `ng-content[${select}]` : "ng-content", native: true, props, conditions: conds, loc, children: [], slot });
      visit(el.children, [], names, out.at(-1)!.children);
      return;
    }
    // nothing of its own on screen: what's in it, where it stands
    if (el.tag === "ng-container" && !around.length && !props.length) return visit(el.children, conds, names, out);
    const node: RawJsxNode = { tag: el.tag, native: !el.tag.includes("-"), props, conditions: around.length ? [] : conds, loc, children: [] };
    if (el.tag === "ng-template") node.native = true;
    visit(el.children, [], names, node.children);
    let top = node;
    for (const w of around.reverse()) {
      w.children = [top];
      top = w;
    }
    if (top !== node) top.conditions = conds;
    out.push(top);
  };

  /** `*ngIf="x; else y"`, `*ngFor="let a of b; trackBy: c"`, or a directive's `*name="…"`. */
  const structural = (name: string, value: string, at: number, scope: ReadonlySet<string>): { names: ReadonlySet<string>; condition?: Condition } => {
    const names = new Set(scope);
    let of = "";
    const parts = splitTop(value, at);
    for (const [i, p] of parts.entries()) {
      const s = p.text;
      const lets = /^\s*let\s+([\w$]+)(?:\s*=\s*[\w$]+)?/.exec(s);
      if (lets) {
        names.add(lets[1]!);
        const rest = s.slice(lets[0].length);
        const m = /^\s*(?:of|from|in)\s+/.exec(rest);
        if (m) {
          of = stripAs(rest.slice(m[0].length), names);
          code(of, p.start + lets[0].length + m[0].length, scope);
        }
        continue;
      }
      // `else tpl`, `trackBy: fn`, `index as i`
      const key = i > 0 ? /^\s*([\w$]+)\s*:?\s+/.exec(s) : undefined;
      const own = /^\s*(index|count|first|last|even|odd)\s+as\s+([\w$]+)/.exec(s);
      if (own) names.add(own[2]!);
      else if (key && (key[1] === "else" || key[1] === "then")) continue;
      else code(stripAs(s.slice(key?.[0].length ?? 0), names), p.start + (key?.[0].length ?? 0), scope);
    }
    const first = clip(stripAs(parts[0]?.text ?? "", names));
    if (name === "ngIf") return { names, condition: { kind: "if", expr: first } };
    if (name === "ngFor") return { names, condition: { kind: "map", expr: clip(of) } };
    if (name === "ngSwitchCase") return { names, condition: { kind: "switch-case", expr: first } };
    if (name === "ngSwitchDefault") return { names, condition: { kind: "switch-case", expr: "default" } };
    return { names };
  };

  const tree: RawJsxNode[] = [];
  visit(parseMarkup(text, "angular", start, end), [], new Set(), tree);
  const uses = readTemplateCode(pieces, (i) => scopes[i]!).map(({ start: s, ...u }) => ({ ...u, ...src.loc(s) }));
  return { tree, uses, ...(links.size ? { links: [...links] } : {}), ...(pipes.size ? { pipes: [...pipes] } : {}) };
}

/** `[routerLink]="['/users', user.id]"` or `"'/users'"` as a path; a computed part is `[…]`. */
function commands(value: string): string | undefined {
  const v = value.trim();
  const text = (s: string) => /^(['"`])(.*)\1$/s.exec(s.trim())?.[2]?.replace(/\$\{[^}]*\}/g, "[…]");
  if (!v.startsWith("[")) return text(v);
  const parts = splitTop(v.slice(1, -1).replace(/,(?![^([{]*[)\]}])/g, ";"), 0).map((p) => p.text.trim());
  const head = text(parts[0] ?? "");
  return head && [head.replace(/\/$/, ""), ...parts.slice(1).filter((p) => p && !p.startsWith("{")).map((p) => text(p) ?? "[…]")].join("/");
}

/** `x as y`: x; y joins the names. */
function stripAs(s: string, names: Set<string>): string {
  const m = /\s+as\s+([\w$]+)\s*$/.exec(s);
  if (m) names.add(m[1]!);
  return m ? s.slice(0, m.index) : s;
}

/** A text's parts between `;` at its top level (strings and brackets passed over), with their places. */
function splitTop(s: string, start: number): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '"' || c === "'" || c === "`") {
      const e = s.indexOf(c, i + 1);
      if (e > 0) i = e;
    } else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === ";" && depth === 0) {
      out.push({ text: s.slice(from, i), start: start + from });
      from = i + 1;
    }
  }
  if (s.slice(from).trim() || !out.length) out.push({ text: s.slice(from), start: start + from });
  return out;
}

/**
 * An expression with its pipes made plain JavaScript of the same length: `x | date: 'short'` becomes
 * `x |     | 'short'`-like, the pipe's name noted and blanked, so everything else keeps its place.
 */
export function withoutPipes(s: string, pipes: Set<string>): string {
  if (!s.includes("|")) return s;
  const out = s.split("");
  // by bracket depth: whether a pipe was met there (its `:`s hand it arguments)
  const piped: boolean[] = [false];
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '"' || c === "'" || c === "`") {
      const e = s.indexOf(c, i + 1);
      if (e > 0) i = e;
    } else if ("([{".includes(c)) piped.push(false);
    else if (")]}".includes(c)) piped.pop();
    else if (c === "," || c === ";") piped[piped.length - 1] = false;
    else if (c === "|" && s[i + 1] === "|") i++;
    else if (c === "|") {
      const m = /^\|\s*([\w$]+)/.exec(s.slice(i));
      if (!m) continue;
      pipes.add(m[1]!);
      const at = i + m[0].length - m[1]!.length;
      out[at] = "0";
      for (let k = at + 1; k < i + m[0].length; k++) out[k] = " ";
      piped[piped.length - 1] = true;
      i += m[0].length - 1;
    } else if (c === ":" && piped.at(-1)) out[i] = "|";
  }
  return out.join("");
}
