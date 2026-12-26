import type { Condition, JsxProp } from "@pervidere/schema";
import type { CodeRef, RawJsxNode, TemplateExtract } from "../../extract/types.ts";
import type { SourceText } from "../../extract/util.ts";
import { boundNames, readTemplateCode, type TemplateCode } from "../../markup/expressions.ts";
import { closingOf, type MarkupBlock, type MarkupElement, type MarkupNode, parseMarkup } from "../../markup/parse.ts";

/**
 * A Svelte component's markup: its elements as a render tree and what its code calls. `{#if}`,
 * `{#each}` and `{#await}` are conditions; `{@render header()}` and `<slot name>` are where a prop's
 * content goes; a `{#snippet header()}` or `slot="header"` inside a component is what it's handed.
 */
export function readSvelteTemplate(text: string, src: SourceText, refOf: (tag: string) => CodeRef | undefined, props: ReadonlySet<string>): TemplateExtract {
  const pieces: TemplateCode[] = [];
  const scopes: ReadonlySet<string>[] = [];
  const links = new Set<string>();
  const code = (c: string, at: number, scope: ReadonlySet<string>, event = false) => {
    if (!c.trim()) return;
    pieces.push({ code: c, start: at, ...(event ? { event: true as const } : {}) });
    scopes.push(scope);
  };
  const clip = (s: string) => {
    const t = s.replace(/\s+/g, " ").trim();
    return t.length > 160 ? `${t.slice(0, 159)}…` : t;
  };

  /** `inside`: the component the nodes are written in. */
  const visit = (nodes: MarkupNode[], outer: Condition[], scope: ReadonlySet<string>, out: RawJsxNode[], inside?: RawJsxNode) => {
    let before: { list: string[]; kind: string } = { list: [], kind: "" };
    let names = scope;
    // (a snippet can be rendered before it's written)
    const snippets = nodes.flatMap((n) => (n.type === "block" && n.name === "snippet" ? [/^\s*([\w$]+)/.exec(n.params)?.[1] ?? ""] : []));
    if (snippets.length) names = new Set([...names, ...snippets]);
    for (const n of nodes) {
      if (n.type === "expression") {
        if (n.name === "const") {
          const m = /^\s*([\s\S]*?)\s*=(?!=)/.exec(n.code);
          if (!m) continue;
          code(n.code.slice(m[0].length), n.codeStart + m[0].length, names);
          names = new Set([...names, ...boundNames(m[1]!)]);
        } else if (n.name === "render") {
          const called = /^\s*([\w$]+)/.exec(n.code)?.[1];
          if (called && props.has(called) && !names.has(called)) out.push({ tag: `{@render ${called}}`, native: true, props: [], conditions: outer, loc: src.loc(n.start), children: [], slot: called });
          code(n.code, n.codeStart, names);
        } else code(n.code, n.codeStart, names);
      } else if (n.type === "block") before = block(n, outer, names, out, before, inside);
      else if (n.tag !== "script" && n.tag !== "style") element(n, outer, names, out);
    }
  };

  const block = (b: MarkupBlock, outer: Condition[], scope: ReadonlySet<string>, out: RawJsxNode[], before: { list: string[]; kind: string }, inside?: RawJsxNode) => {
    const at = src.loc(b.start);
    let names = scope;
    let conds = outer;
    let next = before;
    const params = b.params;
    const test = clip(params);
    if (b.name === "if" || b.name === "else if") {
      code(params, b.paramsStart, scope);
      conds = [...outer, { kind: "if", expr: test, at, side: 0 }];
      next = { kind: "if", list: b.name === "if" ? [test] : [...before.list, test] };
    } else if (b.name === "each") {
      // `items as item, i (item.id)`
      const as = /\s+as\s+/.exec(params);
      const list = as ? params.slice(0, as.index) : params;
      code(list, b.paramsStart, scope);
      if (as) {
        let rest = params.slice(as.index + as[0].length);
        const key = /\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*$/.exec(rest);
        if (key) rest = rest.slice(0, key.index);
        names = new Set([...scope, ...boundNames(rest.trim())]);
        if (key) code(key[1]!, b.paramsStart + params.lastIndexOf(key[0]) + 1, names);
      }
      conds = [...outer, { kind: "map", expr: clip(list), at }];
      next = { kind: "each", list: [clip(list)] };
    } else if (b.name === "else") conds = [...outer, { kind: "if", expr: before.kind === "each" ? `!(${before.list[0]}).length` : `!(${before.list.join(" || ")})`, at, side: 1 }];
    else if (b.name === "await") {
      const then = /\s+then\s+([\s\S]+)$/.exec(params);
      const what = then ? params.slice(0, then.index) : params;
      code(what, b.paramsStart, scope);
      if (then) names = new Set([...scope, ...boundNames(then[1]!)]);
      conds = [...outer, { kind: "suspense", expr: then ? clip(what) : `waiting for ${clip(what)}` }];
      next = { kind: "await", list: [clip(what)] };
    } else if (b.name === "then" || b.name === "catch") {
      if (params.trim()) names = new Set([...scope, ...boundNames(params)]);
      conds = [...outer, b.name === "then" ? { kind: "suspense", expr: before.list[0] ?? "" } : { kind: "error-boundary", expr: before.list[0] ?? "" }];
    } else if (b.name === "key") code(params, b.paramsStart, scope);
    else if (b.name === "snippet") {
      const open = params.indexOf("(");
      const name = params.slice(0, open < 0 ? undefined : open).trim();
      if (open >= 0) names = new Set([...scope, ...paramNames(params.slice(open + 1, closingOf(params, open + 1, "(", ")")))]);
      // inside a component's tags: handed to it by that name
      conds = [...outer, inside && name !== "children" ? { kind: "prop", expr: name } : { kind: "render-prop", expr: `{#snippet ${name}}` }];
      if (inside && name === "children") conds = outer;
    }
    visit(b.children, conds, names, out);
    return next;
  };

  const element = (el: MarkupElement, outer: Condition[], scope: ReadonlySet<string>, out: RawJsxNode[]) => {
    const list: JsxProp[] = [];
    let conds = outer;
    let names = scope;
    let dynamic: string | undefined;
    for (const a of el.attrs) {
      const value = a.value ?? "";
      const event = /^on[:a-z]/.test(a.name) && (a.braces || a.name.startsWith("on:"));
      if (a.name.startsWith("let:")) {
        names = new Set([...names, ...(a.value ? boundNames(value) : [a.name.slice(4)])]);
        continue;
      }
      if (a.name === "slot" && !a.braces && value) {
        conds = [...conds, { kind: "prop", expr: value }];
        continue;
      }
      if (a.braces) code(value, a.valueStart, names, event);
      else for (const p of a.parts ?? []) code(p.code, p.start, names, event);
      // `use:tooltip`, `transition:fade`, `bind:value`: the name itself is used
      const uses = /^(?:use|transition|in|out|animate):([\w$.]+)/.exec(a.name)?.[1];
      if (uses) code(uses, a.start + a.name.indexOf(uses), names);
      if (a.name === "this" && a.braces) dynamic = value.trim();
      if (a.name === "href" || a.name === "action") {
        const raw = a.braces ? (/^\s*(['"`])([\s\S]*)\1\s*$/.exec(value)?.[2]?.replace(/\$\{[^}]*\}/g, "[…]") ?? /^\s*(?:resolve|resolveRoute)\(\s*(['"`])([^'"`]*)\1/.exec(value)?.[2]) : value.replace(/\{[^}]*\}/g, "[…]");
        if (raw?.startsWith("/") && !raw.startsWith("//")) links.add(raw.replace(/[?#].*$/, "") || "/");
      }
      list.push(a.name === "..." ? { name: `...${clip(value)}`, isSpread: true } : { name: a.name, ...(a.value === undefined ? {} : { value: a.braces ? clip(value) : JSON.stringify(clip(value)) }) });
    }
    const loc = src.loc(el.start);
    if (el.tag === "slot") {
      const name = list.find((p) => p.name === "name")?.value?.replace(/^"|"$/g, "") ?? "children";
      out.push({ tag: name === "children" ? "slot" : `slot[${name}]`, native: true, props: list, conditions: conds, loc, children: [], slot: name });
      visit(el.children, [], names, out.at(-1)!.children);
      return;
    }
    // nothing of its own on screen
    if (/^svelte:(head|fragment|options|window|document|body|boundary)$/.test(el.tag)) return visit(el.children, conds, names, out);
    const tag = (el.tag === "svelte:component" || el.tag === "svelte:element") && dynamic && /^[\w$.]+$/.test(dynamic) ? dynamic : el.tag;
    const ref = /^[A-Z]|\.|^svelte:self$/.test(tag) ? refOf(tag) : undefined;
    const node: RawJsxNode = { tag, native: !ref && !/^[A-Z]|\./.test(tag), ...(ref ? { ref } : {}), props: list, conditions: conds, loc, children: [] };
    visit(el.children, [], names, node.children, node.native ? undefined : node);
    out.push(node);
  };

  const tree: RawJsxNode[] = [];
  visit(parseMarkup(text, "svelte"), [], new Set(), tree);
  const uses = readTemplateCode(pieces, (i) => scopes[i]!).map(({ start: s, ...u }) => ({ ...u, ...src.loc(s) }));
  return { tree, uses, ...(links.size ? { links: [...links] } : {}) };
}

/** `row, i = 0, { a }`: the names a snippet's parameters bind. */
function paramNames(params: string): string[] {
  return params.trim() ? boundNames(params) : [];
}
