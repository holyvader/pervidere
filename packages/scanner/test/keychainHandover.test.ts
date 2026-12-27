import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { osStore, PluginSecrets } from "../src/keychain.ts";
import { handOver, importSecrets, KeychainOwner } from "../src/keychainHandover.ts";
import type { BunSecretsApi } from "../src/keychainStore.ts";

/* Keychain items across app updates: a fake keychain where each build is another program, as macOS has it. */

const tmp = mkdtempSync(join(tmpdir(), "pv-handover-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const folder = () => {
  const d = join(tmp, String(n++));
  mkdirSync(d);
  return d;
};
const decl = { id: "key", label: "Key", hosts: ["x.test"], header: "Authorization" } as never;

function keychain() {
  const items = new Map<string, { value: string; by: string }>();
  const prompts: string[] = [];
  const as = (build: string): BunSecretsApi => ({
    get: async ({ service, name }) => {
      const it = items.get(`${service} ${name}`);
      if (it && it.by !== build) prompts.push(build);
      return it?.value ?? null;
    },
    set: async ({ service, name, value }) => {
      const it = items.get(`${service} ${name}`);
      if (it && it.by !== build) prompts.push(build);
      items.set(`${service} ${name}`, { value, by: it?.by ?? build });
    },
    delete: async ({ service, name }) => items.delete(`${service} ${name}`),
  });
  return { items, prompts, as };
}

test("another build's item asks once, then is this build's", async () => {
  const k = keychain();
  const dir = folder();
  await new PluginSecrets(osStore(k.as("a"), new KeychainOwner(dir, "a")), dir).set("p", decl, "v");
  for (let launch = 0; launch < 3; launch++) expect(await new PluginSecrets(osStore(k.as("b"), new KeychainOwner(dir, "b")), dir).valueFor("p", decl)).toBe("v");
  expect(k.prompts).toEqual(["b"]);
});

test("imported items are the new build's: no prompt", async () => {
  const k = keychain();
  const dir = folder();
  const owner = new KeychainOwner(dir, "a");
  const old = new PluginSecrets(osStore(k.as("a"), owner), dir);
  await old.set("p", decl, "v");
  // a later launch of the same build, the plugin not opened: still readable without asking
  const values = await new PluginSecrets(osStore(k.as("a"), new KeychainOwner(dir, "a")), dir).readable((x) => new KeychainOwner(dir, "a").has(x));
  expect(values).toEqual({ "p/key": "v" });
  expect(await importSecrets(JSON.stringify(values), k.as("b"), new KeychainOwner(dir, "b"))).toEqual(["p/key"]);
  expect(await new PluginSecrets(osStore(k.as("b"), new KeychainOwner(dir, "b")), dir).valueFor("p", decl)).toBe("v");
  expect(k.prompts).toEqual([]);
  expect(readFileSync(join(dir, "keychain-owner.json"), "utf8")).not.toContain('"v"');
});

test("an item that would ask isn't read for the hand-over", async () => {
  const k = keychain();
  const dir = folder();
  await new PluginSecrets(osStore(k.as("a"), new KeychainOwner(dir, "a")), dir).set("p", decl, "v");
  const owner = new KeychainOwner(dir, "b");
  expect(await new PluginSecrets(osStore(k.as("b"), owner), dir).readable((x) => owner.has(x))).toEqual({});
  expect(k.prompts).toEqual([]);
});

const exe = (dir: string, body: string) => {
  const f = join(dir, "new-build");
  writeFileSync(f, `#!/bin/sh\n${body}\n`);
  chmodSync(f, 0o755);
  return f;
};

test("the values go over the pipe; a build that doesn't confirm leaves the sign-in saved", async () => {
  const k = keychain();
  const dir = folder();
  const owner = new KeychainOwner(dir, "a");
  const s = new PluginSecrets(osStore(k.as("a"), owner), dir);
  await s.set("p", decl, "v");
  expect(await handOver([s], owner, exe(dir, `cat > "$2/got"; echo "$1" >> "$2/got"; echo 'PERVIDERE_IMPORTED=["p/key"]'`), dir)).toBe(1);
  expect(readFileSync(join(dir, "got"), "utf8")).toBe('{"p/key":"v"}--import-secrets\n');
  for (const bad of ["exit 1", "echo PERVIDERE_IMPORTED={", "exec sleep 30"]) {
    k.items.clear(); // it deleted the old items, then failed
    expect(await handOver([s], owner, exe(dir, bad), dir, 500)).toBe(0);
    expect([...k.items.values()]).toEqual([{ value: "v", by: "a" }]);
  }
  expect(await handOver([s], owner, join(dir, "missing"), dir)).toBe(0);
});
