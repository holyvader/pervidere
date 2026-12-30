import { inManifest } from "@pervidere/schema/say";
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fitsSlot, hostPatternError, linkHostsOf, type PluginManifest, type PluginSecretDecl, secretHostsOf, siteHostOf, usernameError } from "@pervidere/schema/plugins";
import { fakeJql, FAKE_JIRA_TOKENS, readBasic } from "../src/fakeJira.ts";
import { fakeNet, fakeNetOn } from "../src/fakeNet.ts";
import { memoryStore, PluginSecrets } from "../src/keychain.ts";
import { basicForms, basicHeader, type NetDeps, NetError, pluginFetch, returnedHeader, scrub } from "../src/pluginNet.ts";
import { isPluginLink, pluginsApi, pluginsContext, validateManifest } from "../src/plugins.ts";

/* Host slots and the basic scheme (Jira spec F0–F2, §6, review A1, A5, A7, A8, A10, A15). */

const repo = join(import.meta.dir, "../../..");
const jira = JSON.parse(readFileSync(join(repo, "plugins/jira/plugin.json"), "utf8")) as PluginManifest;
const SLOT = jira.network!.userHosts![0]!;

describe("fitsSlot (AC 3, A1): exactly one label + a suffix, already bare and lower case", () => {
  test("accepts the site", () => expect(fitsSlot("acme.atlassian.net", SLOT)).toBe(true));
  test.each([
    ["atlassian.net"],
    ["a.b.atlassian.net"],
    ["acme.atlassian.net.evil.com"],
    ["atlassian.net.evil.com"],
    ["acme.atlassian.com"],
    ["ACME.atlassian.net"],
    ["xn--a.atlassian.net"],
    ["1.atlassian.net"],
    ["0x1f.atlassian.net"],
    ["acme.atlassian.net."],
    ["acmeatlassian.net"],
    [".atlassian.net"],
    ["-acme.atlassian.net"],
    ["acme.atlassian.net:443"],
    ["u@acme.atlassian.net"],
    [""],
  ])("refuses %p", (h) => expect(fitsSlot(h, SLOT)).toBe(false));
  test("non-strings and missing slots are refused", () => {
    expect(fitsSlot(undefined, SLOT)).toBe(false);
    expect(fitsSlot(42, SLOT)).toBe(false);
    expect(fitsSlot("acme.atlassian.net", undefined)).toBe(false);
  });
  test("two suffixes: either one", () => {
    const two = { suffixes: [".atlassian.net", ".jira.com"] };
    expect(fitsSlot("acme.jira.com", two)).toBe(true);
    expect(fitsSlot("acme.jira.com.evil.net", two)).toBe(false);
  });
});

describe("siteHostOf (AC 4, A1, design §1's table)", () => {
  test.each([
    ["acme.atlassian.net", "acme.atlassian.net"],
    ["  acme.atlassian.net  ", "acme.atlassian.net"],
    ["https://Acme.atlassian.net/jira/software/projects?x=1#y", "acme.atlassian.net"],
    [" acme.atlassian.net. ", "acme.atlassian.net"],
    ["ACME.ATLASSIAN.NET", "acme.atlassian.net"],
    ["https://acme.atlassian.net:443/", "acme.atlassian.net"],
    ["acme.atlassian.net/browse/ACME-1", "acme.atlassian.net"],
  ])("%p → %p", (input, host) => expect(siteHostOf(input, SLOT)).toEqual({ host }));
  const err = (input: unknown) => {
    const r = siteHostOf(input, SLOT);
    return "error" in r ? r.error : `accepted ${r.host}`;
  };
  test.each([
    ["", "Enter your Jira site first."],
    ["   ", "Enter your Jira site first."],
    [undefined, "Enter your Jira site first."],
    ["http://acme.atlassian.net", "Use the https:// address of your Jira site."],
    ["ftp://acme.atlassian.net", "Use the https:// address of your Jira site."],
    ["http://10.0.0.1", "Use the https:// address of your Jira site."],
    ["https://u:p@acme.atlassian.net", "Use just the site's address, like acme.atlassian.net."],
    ["acme.atlassian.net@evil.com", "Use just the site's address, like acme.atlassian.net."],
    ["user@acme.atlassian.net", "Use just the site's address, like acme.atlassian.net."],
    ["acme.atlassian.net:8443", "Leave out the port. Jira Cloud sites don't use one."],
    ["10.0.0.1", "Use your site's name, not a number or an IP address."],
    ["1.atlassian.net", "Use your site's name, not a number or an IP address."],
    ["0x1.atlassian.net", "Use your site's name, not a number or an IP address."],
    ["ácme.atlassian.net", "Use the site's address as shown in your browser."],
    ["xn--cme-yla.atlassian.net", "Use the site's address as shown in your browser."],
    ["acme", "Type the whole address, like acme.atlassian.net."],
    ["atlassian.net", "Add your site's name before .atlassian.net."],
    ["atlassian.net.", "Add your site's name before .atlassian.net."],
    ["a.b.atlassian.net", "Use your site's own address: one name before .atlassian.net."],
    ["acme.atlassian.com", "The address must end in .atlassian.net. Jira Server and Data Center aren't supported yet."],
    ["jira.acme.com", "The address must end in .atlassian.net. Jira Server and Data Center aren't supported yet."],
    ["acme.atlassian.net.evil.com", "The address must end in .atlassian.net. Jira Server and Data Center aren't supported yet."],
    ["evil.com/acme.atlassian.net", "The address must end in .atlassian.net. Jira Server and Data Center aren't supported yet."],
    ["evil.com?acme.atlassian.net", "The address must end in .atlassian.net. Jira Server and Data Center aren't supported yet."],
    ["acme.atlassian.net..", "That isn't a site address."],
    ["acme .atlassian.net", "That isn't a site address."],
    ["[::1]", "That isn't a site address."],
    ["ac_me.atlassian.net", "That isn't a site address."],
  ])("%p → %p", (input, message) => expect(err(input)).toBe(message));
  test("a slot without messages keeps the generic sentences (the product from its label)", () => {
    const plain = { label: "Acme site", suffixes: [".acme.dev"] };
    expect(siteHostOf("x.acme.dev:8443", plain)).toEqual({ error: "Leave out the port. Acme sites don't use one." });
    expect(siteHostOf("x.other.dev", plain)).toEqual({ error: "The address must end in .acme.dev." });
    expect(siteHostOf("", plain)).toEqual({ error: "Enter your Acme site first." });
  });
  test("a slot's messages replace only the sentences they name", () => {
    const own = { label: "Acme site", suffixes: [".acme.dev"], messages: { empty: "Type your Acme address first.", port: "No ports.", suffix: "Only .acme.dev sites." } };
    expect(siteHostOf("", own)).toEqual({ error: "Type your Acme address first." });
    expect(siteHostOf("x.acme.dev:1", own)).toEqual({ error: "No ports." });
    expect(siteHostOf("x.other.dev", own)).toEqual({ error: "Only .acme.dev sites." });
    expect(siteHostOf("acme", own)).toEqual({ error: "Type the whole address, like acme.acme.dev." });
  });
  test("whatever it accepts, fitsSlot accepts too (one rule for the dialog and the server)", () => {
    for (const s of ["acme.atlassian.net", "https://X-Y.atlassian.net/x", "acme.atlassian.net."]) {
      const r = siteHostOf(s, SLOT);
      expect("host" in r && fitsSlot(r.host, SLOT)).toBe(true);
    }
  });
});

describe("user names (A8)", () => {
  test.each([
    ["bart@acme.test", undefined],
    ["  bart@acme.test ", undefined],
    ["bart", undefined],
    ["", "Enter your Atlassian email first."],
    ["   ", "Enter your Atlassian email first."],
    ["a:b", "The email can't contain a colon."],
    ["a\nb", "The email can't contain line breaks or control characters."],
    ["a\u007fb", "The email can't contain line breaks or control characters."],
    ["x".repeat(255), "That's longer than 254 characters."],
  ])("%p → %p", (v, e) => expect(usernameError(v, jira.secrets![0]!.username)).toBe(e));
  test("without messages the label names it; messages.empty replaces only the empty sentence", () => {
    expect(usernameError("", { label: "User name" })).toBe("Enter your user name first.");
    expect(usernameError("", undefined)).toBe("Enter your email first.");
    expect(usernameError("", { label: "Login", messages: { empty: "Type your login." } })).toBe("Type your login.");
    expect(usernameError("a:b", { label: "Login", messages: { empty: "Type your login." } })).toBe("The login can't contain a colon.");
  });
});

describe("helpers", () => {
  test("secretHostsOf: declared hosts, or the one saved host of a slot secret", () => {
    expect(secretHostsOf({ hosts: ["api.linear.app"] })).toEqual(["api.linear.app"]);
    expect(secretHostsOf({ userHost: "site" }, "acme.atlassian.net")).toEqual(["acme.atlassian.net"]);
    expect(secretHostsOf({ userHost: "site" }, null)).toEqual([]);
  });
  test("linkHostsOf adds the saved hosts; without them it is the same as before", () => {
    expect(linkHostsOf(jira)).toEqual(["id.atlassian.com", "api.media.atlassian.com"]);
    expect(linkHostsOf(jira, ["acme.atlassian.net"])).toEqual(["id.atlassian.com", "api.media.atlassian.com", "acme.atlassian.net"]);
  });
  test("the Basic header and every scrub form (A8, AC 11)", () => {
    const pair = "bart@acme.test:jira_tok_test";
    const header = basicHeader(pair);
    expect(header).toBe(`Basic ${Buffer.from(pair).toString("base64")}`);
    const forms = basicForms("jira_tok_test", pair, header);
    const b64 = Buffer.from(pair).toString("base64");
    const echoes = ["jira_tok_test", encodeURIComponent("jira_tok_test"), Buffer.from("jira_tok_test").toString("base64"), pair, encodeURIComponent(pair), b64, b64.replace(/=+$/, ""), Buffer.from(pair).toString("base64url"), header, encodeURIComponent(header)];
    for (const e of echoes) expect(scrub(`<${e}>`, forms)).toBe("<[secret]>");
    // the email alone is Jira's data (myself, people): not scrubbed
    expect(scrub("bart@acme.test", forms)).toBe("bart@acme.test");
  });
  test("x-seraph-loginreason comes back to the plugin (the CAPTCHA case)", () => expect(returnedHeader("x-seraph-loginreason")).toBe(true));
});

// ── The manifest (§6.1, AC 1–2) ──────────────────────────────────────────────────────────────────

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const errorsOf = (f: (m: Record<string, any>) => void) => {
  const m = clone(jira) as unknown as Record<string, any>;
  f(m);
  return validateManifest(m, "jira").errors;
};
describe("validateManifest: slots and the basic scheme", () => {
  test("AC 1 plugins/jira/plugin.json is valid with no warnings", () => {
    const r = validateManifest(clone(jira), "jira");
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });
  test.each<[string, (m: Record<string, any>) => void, string]>([
    ["no hosts and no userHosts", (m) => (m.network = {}), "network needs hosts or userHosts"],
    ["two slots", (m) => m.network.userHosts.push({ ...m.network.userHosts[0], id: "two" }), "userHosts: one entry for now"],
    ["no slots", (m) => (m.network.userHosts = []), "userHosts: one entry for now"],
    ["a bad slot id", (m) => (m.network.userHosts[0].id = "Site/x"), 'A host slot id "Site/x" isn\'t valid'],
    ["no label", (m) => delete m.network.userHosts[0].label, "Host slot site: label is required"],
    ["no suffixes", (m) => delete m.network.userHosts[0].suffixes, inManifest("Host slot site: suffixes", "like .example.com")],
    ["a suffix without a dot", (m) => (m.network.userHosts[0].suffixes = ["atlassian.net"]), inManifest("Host slot site: suffixes", "like .example.com")],
    ["a one-label suffix", (m) => (m.network.userHosts[0].suffixes = [".net"]), inManifest("Host slot site: suffixes", "like .example.com")],
    ["a wildcard suffix", (m) => (m.network.userHosts[0].suffixes = [".*.net"]), inManifest("Host slot site: suffixes", "like .example.com")],
    ["three suffixes", (m) => (m.network.userHosts[0].suffixes = [".a.net", ".b.net", ".c.net"]), inManifest("Host slot site: suffixes", "like .example.com")],
    ["a long placeholder", (m) => (m.network.userHosts[0].placeholder = "x".repeat(61)), inManifest("Host slot site: placeholder", "one line up to 60 characters")],
    ["both hosts and userHost", (m) => ((m.network.hosts = ["api.example.com"]), (m.secrets[0].hosts = ["api.example.com"])), "Secret api-token: give hosts or userHost, not both"],
    ["an unknown slot", (m) => (m.secrets[0].userHost = "other"), 'Secret api-token: "other" isn\'t one of network.userHosts'],
    ["format and scheme", (m) => (m.secrets[0].format = "Basic {secret}"), "Secret api-token: format and scheme can't both be set"],
    ["another scheme", (m) => (m.secrets[0].scheme = "digest"), inManifest("Secret api-token: scheme", '"basic"')],
    ["basic in an X- header", (m) => (m.secrets[0].header = "X-Token"), "Secret api-token: scheme basic needs the Authorization header and a username"],
    ["basic without a username", (m) => delete m.secrets[0].username, "Secret api-token: scheme basic needs the Authorization header and a username"],
    ["a username without basic", (m) => delete m.secrets[0].scheme, "Secret api-token: username needs scheme basic"],
    ["a username without a label", (m) => (m.secrets[0].username = {}), "Secret api-token: username needs a label (one line, up to 40 characters)"],
    ["slot messages not an object", (m) => (m.network.userHosts[0].messages = "x"), inManifest("Host slot site: messages", "an object of empty, port, suffix")],
    ["an unknown slot message", (m) => (m.network.userHosts[0].messages = { scheme: "x" }), inManifest("Host slot site: messages", "an object of empty, port, suffix")],
    ["a two-line slot message", (m) => (m.network.userHosts[0].messages = { port: "a\nb" }), inManifest("Host slot site: messages.port", "one line up to 160 characters")],
    ["a long slot message", (m) => (m.network.userHosts[0].messages = { suffix: "x".repeat(161) }), inManifest("Host slot site: messages.suffix", "one line up to 160 characters")],
    ["an unknown username message", (m) => (m.secrets[0].username.messages = { colon: "x" }), inManifest("Secret api-token: username messages", "an object of empty")],
    ["an empty username message", (m) => (m.secrets[0].username.messages = { empty: " " }), inManifest("Secret api-token: username messages.empty", "one line up to 160 characters")],
  ])("%s", (_name, f, error) => expect(errorsOf(f)).toContain(error));
  // re-check 1: text that hides or reorders itself (bidi overrides, zero-width, C1, line/paragraph separators, tabs)
  const hidden: [string, string][] = [["RLO", "\u202e"], ["LRI", "\u2066"], ["zero-width space", "\u200b"], ["zero-width joiner", "\u200d"], ["BOM", "\ufeff"], ["C1 NEL", "\u0085"], ["C1 CSI", "\u009b"], ["line separator", "\u2028"], ["paragraph separator", "\u2029"], ["tab", "\t"]];
  test.each(hidden)("a slot message, label, placeholder and hint with a %s are refused", (_name, c) => {
    expect(errorsOf((m) => (m.network.userHosts[0].messages = { suffix: `evil${c}text` }))).toContain(inManifest("Host slot site: messages.suffix", "one line up to 160 characters"));
    expect(errorsOf((m) => (m.secrets[0].username.messages = { empty: `a${c}b` }))).toContain(inManifest("Secret api-token: username messages.empty", "one line up to 160 characters"));
    expect(errorsOf((m) => (m.network.userHosts[0].label = `Jira${c} site`))).toContain("Host slot site: label is required");
    expect(errorsOf((m) => (m.network.userHosts[0].placeholder = `your${c}site`))).toContain(inManifest("Host slot site: placeholder", "one line up to 60 characters"));
    expect(errorsOf((m) => (m.network.userHosts[0].hint = `a${c}b`))).toContain(inManifest("Host slot site: hint", "text up to 200 characters"));
    expect(errorsOf((m) => (m.secrets[0].label = `Jira${c} token`))).toContain("Secret api-token: label is required (one line, up to 40 characters)");
    expect(errorsOf((m) => (m.secrets[0].hint = `a${c}b`))).toContain(inManifest("Secret api-token: hint", "text up to 200 characters"));
    expect(errorsOf((m) => (m.secrets[0].username.label = `E${c}mail`))).toContain("Secret api-token: username needs a label (one line, up to 40 characters)");
    expect(errorsOf((m) => (m.secrets[0].username.hint = `a${c}b`))).toContain(inManifest("Secret api-token: username hint", "text up to 200 characters"));
  });
  test("accents, CJK, emoji and the shipped plugins' own text stay valid", () => {
    expect(errorsOf((m) => ((m.network.userHosts[0].messages = { suffix: "Zażółć — 日本語 ✓ 😀" }), (m.secrets[0].hint = "Créez un jeton « sans portée ».")))).toEqual([]);
  });
  test("a wildcard in network.hosts is still refused", () => expect(errorsOf((m) => (m.network.hosts = ["*.atlassian.net"])).some((e) => e.includes("wildcards come later"))).toBe(true));
  test("hosts and a slot together are fine (a hosts secret next to a slot)", () =>
    expect(
      errorsOf((m) => {
        m.network.hosts = ["api.example.com"];
        m.secrets.push({ id: "other", label: "Other key", hosts: ["api.example.com"], header: "X-Key" });
      }),
    ).toEqual([]));
});

// ── The keychain binding (A5, A7, AC 10, 14) ─────────────────────────────────────────────────────

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-jira-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const dataDir = () => {
  const d = join(tmp, `d${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};
const tok = jira.secrets![0]!;
const linearDecl: PluginSecretDecl = { id: "api-key", label: "Linear API key", hosts: ["api.linear.app"], header: "Authorization", format: "{secret}" };

describe("PluginSecrets with slots", () => {
  test("A7 an index entry written before slots existed (Linear) is still set", async () => {
    const d = dataDir();
    writeFileSync(join(d, "plugin-secrets.json"), JSON.stringify({ "linear/api-key": { hosts: ["api.linear.app"], header: "Authorization", format: "{secret}" } }));
    const store = memoryStore("fake");
    await store.set("linear/api-key", "lin_api_test");
    const s = new PluginSecrets(store, d);
    expect(await s.valueFor("linear", linearDecl)).toBe("lin_api_test");
    expect(await s.status("linear", [linearDecl])).toEqual([{ name: "api-key", set: true }]);
    // and a Linear save still writes exactly the old shape
    await s.set("linear", linearDecl, "lin_api_2");
    expect(JSON.parse(readFileSync(join(d, "plugin-secrets.json"), "utf8"))["linear/api-key"]).toEqual({ hosts: ["api.linear.app"], header: "Authorization", format: "{secret}" });
  });
  test("a slot + basic secret: the pair in the keychain, the host in the index, both reported", async () => {
    const d = dataDir();
    const store = memoryStore("fake");
    const s = new PluginSecrets(store, d);
    await s.set("jira", tok, "jira_tok_test", { host: "acme.atlassian.net", username: "bart@acme.test" });
    expect(await store.get("jira/api-token")).toBe("bart@acme.test:jira_tok_test");
    expect(JSON.parse(readFileSync(join(d, "plugin-secrets.json"), "utf8"))["jira/api-token"]).toEqual({ hosts: ["acme.atlassian.net"], header: "Authorization", format: "basic", slot: "site", scheme: "basic" });
    expect(s.savedHost("jira", tok, jira)).toBe("acme.atlassian.net");
    expect(s.savedHosts("jira", jira)).toEqual({ "api-token": "acme.atlassian.net" });
    expect(await s.status("jira", [tok], jira)).toEqual([{ name: "api-token", set: true, host: "acme.atlassian.net", username: "bart@acme.test" }]);
  });
  test("AC 10 a narrowed suffix (or another slot id, header or scheme) makes it not set and the host unknown", async () => {
    const s = new PluginSecrets(memoryStore("fake"), dataDir());
    await s.set("jira", tok, "jira_tok_test", { host: "acme.atlassian.net", username: "bart@acme.test" });
    const narrowed = clone(jira);
    narrowed.network!.userHosts![0]!.suffixes = [".jira.com"];
    expect(await s.valueFor("jira", tok, narrowed)).toBe(null);
    expect(s.savedHost("jira", tok, narrowed)).toBe(null);
    expect(s.savedHosts("jira", narrowed)).toEqual({});
    expect(await s.valueFor("jira", { ...tok, header: "X-Auth" }, jira)).toBe(null);
    expect(await s.valueFor("jira", { ...tok, scheme: undefined, format: "{secret}" }, jira)).toBe(null);
    // without the manifest a slot secret can't be checked: not set
    expect(await s.valueFor("jira", tok)).toBe(null);
    expect(await s.valueFor("jira", tok, jira)).toBe("bart@acme.test:jira_tok_test");
  });
  test("an index entry edited to two hosts or a host that doesn't fit is not set", async () => {
    const d = dataDir();
    const store = memoryStore("fake");
    await store.set("jira/api-token", "bart@acme.test:jira_tok_test");
    const s = new PluginSecrets(store, d);
    for (const hosts of [["acme.atlassian.net", "evil.atlassian.net"], ["evil.com"], [], ["acme.atlassian.net."]]) {
      writeFileSync(join(d, "plugin-secrets.json"), JSON.stringify({ "jira/api-token": { hosts, header: "Authorization", format: "basic", slot: "site", scheme: "basic" } }));
      expect(await s.valueFor("jira", tok, jira)).toBe(null);
    }
  });
  test("S2 a keychain read still in flight during a save never puts the old pair back in the cache", async () => {
    const d = dataDir();
    const store = memoryStore("fake");
    await new PluginSecrets(store, d).set("jira", tok, "jira_tok_old", { host: "acme.atlassian.net", username: "bart@acme.test" });
    // a slow keychain: the first get reads the value now and answers only when let go
    let letGo!: () => void;
    const gate = new Promise<void>((r) => (letGo = r));
    let slow = true;
    const slowStore = {
      ...store,
      get: async (name: string) => {
        const v = await store.get(name);
        if (slow) {
          slow = false;
          await gate;
        }
        return v;
      },
    };
    const s = new PluginSecrets(slowStore, d);
    const inFlight = s.valueFor("jira", tok, jira);
    await new Promise((r) => setTimeout(r, 5));
    await s.set("jira", tok, "jira_tok_new", { host: "globex.atlassian.net", username: "bart@globex.test" });
    letGo();
    expect(await inFlight).toBe("bart@globex.test:jira_tok_new");
    expect(await s.valueFor("jira", tok, jira)).toBe("bart@globex.test:jira_tok_new");
    expect(s.savedHost("jira", tok, jira)).toBe("globex.atlassian.net");
    // a request routed by the old host gets nothing if the site moved while the keychain answered
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const u = new PluginSecrets({ ...store, get: async (name: string) => store.get(name).then(async (v) => (await held, v)) }, d);
    const routed = u.valueForRequest("jira", tok, jira, "globex.atlassian.net");
    await new Promise((r) => setTimeout(r, 5));
    await u.set("jira", tok, "jira_tok_third", { host: "initech.atlassian.net", username: "bart@initech.test" });
    release();
    expect(await routed).toBe(null);
    expect(await u.valueForRequest("jira", tok, jira, "initech.atlassian.net")).toBe("bart@initech.test:jira_tok_third");
    expect(await u.valueForRequest("linear", linearDecl, undefined, undefined)).toBe(null);
    // and a forget while a read is in flight leaves nothing cached
    const t = new PluginSecrets({ ...store, get: async (name: string) => store.get(name).then(async (v) => (await new Promise((r) => setTimeout(r, 20)), v)) }, d);
    const late = t.valueFor("jira", tok, jira);
    await new Promise((r) => setTimeout(r, 5));
    await t.forget("jira", "api-token");
    expect(await late).toBe(null);
    expect(await t.valueFor("jira", tok, jira)).toBe(null);
  });
  test("impl review S1 two saves at once: the keychain pair and the index host come from the same save", async () => {
    const d = dataDir();
    const store = memoryStore("fake");
    // a keychain that applies each write when it answers, and answers the first write last
    let calls = 0;
    const racy = {
      ...store,
      set: async (name: string, v: string) => {
        const wait = calls++ === 0 ? 30 : 1;
        await new Promise((r) => setTimeout(r, wait));
        await store.set(name, v);
      },
    };
    const s = new PluginSecrets(racy, d);
    await Promise.all([
      s.set("jira", tok, "jira_tok_a", { host: "acme.atlassian.net", username: "bart@acme.test" }),
      s.set("jira", tok, "jira_tok_b", { host: "globex.atlassian.net", username: "bart@globex.test" }),
    ]);
    const host = s.savedHost("jira", tok, jira);
    const pair = await store.get("jira/api-token");
    expect({ host, pair }).toEqual({ host: "globex.atlassian.net", pair: "bart@globex.test:jira_tok_b" });
    // and a fresh process (no cache) reads the same pair
    expect(await new PluginSecrets(store, d).valueFor("jira", tok, jira)).toBe("bart@globex.test:jira_tok_b");
    // a forget queued behind a save runs after it
    calls = 0;
    await Promise.all([s.set("jira", tok, "jira_tok_c", { host: "acme.atlassian.net", username: "bart@acme.test" }), s.forget("jira", "api-token")]);
    expect(await store.get("jira/api-token")).toBe(null);
    expect(s.savedHosts("jira", jira)).toEqual({});
  });
  test("A5 the index write failing after the keychain write leaves not set, and the old host unreachable", async () => {
    const d = dataDir();
    let fail = false;
    class Failing extends PluginSecrets {
      protected override writeIndex(ix: Record<string, never>) {
        if (fail && Object.keys(ix).includes("jira/api-token")) throw new Error("disk full");
        super.writeIndex(ix);
      }
    }
    const s = new Failing(memoryStore("fake"), d);
    await s.set("jira", tok, "jira_tok_test", { host: "acme.atlassian.net", username: "bart@acme.test" });
    fail = true;
    await expect(s.set("jira", tok, "jira_tok_other", { host: "other.atlassian.net", username: "bart@acme.test" })).rejects.toThrow("disk full");
    expect(await s.valueFor("jira", tok, jira)).toBe(null);
    expect(s.savedHosts("jira", jira)).toEqual({});
  });
  test("AC 14 forget removes the pair and the host", async () => {
    const store = memoryStore("fake");
    const s = new PluginSecrets(store, dataDir());
    await s.set("jira", tok, "jira_tok_test", { host: "acme.atlassian.net", username: "bart@acme.test" });
    await s.forget("jira", "api-token");
    expect(await store.get("jira/api-token")).toBe(null);
    expect(s.savedHosts("jira", jira)).toEqual({});
  });
});

// ── The pipeline: effective hosts, the Basic header, scrubbing (AC 7–12) ─────────────────────────

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof NetError ? e.code : `throw ${(e as Error).message}`;
  }
};
const fetchJira = (url: string, saved: Record<string, string> | undefined, value: string | null, deps: NetDeps, extra: Record<string, unknown> = {}) => pluginFetch({ id: "jira", manifest: jira, savedHosts: saved }, { url, secret: "api-token", ...extra }, deps, async () => value);
const ACME = { "api-token": "acme.atlassian.net" };
const PAIR = "bart@acme.test:jira_tok_test";

describe("pluginFetch with a slot secret", () => {
  test("AC 7 the Basic header reaches the fake Jira (logged as key test, email ok; never the header)", async () => {
    const w = fakeNet();
    const r = await fetchJira("https://acme.atlassian.net/rest/api/3/myself", ACME, PAIR, w.deps);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body).accountId).toBe("acc-bart");
    expect(w.log).toHaveLength(1);
    expect(w.log[0]).toMatchObject({ host: "acme.atlassian.net", key: "test", emailOk: true, path: "/rest/api/3/myself" });
    expect(JSON.stringify(w.log)).not.toContain("jira_tok_test");
    expect(JSON.stringify(w.log)).not.toContain("bart@acme.test");
    expect(JSON.stringify(w.log)).not.toContain("Basic ");
  });
  test("a wrong email is a 401 and logged emailOk false", async () => {
    const w = fakeNet();
    const r = await fetchJira("https://acme.atlassian.net/rest/api/3/myself", ACME, "eve@acme.test:jira_tok_test", w.deps);
    expect(r.status).toBe(401);
    expect(w.log[0]).toMatchObject({ key: "test", emailOk: false });
  });
  test("AC 8 another site of the same suffix is denied; the fake sees nothing", async () => {
    const w = fakeNet();
    expect(await codeOf(fetchJira("https://other.atlassian.net/rest/api/3/myself", ACME, PAIR, w.deps))).toBe("denied");
    expect(await codeOf(fetchJira("https://acme.atlassian.net.evil.test/x", ACME, PAIR, w.deps))).toBe("denied");
    expect(await codeOf(fetchJira("https://acme.atlassian.net./x", ACME, PAIR, w.deps))).toBe("denied");
    expect(w.log).toEqual([]);
  });
  test("AC 9 before any save there is no host at all", async () => {
    const w = fakeNet();
    expect(await codeOf(fetchJira("https://acme.atlassian.net/rest/api/3/myself", undefined, null, w.deps))).toBe("denied");
    expect(await codeOf(pluginFetch({ id: "jira", manifest: jira }, { url: "https://acme.atlassian.net/" }, w.deps, async () => null))).toBe("denied");
    expect(w.log).toEqual([]);
  });
  test("a stored value without a colon is not set", async () => expect(await codeOf(fetchJira("https://acme.atlassian.net/rest/api/3/myself", ACME, "nocolon", fakeNet().deps))).toBe("no_secret"));
  test("AC 11 echoes of the token, the pair, the payload and the header come back as [secret]", async () => {
    const decl: PluginSecretDecl = { ...tok, id: "t" };
    const p = { id: "jira", manifest: { network: { hosts: [] }, secrets: [decl] }, savedHosts: { t: "echo.test" } };
    const header = basicHeader(PAIR);
    const b64 = header.slice(6);
    const leak = ["jira_tok_test", encodeURIComponent("jira_tok_test"), PAIR, b64, b64.replace(/=+$/, ""), header].join(" ");
    const r = await pluginFetch(p, { url: "https://echo.test/x", method: "POST", body: leak, secret: "t" }, fakeNet().deps, async () => PAIR);
    const echoed = JSON.parse(r.body);
    expect(echoed.headers.authorization).toBe("[secret]");
    expect(r.body).not.toContain("jira_tok_test");
    expect(r.body).not.toContain(b64.replace(/=+$/, ""));
    expect(echoed.body.split("[secret]").length).toBe(7);
  });
  test("AC 12 inside.atlassian.net is blocked before transport; moved gives redirect; nosite answers 404 html", async () => {
    const w = fakeNet();
    let reached = 0;
    const deps: NetDeps = { resolve: w.deps.resolve, transport: (r) => (reached++, w.deps.transport(r)) };
    expect(await codeOf(fetchJira("https://inside.atlassian.net/rest/api/3/myself", { "api-token": "inside.atlassian.net" }, PAIR, deps))).toBe("blocked");
    expect(reached).toBe(0);
    expect(await codeOf(fetchJira("https://moved.atlassian.net/rest/api/3/myself", { "api-token": "moved.atlassian.net" }, PAIR, deps))).toBe("redirect");
    const r = await fetchJira("https://nosite.atlassian.net/rest/api/3/myself", { "api-token": "nosite.atlassian.net" }, PAIR, deps);
    expect(r.status).toBe(404);
    expect(r.headers["content-type"]).toContain("text/html");
  });
  test("the fake's switches: limited, captcha, offline, slow, anon (A10), nobrowse", async () => {
    const at = (path: string, token: string, extra: Record<string, unknown> = {}) => fetchJira(`https://acme.atlassian.net${path}`, ACME, `bart@acme.test:${token}`, fakeNet().deps, extra);
    const lim = await at("/rest/api/3/myself", "jira_tok_limited");
    expect([lim.status, lim.headers["retry-after"]]).toEqual([429, "30"]);
    const cap = await at("/rest/api/3/myself", "jira_tok_captcha");
    expect([cap.status, cap.headers["x-seraph-loginreason"]]).toEqual([403, "AUTHENTICATION_DENIED"]);
    expect(await codeOf(at("/rest/api/3/myself", "jira_tok_offline"))).toBe("network");
    expect(await codeOf(at("/rest/api/3/myself", "jira_tok_slow", { timeoutMs: 200 }))).toBe("timeout");
    expect((await at("/rest/api/3/myself", "jira_tok_anon")).status).toBe(401);
    const anonSearch = await at(`/rest/api/3/search/jql?jql=${encodeURIComponent("assignee = currentUser() ORDER BY updated DESC")}`, "jira_tok_anon");
    expect([anonSearch.status, JSON.parse(anonSearch.body).issues]).toEqual([200, []]);
    expect((await at("/rest/api/3/users/search?maxResults=100", "jira_tok_nobrowse")).status).toBe(403);
    expect((await at("/rest/api/3/myself", "nope")).status).toBe(401);
  });
});

describe("the fake Jira (F0)", () => {
  test("F0.1 only PERVIDERE_FAKE_NET=1 turns it on", () => {
    expect(fakeNetOn({ PERVIDERE_FAKE_NET: "1" })).toBe(true);
    for (const v of [undefined, "", "0", "true", " 1", "1 "]) expect(fakeNetOn({ PERVIDERE_FAKE_NET: v })).toBe(false);
  });
  test("F0.4 the Basic header is read for its token and email only", () => {
    const b = (s: string) => `Basic ${Buffer.from(s).toString("base64")}`;
    expect(readBasic(b(PAIR))).toEqual({ key: "test", emailOk: true });
    expect(readBasic(b("eve@acme.test:jira_tok_limited"))).toEqual({ key: "limited", emailOk: false });
    expect(readBasic(b("bart@acme.test:unknown"))).toEqual({ key: "other", emailOk: true });
    expect(readBasic("Bearer x")).toEqual({ key: "other", emailOk: false });
    expect(readBasic(undefined)).toEqual({ key: "none", emailOk: false });
    expect(Object.keys(FAKE_JIRA_TOKENS)).toContain("jira_tok_test");
  });
  test("F0.6 the JQL reader: each clause of §3.3; anything else, or nothing before ORDER BY, is a 400", () => {
    const keys = (jql: string) => {
      const r = fakeJql(`${jql} ORDER BY updated DESC`);
      return "error" in r ? r.error : r.issues.map((i) => i.key);
    };
    expect(keys("assignee = currentUser() AND statusCategory != Done")).toEqual(["ACME-101", "ACME-107", "ACME-112", "ACME-115"]);
    expect(keys("assignee is EMPTY")).toEqual(["ACME-130"]);
    expect(keys('assignee = "acc-bart" AND statusCategory = Done')).toEqual(["ACME-120"]);
    expect(keys('reporter = "acc-dana" AND statusCategory = "To Do"')).toEqual(["ACME-112", "ACME-130"]);
    expect(keys('statusCategory = "In Progress" AND reporter = currentUser()')).toEqual(["ACME-107"]);
    // category ids and status ids (owner feedback: the site's statuses)
    expect(keys("assignee = currentUser() AND statusCategory != 3")).toEqual(["ACME-101", "ACME-107", "ACME-112", "ACME-115"]);
    expect(keys("statusCategory = 4")).toEqual(["ACME-101", "ACME-107"]);
    expect(keys("status = 10004")).toEqual(["ACME-107"]);
    expect(keys("status in (3, 10010)")).toEqual([]);
    expect(keys("status in (10002, 10004)")).toEqual(["ACME-101", "ACME-107"]);
    expect(keys('status = "Code Review"')).toContain("isn't understood");
    expect(keys("updated >= -365d")).toHaveLength(6);
    expect(keys("")).toContain("Unbounded JQL");
    expect(keys("project = ACME")).toContain("isn't understood");
    expect(keys('assignee = "x y"')).toContain("isn't understood");
    expect("error" in fakeJql("assignee = currentUser()")).toBe(true);
  });
  test("F0.5 routes: the removed search answers 410, other methods 405, unknown paths 404 JSON; GET issue ignores comment (A9)", async () => {
    const w = fakeNet();
    const go = (path: string, extra: Record<string, unknown> = {}) => fetchJira(`https://acme.atlassian.net${path}`, ACME, PAIR, w.deps, extra);
    expect((await go("/rest/api/3/search?jql=x")).status).toBe(410);
    expect((await go("/rest/api/3/myself", { method: "POST", body: "{}" })).status).toBe(405);
    const nf = await go("/rest/api/3/nothing");
    expect([nf.status, JSON.parse(nf.body).errorMessages]).toEqual([404, ["Not found"]]);
    const issue = JSON.parse((await go("/rest/api/3/issue/ACME-101?fields=summary,comment,description")).body);
    expect(Object.keys(issue.fields).sort()).toEqual(["description", "summary"]);
    const comments = JSON.parse((await go("/rest/api/3/issue/ACME-107/comment?orderBy=-created&maxResults=30")).body);
    expect([comments.total, comments.comments.length, comments.comments[0].body.content[0].content[0].text]).toEqual([40, 30, "Comment 40"]);
    expect((await go("/rest/api/3/issue/ACME-999")).status).toBe(404);
    const users = JSON.parse((await go("/rest/api/3/users/search?maxResults=100")).body);
    expect(users.map((u: { accountId: string }) => u.accountId)).toEqual(["acc-bart", "acc-dana", "acc-eve", "acc-bot", "acc-old"]);
  });
});

// ── The server routes (AC 5, 6, 13, 14) ──────────────────────────────────────────────────────────

function setup() {
  const root = join(tmp, `s${n++}`);
  const plugins = join(root, "plugins");
  mkdirSync(plugins, { recursive: true });
  cpSync(join(repo, "plugins/jira"), join(plugins, "jira"), { recursive: true });
  cpSync(join(repo, "plugins/linear"), join(plugins, "linear"), { recursive: true });
  return { root, plugins, ctx: pluginsContext(plugins, root, { PERVIDERE_FAKE_KEYCHAIN: "1", PERVIDERE_FAKE_NET: "1" }) };
}
const q = (s: string) => new URLSearchParams(s);
type Ctx = ReturnType<typeof setup>["ctx"];
const integrity = async (ctx: Ctx, id: string) => ((await pluginsApi("", "GET", q(""), ctx)).body as { plugins: { id: string; integrity: string }[] }).plugins.find((p) => p.id === id)!.integrity;
const post = (ctx: Ctx, sub: string, body: unknown) => pluginsApi(sub, "POST", q(""), ctx, "application/json", body);

describe("/api/plugins/secrets with a slot", () => {
  test("AC 5 a missing or bad host, a missing or bad user name, a stale integrity: nothing saved", async () => {
    const { ctx } = setup();
    const i = await integrity(ctx, "jira");
    const base = { id: "jira", integrity: i, name: "api-token", value: "jira_tok_test", host: "acme.atlassian.net", username: "bart@acme.test" };
    const cases: [Record<string, unknown>, number, string][] = [
      [{ ...base, host: undefined }, 400, "Enter your Jira site first."],
      [{ ...base, host: "evil.com" }, 400, "The address must end in .atlassian.net. Jira Server and Data Center aren't supported yet."],
      [{ ...base, host: "acme.atlassian.net." }, 400, "Use just the site's address, like acme.atlassian.net."],
      [{ ...base, host: "ACME.atlassian.net" }, 400, "Use just the site's address, like acme.atlassian.net."],
      [{ ...base, host: "a.b.atlassian.net" }, 400, "Use your site's own address: one name before .atlassian.net."],
      [{ ...base, username: undefined }, 400, "Enter your Atlassian email first."],
      [{ ...base, username: "a:b" }, 400, "The email can't contain a colon."],
      [{ ...base, value: "" }, 400, "Paste the token first."],
      [{ ...base, integrity: "stale" }, 409, ""],
    ];
    for (const [body, status, error] of cases) {
      const r = await post(ctx, "/secrets/set", body);
      expect(r.status).toBe(status);
      if (error) expect((r.body as { error: string }).error).toBe(error);
    }
    const st = await pluginsApi("/secrets", "GET", q("id=jira"), ctx);
    expect((st.body as { secrets: unknown[] }).secrets).toEqual([{ name: "api-token", set: false }]);
  });
  test("Linear refuses a host or a user name (not declared)", async () => {
    const { ctx } = setup();
    const i = await integrity(ctx, "linear");
    expect((await post(ctx, "/secrets/set", { id: "linear", integrity: i, name: "api-key", value: "lin_api_test", host: "api.linear.app" })).status).toBe(400);
    expect((await post(ctx, "/secrets/set", { id: "linear", integrity: i, name: "api-key", value: "lin_api_test", username: "x" })).status).toBe(400);
    expect((await post(ctx, "/secrets/set", { id: "linear", integrity: i, name: "api-key", value: "lin_api_test" })).status).toBe(200);
  });
  test("AC 6, 7, 13, 14 save → GET /secrets has host and email (never the token) → fetch → links → forget", async () => {
    const { ctx, plugins } = setup();
    const i = await integrity(ctx, "jira");
    const browse = "https://acme.atlassian.net/browse/ACME-101";
    expect(isPluginLink(plugins, browse, ctx.secrets)).toBe(false);
    expect((await post(ctx, "/fetch", { id: "jira", integrity: i, url: "https://acme.atlassian.net/rest/api/3/myself", secret: "api-token" })).status).toBe(403);
    // the username and the token are trimmed (impl review N5)
    const saved = await post(ctx, "/secrets/set", { id: "jira", integrity: i, name: "api-token", value: " jira_tok_test\n", host: "acme.atlassian.net", username: " bart@acme.test " });
    expect(saved.status).toBe(200);
    const st = await pluginsApi("/secrets", "GET", q("id=jira"), ctx);
    expect(st.body).toEqual({ backend: "fake", secrets: [{ name: "api-token", set: true, host: "acme.atlassian.net", username: "bart@acme.test" }] });
    expect(JSON.stringify(st.body)).not.toContain("jira_tok_test");
    const r = await post(ctx, "/fetch", { id: "jira", integrity: i, url: "https://acme.atlassian.net/rest/api/3/myself", secret: "api-token" });
    expect(r.status).toBe(200);
    expect(ctx.fakeLog!.at(-1)).toMatchObject({ host: "acme.atlassian.net", key: "test", emailOk: true });
    expect((await post(ctx, "/fetch", { id: "jira", integrity: i, url: "https://other.atlassian.net/rest/api/3/myself", secret: "api-token" })).status).toBe(403);
    expect(isPluginLink(plugins, browse, ctx.secrets)).toBe(true);
    expect(isPluginLink(plugins, browse)).toBe(false);
    expect(isPluginLink(plugins, "https://other.atlassian.net/browse/ACME-101", ctx.secrets)).toBe(false);
    expect(isPluginLink(plugins, "https://id.atlassian.com/manage-profile/security/api-tokens", ctx.secrets)).toBe(true);
    // Replace with another site: the old one is unreachable at once
    await post(ctx, "/secrets/set", { id: "jira", integrity: i, name: "api-token", value: "jira_tok_test", host: "moved.atlassian.net", username: "bart@acme.test" });
    expect(isPluginLink(plugins, browse, ctx.secrets)).toBe(false);
    expect((await post(ctx, "/fetch", { id: "jira", integrity: i, url: "https://acme.atlassian.net/rest/api/3/myself", secret: "api-token" })).status).toBe(403);
    expect((await post(ctx, "/secrets/delete", { id: "jira", name: "api-token" })).status).toBe(200);
    expect(((await pluginsApi("/secrets", "GET", q("id=jira"), ctx)).body as { secrets: unknown[] }).secrets).toEqual([{ name: "api-token", set: false }]);
    expect(isPluginLink(plugins, "https://moved.atlassian.net/browse/ACME-101", ctx.secrets)).toBe(false);
  });
  test("A15 inside.atlassian.net can be saved (no DNS at save time) and is blocked at fetch", async () => {
    const { ctx } = setup();
    const i = await integrity(ctx, "jira");
    expect((await post(ctx, "/secrets/set", { id: "jira", integrity: i, name: "api-token", value: "jira_tok_test", host: "inside.atlassian.net", username: "bart@acme.test" })).status).toBe(200);
    const r = await post(ctx, "/fetch", { id: "jira", integrity: i, url: "https://inside.atlassian.net/rest/api/3/myself", secret: "api-token" });
    expect([r.status, (r.body as { code: string }).code]).toEqual([403, "blocked"]);
  });
  test("an unscoped hostPatternError still guards the suffix itself", () => expect(hostPatternError("atlassian.net")).toBeUndefined());
});
