import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BackendList, Snapshot } from "@pervidere/schema";
import { BACKENDS_FILE, type BackendsContext, backendsRequest, checkFolder, folderInfo, repoIdOf, sharedAddress } from "../src/backends.ts";

let tmp: string;
let web: string;
let api: string;
const shop = { name: "shop-api", git: "git@github.com:acme/shop-api.git", answers: ["{API_URL}"] };
const read: string[] = [];
let ctx: BackendsContext;
const repo = (name: string, remote?: string) => {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: dir, stdio: "ignore" });
  git("init", "-b", "main");
  if (remote) git("remote", "add", "origin", remote);
  git("commit", "--allow-empty", "-m", "start");
  return dir;
};
beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-backends-")));
  web = repo("web");
  api = repo("api", "https://github.com/Acme/shop-api");
  mkdirSync(join(api, "apps/api"), { recursive: true });
  ctx = { roots: () => [web, api], knownRoot: (d) => d === web, read: async (d) => (read.push(d), { rootDir: d, nodes: {}, edges: [] } as unknown as Snapshot) };
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const save = (backends: unknown, more = {}) => backendsRequest("/save", "POST", new URLSearchParams(), "application/json", { path: web, backends, ...more }, ctx);
const list = async (path = web) => (await backendsRequest("", "GET", new URLSearchParams({ path }), "", undefined, ctx)).body as BackendList;
const file = () => join(web, BACKENDS_FILE);
const put = (text: string) => (mkdirSync(join(web, ".pervidere"), { recursive: true }), writeFileSync(file(), text));

describe("the backends file", () => {
  test("one repository, however it's reached", () => {
    expect(new Set(["git@github.com:acme/shop-api.git", "https://github.com/Acme/shop-api", "ssh://git@github.com:22/acme/shop-api.git", "https://me@github.com/acme/shop-api/"].map(repoIdOf))).toEqual(new Set(["github.com/acme/shop-api"]));
    expect(repoIdOf("/srv/git/shop.git")).toBe("/srv/git/shop");
  });
  test("BFILE-1 the list is saved as given; a copy the app knows is told beside it, not in it", async () => {
    expect((await save([shop])).status).toBe(200);
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ backends: [shop] });
    expect(await list()).toEqual({ backends: [shop], known: { "shop-api": api } });
    expect(readFileSync(file(), "utf8")).not.toContain(tmp);
  });
  test("BFILE-2 an address with a sign-in in it is refused", async () => {
    for (const git of ["https://me:secret@github.com/acme/x.git", "https://ghp_token@github.com/acme/x.git"]) {
      const r = await save([{ ...shop, git }]);
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.body)).toContain("sign-in");
    }
    expect(readFileSync(file(), "utf8")).not.toContain("secret");
  });
  test("BFILE-3 a broken file is said, and stays as it is", async () => {
    put("{ not json");
    expect((await list()).error).toBeTruthy();
    expect((await save([shop])).status).toBe(409);
    expect(readFileSync(file(), "utf8")).toBe("{ not json");
  });
  test("BFILE-4 what the app doesn't know is kept; a project that isn't open, or a link, isn't written to", async () => {
    put(JSON.stringify({ note: "ours", backends: [{ ...shop, owner: "team" }] }));
    expect((await save([{ ...shop, owner: "team" }, { ...shop, name: "two" }])).status).toBe(200);
    expect(JSON.parse(readFileSync(file(), "utf8"))).toMatchObject({ note: "ours", backends: [{ owner: "team" }, { name: "two" }] });
    expect((await backendsRequest("/save", "POST", new URLSearchParams(), "application/json", { path: api, backends: [shop] }, ctx)).status).toBe(400);
    expect(existsSync(join(api, ".pervidere"))).toBe(false);
    rmSync(join(web, ".pervidere"), { recursive: true });
    mkdirSync(join(tmp, "out"), { recursive: true });
    symlinkSync(join(tmp, "out"), join(web, ".pervidere"));
    expect((await save([shop])).status).toBe(409);
    expect(existsSync(join(tmp, "out/backends.json"))).toBe(false);
    rmSync(join(web, ".pervidere"));
  });
  test("who names this repository: the projects opened in the app, each with its own list", async () => {
    await save([{ ...shop, folder: "apps/api" }]);
    const callers = async (path: string) => (await backendsRequest("/callers", "GET", new URLSearchParams({ path }), "", undefined, ctx)).body;
    expect(await callers(join(api, "apps/api"))).toEqual({ callers: [{ name: "web", dir: web, backends: [{ ...shop, folder: "apps/api" }], as: "shop-api" }] });
    expect(await callers(join(api, "apps"))).toEqual({ callers: [] });
    expect(await callers(web)).toEqual({ callers: [] });
    rmSync(join(web, ".pervidere"), { recursive: true });
  });
  test("a list changed meanwhile isn't written over; entries are checked", async () => {
    await save([shop]);
    expect((await save([], { was: [] })).status).toBe(409);
    for (const bad of [{ ...shop, answers: [] }, { ...shop, folder: "../x" }, { ...shop, folder: "/etc" }, { ...shop, openapi: "https://x.pl/openapi.json" }, { ...shop, openapi: "../o.json" }, { ...shop, git: "--upload-pack=x" }, { ...shop, name: "" }]) expect((await save([bad])).status).toBe(400);
    expect((await save([shop, shop])).status).toBe(400);
  });
  test("BFILE-5 a folder counts only as a copy of that repository", async () => {
    expect(await checkFolder(join(api, "apps"), shop.git, "apps/api")).toEqual({ ok: true, dir: api, branch: "main" });
    expect((await checkFolder(web, shop.git)).ok).toBe(false);
    expect((await checkFolder(join(tmp, "out"), shop.git)).ok).toBe(false);
    expect((await checkFolder(api, shop.git, "nope")).error).toContain("nope");
  });
  test("BFILE-7 a picked folder says its repository and its place in it; one without a repository works", async () => {
    expect(await folderInfo(join(api, "apps/api"))).toEqual({ dir: api, folder: "apps/api", git: "https://github.com/Acme/shop-api", branch: "main" });
    expect(await folderInfo(web)).toEqual({ dir: web, branch: "main" });
    mkdirSync(join(tmp, "plain/server"), { recursive: true });
    expect(await folderInfo(join(tmp, "plain"))).toEqual({ dir: join(tmp, "plain") });
    expect(await folderInfo(join(tmp, "nope"))).toHaveProperty("error");
    expect(await checkFolder(join(tmp, "plain"))).toEqual({ ok: true, dir: join(tmp, "plain") });
    expect((await checkFolder(join(tmp, "plain"), undefined, "nope")).ok).toBe(false);
    const { git: _git, ...local } = shop;
    expect((await save([local])).status).toBe(200);
    expect(await list()).toEqual({ backends: [local], known: {} });
    expect(["https://me:secret@github.com/a/b.git", "https://ghp_x@github.com/a/b.git", "ssh://git:pw@h.pl/a/b.git", "git@github.com:a/b.git"].map(sharedAddress)).toEqual(["https://github.com/a/b.git", "https://github.com/a/b.git", "ssh://git@h.pl/a/b.git", "git@github.com:a/b.git"]);
    expect(["/srv/git/shop.git", "../shop", "file:///srv/shop.git", ""].map(sharedAddress)).toEqual([undefined, undefined, undefined, undefined]);
  });
  test("BFILE-8 the other opened projects' backends are told beside the list, those it has left out", async () => {
    const other = repo("other");
    const billing = { name: "billing-api", git: "git@github.com:acme/billing.git", answers: ["{B}"] };
    mkdirSync(join(other, ".pervidere"));
    writeFileSync(join(other, BACKENDS_FILE), JSON.stringify({ backends: [shop, billing] }));
    const more = { ...ctx, roots: () => [web, api, other] };
    const ask = async () => (await backendsRequest("", "GET", new URLSearchParams({ path: web }), "", undefined, more)).body as BackendList;
    await save([]);
    expect((await ask()).elsewhere).toEqual([{ project: "other", root: other, backend: billing }, { project: "other", root: other, backend: shop, dir: api }]);
    await save([shop]);
    expect((await ask()).elsewhere?.map((o) => o.backend.name)).toEqual(["billing-api"]);
    // (shop-api isn't offered to itself)
    const own = (await backendsRequest("", "GET", new URLSearchParams({ path: api }), "", undefined, more)).body as BackendList;
    expect(own.elsewhere?.map((o) => o.backend.name)).toEqual(["billing-api"]);
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ backends: [shop] });
  });
  test("a repository is read from its server's folder, never from outside it", async () => {
    const at = (folder?: string) => backendsRequest("/read", "POST", new URLSearchParams(), "application/json", { dir: api, folder }, ctx);
    expect((await at("apps/api")).body).toMatchObject({ branch: "main", snapshot: { rootDir: join(api, "apps/api") } });
    // from then on its own list may be changed from the project that leads there
    const next = { ...shop, name: "billing-api", git: "git@github.com:acme/billing.git" };
    expect((await backendsRequest("/save", "POST", new URLSearchParams(), "application/json", { path: join(api, "apps/api"), backends: [next] }, ctx)).status).toBe(200);
    expect((await list(join(api, "apps/api"))).backends).toEqual([next]);
    symlinkSync(web, join(api, "away"));
    expect((await at("away")).status).toBe(400);
    expect((await at("../web")).status).toBe(400);
    expect(read).toEqual([join(api, "apps/api")]);
  });
});
