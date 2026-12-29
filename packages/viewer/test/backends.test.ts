import { afterEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { ApiCall, Backend, GraphNode, Snapshot } from "@pervidere/schema";
import { addressOf, backendFor } from "../src/graph/backendMatch.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { backendEntries, backendNodeEntries, elsewhereEntries, openPlace, requestEntries } from "../src/components/backends/backendMenus.tsx";
import { wentThrough } from "../src/components/backends/RequestRow.tsx";
import { type Answer, type At, trailText } from "../src/components/backends/useAnswer.ts";
import { filledFrom, folderOf, loadBackends, readBackend, setFolder, someToPick, useBackends } from "../src/lib/backends.ts";

const shop: Backend = { name: "shop-api", git: "git@github.com:acme/shop-api.git", answers: ["{API_URL}"], folder: "apps/api" };
const handler = { id: "src/a.ts#one", kind: "function", name: "one", filePath: "src/a.ts", loc: { line: 3 } } as unknown as GraphNode;
const snap = (rootDir: string) => ({ rootDir, schemaVersion: 4, nodes: { [handler.id]: handler }, edges: [], stats: {} }) as unknown as Snapshot;
const at = (chain: At["chain"] = []): At => ({ root: "/web", snapshot: snap(chain.length ? "/api/apps/api" : "/web"), index: buildIndex(snap("/web")), chain });
const call: ApiCall = { via: "fetch", method: "GET", path: "{API_URL}/x", line: 3 };
const labels = (l: MenuEntry[]) => l.flatMap((e) => (e.type === "item" || e.type === "submenu" ? [String(e.label)] : []));
const hop = { name: "shop-api", dir: "/api/apps/api", branch: "main", endpoint: "e" };
const answer: Answer = { ...backendFor([shop], call, call.path)!, address: call.path };

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  useBackends.setState({ lists: {}, repos: {}, folders: {}, code: undefined });
});

describe("backends in the app", () => {
  test("BACK-3 listing them reads none; opening a request does, once", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      asked.push(url.split("?")[0]!);
      return Response.json(url.includes("/read") ? { snapshot: snap("/api/apps/api"), branch: "main" } : { backends: [shop], known: { "shop-api": "/api" } });
    }) as unknown as typeof fetch;
    await loadBackends("/web");
    expect(asked).toEqual(["/api/backends"]);
    const dir = folderOf("/web", shop)!;
    expect(dir).toBe("/api");
    await Promise.all([readBackend(dir, shop), readBackend(dir, shop)]);
    await readBackend(dir, shop);
    expect(asked.filter((x) => x.endsWith("/read"))).toHaveLength(1);
    expect(useBackends.getState().repos["/api/apps/api"]).toMatchObject({ state: "ready", branch: "main" });
  });
  test("the folder picked on this computer comes before one the app found", () => {
    useBackends.setState({ lists: { "/web": { backends: [shop], known: { "shop-api": "/api" } } } });
    setFolder("/web", shop, "/mine");
    expect(folderOf("/web", { ...shop, git: "https://github.com/acme/shop-api" })).toBe("/mine");
    setFolder("/web", shop, undefined);
    expect(folderOf("/web", shop)).toBe("/api");
  });
  test("BACK-4 a backend's code opens read-only, with its name and branch", () => {
    openPlace(at([hop]), handler.id, 3);
    expect(useBackends.getState().code).toMatchObject({ root: "/api/apps/api", name: "shop-api", branch: "main", file: "src/a.ts", line: 3 });
    const menu = labels(backendNodeEntries(at([hop]), handler, "one", 3));
    expect(menu).toEqual(["Open its code, read-only", "Open shop-api as a project", "Copy", "Ask Claude about it"]);
  });
  test("BACK-5 no backend answers it: nothing is matched, and the menu asks which one does", () => {
    expect(backendFor([], call, addressOf(call))).toBeUndefined();
    expect(backendFor([shop], { via: "fetch" }, "https://api.stripe.com/v1")).toBeUndefined();
    expect(labels(requestEntries(at(), call, undefined, call.path, handler.id))).toEqual(["Open the call", "Say which backend answers it…", "Copy", "Ask Claude about this request"]);
  });
  test("a request's menu with a backend, here and gone", () => {
    expect(labels(requestEntries(at(), call, { ...answer, dir: "/api" }, call.path, handler.id))).toEqual(["Open the call", "Open shop-api as a project", "Read shop-api again", "Change this backend…", "Copy", "Ask Claude about this request"]);
    expect(labels(requestEntries(at(), call, answer, call.path, handler.id))).toContain("Clone shop-api…");
  });
  test("BACK-6 a backend's own request asks its own file; the code's trail names each repository", () => {
    const next = { ...hop, name: "billing-api", dir: "/billing", file: "src/b.ts", line: 9 };
    expect(labels(requestEntries(at([hop]), call, undefined, call.path, handler.id))).toContain("Say which backend answers it…");
    expect(trailText(at([hop, next]), "shop-web")).toBe("shop-web › shop-api › billing-api");
    openPlace(at([hop, next]), handler.id, 3);
    expect(useBackends.getState().code?.trail?.map((h) => [h.name, h.root])).toEqual([["shop-api", "/api/apps/api"], ["billing-api", "/billing"]]);
  });
  test("BACK-7 the same endpoint again is a circle; another one of the same repository isn't", () => {
    const next = { ...hop, name: "billing-api", dir: "/billing" };
    expect(wentThrough(at([hop, next]), hop)).toBe(true);
    expect(wentThrough(at([hop, next]), { ...hop, endpoint: "other" })).toBe(false);
  });
  test("a backend without a repository: its folder is kept by project and name, and nothing offers to clone it", () => {
    const local: Backend = { name: "local-api", answers: ["*"] };
    setFolder("/web", local, "/mine/api");
    expect(folderOf("/web", local)).toBe("/mine/api");
    expect(folderOf("/other", local)).toBeUndefined();
    const act = { edit: () => {}, remove: () => {}, choose: () => {}, clone: () => {} };
    expect(labels(backendEntries(local, undefined, undefined, { ...act, use: () => {} }))).toEqual(["This one answers the request", "Change…", "Choose its folder…", "Copy", "Ask Claude about this backend", "Remove from this project…"]);
    expect(labels(requestEntries(at(), call, { ...answer, backend: local }, call.path, handler.id))).not.toContain("Clone local-api…");
  });
  test("BACK-9 the backends already added, here or in another project, come before the form for a new one", () => {
    expect(someToPick({ backends: [], known: {} })).toBe(false);
    expect(someToPick({ backends: [shop], known: {} })).toBe(true);
    expect(someToPick({ backends: [], known: {}, elsewhere: [{ project: "shop-admin", root: "/admin", backend: shop }] })).toBe(true);
  });
  test("BACK-10 a folder gives all a backend needs, in git or not", () => {
    expect(filledFrom({ dir: "/me/shop-api", git: "git@github.com:acme/shop-api.git", branch: "main" })).toEqual({ dir: "/me/shop-api", git: "git@github.com:acme/shop-api.git", folder: "", name: "shop-api" });
    expect(filledFrom({ dir: "/me/mono", folder: "apps/orders", git: "git@github.com:acme/mono.git" })).toMatchObject({ folder: "apps/orders", name: "orders" });
    expect(filledFrom({ dir: "/me/local-api" })).toEqual({ dir: "/me/local-api", git: "", folder: "", name: "local-api" });
  });
  test("another project's backend: its menu", () => {
    expect(labels(elsewhereEntries({ project: "shop-admin", root: "/admin", backend: shop }, "/api", () => {}))).toEqual(["Open as a project", "Add it to this project", "Copy", "Ask Claude about this backend"]);
  });
  test("a backend's row in the dialog: removing comes last", () => {
    const act = { edit: () => {}, remove: () => {}, choose: () => {}, clone: () => {} };
    expect(labels(backendEntries(shop, undefined, undefined, act))).toEqual(["Change…", "Clone…", "Choose its folder…", "Copy", "Ask Claude about this backend", "Remove from this project…"]);
    expect(labels(backendEntries(shop, "/api", "main", { ...act, forget: () => {} }))).toEqual(["Open as a project", "Change…", "Use another folder…", "Forget its folder", "Copy", "Ask Claude about this backend", "Remove from this project…"]);
  });
});
