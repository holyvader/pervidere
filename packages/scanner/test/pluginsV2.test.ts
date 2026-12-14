import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isPluginLink, readPlugins, validateManifest } from "../src/plugins.ts";

/* Manifest v2 (spec F1.1, F1.2 with review A1, A2, A4; design D48/D62 `tabs`). */

const repo = join(import.meta.dir, "../../..");
const linear = JSON.parse(readFileSync(join(repo, "plugins/linear/plugin.json"), "utf8"));
const base = { id: "x", name: "X", version: "1.0.0", apiVersion: 2, main: "main.js" };
const net = { permissions: ["network", "secrets"], network: { hosts: ["echo.test"] }, secrets: [{ id: "token", label: "Token", hosts: ["echo.test"], header: "Authorization" }] };
const errorsOf = (m: object) => validateManifest({ ...base, ...m }, "x").errors.join(" | ");

describe("validateManifest v2", () => {
  test("F1.1 Linear, the new fixtures and every v1 fixture validate", () => {
    expect(validateManifest(linear, "linear").errors).toEqual([]);
    for (const p of readPlugins(join(repo, "packages/fixtures/plugins-net")).plugins) expect([p.id, p.errors]).toEqual([p.id, []]);
    const v1 = readPlugins(join(repo, "packages/fixtures/plugins")).plugins.filter((p) => ["aurora-themes", "graphql-lang", "word-count", "hostile"].includes(p.id));
    expect(v1.map((p) => p.errors.length)).toEqual([0, 0, 0, 0]);
    expect(errorsOf(net)).toBe("");
  });
  test.each([
    [{ permissions: ["network"] }, "network permission needs network.hosts"],
    [{ network: { hosts: ["echo.test"] } }, "needs the network permission"],
    [{ permissions: ["network"], network: { hosts: Array.from({ length: 9 }, (_, i) => `h${i}.test`) } }, "at most 8 hosts"],
    [{ permissions: ["network"], network: { hosts: ["*.atlassian.net"] } }, "wildcards come later"],
    [{ permissions: ["network"], network: { hosts: ["localhost"] } }, "single label"],
    [{ permissions: ["network"], network: { hosts: ["127.0.0.1"] } }, "IP address"],
    [{ links: ["*.linear.app"] }, "links: "],
    [{ ...net, secrets: [{ ...net.secrets[0], hosts: ["other.test"] }] }, "isn't one of network.hosts"],
    [{ ...net, secrets: [{ ...net.secrets[0], id: "a/b" }] }, "isn't valid"],
    [{ permissions: ["network"], network: net.network, secrets: net.secrets }, "need the secrets permission"],
    [{ ...net, secrets: [{ ...net.secrets[0], header: "Cookie" }] }, "Authorization or X-"],
    [{ ...net, secrets: [{ ...net.secrets[0], format: "Bearer" }] }, "{secret} once"],
    [{ ...net, secrets: [{ ...net.secrets[0], format: "{secret}{secret}" }] }, "{secret} once"],
    [{ ...net, secrets: [{ ...net.secrets[0], helpUrl: "http://x.test" }] }, "helpUrl"],
    [{ permissions: ["git:branch"], main: undefined }, "permissions need main"],
    [{ contributes: { commands: [{ id: "c", title: "C" }], views: [{ id: "v", title: "V", icon: "issues" }, { id: "v", title: "W", icon: "issues" }] } }, 'view id "v" is declared twice'],
    [{ contributes: { views: [{ id: "v", title: "V", icon: "rocket" }] } }, "isn't one of the app's icons"],
    [{ contributes: { views: [1, 2, 3].map((i) => ({ id: `v${i}`, title: "V", icon: "list" })) } }, "at most 2"],
    [{ contributes: { views: [{ id: "v", title: "V", icon: "list", toolbar: ["nope"] }] } }, "toolbar must list"],
    [{ contributes: { commands: [{ id: "c", title: "C", icon: "rocket" }] } }, "isn't one of the app's icons"],
  ])("F1.2 %j → %s", (m, msg) => {
    expect(errorsOf(m)).toContain(msg);
  });
  test("a second tabs view is ignored with a warning (F4.14)", () => {
    const r = validateManifest({ ...base, contributes: { views: [{ id: "a", title: "A", icon: "list", tabs: true }, { id: "b", title: "B", icon: "list", tabs: true }] } }, "x");
    expect(r.errors).toEqual([]);
    expect(r.warnings.join()).toContain("only one view per plugin can use tabs");
    expect(r.manifest!.contributes!.views![1]!.tabs).toBeUndefined();
  });
});

describe("plugin links the desktop app opens (review A1, impl review N4)", () => {
  test("only https links to an installed plugin's links / network hosts", () => {
    const dir = join(repo, "plugins");
    expect(isPluginLink(dir, "https://linear.app/acme/issue/ENG-1")).toBe(true);
    expect(isPluginLink(dir, "https://api.linear.app/graphql")).toBe(true);
    expect(isPluginLink(dir, "http://linear.app/acme")).toBe(false);
    expect(isPluginLink(dir, "https://linear.app:8443/x")).toBe(false);
    expect(isPluginLink(dir, "https://evil.example/linear.app")).toBe(false);
    expect(isPluginLink(dir, "file:///etc/passwd")).toBe(false);
    expect(isPluginLink(join(repo, "no-such-dir"), "https://linear.app/x")).toBe(false);
  });
});
