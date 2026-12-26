import type { PropDef } from "@pervidere/schema";
import type { AngularClass } from "../../extract/types.ts";
import { memberName, type N, SourceText, unwrap } from "../../extract/util.ts";
import type { ExtractHooks } from "../extract.ts";
import { readAngularTemplate } from "./template.ts";

const KINDS: Record<string, AngularClass["type"]> = { Component: "component", Directive: "directive", Pipe: "pipe", Injectable: "injectable", NgModule: "module" };

/** A class's Angular decorator, and its options. */
function decoratorOf(cls: N): { type: AngularClass["type"]; options?: N } | undefined {
  for (const d of cls.decorators ?? []) {
    const call = unwrap(d.expression);
    const name = call?.type === "CallExpression" ? unwrap(call.callee)?.name : undefined;
    if (name && Object.hasOwn(KINDS, name)) {
      const options = unwrap(call.arguments?.[0]);
      return { type: KINDS[name]!, options: options?.type === "ObjectExpression" ? options : undefined };
    }
  }
  return undefined;
}

const textOf = (e: N): { text: string; start: number; end: number } | undefined => {
  const x = unwrap(e);
  if (x?.type === "Literal" && typeof x.value === "string") return { text: x.value, start: x.start + 1, end: x.end - 1 };
  if (x?.type === "TemplateLiteral") return { text: x.quasis.map((q: N) => q.value?.cooked ?? "").join("…"), start: x.start + 1, end: x.end - 1 };
  // `'a' + 'b'`
  if (x?.type === "BinaryExpression" && x.operator === "+") {
    const [l, r] = [textOf(x.left), textOf(x.right)];
    return l && r ? { text: l.text + r.text, start: l.start, end: r.end } : undefined;
  }
  return undefined;
};
const names = (e: N): string[] => {
  const x = unwrap(e);
  return x?.type === "ArrayExpression" ? x.elements.flatMap((i: N) => (unwrap(i)?.type === "Identifier" ? [unwrap(i).name] : unwrap(i)?.type === "CallExpression" && unwrap(unwrap(i).callee)?.type === "MemberExpression" ? names({ type: "ArrayExpression", elements: [unwrap(unwrap(i).callee).object] }) : [])) : [];
};

/** Angular in a file: decorated classes (components, directives, pipes, modules), their inputs and outputs, templates; and `.html` templates. */
export const angularExtract: ExtractHooks = {
  id: "angular",
  classKind(cls) {
    const d = decoratorOf(cls);
    return d && (d.type === "component" || d.type === "directive" ? "component" : "function");
  },
  classDecl(cls, decl, { src, addImport, instancesOf }) {
    const d = decoratorOf(cls);
    if (!d) return;
    const prop = (key: string) => d.options?.properties.find((p: N) => p.type === "Property" && memberName(p.key) === key)?.value;
    const out: AngularClass = { type: d.type, fields: {} };
    for (const [k, v] of instancesOf(cls.body)) if (k.startsWith("this.")) out.fields[k.slice(5)] = v;
    const selector = textOf(prop(d.type === "pipe" ? "name" : "selector"))?.text;
    if (selector) out.selector = selector.replace(/\s+/g, " ").trim();
    const local = (path: string) => (/^[./]/.test(path) ? path : `./${path}`);
    const url = textOf(prop("templateUrl"))?.text;
    if (url) addImport((out.templateUrl = local(url)), true);
    const inline = textOf(prop("template"));
    // (read where it stands in the file, so its places are the file's)
    if (inline) out.template = readAngularTemplate(src.text, src, inline.start, inline.end);
    const styles = unwrap(prop("styleUrls"));
    for (const s of [...(styles?.type === "ArrayExpression" ? styles.elements : []), prop("styleUrl")]) {
      const path = s && textOf(s)?.text;
      if (path) addImport(local(path));
    }
    if (d.type === "module") {
      const [imports, bootstrap] = [names(prop("imports")), names(prop("bootstrap"))];
      if (imports.length) out.imports = imports;
      if (bootstrap.length) out.bootstrap = bootstrap;
    }
    decl.angular = out;
    if (d.type === "component" || d.type === "directive") {
      const props = inputsOf(cls, src);
      if (props.length) decl.props = props;
      // (React's rule for a class's methods doesn't fit: the graph tells what runs on load, angular/index.ts)
    }
  },
  otherFile(absPath, text, out, src) {
    if (!/\.html$/.test(absPath)) return false;
    out.template = readAngularTemplate(text, src);
    return true;
  },
  navigation(n, add, pathOf) {
    // `router.navigate(["/users", id])`, `router.navigateByUrl("/x")`
    if (n.type !== "CallExpression") return;
    const callee = unwrap(n.callee);
    const method = callee?.type === "MemberExpression" ? memberName(callee.property) : undefined;
    if (method === "navigateByUrl" || method === "parseUrl") add("push", pathOf(n.arguments?.[0]));
    else if (method === "navigate" || method === "createUrlTree") {
      const list = unwrap(n.arguments?.[0]);
      if (list?.type === "ArrayExpression" && list.elements.length) add("push", commandsPath(list, pathOf));
    }
  },
};

/** Router commands as a path: `["/users", id, "edit"]` → `/users/[…]/edit`. */
export function commandsPath(list: N, pathOf: (e: N) => string | undefined): string | undefined {
  const [first, ...rest] = list.elements;
  const head = pathOf(first);
  if (!head) return undefined;
  const parts = rest.flatMap((e: N) => {
    const x = unwrap(e);
    if (x?.type === "ObjectExpression") return [];
    return [x?.type === "Literal" ? String(x.value) : "[…]"];
  });
  return [head.replace(/\/$/, ""), ...parts].join("/") || "/";
}

/** `@Input() user: User`, `user = input.required<User>()`, `@Output() saved`, `saved = output<User>()`, `value = model(0)`. */
function inputsOf(cls: N, src: SourceText): PropDef[] {
  const out: PropDef[] = [];
  for (const m of cls.body?.body ?? []) {
    if (m.type !== "PropertyDefinition" && m.type !== "MethodDefinition" && m.type !== "AccessorProperty") continue;
    const name = memberName(m.key);
    if (!name) continue;
    const type = (n: N | undefined) => (n ? src.slice(n, 160) : undefined);
    const dec = (m.decorators ?? []).map((d: N) => unwrap(d.expression)).find((c: N) => c?.type === "CallExpression" && /^(Input|Output)$/.test(unwrap(c.callee)?.name ?? ""));
    if (dec) {
      const input = unwrap(dec.callee).name === "Input";
      const opt = unwrap(dec.arguments?.[0]);
      const field = (k: string) => (opt?.type === "ObjectExpression" ? unwrap(opt.properties.find((p: N) => memberName(p.key) === k)?.value) : undefined);
      const alias = opt?.type === "Literal" ? opt.value : field("alias")?.value;
      const written = type(m.typeAnnotation?.typeAnnotation ?? (m.kind === "set" ? m.value?.params?.[0]?.typeAnnotation?.typeAnnotation : undefined));
      const required = field("required")?.value === true;
      out.push({ name: alias || name, type: input ? written : (written ?? type(m.value?.typeArguments && m.value) ?? "output"), written, optional: !input || !required, default: input && m.type === "PropertyDefinition" && m.value ? src.slice(m.value, 60) : undefined });
      continue;
    }
    const call = unwrap(m.value);
    if (m.type !== "PropertyDefinition" || call?.type !== "CallExpression") continue;
    const callee = unwrap(call.callee);
    const required = callee?.type === "MemberExpression" && memberName(callee.property) === "required";
    const maker = required ? unwrap(callee.object)?.name : callee?.name;
    if (maker !== "input" && maker !== "model" && maker !== "output") continue;
    const written = type(call.typeArguments?.params?.[0]);
    const initial = !required && maker !== "output" && call.arguments?.[0] ? src.slice(call.arguments[0], 60) : undefined;
    out.push({ name, type: maker === "output" ? `output${written ? `<${written}>` : ""}` : written, written, optional: !required, default: initial });
  }
  return out;
}
