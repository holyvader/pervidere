import type { CodeRef, IpcExtract } from "../../extract/types.ts";
import { isFunction, memberName, type N, runsOnEvent, unwrap, walk } from "../../extract/util.ts";
import type { DeclCandidate, ExtractHooks } from "../extract.ts";

/**
 * Electron: what a file says between the main process and the windows. Channels answered
 * (`ipcMain.handle("save", fn)`, `ipcRenderer.on("saved", fn)`), messages sent (`ipcRenderer.invoke`,
 * `webContents.send`), what the preload script gives the page (`contextBridge.exposeInMainWorld`) and
 * the page's calls of it (`window.api.save()`). A handler, or a function given to the page, written in
 * place becomes a declaration of its own.
 */
const NEEDS = /\bipcMain\b|\bipcRenderer\b|\bcontextBridge\b|\bwebContents\b|\.sender\.send\b|\.reply\(|\b(window|globalThis|self)\s*(\?\.|\.|\[)|\b(ipc|electron|\w*[aA](pi|PI)|bridge)\??\.\w/;
/** What a page calls a preload's API by when it leaves `window` out. */
const BRIDGE_NAME = /^(ipc|electron|bridge|\w*[aA](pi|PI))$/;

/** `window.api?.files.save` → its names, from the root; undefined when something in it is computed or called. */
function pathOf(e: N): string[] | undefined {
  let x = unwrap(e);
  if (x?.type === "ChainExpression") x = unwrap(x.expression);
  if (x?.type === "Identifier") return [x.name];
  if (x?.type === "ThisExpression") return ["this"];
  if (x?.type === "CallExpression") {
    const c = pathOf(x.callee);
    return c && [...c.slice(0, -1), `${c.at(-1)}()`];
  }
  if (x?.type !== "MemberExpression") return undefined;
  const name = x.computed ? (unwrap(x.property)?.type === "Literal" ? String(unwrap(x.property).value) : undefined) : memberName(x.property);
  const o = pathOf(x.object);
  return o && name ? [...o, name] : undefined;
}
function textOf(e: N): string | undefined {
  const x = unwrap(e);
  if (x?.type === "Literal" && typeof x.value === "string") return x.value;
  if (x?.type === "TemplateLiteral") return x.quasis.map((q: N, i: number) => (q.value?.cooked ?? "") + (i < x.expressions.length ? (textOf(x.expressions[i]) ?? "[…]") : "")).join("");
  const path = x?.type === "Identifier" || x?.type === "MemberExpression" ? pathOf(x) : undefined;
  return path && `{${path.join(".")}}`;
}

export const electronExtract: ExtractHooks = {
  id: "electron",
  prepare(program, out, { src }, add) {
    if (!NEEDS.test(src.text)) return;
    const ipc: IpcExtract = { answers: [], sends: [], uses: [] };
    const names = new Set<string>();
    const consts = new Map<string, N>();
    const known = new Set<string>();
    for (const s of program.body) {
      if (s.type === "ImportDeclaration") {
        for (const x of s.specifiers ?? []) known.add(x.local.name);
        if (s.source.value === "electron" && s.specifiers?.some((x: N) => s.importKind !== "type" && x.importKind !== "type" && /^(app|BrowserWindow|ipcMain|Tray|Menu|dialog|default)$/.test(memberName(x.imported) ?? "default"))) ipc.main = true;
      }
      const d = s.type === "ExportNamedDeclaration" ? s.declaration : s;
      if (d?.type === "VariableDeclaration") for (const v of d.declarations) if (v.id?.name) (consts.set(v.id.name, v.init), known.add(v.id.name));
      if (d?.id?.name) (names.add(d.id.name), known.add(d.id.name));
    }
    const declare = (fn: N, wanted: string, put: (id: N) => void): CodeRef => {
      let local = wanted;
      for (let i = 2; names.has(local); i++) local = `${wanted} (${i})`;
      names.add(local);
      add({ local, fn, kind: "function", wrapped: false } satisfies DeclCandidate);
      put({ type: "Identifier", name: local, start: fn.start, end: fn.end });
      return { local };
    };
    const at = (n: N) => {
      const callee = unwrap(n.callee);
      const l = src.loc((callee?.type === "MemberExpression" ? callee.property : n).start);
      return { line: l.line, col: l.col };
    };
    /** The functions of an object given to the page, each a declaration; objects in it too. */
    const give = (o: N, name: string, depth = 0) => {
      for (const p of o.properties) {
        const key = p.type === "Property" && !p.computed ? memberName(p.key) : undefined;
        const v = key ? unwrap(p.value) : undefined;
        if (isFunction(v)) {
          declare(v, `${name}.${key}`, (id) => {
            p.value = id;
            p.method = false;
          });
        } else if (v?.type === "ObjectExpression" && depth < 4) give(v, `${name}.${key}`, depth + 1);
      }
    };
    const paths = (o: N, base = "", depth = 0): [string, string][] =>
      o.properties.flatMap((p: N): [string, string][] => {
        const key = p.type === "Property" && !p.computed ? memberName(p.key) : undefined;
        const v = key ? unwrap(p.value) : undefined;
        if (v?.type === "Identifier") return [[`${base}${key}`, v.name]];
        // (`off: ipcRenderer.off`: the library's own)
        return v?.type === "ObjectExpression" && depth < 4 ? paths(v, `${base}${key}.`, depth + 1) : [];
      });

    // (all of them first: a handler moved out of its place is still to be read)
    const calls: { n: N; anc: N[]; path: string[] }[] = [];
    walk(program, (n, anc) => {
      const path = n.type === "CallExpression" ? pathOf(n.callee) : undefined;
      if (path && path.length > 1) calls.push({ n, anc: [...anc], path });
    });
    for (const { n, anc, path } of calls) read(n, anc, path);
    if (ipc.main || ipc.answers.length || ipc.sends.length || ipc.uses.length || ipc.gives) out.ipc = ipc;

    function read(n: N, anc: N[], path: string[]) {
      const op = path.at(-1)!;
      const on = path.at(-2)!;
      const channel = () => textOf(n.arguments[0]);
      if (/ipcMain$/i.test(on) && /^(handle|handleOnce|on|once|addListener)$/.test(op)) {
        const name = channel();
        if (!name || n.arguments.length < 2) return;
        ipc.main = true;
        answer(n, /^handle/.test(op) ? "INVOKE" : "SEND", name);
        return;
      }
      const inWindow = /ipcRenderer$/i.test(on);
      if (inWindow && /^(on|once|addListener)$/.test(op)) {
        const name = channel();
        if (name && n.arguments.length > 1) answer(n, "EVENT", name);
      }
      const sent = inWindow && /^(invoke|send|sendSync|sendTo|postMessage)$/.test(op) ? (op === "invoke" ? "INVOKE" : "SEND") : (op === "send" && /^(webContents|sender|webContents\(\))$/.test(on)) || (op === "reply" && /^(e|ev|evt|event|_event)$/.test(on)) ? "EVENT" : undefined;
      if (sent && channel()) ipc.sends.push({ kind: sent, channel: channel()!, ...at(n), ...late(anc) });
      if (op === "exposeInMainWorld" && n.arguments.length > 1) {
        const name = textOf(n.arguments[0]);
        const v = unwrap(n.arguments[1]);
        if (!name) return;
        const o = v?.type === "Identifier" ? unwrap(consts.get(v.name)) : v;
        if (isFunction(v)) (ipc.gives ??= {})[name] = { "": declare(v, name, (x) => (n.arguments[1] = x)).local };
        else if (o?.type === "ObjectExpression") {
          give(o, name);
          (ipc.gives ??= {})[name] = Object.fromEntries(paths(o));
        } else if (v?.type === "Identifier") (ipc.gives ??= {})[name] = { "": v.name };
      }
      const global = /^(window|globalThis|self)$/.test(path[0]!) ? path.slice(1) : BRIDGE_NAME.test(path[0]!) && !known.has(path[0]!) ? path : undefined;
      if (global && global.length && !global.some((p) => p.endsWith("()"))) ipc.uses.push({ path: global, ...(unwrap(n.arguments[0])?.type === "Literal" && typeof unwrap(n.arguments[0]).value === "string" ? { text: unwrap(n.arguments[0]).value } : {}), ...at(n), ...late(anc) });
    }

    /** Whether it runs on an event of a component, not while it shows. */
    function late(anc: N[]): { event?: true } {
      const root = anc.find(isFunction);
      return root && runsOnEvent(anc.slice(anc.indexOf(root) + 1), root.body) ? { event: true } : {};
    }
    function answer(n: N, kind: IpcExtract["answers"][number]["kind"], channel: string) {
      const v = unwrap(n.arguments[1]);
      const label = channel.replace(/^\{(.+)\}$/, (_, c: string) => {
        const t = unwrap(consts.get(c));
        return t?.type === "Literal" ? String(t.value) : c;
      });
      let ref: CodeRef | undefined;
      if (isFunction(v)) ref = declare(v, `${kind} ${label}`, (id) => (n.arguments[1] = id));
      else if (v?.type === "Identifier") ref = { local: v.name };
      else if (v?.type === "MemberExpression") {
        const p = pathOf(v);
        if (p?.length === 2) ref = { local: p[0]!, member: p[1]! };
      } else if (v?.type === "CallExpression") {
        // `wrap(async (event) => …)`
        const i = v.arguments.findIndex((a: N) => isFunction(unwrap(a)));
        if (i >= 0) ref = declare(unwrap(v.arguments[i]), `${kind} ${label}`, (id) => (v.arguments[i] = id));
        else if (unwrap(v.arguments[0])?.type === "Identifier") ref = { local: unwrap(v.arguments[0]).name };
      }
      ipc.answers.push({ kind, channel, ...(ref ? { handler: ref } : {}), ...at(n) });
    }
  },
};
