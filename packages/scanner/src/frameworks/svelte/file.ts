import type { PropDef } from "@pervidere/schema";
import type { FileExtract, TemplateExtract } from "../../extract/types.ts";
import { memberName, type N, SourceText, unwrap } from "../../extract/util.ts";
import { type ComponentFile, type ComponentTools, exportDefault, only, rendersIn, setupFunction } from "../componentFile.ts";
import { addUses, blocksOf, declared } from "../vue/file.ts";
import { readSvelteTemplate } from "./template.ts";

/** A `.svelte` file: its script is the component's function (`<script module>` stays the file's), the rest its markup. */
export function svelteFile(text: string, name: string): ComponentFile {
  const scripts = blocksOf(text).filter((b) => b.tag === "script" && b.start < b.end);
  const shared = scripts.find((b) => b.attrs.has("module") || b.attrs.get("context") === "module");
  let inside: N[] = [];
  let names: ReadonlySet<string> = new Set();
  let read: TemplateExtract | undefined;
  const props = new Set<string>();
  const markup = (out: FileExtract, src: SourceText): TemplateExtract => {
    if (read) return read;
    const known = new Set([...out.imports.flatMap((i) => (i.type === "type-only" ? [] : i.names.map((n) => n.local))), ...out.decls.map((d) => d.local), name]);
    return (read = readSvelteTemplate(text, src, (tag) => {
      if (tag === "svelte:self") return { local: name };
      const [head, member] = tag.split(".");
      if (known.has(head!)) return member ? { local: head!, member } : { local: head! };
      return undefined;
    }, props));
  };

  return {
    code: only(text, scripts.map((b) => [b.start, b.end])),
    lang: "ts",
    shape(program) {
      const own = (s: N) => s.type === "ImportDeclaration" || s.type.startsWith("TS") || (!!shared && s.start >= shared.start && s.start < shared.end);
      const outside = program.body.filter(own);
      // `export let x`, `export function f()` in the component's script are its props and methods, not the file's exports
      inside = program.body.filter((s: N) => !own(s)).map((s: N) => (s.type === "ExportNamedDeclaration" && s.declaration ? Object.assign(s.declaration, { prop: true }) : s));
      // (an exported type is the file's)
      const types = inside.filter((s) => s.type.startsWith("TS"));
      inside = inside.filter((s) => !types.includes(s));
      names = new Set(inside.flatMap(declared));
      for (const p of propNames(inside)) props.add(p);
      program.body = [...outside, ...types, exportDefault(setupFunction(name, inside, text.length))];
    },
    called: (out) => markup(out, new SourceText(text)).uses.filter((u) => !u.event && !u.members.length).map((u) => u.root),
    finish(decl, out, t) {
      decl.kind = "component";
      const list = propsOf(inside, t);
      if (list.length) decl.props = list;
      const m = markup(out, t.src);
      decl.renderTree = m.tree;
      decl.renders = rendersIn(m.tree);
      if (m.links?.length) decl.navigations = [...(decl.navigations ?? []), ...m.links.map((href) => ({ via: "link" as const, href }))];
      addUses(decl, out, m.uses, names);
    },
  };
}

/** `let { … } = $props()`'s declaration. */
const runeOf = (stmts: N[]): N | undefined => stmts.flatMap((s) => (s.type === "VariableDeclaration" ? s.declarations : [])).find((d: N) => unwrap(d.init)?.type === "CallExpression" && unwrap(unwrap(d.init).callee)?.name === "$props");

function propNames(stmts: N[]): string[] {
  const rune = runeOf(stmts);
  const given = rune?.id?.type === "ObjectPattern" ? rune.id.properties.flatMap((p: N) => (p.type === "Property" ? [memberName(p.key) ?? ""] : [])) : [];
  return [...given, ...stmts.filter((s) => s.prop && s.type === "VariableDeclaration" && s.kind === "let").flatMap(declared)];
}

function propsOf(stmts: N[], t: ComponentTools): PropDef[] {
  const clip = (n: N, max = 60) => t.src.slice(n, max);
  const rune = runeOf(stmts);
  if (rune) {
    const type = rune.id.typeAnnotation?.typeAnnotation ?? unwrap(rune.init).typeArguments?.params?.[0];
    const list = type ? (t.propsOfType(type) ?? []) : [];
    const byName = new Map(list.map((p) => [p.name, p]));
    for (const p of rune.id.type === "ObjectPattern" ? rune.id.properties : []) {
      const name = p.type === "Property" ? memberName(p.key) : undefined;
      if (!name) continue;
      const known = byName.get(name) ?? { name, optional: false };
      const def = p.value?.type === "AssignmentPattern" ? unwrap(p.value.right) : undefined;
      // `value = $bindable(0)`
      const value = def?.type === "CallExpression" && unwrap(def.callee)?.name === "$bindable" ? def.arguments?.[0] : def;
      byName.set(name, def ? { ...known, optional: true, ...(value ? { default: clip(value) } : {}) } : known);
    }
    return [...byName.values()];
  }
  return stmts
    .filter((s) => s.prop && s.type === "VariableDeclaration" && s.kind === "let")
    .flatMap((s) => s.declarations.map((d: N): PropDef => {
      const type = d.id.typeAnnotation ? clip(d.id.typeAnnotation.typeAnnotation, 160) : undefined;
      return { name: d.id.name, type, written: type, optional: !!d.init, ...(d.init ? { default: clip(d.init) } : {}) };
    }));
}
