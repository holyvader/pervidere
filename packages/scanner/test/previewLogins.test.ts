import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryStore, osStore } from "../src/keychain.ts";
import { importSecrets, KeychainOwner } from "../src/keychainHandover.ts";
import type { BunSecretsApi } from "../src/keychainStore.ts";
import { startPreview } from "../src/preview/proxy.ts";
import { PreviewLogins, previewLoginsApi } from "../src/previewLogins.ts";

const servers: Server[] = [];
const dirs: string[] = [];
const folder = () => (dirs.push(mkdtempSync(join(tmpdir(), "pv-logins-"))), dirs.at(-1)!);
afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const keychain = (items = new Map<string, string>()): BunSecretsApi & { items: Map<string, string> } => ({
  items,
  get: async ({ name }) => items.get(name) ?? null,
  set: async ({ name, value }) => void items.set(name, value),
  delete: async ({ name }) => items.delete(name),
});
const A = "http://localhost:3000";
const save = (l: PreviewLogins, over: object = {}) => previewLoginsApi(l, { op: "save", origin: A, root: "/work/shop", username: "ada", password: "s3cret", ...over });
type Listed = { logins: { id: string; username: string; project?: string }[] };

test("SEC-1 saved per address: the password in the keychain only, never in an answer or on disk", async () => {
  const dir = folder();
  const k = keychain();
  const l = new PreviewLogins(osStore(k), dir);
  const r = await save(l);
  expect(r).toMatchObject({ status: 200, body: { logins: [{ username: "ada" }], backend: "os" } });
  const file = join(dir, "preview-logins.json");
  expect(JSON.stringify(r) + readFileSync(file, "utf8")).not.toContain("s3cret");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  // a restart still lists it; another address doesn't; another project on the same address is isolated
  const again = new PreviewLogins(osStore(k), dir);
  const { id } = again.list(A, "/work/shop")[0]!;
  expect(again.list("http://localhost:3001", "/work/shop")).toEqual([]);
  expect(again.list(A, "/work/blog")).toEqual([]);
  expect(await again.valueFor(id, A, "/work/blog")).toBeNull();
  await again.remove(id, "/work/blog", A);
  expect(again.list(A, "/work/shop")).toHaveLength(1);
  // edited: an empty password keeps the saved one
  await save(again, { id, username: "ada@x.test", password: "" });
  expect(await again.valueFor(id, A, "/work/shop")).toEqual({ username: "ada@x.test", password: "s3cret" });
  expect(await again.valueFor(id, "http://localhost:3001", "/work/shop")).toBeNull();
  await previewLoginsApi(again, { op: "delete", id, root: "/work/shop", origin: A });
  expect([again.list(A, "/work/shop"), k.items.size]).toEqual([[], 0]);
});

test("refusals: nothing typed, no such address, a keychain that says no", async () => {
  const l = new PreviewLogins(memoryStore("fake"), folder());
  expect((await save(l, { username: " " })).status).toBe(400);
  expect((await save(l, { password: "" })).status).toBe(400);
  expect((await save(l, { origin: "file:///etc" })).status).toBe(400);
  const denied = new PreviewLogins({ ...memoryStore("fake"), set: () => Promise.reject(new Error("denied")) }, folder());
  expect(await save(denied)).toMatchObject({ status: 500, body: { error: "The keychain refused: denied" } });
  expect(denied.list(A, "/work/shop")).toEqual([]);
});

test("a ticket works once, on the page of the address the login was saved for", async () => {
  const up = createServer((_q, r) => r.end("app"));
  servers.push(up);
  const port = await new Promise<number>((ok) => up.listen(0, "127.0.0.1", () => ok((up.address() as { port: number }).port)));
  const start = async (target: string) => {
    const r = await startPreview(target, "/work/shop", "http://localhost:5199");
    if (!("url" in r)) throw new Error(r.error);
    return r.url;
  };
  const mine = await start(`http://localhost:${port}`);
  const other = await start(`http://127.0.0.1:${port}`);
  const l = new PreviewLogins(memoryStore("fake"), folder());
  const { id } = ((await save(l, { origin: `http://localhost:${port}` })).body as Listed).logins[0]!;
  expect((await previewLoginsApi(l, { op: "ticket", id, proxy: other })).status).toBe(404);
  const { ticket } = (await previewLoginsApi(l, { op: "ticket", id, proxy: mine })).body as { ticket: string };
  const redeem = (at: string, site?: string) => fetch(`${at}/__pv_preview/login`, { method: "POST", body: ticket, headers: site ? { "sec-fetch-site": site } : {} });
  expect((await redeem(mine)).status).toBe(403);
  expect((await redeem(mine, "cross-site")).status).toBe(403);
  expect((await redeem(other, "same-origin")).status).toBe(404);
  expect(await (await redeem(mine, "same-origin")).json()).toEqual({ username: "ada", password: "s3cret" });
  expect((await redeem(mine, "same-origin")).status).toBe(404);
});

test("an update hands the logins this build made to the new one", async () => {
  const dir = folder();
  const k = keychain();
  const owner = new KeychainOwner(dir, "a");
  const l = new PreviewLogins(osStore(k, owner), dir);
  await save(l);
  expect(await l.readable(() => false)).toEqual({});
  const values = await l.readable((n) => owner.has(n));
  expect(Object.values(values)).toEqual(["s3cret"]);
  const next = new KeychainOwner(dir, "b");
  expect(await importSecrets(JSON.stringify(values), k, next)).toEqual(Object.keys(values));
  const after = new PreviewLogins(osStore(k, next), dir);
  expect(await after.valueFor(after.list(A, "/work/shop")[0]!.id, A, "/work/shop")).toEqual({ username: "ada", password: "s3cret" });
});
