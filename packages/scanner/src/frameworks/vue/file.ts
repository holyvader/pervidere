import type { PropDef } from "@pervidere/schema";
import type { DeclExtract, FileExtract, TemplateExtract } from "../../extract/types.ts";
import { isFunction, memberName, type N, SourceText, unwrap } from "../../extract/util.ts";
import { type ComponentFile, type ComponentTools, exportDefault, only, rendersIn, setupFunction } from "../componentFile.ts";
import { type MarkupElement, parseMarkup } from "../../markup/parse.ts";
import { readVueTemplate } from "./template.ts";

/** Members of an options object that hold functions of the component: its methods, as a class's. */
const GROUPS = new Set(["methods", "computed", "watch"]);

/** A `.vue` file: `<script setup>` is the component's function; an options object becomes a class, so `this.save()` reads as one. */
export function vueFile(text: string, name: string): ComponentFile {
  const blocks = blocksOf(text);
  const scripts = blocks.filter((b) => b.tag === "script" && b.start < b.end);
  const setup = scripts.find((b) => b.attrs.has("setup"));
  const template = blocks.find((b) => b.tag === "template");
  const tsx = scripts.some((b) => /x$/.test(b.attrs.get("lang") ?? ""));
  let options: N | undefined;
  let macros: N[] = [];
  let read: TemplateExtract | undefined;
  /** Names the setup declares: anything else a template calls is imported, or (Nuxt) there without an import. */
  let names: ReadonlySet<string> | undefined;
  /** The template, read once the script's imports are known. */
  const markup = (out: FileExtract, src: SourceText): TemplateExtract | undefined => {
    if (read || !template || template.attrs.get("lang") === "pug") return read;
    const registered = componentsOption(options);
    const known = new Set([...out.imports.flatMap((i) => (i.type === "type-only" ? [] : i.names.map((n) => n.local))), ...out.decls.map((d) => d.local), name]);
    return (read = readVueTemplate(text, src, template.start, template.end, (tag) => {
      for (const n of namesOf(tag)) {
        const r = registered.get(n);
        if (r) return { local: r };
        if (known.has(n)) return { local: n };
        const [ns, member] = n.split(".");
        if (member && known.has(ns!)) return { local: ns!, member };
      }
      return undefined;
    }));
  };

  return {
    code: only(text, scripts.map((b) => [b.start, b.end])),
    lang: tsx ? "tsx" : "ts",
    shape(program) {
      const isOutside = (s: N) => s.type === "ImportDeclaration" || s.type.startsWith("TS") || !setup || s.start < setup.start || s.start >= setup.end;
      const outside = program.body.filter((s: N) => isOutside(s) || s.type.startsWith("Export"));
      const inside = program.body.filter((s: N) => !outside.includes(s));
      const own = outside.findIndex((s: N) => s.type === "ExportDefaultDeclaration");
      if (own >= 0) options = optionsOf(outside[own].declaration);
      if (setup) {
        if (own >= 0) outside.splice(own, 1);
        macros = macrosIn(inside);
        names = new Set(inside.flatMap(declared));
        program.body = [...outside, exportDefault(setupFunction(name, inside, text.length))];
      } else if (options) {
        outside[own] = exportDefault(optionsClass(name, options, text.length));
        program.body = outside;
      } else if (own < 0) program.body = [...outside, exportDefault(setupFunction(name, [], text.length))];
    },
    called: (out) => markup(out, new SourceText(text))?.uses.filter((u) => !u.event && !u.members.length).map((u) => u.root) ?? [],
    finish(decl, out, t) {
      decl.kind = "component";
      const props = [...propsFromMacros(macros, t), ...(options ? propsFromOptions(options, t) : [])];
      if (props.length) decl.props = props;
      const read = markup(out, t.src);
      if (!read) return;
      decl.renderTree = read.tree;
      decl.renders = rendersIn(read.tree);
      if (read.links?.length) decl.navigations = [...(decl.navigations ?? []), ...read.links.map((href) => ({ via: "link" as const, href }))];
      addUses(decl, out, read.uses, names);
    },
  };
}

/** Calls written in a template: of what the file imports or declares; the component's own functions are its body's already. */
export function addUses(decl: DeclExtract, out: FileExtract, uses: ReturnType<typeof readVueTemplate>["uses"], own?: ReadonlySet<string>) {
  const known = new Set([...out.imports.flatMap((i) => i.names.map((n) => n.local)), ...out.decls.filter((d) => d !== decl).map((d) => d.local)]);
  for (const u of uses) {
    if (!(known.has(u.root) || (own && !own.has(u.root) && !u.root.startsWith("$"))) || !(u.call || u.event) || u.members.length > 1) continue;
    const [member] = u.members;
    const same = decl.calls.find((c) => c.local === u.root && c.member === member && !c.in);
    if (same) {
      if (!u.event) delete same.event;
    } else decl.calls.push({ local: u.root, ...(member ? { member } : {}), line: u.line, col: u.col, ...(u.event ? { event: true as const } : {}) });
  }
}

/** The names a statement declares. */
export function declared(s: N): string[] {
  if (s.type === "FunctionDeclaration" || s.type === "ClassDeclaration") return s.id ? [s.id.name] : [];
  if (s.type !== "VariableDeclaration") return [];
  const out: string[] = [];
  const visit = (p: N) => {
    if (p?.type === "Identifier") out.push(p.name);
    else if (p?.type === "ObjectPattern") p.properties.forEach((q: N) => visit(q.type === "RestElement" ? q.argument : q.value));
    else if (p?.type === "ArrayPattern") p.elements.forEach(visit);
    else if (p?.type === "AssignmentPattern") visit(p.left);
    else if (p?.type === "RestElement") visit(p.argument);
  };
  s.declarations.forEach((d: N) => visit(d.id));
  return out;
}

interface Block {
  tag: string;
  attrs: Map<string, string>;
  /** What's between its tags. */
  start: number;
  end: number;
}

/** The file's top-level blocks. */
export function blocksOf(text: string): Block[] {
  const out: Block[] = [];
  const open = /<(script|template|style|[a-z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|<!--[\s\S]*?-->/g;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    if (!m[1]) continue;
    const attrs = new Map([...m[2]!.matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+)))?/g)].map((a) => [a[1]!, a[2] ?? a[3] ?? a[4] ?? ""]));
    const start = open.lastIndex;
    let end = start;
    if (!m[3]) {
      if (m[1] === "template") {
        // (templates nest: read to the one that closes it)
        const el = parseMarkup(text, "vue", m.index).find((n): n is MarkupElement => n.type === "element");
        open.lastIndex = el?.end ?? text.length;
        end = text.lastIndexOf("</", open.lastIndex);
        if (end < start) end = open.lastIndex;
      } else {
        const close = text.indexOf(`</${m[1]}`, start);
        end = close < 0 ? text.length : close;
        open.lastIndex = close < 0 ? text.length : text.indexOf(">", close) + 1;
      }
    }
    out.push({ tag: m[1], attrs, start, end });
  }
  return out;
}

/** The names a tag may have in the script: `user-card` → UserCard, userCard. */
export function namesOf(tag: string): string[] {
  // (an HTML element; `<item>` could be one of the script's, but no one names them so)
  if (/^[a-z][a-z0-9]*$/.test(tag)) return [];
  const camel = tag.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
  return [...new Set([tag, camel.charAt(0).toUpperCase() + camel.slice(1), camel])];
}

/** `{ … }`, `defineComponent({ … })`, `Vue.extend({ … })`. */
function optionsOf(e: N): N | undefined {
  const x = unwrap(e);
  if (x?.type === "ObjectExpression") return x;
  if (x?.type === "CallExpression") {
    const arg = x.arguments?.map(unwrap).find((a: N) => a?.type === "ObjectExpression");
    if (arg) return arg;
    const fn = unwrap(x.arguments?.[0]);
    // `defineComponent((props) => …)`: its function as `setup`
    return isFunction(fn) ? { type: "ObjectExpression", properties: [{ type: "Property", key: { type: "Identifier", name: "setup", start: fn.start, end: fn.start }, value: fn, start: fn.start, end: fn.end }], start: fn.start, end: fn.end } : undefined;
  }
  return undefined;
}
const entry = (o: N | undefined, key: string): N | undefined => unwrap(o?.properties?.find((p: N) => p.type === "Property" && memberName(p.key) === key)?.value);

function optionsClass(name: string, o: N, end: number): N {
  const members: N[] = [];
  const add = (p: N, computed = false) => {
    if (p.type !== "Property" || p.computed) return;
    let v = unwrap(p.value);
    // `total: { get() {…} }`, a watcher's `{ handler() {…}, immediate: true }`
    if (v?.type === "ObjectExpression") v = entry(v, "get") ?? entry(v, "handler");
    if (isFunction(v)) members.push({ type: "MethodDefinition", key: p.key, value: v, kind: computed ? "get" : "method", computed: false, static: false, decorators: [], start: p.start, end: p.end });
    else members.push({ type: "PropertyDefinition", key: p.key, value: p.value, computed: false, static: false, decorators: [], start: p.start, end: p.end });
  };
  for (const p of o.properties) {
    const key = p.type === "Property" ? memberName(p.key) : undefined;
    const group = key && GROUPS.has(key) ? unwrap(p.value) : undefined;
    if (group?.type === "ObjectExpression") for (const q of group.properties) add(q, key === "computed");
    else if (key !== "components" && key !== "props" && key !== "name") add(p);
  }
  return { type: "ClassDeclaration", id: { type: "Identifier", name, start: 0, end: 0 }, superClass: null, body: { type: "ClassBody", body: members, start: o.start, end: o.end }, decorators: [], start: 0, end, component: true };
}

function componentsOption(o: N | undefined): Map<string, string> {
  const c = entry(o, "components");
  return new Map((c?.type === "ObjectExpression" ? c.properties : []).flatMap((p: N) => (p.type === "Property" && unwrap(p.value)?.type === "Identifier" ? [[memberName(p.key)!, unwrap(p.value).name]] : [])));
}

/** `defineProps`, `withDefaults(defineProps…)`, `defineEmits`, `defineModel` calls, at the top of `<script setup>`. */
function macrosIn(stmts: N[]): N[] {
  const out: N[] = [];
  const look = (e: N) => {
    const x = unwrap(e);
    if (x?.type === "CallExpression" && /^(defineProps|withDefaults|defineEmits|defineModel)$/.test(unwrap(x.callee)?.name ?? "")) out.push(x);
  };
  for (const s of stmts) {
    if (s.type === "ExpressionStatement") look(s.expression);
    else if (s.type === "VariableDeclaration") for (const d of s.declarations) look(d.init && Object.assign(unwrap(d.init), { into: d.id }));
  }
  return out;
}

function propsFromMacros(macros: N[], t: ComponentTools): PropDef[] {
  const out: PropDef[] = [];
  const clip = (n: N, max = 60) => t.src.slice(n, max);
  for (const m of macros) {
    let call = m;
    let defaults: N | undefined;
    if (unwrap(m.callee).name === "withDefaults") {
      call = unwrap(m.arguments?.[0]);
      defaults = unwrap(m.arguments?.[1]);
    }
    const what = unwrap(call?.callee)?.name;
    const type = call?.typeArguments?.params?.[0];
    const arg = unwrap(call?.arguments?.[0]);
    if (what === "defineProps") {
      const list = type ? (t.propsOfType(type) ?? []) : propsFromOption(arg, t);
      // `const { size = "md" } = defineProps<…>()`
      const given = new Map<string, string>();
      for (const p of defaults?.type === "ObjectExpression" ? defaults.properties : []) if (p.type === "Property") given.set(memberName(p.key) ?? "", clip(p.value));
      for (const p of m.into?.type === "ObjectPattern" ? m.into.properties : []) if (p.type === "Property" && p.value?.type === "AssignmentPattern") given.set(memberName(p.key) ?? "", clip(p.value.right));
      for (const p of list) out.push(given.has(p.name) ? { ...p, optional: true, default: given.get(p.name) } : p);
    } else if (what === "defineModel") {
      const name = arg?.type === "Literal" && typeof arg.value === "string" ? arg.value : "modelValue";
      out.push({ name, type: type ? clip(type, 160) : undefined, written: type ? clip(type, 160) : undefined, optional: true });
    } else if (what === "defineEmits") {
      const names = arg?.type === "ArrayExpression" ? arg.elements.map((e: N) => e?.value).filter(Boolean) : arg?.type === "ObjectExpression" ? arg.properties.map((p: N) => memberName(p.key)) : type?.type === "TSTypeLiteral" ? type.members.flatMap((x: N) => (x.type === "TSPropertySignature" || x.type === "TSMethodSignature" ? [memberName(x.key)] : (x.params?.[0]?.typeAnnotation?.typeAnnotation?.literal?.value ?? []))) : [];
      for (const n of names) if (n) out.push({ name: `@${n}`, type: "event", optional: true });
    }
  }
  return out;
}

/** `props: { title: String, size: { type: String as PropType<Size>, default: "md", required: true } }`, `props: ["title"]`. */
function propsFromOption(x: N | undefined, t: ComponentTools): PropDef[] {
  if (x?.type === "ArrayExpression") return x.elements.flatMap((e: N) => (typeof e?.value === "string" ? [{ name: e.value, optional: true }] : []));
  if (x?.type !== "ObjectExpression") return [];
  return x.properties.flatMap((p: N): PropDef[] => {
    const name = p.type === "Property" ? memberName(p.key) : undefined;
    if (!name) return [];
    const v = unwrap(p.value);
    const typeOf = (e: N | undefined): string | undefined => {
      if (!e) return undefined;
      const written = t.src.slice(e, 160);
      const as = /\bas\s+(?:\(\)\s*=>\s*|PropType<)([\s\S]+?)>?$/.exec(written)?.[1];
      return as ?? written.replace(/\b(String|Number|Boolean)\b/g, (w) => w.toLowerCase()).replace(/^\[(.*)\]$/, (_, l: string) => l.split(/,\s*/).join(" | "));
    };
    if (v?.type !== "ObjectExpression") return [{ name, type: typeOf(p.value), written: typeOf(p.value), optional: true }];
    const raw = v.properties.find((q: N) => memberName(q.key) === "type")?.value;
    const def = v.properties.find((q: N) => memberName(q.key) === "default")?.value;
    return [{ name, type: typeOf(raw), written: typeOf(raw), optional: entry(v, "required")?.value !== true, ...(def ? { default: t.src.slice(def, 60) } : {}) }];
  });
}

const propsFromOptions = (o: N, t: ComponentTools): PropDef[] => {
  const emits = entry(o, "emits");
  return [...propsFromOption(entry(o, "props"), t), ...(emits?.type === "ArrayExpression" ? emits.elements.flatMap((e: N) => (typeof e?.value === "string" ? [{ name: `@${e.value}`, type: "event", optional: true }] : [])) : [])];
};
