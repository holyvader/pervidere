import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryStore, osStore, PluginSecrets, secretValueError, selectStore } from "../src/keychain.ts";
import { type BunSecretsApi, KEYCHAIN_SERVICE } from "../src/keychainStore.ts";
import { pluginsApi, pluginsContext } from "../src/plugins.ts";

/* Plugin secrets (spec F3.1–F3.10, review A2, A10, A15). */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-keychain-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const repo = join(import.meta.dir, "../../..");
let n = 0;
/** A data folder and a plugins folder holding Linear and net-hostile. */
function setup() {
  const root = join(tmp, `k${n++}`);
  const plugins = join(root, "plugins");
  mkdirSync(plugins, { recursive: true });
  cpSync(join(repo, "plugins/linear"), join(plugins, "linear"), { recursive: true });
  cpSync(join(repo, "packages/fixtures/plugins-net/net-hostile"), join(plugins, "net-hostile"), { recursive: true });
  const ctx = pluginsContext(plugins, root, { PERVIDERE_FAKE_KEYCHAIN: "1", PERVIDERE_FAKE_NET: "1" });
  return { root, plugins, ctx };
}
const q = (s: string) => new URLSearchParams(s);
const integrity = async (ctx: ReturnType<typeof setup>["ctx"], id: string) => ((await pluginsApi("", "GET", q(""), ctx)).body as { plugins: { id: string; integrity: string }[] }).plugins.find((p) => p.id === id)!.integrity;
const post = (ctx: ReturnType<typeof setup>["ctx"], sub: string, body: unknown) => pluginsApi(sub, "POST", q(""), ctx, "application/json", body);

describe("backends (F3.10, A10, A15)", () => {
  test("the flag → fake; Bun.secrets → os; none (Node) → session", () => {
    expect(selectStore({ PERVIDERE_FAKE_KEYCHAIN: "1" }, undefined).backend).toBe("fake");
    const api: BunSecretsApi = { get: async () => null, set: async () => {}, delete: async () => true };
    expect(selectStore({}, { secrets: api }).backend).toBe("os");
    expect(selectStore({}, {}).backend).toBe("session");
  });
  test("ERR_SECRETS_PLATFORM_ERROR → session for good, later calls work in memory", async () => {
    let calls = 0;
    const api: BunSecretsApi = {
      get: async () => {
        calls++;
        throw Object.assign(new Error("libsecret not available"), { code: "ERR_SECRETS_PLATFORM_ERROR" });
      },
      set: async () => void calls++,
      delete: async () => true,
    };
    const s = osStore(api);
    expect(s.backend).toBe("os");
    expect(await s.get("a/b")).toBe(null);
    expect(s.backend).toBe("session");
    await s.set("a/b", "v");
    expect(await s.get("a/b")).toBe("v");
    expect(calls).toBe(1);
  });
  test("any other error (a denied prompt) throws: no silent downgrade", async () => {
    const seen: unknown[] = [];
    const api: BunSecretsApi = { get: async () => null, set: async (o) => (seen.push(o), Promise.reject(new Error("User canceled"))), delete: async () => true };
    const s = osStore(api);
    await expect(s.set("linear/api-key", "v")).rejects.toThrow("User canceled");
    expect(s.backend).toBe("os");
    expect(seen).toEqual([{ service: KEYCHAIN_SERVICE, name: "linear/api-key", value: "v", allowUnrestrictedAccess: false }]);
  });
  test("value rules", () => {
    for (const v of ["", "a".repeat(4097), "a\rb", "a\nb", "a\0b", 5]) expect(secretValueError(v)).toBeString();
    expect(secretValueError("lin_api_test")).toBeUndefined();
    expect(secretValueError("a".repeat(4096))).toBeUndefined();
  });
});

describe("the endpoints (F3.1–F3.3, F3.7, F3.9)", () => {
  test("SEC-1 F3.1 set, then listed as set; neither the answer nor the index holds the value", async () => {
    const { root, ctx } = setup();
    const r = await post(ctx, "/secrets/set", { id: "linear", integrity: await integrity(ctx, "linear"), name: "api-key", value: "lin_api_test" });
    expect(r).toEqual({ status: 200, body: { ok: true, backend: "fake" } });
    const g = await pluginsApi("/secrets", "GET", q("id=linear"), ctx);
    expect(g.body).toEqual({ backend: "fake", secrets: [{ name: "api-key", set: true }] });
    const ix = readFileSync(join(root, "plugin-secrets.json"), "utf8");
    expect(ix).not.toContain("lin_api_test");
    expect(JSON.stringify(g.body)).not.toContain("lin_api_test");
    expect(JSON.parse(ix)).toEqual({ "linear/api-key": { hosts: ["api.linear.app", "uploads.linear.app"], header: "Authorization", format: "{secret}" } });
    expect(statSync(join(root, "plugin-secrets.json")).mode & 0o777).toBe(0o600);
  });
  test("F3.2 bad values, undeclared names, wrong integrity", async () => {
    const { ctx } = setup();
    const i = await integrity(ctx, "linear");
    for (const value of ["", "a".repeat(4097), "a\nb", "a\rb", "a\0b"]) expect((await post(ctx, "/secrets/set", { id: "linear", integrity: i, name: "api-key", value })).status).toBe(400);
    expect((await post(ctx, "/secrets/set", { id: "linear", integrity: i, name: "nope", value: "x" })).status).toBe(400);
    expect((await post(ctx, "/secrets/set", { id: "linear", integrity: "0".repeat(64), name: "api-key", value: "x" })).status).toBe(409);
    expect((await post(ctx, "/secrets/set", { id: "missing", integrity: i, name: "api-key", value: "x" })).status).toBe(404);
    expect((await pluginsApi("/secrets/set", "POST", q(""), ctx, "text/plain", {})).status).toBe(415);
    expect((await pluginsApi("/secrets/set", "GET", q(""), ctx)).status).toBe(405);
  });
  test("impl review N5 a pasted key is trimmed; only spaces is empty", async () => {
    const { ctx } = setup();
    const i = await integrity(ctx, "linear");
    expect((await post(ctx, "/secrets/set", { id: "linear", integrity: i, name: "api-key", value: "  \t " })).status).toBe(400);
    expect((await post(ctx, "/secrets/set", { id: "linear", integrity: i, name: "api-key", value: " lin_api_test \r\n" })).status).toBe(200);
    expect(await ctx.secrets.store.get("linear/api-key")).toBe("lin_api_test");
  });
  test("F3.3 / F3.5 the fetch uses the plugin's own entry only", async () => {
    const { ctx } = setup();
    await post(ctx, "/secrets/set", { id: "linear", integrity: await integrity(ctx, "linear"), name: "api-key", value: "lin_api_test" });
    const ok = await post(ctx, "/fetch", { id: "linear", integrity: await integrity(ctx, "linear"), url: "https://api.linear.app/graphql", method: "POST", headers: { "content-type": "application/json" }, body: '{"query":"{ viewer { id } }","variables":{}}', secret: "api-key" });
    expect(ok.status).toBe(200);
    expect(ctx.fakeLog!.at(-1)).toMatchObject({ host: "api.linear.app", key: "test", userAgent: "pervidere-plugin/linear" });
    const hi = await integrity(ctx, "net-hostile");
    const own = await post(ctx, "/fetch", { id: "net-hostile", integrity: hi, url: "https://echo.test/", secret: "token" });
    expect(own.body).toMatchObject({ code: "no_secret" });
    for (const secret of ["linear/api-key", "../linear/api-key", "api-key"]) expect((await post(ctx, "/fetch", { id: "net-hostile", integrity: hi, url: "https://echo.test/", secret })).body).toMatchObject({ code: "invalid" });
  });
  test("F3.7 / A2 a changed declaration (hosts, header, format) makes it not set", async () => {
    const { plugins, ctx } = setup();
    const set = async () => post(ctx, "/secrets/set", { id: "net-hostile", integrity: await integrity(ctx, "net-hostile"), name: "token", value: "abcd1234" });
    const file = join(plugins, "net-hostile/plugin.json");
    const orig = JSON.parse(readFileSync(file, "utf8"));
    const status = async () => ((await pluginsApi("/secrets", "GET", q("id=net-hostile"), ctx)).body as { secrets: { set: boolean }[] }).secrets[0]!.set;
    for (const change of [{ hosts: ["echo.test", "hop.test"] }, { header: "X-Token" }, { format: "Token {secret}" }]) {
      writeFileSync(file, JSON.stringify(orig));
      expect((await set()).status).toBe(200);
      expect(await status()).toBe(true);
      writeFileSync(file, JSON.stringify({ ...orig, secrets: [{ ...orig.secrets[0], ...change }] }));
      expect([change, await status()]).toEqual([change, false]);
      const f = await post(ctx, "/fetch", { id: "net-hostile", integrity: await integrity(ctx, "net-hostile"), url: "https://echo.test/", secret: "token" });
      expect(f.body).toMatchObject({ code: "no_secret" });
    }
  });
  test("F3.9 removing a plugin forgets its secrets; delete is ok when not set", async () => {
    const { root, ctx } = setup();
    await post(ctx, "/secrets/set", { id: "linear", integrity: await integrity(ctx, "linear"), name: "api-key", value: "lin_api_test" });
    expect(await ctx.secrets.store.get("linear/api-key")).toBe("lin_api_test");
    expect((await post(ctx, "/remove", { id: "linear" })).status).toBe(200);
    expect(await ctx.secrets.store.get("linear/api-key")).toBe(null);
    expect(JSON.parse(readFileSync(join(root, "plugin-secrets.json"), "utf8"))).toEqual({});
    expect((await post(ctx, "/secrets/delete", { id: "net-hostile", name: "token" })).status).toBe(200);
  });
  test("built in: a key saved for the built-in Linear works by id; removing an override keeps it, the built-in can't be removed", async () => {
    const root = join(tmp, `k${n++}`);
    const plugins = join(root, "plugins");
    mkdirSync(plugins, { recursive: true });
    const builtin = join(repo, "plugins");
    const ctx = pluginsContext(plugins, root, { PERVIDERE_FAKE_KEYCHAIN: "1", PERVIDERE_FAKE_NET: "1" }, builtin);
    // the built-in one, no user folder: set works with its integrity, under the same id
    expect((await post(ctx, "/secrets/set", { id: "linear", integrity: await integrity(ctx, "linear"), name: "api-key", value: "lin_api_test" })).status).toBe(200);
    expect(await ctx.secrets.store.get("linear/api-key")).toBe("lin_api_test");
    const status = await pluginsApi("/secrets", "GET", q("id=linear"), ctx);
    expect((status.body as { secrets: { name: string; set: boolean }[] }).secrets.find((s) => s.name === "api-key")?.set).toBe(true);
    expect((await post(ctx, "/remove", { id: "linear" })).status).toBe(400);
    expect(await ctx.secrets.store.get("linear/api-key")).toBe("lin_api_test");
    // a hand-copied Linear in the user folder (the old way) overrides it and keeps using the key
    cpSync(join(builtin, "linear"), join(plugins, "linear"), { recursive: true });
    const s2 = await pluginsApi("/secrets", "GET", q("id=linear"), ctx);
    expect((s2.body as { secrets: { name: string; set: boolean }[] }).secrets.find((s) => s.name === "api-key")?.set).toBe(true);
    // removing the override: only its folder goes, the key stays for the built-in one
    expect((await post(ctx, "/remove", { id: "linear" })).body).toEqual({ ok: true, builtin: true });
    expect(await ctx.secrets.store.get("linear/api-key")).toBe("lin_api_test");
    expect(Object.keys(JSON.parse(readFileSync(join(root, "plugin-secrets.json"), "utf8")))).toEqual(["linear/api-key"]);
  });
  test("code review S1: /fetch and /secrets/set without the integrity → 400 invalid, nothing saved or sent", async () => {
    const { ctx } = setup();
    for (const integrity of [undefined, null, 1]) {
      const s = await post(ctx, "/secrets/set", { id: "linear", ...(integrity === undefined ? {} : { integrity }), name: "api-key", value: "lin_api_test" });
      expect([integrity, s.status, (s.body as { code?: string }).code]).toEqual([integrity, 400, "invalid"]);
      const f = await post(ctx, "/fetch", { id: "net-hostile", ...(integrity === undefined ? {} : { integrity }), url: "https://echo.test/" });
      expect([integrity, f.status, (f.body as { code?: string }).code]).toEqual([integrity, 400, "invalid"]);
    }
    expect(await ctx.secrets.store.get("linear/api-key")).toBe(null);
    expect(ctx.fakeLog!.length).toBe(0);
  });
  test("code review S8: Forget works when the plugin is invalid or its folder is gone", async () => {
    const { plugins, root, ctx } = setup();
    await post(ctx, "/secrets/set", { id: "linear", integrity: await integrity(ctx, "linear"), name: "api-key", value: "lin_api_test" });
    writeFileSync(join(plugins, "linear/plugin.json"), "{ broken");
    expect((await post(ctx, "/secrets/delete", { id: "linear", name: "api-key" })).status).toBe(200);
    expect(await ctx.secrets.store.get("linear/api-key")).toBe(null);
    await post(ctx, "/secrets/set", { id: "net-hostile", integrity: await integrity(ctx, "net-hostile"), name: "token", value: "abcd1234" });
    rmSync(join(plugins, "net-hostile"), { recursive: true });
    expect((await post(ctx, "/secrets/delete", { id: "net-hostile", name: "token" })).status).toBe(200);
    expect(await ctx.secrets.store.get("net-hostile/token")).toBe(null);
    expect(JSON.parse(readFileSync(join(root, "plugin-secrets.json"), "utf8"))).toEqual({});
    for (const body of [{ id: "../x", name: "token" }, { id: "linear", name: "a/b" }, { id: "linear" }]) expect((await post(ctx, "/secrets/delete", body)).status).toBe(400);
  });
  test("a keychain delete that fails is an error, and the key stays saved (impl review N3)", async () => {
    const store = memoryStore("fake");
    const s = new PluginSecrets({ ...store, delete: async () => Promise.reject(new Error("User interaction is not allowed.")) }, setup().root);
    const d = { id: "k", label: "K", hosts: ["echo.test"], header: "Authorization" };
    await s.set("p", d, "v1");
    await expect(s.forget("p", "k")).rejects.toThrow("User interaction is not allowed.");
    expect(await s.valueFor("p", d)).toBe("v1");
  });
  test("forget clears the cache", async () => {
    const s = new PluginSecrets(memoryStore("fake"), setup().root);
    const d = { id: "k", label: "K", hosts: ["echo.test"], header: "Authorization" };
    await s.set("p", d, "v1");
    expect(await s.valueFor("p", d)).toBe("v1");
    await s.forget("p", "k");
    expect(await s.valueFor("p", d)).toBe(null);
  });
});

describe("the fetch endpoint (F2.11) and the fake log (F0.2)", () => {
  test("statuses", async () => {
    const { ctx } = setup();
    const i = await integrity(ctx, "net-hostile");
    expect((await pluginsApi("/fetch", "GET", q(""), ctx)).status).toBe(405);
    expect((await pluginsApi("/fetch", "POST", q(""), ctx, "text/plain", {})).status).toBe(415);
    expect((await post(ctx, "/fetch", { id: "nope", integrity: i, url: "https://echo.test/" })).status).toBe(404);
    expect((await post(ctx, "/fetch", { id: "net-hostile", integrity: "x", url: "https://echo.test/" })).body).toMatchObject({ code: "changed" });
    expect((await post(ctx, "/fetch", { id: "net-hostile", integrity: i, url: "https://evil.test/" })).status).toBe(403);
    expect((await post(ctx, "/fetch", { id: "net-hostile", integrity: i, url: "https://rebind.test/" })).body).toMatchObject({ code: "blocked" });
    expect((await post(ctx, "/fetch", { id: "net-hostile", integrity: i, url: "https://echo.test/" })).body).toMatchObject({ status: 200 });
    expect(((await pluginsApi("/fake-net/log", "GET", q(""), ctx)).body as { log: unknown[] }).log.length).toBe(1);
    expect((await pluginsApi("", "GET", q(""), ctx)).body).toMatchObject({ test: { net: true, keychain: true } });
  });
  test("a plugin without network → 403 denied; without the flag the log is 404", async () => {
    const { plugins, root } = setup();
    cpSync(join(repo, "packages/fixtures/plugins-net/no-net"), join(plugins, "no-net"), { recursive: true });
    const ctx = pluginsContext(plugins, root, {});
    expect((await pluginsApi("/fake-net/log", "GET", q(""), ctx)).status).toBe(404);
    expect((await pluginsApi("", "GET", q(""), ctx)).body).not.toHaveProperty("test");
    const i = ((await pluginsApi("", "GET", q(""), ctx)).body as { plugins: { id: string; integrity: string }[] }).plugins.find((p) => p.id === "no-net")!.integrity;
    expect(await post(ctx, "/fetch", { id: "no-net", integrity: i, url: "https://api.linear.app/graphql" })).toMatchObject({ status: 403, body: { code: "denied" } });
  });
});
