import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { GitOverview, Snapshot } from "@pervidere/schema";
import type { BranchIssue, PluginInfo, PluginManifest } from "@pervidere/schema/plugins";

/*
 * lib/pluginBridge.ts driven as the app drives it (code review B1, S3, S5, S6, S7, N4 and the S4
 * fallback), with a fake localStorage (bun has none) and the worker sends recorded (no sandbox here).
 */
const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage };
afterAll(() => Object.assign(g, saved));
g.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

const { bridgeIo, branchIssue, issueUrl, openTicket, pickFilter, restoredFilters, startBridge, v2Ctx, viewKeyOf } = await import("../src/lib/pluginBridge.ts");
const { consentHosts } = await import("../src/lib/pluginRules.ts");
await import("../src/lib/plugins.ts");
const { usePlugins } = await import("../src/lib/pluginsStore.ts");
const { docKey, usePluginViews } = await import("../src/lib/pluginViews.ts");
const { useAgent } = await import("../src/lib/agent.ts");
const { useThreads } = await import("../src/lib/threads.ts");
const { readSetting } = await import("../src/lib/settings.ts");
const { useExplorer } = await import("../src/store.ts");
const usePluginUiMod = { ...(await import("../src/lib/pluginBridge.ts")), ...(await import("../src/lib/pluginUi.ts")) };
const { LIMITS } = await import("../src/lib/pluginHost.ts");

const manifest = (id: string, links: string[]): PluginManifest =>
  ({ id, name: id.toUpperCase(), version: "1.0.0", apiVersion: 2, main: "main.js", permissions: ["threads"], links, contributes: { views: [{ id: "issues", title: "Issues", icon: "issues", tabs: true }] } }) as unknown as PluginManifest;
const info = (id: string, links: string[]): PluginInfo => ({ id, manifest: manifest(id, links), errors: [], warnings: [], hasCode: true, integrity: `i-${id}`, files: [] }) as unknown as PluginInfo;
const A = info("a", ["linear.app"]);
const B = info("b", ["evil.example"]);
usePlugins.setState({
  list: { plugins: [A, B] } as never,
  consents: Object.fromEntries([A, B].map((p) => [p.id, { on: true, integrity: p.integrity, permissions: p.manifest!.permissions ?? [], hosts: consentHosts(p.manifest!) }])),
  runtime: { a: { status: "running" }, b: { status: "running" } } as never,
});

const snap = (rootDir: string) => ({ schemaVersion: 4, createdAt: "2026-12-14T00:00:00.000Z", rootDir, framework: "react", stats: { files: 0, durationMs: 1, phases: {}, cacheHits: 0, types: false }, nodes: {}, edges: [] }) as unknown as Snapshot;
const opens: { id: string; view: string; row: string; n: number }[] = [];
const filters: { id: string; view: string; values: Record<string, string> }[] = [];
const secretChanges: string[] = [];
const realIo = { ...bridgeIo };
bridgeIo.sendSecrets = (id, name) => void secretChanges.push(`${id}/${name}`);
bridgeIo.sendOpen = (id, view, row, n) => (opens.push({ id, view, row, n }), true);
bridgeIo.sendFilter = (id, view, values) => void filters.push({ id, view, values });
useExplorer.getState().setSnapshot(snap("/p/one"), "one.json");
startBridge();
// one bun process runs every file: leave the shared stores as other files expect them
afterAll(() => {
  Object.assign(bridgeIo, realIo);
  useExplorer.getState().leavePluginSpace();
  usePlugins.setState({ list: undefined, consents: {}, runtime: {} });
  useAgent.setState({ status: undefined });
});

const key = viewKeyOf("a", "issues");
const doc = (title: string, url?: string) => ({ title, crumbs: [], fields: [], sections: [], actions: [], ...(url ? { url } : {}) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("ticket documents (code review B1)", () => {
  test("another plugin can't answer a plugin's open request; the plugin asked still can", () => {
    openTicket(key, { row: "WEB-1", title: "WEB-1" });
    const req = opens.at(-1)!;
    expect(req).toMatchObject({ id: "a", view: "issues", row: "WEB-1" });
    const dk = docKey(key, "WEB-1");
    expect(usePluginViews.getState().docs[dk]?.status).toBe("loading");
    // B tries the request's number (and its neighbours, as a counter would give)
    for (const n of [req.n, req.n - 1, req.n + 1, 1, 2, 3]) v2Ctx(B).views!.detail(n, doc("WEB-1 phished", "https://evil.example/x"));
    expect(usePluginViews.getState().docs[dk]?.status).toBe("loading");
    expect(usePluginViews.getState().docs[dk]?.doc).toBeUndefined();
    v2Ctx(A).views!.detail(req.n, doc("WEB-1 Fix login", "https://linear.app/acme/issue/WEB-1"));
    expect(usePluginViews.getState().docs[dk]).toMatchObject({ status: "loaded", doc: { title: "WEB-1 Fix login", url: "https://linear.app/acme/issue/WEB-1" } });
    expect(usePluginViews.getState().tabs[key]?.tabs.find((t) => t.row === "WEB-1")?.url).toBe("https://linear.app/acme/issue/WEB-1");
  });
  test("request numbers aren't a counter", () => {
    openTicket(key, { row: "WEB-2", title: "WEB-2" });
    openTicket(key, { row: "WEB-3", title: "WEB-3" });
    const [x, y] = opens.slice(-2).map((o) => o.n);
    expect(Math.abs(x! - y!)).toBeGreaterThan(1);
  });
});

describe("filter chips (code review S5)", () => {
  const state = (value: string, busy = false) => ({ rows: [], busy, filters: [{ id: "assignee", label: "Assignee", options: [{ id: "u:me", label: "Me" }, { id: "any", label: "Anyone" }], value, default: "u:me" }] });
  test("a pick the plugin refused or changed: once it answered, the chips show its values", async () => {
    v2Ctx(A).views!.set("issues", state("u:me"));
    await sleep(300);
    pickFilter(key, "assignee", "any");
    expect(usePluginViews.getState().chosen[key]).toEqual({ assignee: "any" });
    await sleep(350);
    expect(filters.at(-1)).toEqual({ id: "a", view: "issues", values: { assignee: "any" } });
    // busy while it fetches: the chip keeps the pick
    v2Ctx(A).views!.set("issues", state("u:me", true));
    await sleep(300);
    expect(usePluginViews.getState().chosen[key]).toEqual({ assignee: "any" });
    // settled with its own value (it fell back to the default): that is the truth
    v2Ctx(A).views!.set("issues", state("u:me"));
    await sleep(300);
    expect(usePluginViews.getState().chosen[key]).toBeUndefined();
  });
});

describe("saved filter values (code review S4 / S5)", () => {
  const f = { id: "assignee", label: "Assignee", options: [{ id: "u:me", label: "Me" }, { id: "any", label: "Anyone" }], value: "u:me", default: "u:me" };
  test("a saved value no longer offered falls back to the default", () => {
    expect(restoredFilters([f], { assignee: "u:gone" })).toEqual({ assignee: "u:me" });
    expect(restoredFilters([f], { assignee: "any" })).toEqual({ assignee: "any" });
    expect(restoredFilters([f], {})).toEqual({ assignee: "u:me" });
  });
});

describe("the workspace saved per project (code review S3)", () => {
  test("switching projects keeps each project's workspace; going back enters it again", () => {
    const ex = () => useExplorer.getState();
    const savedSpace = () => readSetting<Record<string, { view?: string }>>("pervidere.pluginWorkspace", {});
    ex().setSnapshot(snap("/p/b"), "b.json");
    ex().enterPluginSpace(`plugin:${key}`);
    expect(savedSpace()["/p/b"]?.view).toBe(`plugin:${key}`);
    ex().setSnapshot(snap("/p/a"), "a.json");
    expect(ex().pluginSpace).toBe(null);
    expect(savedSpace()["/p/b"]?.view).toBe(`plugin:${key}`);
    ex().enterPluginSpace(`plugin:${key}`);
    ex().setSnapshot(snap("/p/b"), "b.json");
    expect(savedSpace()["/p/b"]?.view).toBe(`plugin:${key}`);
    expect(savedSpace()["/p/a"]?.view).toBe(`plugin:${key}`);
    expect(ex().pluginSpace?.view).toBe(`plugin:${key}`);
    // leaving by choice is saved
    ex().leavePluginSpace();
    expect(savedSpace()["/p/b"]).toBeUndefined();
  });
  test("a saved workspace whose plugin isn't enabled is cleared, built-in views as saved (D60; impl review N2)", () => {
    const ex = () => useExplorer.getState();
    const savedSpace = () => readSetting<Record<string, { view?: string }>>("pervidere.pluginWorkspace", {});
    ex().setSnapshot(snap("/p/c"), "c.json");
    ex().enterPluginSpace(`plugin:${key}`);
    ex().setSnapshot(snap("/p/d"), "d.json");
    expect(savedSpace()["/p/c"]?.view).toBe(`plugin:${key}`);
    // plugin a turned off while another project was on screen
    const consents = usePlugins.getState().consents;
    usePlugins.setState({ consents: { ...consents, a: { ...consents.a!, on: false } } });
    ex().setSnapshot(snap("/p/c"), "c.json");
    expect(ex().pluginSpace).toBe(null);
    expect(savedSpace()["/p/c"]).toBeUndefined();
    usePlugins.setState({ consents });
  });
});

describe("threads.start (code review S6)", () => {
  const within = <T,>(p: Promise<T>, ms = 300) => Promise.race([p, sleep(ms).then(() => "pending" as const)]);
  test("refused when Claude Code isn't found (the dialog couldn't be drawn)", async () => {
    useAgent.setState({ status: { claude: null, error: "not found" } as never });
    expect(await within(v2Ctx(A).threads!.start({ title: "WEB-1", prompt: "Fix it" }))).toEqual({ ok: false, error: { code: "busy", message: "Claude isn't available" } });
    expect(useThreads.getState().creating).toBe(false);
  });
  test("the Claude panel closed with the draft open: the plugin hears created: false, the dialog state resets", async () => {
    useAgent.setState({ status: { claude: "/usr/bin/claude" } as never });
    const p = v2Ctx(A).threads!.start({ title: "WEB-1", prompt: "Fix it" });
    await sleep(10);
    expect(useThreads.getState().creating).toMatchObject({ title: "WEB-1", from: "A" });
    useAgent.getState().setOpen(false);
    expect(await within(p)).toEqual({ ok: true, value: { created: false } });
    expect(useThreads.getState().creating).toBe(false);
    // a new draft works again
    const q = v2Ctx(A).threads!.start({ title: "WEB-2", prompt: "Next" });
    await sleep(10);
    expect(useThreads.getState().creating).toMatchObject({ title: "WEB-2" });
    useAgent.getState().setOpen(false);
    expect(await within(q)).toEqual({ ok: true, value: { created: false } });
  });
});

describe("branch ↔ ticket links read back from git (code review S7, N4)", () => {
  const issue = (url: string, plugin = "a"): BranchIssue => ({ plugin, view: "issues", row: "WEB-1", kicker: "WEB-1", title: "Fix", url });
  test("the URL opens only to its plugin's own hosts", () => {
    expect(issueUrl(issue("https://linear.app/acme/issue/WEB-1"))).toBe("https://linear.app/acme/issue/WEB-1");
    expect(issueUrl(issue("https://evil.example/x"))).toBeUndefined();
    expect(issueUrl(issue("https://linear.app/x", "gone"))).toBeUndefined();
    expect(issueUrl(issue("http://linear.app/x"))).toBeUndefined();
  });
  test("branches named like Object's properties aren't linked", () => {
    const o = JSON.parse(JSON.stringify({ repo: {}, branches: [], issues: { main: issue("https://linear.app/x") } })) as GitOverview;
    for (const b of ["constructor", "toString", "__proto__", "hasOwnProperty"]) expect([b, branchIssue(o, b)]).toEqual([b, undefined]);
    expect(branchIssue(o, "main")?.row).toBe("WEB-1");
    const p = JSON.parse('{"issues":{"__proto__":{"plugin":"a","view":"issues","row":"X","kicker":"X","title":"t"}}}') as GitOverview;
    expect(branchIssue(p, "__proto__")?.row).toBe("X");
  });
});

describe("refusals of a user's git / thread action are shown (fix round 1, bug 1)", () => {
  const { usePluginUi } = usePluginUiMod;
  const realFetch = globalThis.fetch;
  afterAll(() => void (globalThis.fetch = realFetch));
  const answerGit = (overview: unknown) =>
    void (globalThis.fetch = (async (u: string) => {
      if (String(u).startsWith("/api/git?")) return new Response(JSON.stringify(overview));
      throw new Error(`unexpected ${u}`);
    }) as typeof fetch);
  const within = <T,>(p: Promise<T>, ms = 300) => Promise.race([p, sleep(ms).then(() => "pending" as const)]);
  const repo = { root: "/p/one", branch: "main", head: "0123456789abcdef", dirty: false };

  test("the branch exists: the Create branch? dialog opens with the error; closing it tells the plugin exists", async () => {
    useExplorer.getState().setSnapshot(snap("/p/one"), "one.json");
    answerGit({ repo, branches: [{ name: "eng-1-fix", remote: false }] });
    const p = v2Ctx(A).git!.createBranch("eng-1-fix");
    await sleep(10);
    const ask = usePluginUi.getState().branch;
    expect(ask?.name).toBe("eng-1-fix");
    expect(ask?.refusal).toEqual({ code: "exists", text: "A branch named eng-1-fix already exists." });
    ask!.resolve({ ok: true, value: { created: false } });
    expect(await within(p)).toEqual({ ok: false, error: { code: "exists", message: "A branch named eng-1-fix already exists." } });
    expect(usePluginUi.getState().branch).toBeUndefined();
  });
  test("not in git: the dialog says so", async () => {
    answerGit({ repo: null, branches: [] });
    const p = v2Ctx(A).git!.createBranch("eng-1-fix");
    await sleep(10);
    expect(usePluginUi.getState().branch?.refusal).toEqual({ code: "busy", text: "This project isn't in git." });
    usePluginUi.getState().branch!.resolve({ ok: true, value: { created: false } });
    expect(await within(p)).toEqual({ ok: false, error: { code: "busy", message: "This project isn't in git." } });
  });
  test("a new name: the dialog has no refusal", async () => {
    answerGit({ repo, branches: [{ name: "main", remote: false }, { name: "origin/eng-1-fix", remote: true }] });
    const p = v2Ctx(A).git!.createBranch("eng-1-fix");
    await sleep(10);
    expect(usePluginUi.getState().branch?.refusal).toBeUndefined();
    usePluginUi.getState().branch!.resolve({ ok: true, value: { created: false } });
    expect(await within(p)).toEqual({ ok: true, value: { created: false } });
  });
  test("Claude Code isn't available: the app's notice says so", async () => {
    useExplorer.getState().notify(undefined);
    useAgent.setState({ status: { claude: null, error: "not found" } as never });
    expect(await within(v2Ctx(A).threads!.start({ title: "WEB-1", prompt: "Fix it" }))).toEqual({ ok: false, error: { code: "busy", message: "Claude isn't available" } });
    expect(useExplorer.getState().notice).toBe("Claude Code isn't available, so A can't start a thread.");
  });
});

describe("a ticket that never answers (design D35)", () => {
  test("after LIMITS.detailMs the tab shows the app's didn't answer message", async () => {
    const was = LIMITS.detailMs;
    (LIMITS as { detailMs: number }).detailMs = 40;
    try {
      openTicket(key, { row: "WEB-9", title: "Slow one" });
      await sleep(80);
      expect(usePluginViews.getState().docs[docKey(key, "WEB-9")]?.doc?.message).toEqual({ title: "A didn't answer", description: "Try Refresh. If it keeps happening, check Settings › Plugins." });
    } finally {
      (LIMITS as { detailMs: number }).detailMs = was;
    }
  });
});

describe("a key is saved with the integrity the user consented to (impl review SF2)", () => {
  const { askSecret, saveSecret, usePluginUi } = usePluginUiMod;
  const realFetch = globalThis.fetch;
  afterAll(() => void (globalThis.fetch = realFetch));
  const decl = { id: "api-key", label: "API key", hosts: ["linear.app"], header: "Authorization", format: "{secret}" } as never;
  const sent: Record<string, unknown>[] = [];
  const answer = (status: number) =>
    void (globalThis.fetch = (async (u: string, init?: RequestInit) => {
      if (String(u) === "/api/plugins/secrets/set") {
        sent.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify(status === 200 ? { ok: true } : { error: "changed" }), { status });
      }
      return new Response(JSON.stringify({ backend: "session", secrets: [] }));
    }) as typeof fetch);
  test("the list moved on (plugin changed on disk): Settings' Set… still sends the consented integrity", async () => {
    answer(409);
    const changed = { ...A, integrity: "i-a-changed" } as PluginInfo;
    const done = askSecret(changed, decl);
    const ask = usePluginUi.getState().secret!;
    expect(ask.integrity).toBe("i-a");
    const r = await saveSecret(changed, "api-key", "lin_api_x", ask.integrity);
    expect(sent.at(-1)).toMatchObject({ id: "a", integrity: "i-a" });
    expect(r).toMatchObject({ changed: true, error: "A changed since you allowed it. Review it in Settings › Plugins." });
    ask.resolve(false);
    expect(await done).toBe(false);
  });
  test("no consent: refused without a request", async () => {
    answer(200);
    const n = sent.length;
    expect(await saveSecret(A, "api-key", "lin_api_x", undefined)).toMatchObject({ changed: true });
    expect(sent.length).toBe(n);
  });
});

describe("Jira: the saved site on the page (A2, A3, A4, A6, A7)", () => {
  const { askSecret, forgetSecret, linkHostsFor, loadSecrets, saveSecret, usePluginUi } = usePluginUiMod;
  const realFetch = globalThis.fetch;
  afterAll(() => {
    globalThis.fetch = realFetch;
    usePlugins.setState({ list: { plugins: [A, B] } as never });
  });
  const jm = { id: "j", name: "Jira", version: "0.1.0", apiVersion: 2, main: "main.js", permissions: ["network", "secrets"], network: { userHosts: [{ id: "site", label: "Jira site", suffixes: [".atlassian.net"] }] }, links: ["id.atlassian.com"], secrets: [{ id: "api-token", label: "Jira API token", userHost: "site", header: "Authorization", scheme: "basic", username: { label: "Email" } }], contributes: { views: [{ id: "issues", title: "Jira", icon: "list", tabs: true }] } } as unknown as PluginManifest;
  const J = { id: "j", manifest: jm, errors: [], warnings: [], hasCode: true, integrity: "i-j", files: [] } as unknown as PluginInfo;
  const asked: string[] = [];
  const sent: Record<string, unknown>[] = [];
  let state: { name: string; set: boolean; host?: string; username?: string }[] = [{ name: "api-token", set: false }];
  let setAnswer: { status: number; body: unknown } = { status: 200, body: { ok: true } };
  const mock = (async (u: string, init?: RequestInit) => {
    asked.push(String(u));
    if (String(u) === "/api/plugins/secrets/set") {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(setAnswer.body), { status: setAnswer.status });
    }
    if (String(u).startsWith("/api/plugins/secrets?id=j")) return new Response(JSON.stringify({ backend: "fake", secrets: state }));
    return new Response(JSON.stringify({ backend: "fake", secrets: [] }));
  }) as typeof fetch;
  beforeEach(() => void (globalThis.fetch = mock));
  const browse = "https://acme.atlassian.net/browse/ACME-101";
  const issue: BranchIssue = { plugin: "j", view: "issues", row: "ACME-101", kicker: "ACME-101", title: "Fix login", url: browse };

  test("A4 chip preload: an enabled plugin with a slot has its secrets read once the list is in", async () => {
    usePlugins.setState({ list: { plugins: [A, B, J] } as never, consents: { ...usePlugins.getState().consents, j: { on: true, integrity: "i-j", permissions: ["network", "secrets"], hosts: consentHosts(jm) } } });
    await sleep(10);
    expect(asked).toContain("/api/plugins/secrets?id=j");
    expect(issueUrl(issue)).toBeUndefined();
  });
  test("A4 after a save the host joins links, net hosts and the chip's URL; another site never does", async () => {
    state = [{ name: "api-token", set: true, host: "acme.atlassian.net", username: "bart@acme.test" }];
    await loadSecrets("j");
    expect(usePluginUi.getState().secrets.j?.saved).toEqual({ "api-token": { host: "acme.atlassian.net", username: "bart@acme.test" } });
    expect(linkHostsFor(J)).toEqual(["id.atlassian.com", "acme.atlassian.net"]);
    expect(issueUrl(issue)).toBe(browse);
    expect(issueUrl({ ...issue, url: "https://other.atlassian.net/browse/ACME-101" })).toBeUndefined();
    const c = v2Ctx(J);
    expect(c.declared!.hosts).toEqual(["acme.atlassian.net"]);
    expect(c.declared!.links).toEqual(["id.atlassian.com", "acme.atlassian.net"]);
    expect(await c.secrets!.host("api-token")).toBe("acme.atlassian.net");
    // forgotten: gone everywhere, without restarting the plugin
    state = [{ name: "api-token", set: false }];
    await loadSecrets("j");
    expect(c.declared!.hosts).toEqual([]);
    expect(await c.secrets!.host("api-token")).toBe(null);
    expect(issueUrl(issue)).toBeUndefined();
  });
  test("A2 Replace prefills site and email from GET /secrets, with the slot", async () => {
    state = [{ name: "api-token", set: true, host: "acme.atlassian.net", username: "bart@acme.test" }];
    await loadSecrets("j");
    const done = askSecret(J, jm.secrets![0]!);
    await sleep(5);
    const ask = usePluginUi.getState().secret!;
    expect(ask).toMatchObject({ plugin: "j", replace: true, site: "acme.atlassian.net", username: "bart@acme.test", slot: { id: "site", suffixes: [".atlassian.net"] } });
    expect(ask.links).toEqual(["id.atlassian.com", "acme.atlassian.net"]);
    ask.resolve(false);
    expect(await done).toBe(false);
  });
  test("N5 the key dialog prefills the site saved now, not the page's cached one", async () => {
    state = [{ name: "api-token", set: true, host: "acme.atlassian.net", username: "bart@acme.test" }];
    await loadSecrets("j");
    // changed in another window: the page's copy is old
    state = [{ name: "api-token", set: true, host: "globex.atlassian.net", username: "bart@globex.test" }];
    const done = askSecret(J, jm.secrets![0]!);
    await sleep(5);
    const ask = usePluginUi.getState().secret!;
    expect(ask).toMatchObject({ site: "globex.atlassian.net", username: "bart@globex.test" });
    ask.resolve(false);
    expect(await done).toBe(false);
  });
  test("N4 a restored Jira tab keeps its saved URL until the site loads, then gets it back", async () => {
    const jk = viewKeyOf("j", "issues");
    const url = "https://acme.atlassian.net/browse/ACME-101";
    state = [{ name: "api-token", set: false }];
    await loadSecrets("j");
    localStorage.setItem("pervidere.pluginTabs", JSON.stringify({ "/p/jira": { [jk]: { tabs: [{ row: "ACME-101", title: "Fix login", url }], shown: "ACME-101", recent: ["ACME-101"] } } }));
    useExplorer.getState().setSnapshot(snap("/p/jira"), "jira.json");
    expect(usePluginViews.getState().tabs[jk]?.tabs[0]).toEqual({ row: "ACME-101", title: "Fix login" });
    // the tabs are saved again before the site is known (another tab opens): the URL stays saved
    openTicket(jk, { row: "ACME-102", title: "Other" });
    const saved = readSetting<Record<string, Record<string, { tabs: { row: string; url?: string }[] }>>>("pervidere.pluginTabs", {})["/p/jira"]![jk]!;
    expect(saved.tabs.find((t) => t.row === "ACME-101")?.url).toBe(url);
    // the site arrives: the restored tab has its URL again; a URL for another site never comes back
    state = [{ name: "api-token", set: true, host: "acme.atlassian.net", username: "bart@acme.test" }];
    await loadSecrets("j");
    expect(usePluginViews.getState().tabs[jk]?.tabs.find((t) => t.row === "ACME-101")?.url).toBe(url);
    expect(usePluginViews.getState().tabs[jk]?.tabs.find((t) => t.row === "ACME-102")?.url).toBeUndefined();
    useExplorer.getState().leavePluginSpace();
    useExplorer.getState().setSnapshot(snap("/p/one"), "one.json");
  });
  test("impl review N2 another site (Replace…) or Forget closes the old site's ticket tabs and drops their documents", async () => {
    const jk = viewKeyOf("j", "issues");
    state = [{ name: "api-token", set: true, host: "acme.atlassian.net", username: "bart@acme.test" }];
    await loadSecrets("j");
    usePluginViews.setState((s) => ({ tabs: { ...s.tabs, [jk]: { tabs: [{ row: "ACME-101", title: "Fix login", url: browse }], shown: "ACME-101", recent: ["ACME-101"] } }, docs: { ...s.docs, [docKey(jk, "ACME-101")]: { status: "loaded", doc: doc("Fix login", browse) } } }));
    const linearTabs = usePluginViews.getState().tabs[key];
    // the same site again (a new token): the tabs stay
    await loadSecrets("j");
    expect(usePluginViews.getState().tabs[jk]?.tabs.length).toBe(1);
    // another site: gone, and nothing re-fetches ACME-101 from the new site
    state = [{ name: "api-token", set: true, host: "globex.atlassian.net", username: "bart@globex.test" }];
    await loadSecrets("j");
    expect(usePluginViews.getState().tabs[jk]?.tabs ?? []).toEqual([]);
    expect(usePluginViews.getState().docs[docKey(jk, "ACME-101")]).toBeUndefined();
    expect(usePluginViews.getState().tabs[key]).toBe(linearTabs);
    // Forget does the same
    usePluginViews.setState((s) => ({ tabs: { ...s.tabs, [jk]: { tabs: [{ row: "GLX-1", title: "x" }], shown: "GLX-1", recent: ["GLX-1"] } } }));
    state = [{ name: "api-token", set: false }];
    await loadSecrets("j");
    expect(usePluginViews.getState().tabs[jk]?.tabs ?? []).toEqual([]);
  });
  test("saveSecret sends the site and the email; a refused field comes back for that field", async () => {
    setAnswer = { status: 200, body: { ok: true } };
    expect(await saveSecret(J, "api-token", "jira_tok_test", "i-j", { host: "acme.atlassian.net", username: "bart@acme.test" })).toEqual({});
    expect(sent.at(-1)).toEqual({ id: "j", integrity: "i-j", name: "api-token", value: "jira_tok_test", host: "acme.atlassian.net", username: "bart@acme.test" });
    setAnswer = { status: 400, body: { error: "The address must end in .atlassian.net.", field: "host" } };
    expect(await saveSecret(J, "api-token", "jira_tok_test", "i-j", { host: "evil.com", username: "bart@acme.test" })).toEqual({ error: "The address must end in .atlassian.net.", field: "host" });
    setAnswer = { status: 400, body: { error: "Paste the token first." } };
    expect(await saveSecret(J, "api-token", "", "i-j", { host: "acme.atlassian.net", username: "bart@acme.test" })).toEqual({ error: "Couldn't save the token: Paste the token first." });
  });
  test("fix round 1 every secret change tells the plugin (the view's Set and Settings' Set… / Replace… / Forget alike), after the state is read", async () => {
    secretChanges.length = 0;
    let seen: boolean | undefined;
    bridgeIo.sendSecrets = (id, name) => void (secretChanges.push(`${id}/${name}`), (seen = usePluginUi.getState().secrets[id]?.set[name]));
    state = [{ name: "api-token", set: true, host: "acme.atlassian.net", username: "bart@acme.test" }];
    setAnswer = { status: 200, body: { ok: true } };
    expect(await saveSecret(J, "api-token", "jira_tok_test", "i-j", { host: "acme.atlassian.net", username: "bart@acme.test" })).toEqual({});
    expect(secretChanges).toEqual(["j/api-token"]);
    expect(seen).toBe(true);
    // a refused save changes nothing: no event
    setAnswer = { status: 400, body: { error: "Paste the token first." } };
    await saveSecret(J, "api-token", "", "i-j", { host: "acme.atlassian.net", username: "bart@acme.test" });
    expect(secretChanges).toEqual(["j/api-token"]);
    state = [{ name: "api-token", set: false }];
    expect(await forgetSecret("j", "api-token")).toBeUndefined();
    expect(secretChanges).toEqual(["j/api-token", "j/api-token"]);
    expect(seen).toBe(false);
  });
  test("A3 consent keys: Linear's are byte-identical to PR 70's; Jira's name the slot and the scheme", () => {
    const linear = { network: { hosts: ["api.linear.app"] }, links: ["linear.app"], secrets: [{ id: "api-key", label: "Linear API key", hosts: ["api.linear.app"], header: "Authorization", format: "{secret}" }] };
    expect(consentHosts(linear as never)).toEqual(["net:api.linear.app", "link:linear.app", "secret:api-key:api.linear.app:Authorization:{secret}"]);
    expect(consentHosts(jm)).toEqual(["slot:site:.atlassian.net", "link:id.atlassian.com", "secret:api-token:@site:Authorization:basic"]);
    // a widened suffix is a new key: review
    const wider = { ...jm, network: { userHosts: [{ id: "site", label: "Jira site", suffixes: [".atlassian.net", ".ngrok.io"] }] } };
    expect(consentHosts(wider as never)).not.toContain("slot:site:.atlassian.net");
  });
});

describe("the search box (Bart 2026-12-23)", () => {
  test("typing is sent once it pauses, Enter and clearing at once; a stopped plugin's search is forgotten", async () => {
    const { setSearch, forgetRuntime } = usePluginUiMod;
    const sent: string[] = [];
    const real = bridgeIo.sendSearch;
    bridgeIo.sendSearch = (id, view, q) => void sent.push(`${id}/${view}:${q}`);
    try {
      setSearch(key, "ENG");
      setSearch(key, "ENG-1 ");
      expect(usePluginViews.getState().search[key]).toBe("ENG-1 ");
      expect(sent).toEqual([]);
      await new Promise((r) => setTimeout(r, LIMITS.searchMs + 50));
      expect(sent).toEqual(["a/issues:ENG-1"]);
      setSearch(key, "ENG-2", true);
      setSearch(key, "");
      expect(sent.slice(1)).toEqual(["a/issues:ENG-2", "a/issues:"]);
      setSearch(key, "gone");
      forgetRuntime("a");
      await new Promise((r) => setTimeout(r, LIMITS.searchMs + 50));
      expect(sent.length).toBe(3);
      expect(usePluginViews.getState().search[key]).toBeUndefined();
    } finally {
      bridgeIo.sendSearch = real;
    }
  });
});
