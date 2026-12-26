import type { Condition, JsxProp } from "@pervidere/schema";
import type { CodeRef, RawJsxNode, TemplateExtract } from "../../extract/types.ts";
import type { SourceText } from "../../extract/util.ts";
import { boundNames, readTemplateCode, type TemplateCode } from "../../markup/expressions.ts";
import { type MarkupAttr, type MarkupElement, type MarkupNode, parseMarkup } from "../../markup/parse.ts";

/**
 * A Vue template: its elements as a render tree (`refOf`: the name a tag is in the script), and what
 * its code calls. `v-if` / `v-for` are conditions, `<slot>` a slot, `<template #name>` what's handed
 * to one.
 */
export function readVueTemplate(text: string, src: SourceText, start: number, end: number, refOf: (tag: string) => CodeRef | undefined): TemplateExtract {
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

  const visit = (nodes: MarkupNode[], outer: Condition[], scope: ReadonlySet<string>, out: RawJsxNode[]) => {
    let before: string[] = [];
    for (const n of nodes) {
      if (n.type === "expression") code(n.code, n.codeStart, scope);
      else if (n.type === "element") before = element(n, outer, scope, out, before);
    }
  };

  const element = (el: MarkupElement, outer: Condition[], scope: ReadonlySet<string>, out: RawJsxNode[], before: string[]): string[] => {
    let names = scope;
    let conds = outer;
    let next: string[] = [];
    const loc = src.loc(el.start);
    const find = (name: string) => el.attrs.find((a) => a.name === name);
    const loop = find("v-for");
    if (loop?.value) {
      const m = /^([\s\S]*?)\s+(?:in|of)\s+([\s\S]*)$/.exec(loop.value);
      if (m) {
        const list = m[2]!;
        code(list, loop.valueStart + loop.value.length - list.length, scope);
        names = new Set([...scope, ...boundNames(m[1]!.trim().replace(/^\((.*)\)$/s, "$1"))]);
        conds = [...conds, { kind: "map", expr: clip(list), at: src.loc(loop.start) }];
      }
    }
    const test = find("v-if") ?? find("v-else-if");
    if (test?.value) {
      code(test.value, test.valueStart, names);
      conds = [...conds, { kind: "if", expr: clip(test.value), at: src.loc(test.start), side: 0 }];
      next = test.name === "v-if" ? [clip(test.value)] : [...before, clip(test.value)];
    } else if (find("v-else")) conds = [...conds, { kind: "if", expr: `!(${before.join(" || ")})`, at: loc, side: 1 }];

    // `v-slot:item="{ row }"`, `#item="{ row }"`: names for what's inside, and which slot it fills
    const slot = el.attrs.find((a) => a.name.startsWith("#") || a.name.startsWith("v-slot"));
    const slotName = slot && (slot.name.replace(/^(#|v-slot:?)/, "") || "default");
    const inner = slot?.value ? new Set([...names, ...boundNames(slot.value)]) : names;

    const props: JsxProp[] = [];
    let is: MarkupAttr | undefined;
    for (const a of el.attrs) {
      if (a === loop || a === test || a === slot || a.name === "v-else") continue;
      const value = a.value ?? "";
      const event = /^(?:@|v-on:)([^.]*)/.exec(a.name);
      const bound = /^(?::|v-bind:|\.)([^.]*)/.exec(a.name);
      const directive = !event && !bound && a.name.startsWith("v-");
      if (event) code(value, a.valueStart, new Set([...names, "$event"]), true);
      else if (bound || directive) code(value || (bound ? camel(bound[1]!) : ""), a.valueStart, names);
      const name = event ? `@${event[1]}` : (bound?.[1] ?? a.name);
      if (name === "is") is = a;
      if (/^(to|href)$/.test(name)) {
        const href = bound ? linkOf(value) : value;
        if (href && (/^name:/.test(href) || (href.startsWith("/") && !href.startsWith("//")))) links.add(href.replace(/[?#].*$/, "") || "/");
      }
      props.push({ name, ...(a.value === undefined ? {} : { value: event || bound || directive ? clip(value) : JSON.stringify(clip(value)) }) });
    }

    if (el.tag === "slot") {
      const name = props.find((p) => p.name === "name")?.value?.replace(/^"|"$/g, "") ?? "children";
      out.push({ tag: name === "children" ? "slot" : `slot[${name}]`, native: true, props, conditions: conds, loc, children: [], slot: name === "default" ? "children" : name });
      visit(el.children, [], inner, out.at(-1)!.children);
      return next;
    }
    if (el.tag === "template") {
      // what it holds, where it stands; a named slot's content is handed over by that name
      const at = slotName && slotName !== "default" && !slotName.startsWith("[") ? [...conds, { kind: "prop" as const, expr: slotName }] : conds;
      visit(el.children, at, inner, out);
      return next;
    }
    // `<component :is="Tab">`
    const tag = el.tag === "component" && is?.value ? (is.name === "is" ? is.value : (/^[\w$.]+$/.exec(is.value.trim())?.[0] ?? el.tag)) : el.tag;
    const ref = refOf(tag);
    const node: RawJsxNode = { tag: el.tag === "component" && ref ? tag : el.tag, native: !ref && /^[a-z][A-Za-z0-9]*$/.test(el.tag) && el.tag !== "component", ...(ref ? { ref } : {}), props, conditions: conds, loc, children: [] };
    visit(el.children, [], inner, node.children);
    out.push(node);
    return next;
  };

  const tree: RawJsxNode[] = [];
  visit(parseMarkup(text, "vue", start, end), [], new Set(), tree);
  const uses = readTemplateCode(pieces, (i) => scopes[i]!).map(({ start: s, ...u }) => ({ ...u, ...src.loc(s) }));
  return { tree, uses, ...(links.size ? { links: [...links] } : {}) };
}

const camel = (s: string) => s.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());

/** `'/x'`, `` `/users/${id}` ``, `{ name: 'user', params }` (→ `name:user`), `{ path: '/x' }`. */
export function linkOf(value: string): string | undefined {
  const v = value.trim();
  const text = /^(['"`])([\s\S]*)\1$/.exec(v)?.[2];
  if (text !== undefined) return text.replace(/\$\{[^}]*\}/g, "[…]");
  const name = /^\{[\s\S]*?\bname:\s*(['"`])([^'"`]+)\1/.exec(v)?.[2];
  if (name) return `name:${name}`;
  const path = /^\{[\s\S]*?\bpath:\s*(['"`])([^'"`]+)\1/.exec(v)?.[2];
  return path?.replace(/\$\{[^}]*\}/g, "[…]");
}
