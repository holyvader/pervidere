import type { NodeId } from "@pervidere/schema";
import type { FileExtract } from "../../extract/types.ts";
import type { FrameworkAdapter, GraphContext } from "../types.ts";

/**
 * Electron: a channel is a route (`INVOKE save-file`, `SEND log`, and `EVENT saved` for what a window
 * listens to), and whoever sends on it calls its handler: the call tree goes from a button through
 * the preload script into the main process, down to the files and the database.
 */
const UI = /^(react|vue|svelte|@angular\/core|solid-js|next|nuxt)$/;
export const electronAdapter: FrameworkAdapter<{ declared: boolean; only: boolean }> = {
  id: "electron",
  name: "Electron",
  version: 1,
  detect: (p) => ({ declared: !!p.deps.electron || (!!p.above.electron && ["electron-builder.json", "electron-builder.yml", "electron-builder.json5", "forge.config.js", "forge.config.ts"].some((x) => p.exists(x))), only: !Object.keys(p.deps).some((d) => UI.test(d)) }),
  listed: (f) => f.declared,
  label: (f) => (f.declared && f.only ? "electron" : undefined),
  serverFile: (f) => !!f.ipc?.main,
  graph: addChannels,
};

const isTest = (path: string) => /\.(test|spec|e2e)\.[cm]?[jt]sx?$|(^|\/)(__tests__|__mocks__)\//.test(path);

function addChannels(ctx: GraphContext) {
  const { files, nodes, rel, addEdge } = ctx;
  const list = [...files.values()].filter((f) => f.ipc && !isTest(rel(f.absPath))).sort((a, b) => a.absPath.localeCompare(b.absPath));
  if (!list.some((f) => f.ipc!.answers.length || f.ipc!.gives)) return;

  const own = (id: NodeId | undefined) => {
    const n = id ? nodes[id] : undefined;
    return n && n.kind !== "external" && n.kind !== "module" && n.kind !== "type" ? n : undefined;
  };
  /** Where a line of a file is: its declaration (the innermost), and the method in it. */
  const holder = (f: FileExtract, { line, col }: { line: number; col: number }): { id: NodeId; in?: string } => {
    const d = f.decls.filter((x) => x.kind !== "type" && (x.loc.line < line || (x.loc.line === line && x.loc.col <= col)) && line <= x.endLine).sort((a, b) => a.endLine - a.loc.line - (b.endLine - b.loc.line))[0];
    if (!d) return { id: ctx.moduleId(f.absPath) };
    const m = d.functions.find((x) => x.endLine !== undefined && x.loc.line <= line && line <= x.endLine);
    return { id: ctx.declId(f.absPath, d.local), ...(m ? { in: m.name } : {}) };
  };
  const linked = new Map<NodeId, Set<number>>();
  const link = (f: FileExtract, at: { line: number; col: number; event?: true }, to: { id: NodeId; member?: string }) => {
    const from = holder(f, at);
    if (from.id === to.id) return;
    const event = at.event && nodes[from.id]?.kind !== "function" && nodes[from.id]?.kind !== "module" ? { event: true as const } : {};
    addEdge({ from: from.id, to: to.id, kind: "invokes", line: at.line, col: at.col, calls: [{ member: to.member, in: from.in, line: at.line, col: at.col, ...event }], ...event });
    (linked.get(from.id) ?? linked.set(from.id, new Set()).get(from.id)!).add(at.line);
  };

  // the channels, each with who answers
  const channels = new Map<string, { route: NodeId; handler?: { id: NodeId; member?: string } }[]>();
  for (const f of list)
    for (const a of f.ipc!.answers) {
      const channel = ctx.textOf(f, a.channel);
      // (a helper that's handed its channel: no channel of its own)
      if (/^\{\w+\}$/.test(channel)) continue;
      const t = a.handler && ctx.resolveRef(f, a.handler.local, a.handler.member);
      const n = own(t?.id);
      const owner = n && a.handler!.member ? ctx.methodOwner(n.id, a.handler!.member) : undefined;
      const handler = owner ? { id: owner, member: a.handler!.member! } : n ? { id: n.id } : undefined;
      let id: NodeId = `route:${a.kind} ${channel}`;
      if (nodes[id]) {
        id = `${id} ${rel(f.absPath)}`;
        for (let k = 2, b = id; nodes[id]; k++) id = `${b}:${k}`;
      }
      nodes[id] = {
        id,
        kind: "route",
        name: `${a.kind} ${channel}`,
        filePath: rel(f.absPath),
        absPath: f.absPath,
        loc: { line: a.line, col: a.col },
        route: { router: "electron", url: channel, segment: channel, segmentKind: "static", params: [], kind: "api", files: handler ? { route: handler.id } : {}, methods: [a.kind], ...(handler?.member ? { member: handler.member } : {}) },
      };
      addEdge({ from: id, to: handler ? (nodes[handler.id]!.moduleId ?? handler.id) : ctx.moduleId(f.absPath), kind: "routeFile" });
      const key = `${a.kind} ${channel}`;
      channels.set(key, [...(channels.get(key) ?? []), { route: id, ...(handler ? { handler } : {}) }]);
    }
  const send = (f: FileExtract, at: { line: number; col: number; event?: true }, key: string) => {
    for (const c of channels.get(key) ?? []) {
      const from = holder(f, at);
      addEdge({ from: from.id, to: c.route, kind: "fetches", href: key.slice(key.indexOf(" ") + 1), via: "fetch" }, `fetches\0${from.id}\0${c.route}`);
      if (c.handler) link(f, at, c.handler);
    }
  };
  for (const f of list) for (const s of f.ipc!.sends) send(f, s, `${s.kind} ${ctx.textOf(f, s.channel)}`);

  // what preload scripts give the page, and the page's calls of it
  const gives = new Map<string, { f: FileExtract; paths: Record<string, string> }[]>();
  for (const f of list) for (const [name, paths] of Object.entries(f.ipc!.gives ?? {})) gives.set(name, [...(gives.get(name) ?? []), { f, paths }]);
  /** `files.save` in an object of functions: through the objects its members name, in other files too. */
  const follow = (f: FileExtract, local: string, path: string[], depth = 0): { id: NodeId; member?: string } | undefined => {
    if (depth > 6) return undefined;
    const o = ctx.originOf(f, local);
    if (!o) return undefined;
    const id = own(ctx.declId(o.f.absPath, o.local))?.id;
    if (!path.length) return id && nodes[id]!.kind !== "component" ? { id } : undefined;
    if (id && path.length === 1 && ctx.methodOwner(id, path[0]!)) return { id: ctx.methodOwner(id, path[0]!)!, member: path[0]! };
    if (o.ns) {
      const e = o.f.exports.find((x) => x.exported === path[0])?.local;
      return e ? follow(o.f, e, path.slice(1), depth + 1) : undefined;
    }
    const members = o.f.members && Object.hasOwn(o.f.members, o.local) ? o.f.members[o.local]! : undefined;
    const next = members && Object.hasOwn(members, path[0]!) ? members[path[0]!] : undefined;
    return next ? follow(o.f, next, path.slice(1), depth + 1) : undefined;
  };
  for (const f of list)
    for (const u of f.ipc!.uses) {
      for (const g of gives.get(u.path[0]!) ?? []) {
        const rest = u.path.slice(1);
        for (let i = rest.length; i >= 0; i--) {
          const at = rest.slice(0, i).join(".");
          if (!Object.hasOwn(g.paths, at)) continue;
          const to = follow(g.f, g.paths[at]!, rest.slice(i));
          if (to) link(f, u, to);
          break;
        }
        // (`window.electron.send("log", …)`: a way through for any channel)
        if (u.text) for (const kind of ["INVOKE", "SEND"]) send(f, u, `${kind} ${u.text}`);
      }
    }
  // the same calls listed as the library's: once
  for (const [id, lines] of linked) {
    const n = nodes[id]!;
    if (!n.libraryCalls) continue;
    n.libraryCalls = n.libraryCalls.filter((l) => !(/ipcRenderer|webContents/.test(l.name) && l.line !== undefined && lines.has(l.line)));
    if (!n.libraryCalls.length) delete n.libraryCalls;
  }
}
