import { join, relative } from "node:path";
import type { Condition, FileRole, JsxNode, NodeId, RouteInfo, SegmentKind } from "@pervidere/schema";
import type { FileExtract } from "../../extract/types.ts";
import { addCodeRoutes } from "../code-routes/index.ts";
import { componentName } from "../componentFiles.ts";
import { matchNavigations } from "../react-router/index.ts";
import type { FrameworkAdapter, GraphContext, ProjectProbe } from "../types.ts";

/**
 * Vue: `.vue` files are read by file.ts and template.ts; here the tags no script names are linked
 * (components registered for the whole app, Nuxt's by their folders), `<RouterView>` and
 * `<RouterLink>` are the router's, and Vue Router's routes are added. Nuxt adds its files: pages/,
 * layouts/, server/api, and the names its files use without importing them.
 */
export interface VueFeatures extends Record<string, unknown> {
  declared: boolean;
  /** Nuxt: where its pages, components and composables are (`app/`, or the root), absolute. */
  nuxt?: string;
  rootDir: string;
}

export const vueAdapter: FrameworkAdapter<VueFeatures> = {
  id: "vue",
  name: "Vue",
  version: 1,
  detect: (p) => ({ declared: ["vue", "nuxt"].some((d) => !!p.deps[d] || (!p.deps.react && !!p.above[d])), nuxt: nuxtDir(p), rootDir: p.rootDir }),
  listed: (f) => f.declared,
  label: (f) => (f.nuxt ? "nuxt" : f.declared ? "vue" : undefined),
  serverFile: (file, f) => !!f.nuxt && file.absPath.startsWith(`${f.rootDir}/server/`),
  autoImports: (files, f) => (f.nuxt ? nuxtImports(files, f) : new Map()),
  graph: (ctx, f) => {
    linkTags(ctx, f);
    if (f.nuxt) addNuxtRoutes(ctx, f);
    addCodeRoutes(ctx, "vue-router");
    // a link by a name no route has says nothing
    for (const n of Object.values(ctx.nodes)) if (n.navigations?.some((x) => x.href.startsWith("name:"))) n.navigations = n.navigations.filter((x) => x.route || !x.href.startsWith("name:"));
  },
};

function nuxtDir(p: ProjectProbe): string | undefined {
  const is = !!p.deps.nuxt || p.exists("nuxt.config.ts") || p.exists("nuxt.config.js");
  if (!is) return undefined;
  const set = /srcDir\s*:\s*["'`]([^"'`]+)["'`]/.exec(p.readText("nuxt.config.ts") ?? p.readText("nuxt.config.js") ?? "")?.[1];
  // Nuxt 4 keeps the app in app/
  return join(p.rootDir, set ?? (["app/pages", "app/app.vue", "app/components"].some((d) => p.exists(d)) ? "app" : "."));
}

const BUILT_IN = /^(Transition|TransitionGroup|KeepAlive|Suspense|Teleport|component|slot)$/;
const ROUTER_TAGS: Record<string, string> = { RouterView: "RouterView", "router-view": "RouterView", RouterLink: "RouterLink", "router-link": "RouterLink", NuxtPage: "NuxtPage", NuxtLink: "NuxtLink", NuxtLayout: "NuxtLayout" };
const pascal = (tag: string) => tag.replace(/-(\w)/g, (_, c: string) => c.toUpperCase()).replace(/^./, (c) => c.toUpperCase());

function linkTags(ctx: GraphContext, f: VueFeatures) {
  // every component by its file's name, Nuxt's by its folders under components/ too (`base/Button.vue` → BaseButton)
  const byName = new Map<string, { id: NodeId; path: string }[]>();
  const add = (name: string, file: FileExtract) => {
    const local = file.exports.find((e) => e.exported === "default")?.local;
    if (!local) return;
    const list = byName.get(name) ?? byName.set(name, []).get(name)!;
    if (!list.some((x) => x.path === file.absPath)) list.push({ id: ctx.declId(file.absPath, local), path: file.absPath });
  };
  for (const file of ctx.files.values()) {
    if (!file.absPath.endsWith(".vue")) continue;
    const own = componentName(file.absPath);
    add(own, file);
    const at = file.absPath.lastIndexOf("/components/");
    if (at < 0) continue;
    const words = file.absPath.slice(at + 12).replace(/(\/index)?(\.(client|server))?\.vue$/, "").split("/").map(pascal);
    // (a folder's name isn't said twice: `common/tab/TabBar.vue` → CommonTabBar)
    add(words.filter((w, i) => !words[i + 1]?.startsWith(w)).join(""), file);
  }
  const layout = f.nuxt ? ctx.files.get(join(f.nuxt, "layouts/default.vue")) : undefined;
  for (const file of ctx.files.values()) {
    if (!file.absPath.endsWith(".vue")) continue;
    for (const d of file.decls) {
      const node = ctx.nodes[ctx.declId(file.absPath, d.local)];
      if (!node?.renderTree) continue;
      const link = (list: JsxNode[], above: Condition[]) => {
        for (const j of list) {
          const here = [...above, ...j.conditions.map((c) => ({ kind: c.kind, expr: c.expr }))];
          const conditions = here.length ? { conditions: here } : {};
          if (!j.targetId && !j.slot && (!j.native || j.tag.includes("-")) && !BUILT_IN.test(j.tag)) {
            const router = ROUTER_TAGS[j.tag];
            const own = (byName.get(pascal(j.tag)) ?? byName.get(pascal(j.tag).replace(/^Lazy(?=[A-Z])/, "")))?.filter((x) => x.path !== file.absPath);
            if (own?.length) {
              // of several with one name, the nearest
              const near = own.reduce((a, b) => (shared(b.path, file.absPath) > shared(a.path, file.absPath) ? b : a));
              j.targetId = near.id;
              j.native = false;
              ctx.addEdge({ from: node.id, to: near.id, kind: "renders", ...conditions });
            } else if (router) {
              const lib = "ext:vue-router";
              ctx.nodes[lib] ??= { id: lib, kind: "external", name: "vue-router", filePath: "vue-router" };
              j.targetId = lib;
              ctx.addEdge({ from: node.id, to: lib, kind: "renders", specifiers: [router], ...conditions });
              // the default layout around the pages
              const id = router === "NuxtLayout" && layout ? ctx.declId(layout.absPath, layout.exports.find((e) => e.exported === "default")?.local ?? "") : undefined;
              if (id && ctx.nodes[id] && id !== node.id) {
                j.targetId = id;
                ctx.addEdge({ from: node.id, to: id, kind: "renders", ...conditions });
              }
            }
          }
          link(j.children, here);
        }
      };
      link(node.renderTree, []);
    }
  }
}
function shared(a: string, b: string): number {
  const [x, y] = [a.split("/"), b.split("/")];
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  return i;
}

/** What composables/, utils/ and stores/ export: any file may use it by its name. */
function nuxtImports(files: Map<string, FileExtract>, f: VueFeatures): Map<string, { path: string; name: string }> {
  const out = new Map<string, { path: string; name: string }>();
  for (const file of [...files.values()].sort((a, b) => a.absPath.localeCompare(b.absPath))) {
    const rel = relative(f.rootDir, file.absPath);
    if (!/(^|\/)(composables|utils|stores)\//.test(rel) || /(^|\/)(node_modules|tests?)\//.test(rel)) continue;
    for (const e of file.exports) {
      const name = e.exported === "default" ? componentName(file.absPath).replace(/^./, (c) => c.toLowerCase()) : e.exported;
      if (name !== "*" && !out.has(name)) out.set(name, { path: file.absPath, name: e.exported });
    }
  }
  return out;
}

const kindOf = (seg: string): SegmentKind => (/^\(.*\)$/.test(seg) ? "group" : /^\[\[?\.\.\./.test(seg) ? "catchAll" : /^\[\[/.test(seg) ? "optional" : seg.includes("[") ? "dynamic" : "static");
const METHOD = /\.(get|post|put|patch|delete|head|options)$/i;

/** Nuxt's pages (`users/[id].vue`, `users.vue` around `users/`) and its server's routes (`server/api/users/[id].get.ts`). */
function addNuxtRoutes(ctx: GraphContext, f: VueFeatures) {
  const { files, nodes, addEdge, moduleId, rel } = ctx;
  const pages = join(f.nuxt!, "pages");
  const byPath = new Map<string, FileExtract>();
  for (const file of files.values()) if (file.absPath.startsWith(`${pages}/`) && file.absPath.endsWith(".vue")) byPath.set(file.absPath.slice(pages.length + 1, -4), file);
  const matched: { id: NodeId; segs: string[]; kind: RouteInfo["kind"] }[] = [];
  const role = (file: FileExtract, r: FileRole) => {
    nodes[moduleId(file.absPath)]!.role = r;
    for (const d of file.decls) {
      const n = nodes[ctx.declId(file.absPath, d.local)];
      if (n?.exportNames?.includes("default")) n.role = r;
    }
  };
  const put = (id: NodeId, file: FileExtract, segs: string[], info: Pick<RouteInfo, "kind" | "files" | "methods">, parent?: NodeId, index = false) => {
    const shown = segs.filter((s) => kindOf(s) !== "group");
    const url = "/" + shown.map((s) => s.replace(/^\[\[(\w+)\]\]$/, "[$1]?")).join("/");
    nodes[id] = {
      id,
      kind: "route",
      name: url,
      filePath: rel(file.absPath),
      absPath: file.absPath,
      route: {
        router: "nuxt",
        url,
        segment: index ? "" : (segs.at(-1) ?? ""),
        segmentKind: index || !segs.length ? "static" : kindOf(segs.at(-1)!),
        params: shown.flatMap((s) => [...s.matchAll(/\[\[?(?:\.\.\.)?(\w+)\]?\]/g)].map((m) => m[1]!)),
        ...info,
        ...(parent ? { parent } : {}),
      },
    };
    if (parent) addEdge({ from: parent, to: id, kind: "routeChild" });
    addEdge({ from: id, to: moduleId(file.absPath), kind: "routeFile" });
    if (info.kind !== "segment") matched.push({ id, kind: info.kind, segs: shown.map((s) => (/^\[\[?\.\.\./.test(s) ? "*" : s.replace(/^\[\[(\w+)\]\]$/, ":$1?").replace(/\[(\w+)\]/g, ":$1"))) });
  };
  for (const [path, file] of [...byPath].sort(([a], [b]) => a.localeCompare(b))) {
    const parts = path.split("/");
    const index = parts.at(-1) === "index";
    // (`user/index/posts.vue` sits in `user/index.vue`, at `user/posts`)
    const segs = parts.filter((s) => s !== "index");
    // a page whose folder holds others is around them
    const around = [...byPath.keys()].some((p) => p.startsWith(`${path}/`));
    let parent: NodeId | undefined;
    for (let k = parts.length - 1; k > 0; k--)
      if (byPath.has(parts.slice(0, k).join("/"))) {
        parent = `route:/${parts.slice(0, k).join("/")}`;
        break;
      }
    role(file, around ? "layout" : "page");
    put(`route:/${path}`, file, segs, { kind: around ? "segment" : "page", files: { [around ? "layout" : "page"]: moduleId(file.absPath) } }, parent, index);
  }
  for (const kind of ["api", "routes"]) {
    const dir = join(f.rootDir, "server", kind);
    for (const file of files.values()) {
      if (!file.absPath.startsWith(`${dir}/`) || !file.exports.some((e) => e.exported === "default")) continue;
      const path = file.absPath.slice(dir.length + 1).replace(/\.[cm]?[jt]s$/, "");
      const method = METHOD.exec(path)?.[1]?.toUpperCase();
      const parts = [...(kind === "api" ? ["api"] : []), ...path.replace(METHOD, "").split("/")];
      const segs = parts.at(-1) === "index" ? parts.slice(0, -1) : parts;
      role(file, "route");
      put(`route:/${kind === "api" ? "api/" : "server/"}${path}`, file, segs, { kind: "api", files: { route: moduleId(file.absPath) }, ...(method ? { methods: [method] } : {}) });
    }
  }
  if (matched.length) matchNavigations(ctx, matched);
}
