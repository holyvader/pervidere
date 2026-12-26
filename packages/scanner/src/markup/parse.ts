/*
 * Templates (Angular, Vue, Svelte) as a tree of tags, blocks and expressions with their places in the
 * file: one small reader for all three, since they're HTML with a few additions each. It never fails:
 * what it can't read it passes over. What the expressions say is read with oxc (expressions.ts).
 */

export type Dialect = "angular" | "vue" | "svelte";

export interface MarkupAttr {
  name: string;
  /** The value as written, without its quotes or (Svelte) braces; none: a bare name. */
  value?: string;
  start: number;
  valueStart: number;
  /** Svelte: the value is one expression (`{x}`), not text. */
  braces?: true;
  /** Svelte: the expressions inside a quoted value (`"a {b}"`). */
  parts?: { code: string; start: number }[];
}
export interface MarkupElement {
  type: "element";
  tag: string;
  attrs: MarkupAttr[];
  children: MarkupNode[];
  start: number;
  end: number;
}
/** `{{ x }}`, Svelte's `{x}` (and `{@html x}`, `{@render x()}`: `name`). */
export interface MarkupExpression {
  type: "expression";
  name?: string;
  code: string;
  start: number;
  codeStart: number;
}
/** `@if (x) { … }`, `{#if x}…`: each branch (`else if`, `else`, `empty`, `then`…) is a block of its own beside the first. */
export interface MarkupBlock {
  type: "block";
  name: string;
  params: string;
  paramsStart: number;
  children: MarkupNode[];
  start: number;
  end: number;
}
export type MarkupNode = MarkupElement | MarkupExpression | MarkupBlock;

const VOID = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
const RAW = new Set(["script", "style", "textarea", "title"]);
/** Tags a next one closes by itself (`<li>a<li>b`), and what stops the search for it. */
const CLOSED_BY: Record<string, string[]> = {
  li: ["li"],
  dt: ["dt", "dd"],
  dd: ["dt", "dd"],
  tr: ["tr", "tbody", "tfoot"],
  td: ["td", "th", "tr", "tbody", "tfoot"],
  th: ["td", "th", "tr", "tbody", "tfoot"],
  thead: ["tbody", "tfoot"],
  tbody: ["tbody", "tfoot"],
  option: ["option", "optgroup"],
  optgroup: ["optgroup"],
  p: "address article aside blockquote div dl fieldset footer form h1 h2 h3 h4 h5 h6 header hr main nav ol p pre section table ul".split(" "),
};
const ANGULAR_BLOCK = /@(if|else if|else|for|empty|switch|case|default never|default|defer|placeholder|loading|error)\s*(?=[({;])/y;
const NAME = /[A-Za-z][^\s/>]*/y;

/** After a `{` (or `(`): where its match is, strings, templates and comments passed over; the text's end if none. */
export function closingOf(text: string, from: number, open: string, close: string, end = text.length): number {
  let depth = 1;
  for (let i = from; i < end; i++) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === "`") {
      const stop = stringEnd(text, i, end);
      // (an apostrophe in plain text isn't a string: no end on its line)
      if (stop > 0) i = stop;
    } else if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2);
      if (e > 0) i = e + 1;
    } else if (c === open) depth++;
    else if (c === close && --depth === 0) return i;
  }
  return end;
}

function stringEnd(text: string, at: number, end: number): number {
  const q = text[at]!;
  for (let i = at + 1; i < end; i++) {
    const c = text[i]!;
    if (c === "\\") i++;
    else if (c === q) return i;
    else if (c === "\n" && q !== "`") return -1;
    else if (q === "`" && c === "$" && text[i + 1] === "{") i = closingOf(text, i + 2, "{", "}", end);
  }
  return -1;
}

/** `text`'s part from `start` to `end` as a tree; places are the text's own. */
export function parseMarkup(text: string, dialect: Dialect, start = 0, end = text.length): MarkupNode[] {
  const root: MarkupNode[] = [];
  const stack: (MarkupElement | MarkupBlock)[] = [];
  const add = (n: MarkupNode) => (stack.length ? stack.at(-1)!.children : root).push(n);
  const closeTo = (depth: number, at: number) => {
    while (stack.length > depth) stack.pop()!.end = at;
  };
  let i = start;
  while (i < end) {
    const c = text[i]!;
    if (c === "<") {
      if (text.startsWith("<!--", i)) {
        const e = text.indexOf("-->", i + 4);
        i = e < 0 ? end : e + 3;
        continue;
      }
      if (text[i + 1] === "!" || text[i + 1] === "?") {
        const e = text.indexOf(">", i);
        i = e < 0 ? end : e + 1;
        continue;
      }
      if (text[i + 1] === "/") {
        const e = text.indexOf(">", i);
        const stop = e < 0 ? end : e + 1;
        const tag = text.slice(i + 2, stop - 1).trim();
        // the nearest open one by that name, never past a block it's in
        for (let k = stack.length - 1; k >= 0; k--) {
          const s = stack[k]!;
          if (s.type === "block") break;
          if (s.tag === tag) {
            closeTo(k, stop);
            break;
          }
        }
        i = stop;
        continue;
      }
      NAME.lastIndex = i + 1;
      const m = NAME.exec(text);
      if (!m) {
        i++;
        continue;
      }
      i = openTag(m[0], i, NAME.lastIndex);
      continue;
    }
    if (dialect === "svelte" && c === "{") {
      i = svelteBrace(i);
      continue;
    }
    if (dialect !== "svelte" && c === "{" && text[i + 1] === "{") {
      const e = mustacheEnd(i + 2);
      add({ type: "expression", code: text.slice(i + 2, e), start: i, codeStart: i + 2 });
      i = Math.min(end, e + 2);
      continue;
    }
    if (dialect === "angular") {
      if (c === "{" && /^\{[^{}]*,\s*(plural|select|selectordinal)\s*,/.test(text.slice(i, i + 200))) {
        // an ICU message: its cases' braces are no blocks
        i = Math.min(end, closingOf(text, i + 1, "{", "}", end) + 1);
        continue;
      }
      if (c === "@") {
        const n = angularBlock(i);
        if (n > i) {
          i = n;
          continue;
        }
      }
      if (c === "}") {
        const k = stack.findLastIndex((s) => s.type === "block");
        if (k >= 0) closeTo(k, i + 1);
      }
    }
    i++;
  }
  closeTo(0, end);
  return root;

  function mustacheEnd(from: number): number {
    if (dialect === "angular")
      for (let k = from; k < end; k++) {
        const c = text[k];
        if (c === '"' || c === "'" || c === "`") {
          const s = stringEnd(text, k, end);
          if (s > 0) k = s;
        } else if (c === "}" && text[k + 1] === "}") return k;
      }
    const e = text.indexOf("}}", from);
    return e < 0 || e > end ? end : e;
  }

  function angularBlock(at: number): number {
    if (text.startsWith("@let ", at)) {
      const e = letEnd(at + 5);
      const eq = text.indexOf("=", at);
      if (eq > 0 && eq < e) add({ type: "expression", name: "let", code: text.slice(eq + 1, e), start: at, codeStart: eq + 1 });
      return e + 1;
    }
    ANGULAR_BLOCK.lastIndex = at;
    const m = ANGULAR_BLOCK.exec(text);
    if (!m) return at;
    let k = ANGULAR_BLOCK.lastIndex;
    let params = "";
    let paramsStart = k;
    if (text[k] === "(") {
      const e = closingOf(text, k + 1, "(", ")", end);
      params = text.slice(k + 1, e);
      paramsStart = k + 1;
      k = e + 1;
    }
    while (k < end && /\s/.test(text[k]!)) k++;
    const block: MarkupBlock = { type: "block", name: m[1]!, params, paramsStart, children: [], start: at, end };
    // (`@case (a)` followed by `@case (b) {`: the same content)
    if (text[k] !== "{") {
      block.end = k;
      add(block);
      return k;
    }
    add(block);
    stack.push(block);
    return k + 1;
  }
  function letEnd(from: number): number {
    for (let k = from; k < end; k++) {
      const c = text[k];
      if (c === '"' || c === "'" || c === "`") {
        const s = stringEnd(text, k, end);
        if (s > 0) k = s;
      } else if (c === ";") return k;
    }
    return end;
  }

  function svelteBrace(at: number): number {
    const e = closingOf(text, at + 1, "{", "}", end);
    const sign = text[at + 1];
    const inner = text.slice(at + 2, e);
    const name = /^[a-z]+/.exec(inner)?.[0] ?? "";
    const paramsStart = at + 2 + name.length;
    const next = Math.min(end, e + 1);
    if (sign === "#") {
      const block: MarkupBlock = { type: "block", name, params: inner.slice(name.length), paramsStart, children: [], start: at, end };
      add(block);
      stack.push(block);
    } else if (sign === ":") {
      const k = stack.findLastIndex((s) => s.type === "block");
      if (k < 0) return next;
      closeTo(k, at);
      const elseIf = /^else\s+if\b/.exec(inner)?.[0];
      const block: MarkupBlock = { type: "block", name: elseIf ? "else if" : name, params: inner.slice((elseIf ?? name).length), paramsStart: at + 2 + (elseIf ?? name).length, children: [], start: at, end };
      add(block);
      stack.push(block);
    } else if (sign === "/") {
      const k = stack.findLastIndex((s) => s.type === "block");
      if (k >= 0) closeTo(k, next);
    } else if (sign === "@") add({ type: "expression", name, code: inner.slice(name.length), start: at, codeStart: paramsStart });
    else add({ type: "expression", code: text.slice(at + 1, e), start: at, codeStart: at + 1 });
    return next;
  }

  /** An opening tag and its attributes; returns where the text after it goes on. */
  function openTag(tag: string, at: number, from: number): number {
    const el: MarkupElement = { type: "element", tag, attrs: [], children: [], start: at, end };
    let k = from;
    let self = false;
    while (k < end) {
      const c = text[k]!;
      if (/\s/.test(c)) k++;
      else if (c === ">") {
        k++;
        break;
      } else if (c === "/") {
        if (text[k + 1] === ">") self = true;
        k++;
      } else if (dialect === "svelte" && c === "{") {
        // {name}, {...props}, {@attach f}
        const e = closingOf(text, k + 1, "{", "}", end);
        const code = text.slice(k + 1, e);
        const spread = /^\s*\.\.\./.exec(code)?.[0].length ?? 0;
        const special = /^@\w+/.exec(code)?.[0].length ?? 0;
        el.attrs.push({ name: spread ? "..." : special ? code.slice(0, special) : code.trim(), value: code.slice(spread || special), start: k, valueStart: k + 1 + (spread || special), braces: true });
        k = e + 1;
      } else k = attribute(el, k);
    }
    // what this one closes by itself (by its exact name: `<Link>`, `<Title>` are components)
    for (let s = stack.at(-1); s?.type === "element" && CLOSED_BY[s.tag]?.includes(tag); s = stack.at(-1)) closeTo(stack.length - 1, at);
    add(el);
    if (self || VOID.has(tag)) {
      el.end = k;
      return k;
    }
    if (RAW.has(tag) && !(tag === "title" && stack.some((s) => s.type === "element" && s.tag === "svg"))) {
      const close = new RegExp(`</${tag}\\s*>`, "gi");
      close.lastIndex = k;
      const m = close.exec(text);
      el.end = m && m.index < end ? close.lastIndex : end;
      return el.end;
    }
    stack.push(el);
    return k;
  }

  function attribute(el: MarkupElement, at: number): number {
    let k = at;
    while (k < end && !/[\s=>]/.test(text[k]!) && !(text[k] === "/" && text[k + 1] === ">")) k++;
    if (k === at) return at + 1;
    const attr: MarkupAttr = { name: text.slice(at, k), start: at, valueStart: k };
    el.attrs.push(attr);
    let e = k;
    while (e < end && /\s/.test(text[e]!)) e++;
    if (text[e] !== "=") return k;
    k = e + 1;
    while (k < end && /\s/.test(text[k]!)) k++;
    const q = text[k];
    if (dialect === "svelte" && q === "{") {
      const stop = closingOf(text, k + 1, "{", "}", end);
      attr.valueStart = k + 1;
      // (`href={a}/{b}`: text around it)
      if (/[\s/>]/.test(text[stop + 1] ?? ">")) {
        attr.value = text.slice(k + 1, stop);
        attr.braces = true;
        return stop + 1;
      }
    }
    if (q === '"' || q === "'") {
      attr.valueStart = k + 1;
      let stop = k + 1;
      for (; stop < end && text[stop] !== q; stop++)
        if (dialect === "svelte" && text[stop] === "{") {
          const b = closingOf(text, stop + 1, "{", "}", end);
          (attr.parts ??= []).push({ code: text.slice(stop + 1, b), start: stop + 1 });
          stop = b;
        }
      attr.value = text.slice(k + 1, stop);
      return stop + 1;
    }
    attr.valueStart = k;
    let stop = k;
    while (stop < end && !/[\s>]/.test(text[stop]!))
      if (dialect === "svelte" && text[stop] === "{") {
        const b = closingOf(text, stop + 1, "{", "}", end);
        (attr.parts ??= []).push({ code: text.slice(stop + 1, b), start: stop + 1 });
        stop = b + 1;
      } else stop++;
    attr.value = text.slice(k, stop);
    return stop;
  }
}
