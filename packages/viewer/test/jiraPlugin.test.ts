import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pluginBranchError } from "@pervidere/schema/plugins";
import { FAKE_JIRA_ADF, fakeJira } from "../../scanner/src/fakeJira.ts";
import { renderPluginMarkdown } from "../src/lib/pluginMarkdown.ts";
import { normalizeDetail, normalizeView } from "../src/lib/pluginViews.ts";

/*
 * plugins/jira/main.js run against a fake `pervidere` whose views.set / views.detail check states as the host
 * does (normalizeView / normalizeDetail), and whose net.fetch answers from the harness's fake Jira
 * (scanner/src/fakeJira.ts): JQL per filter, people, errors (A10 precedence), the ticket document,
 * ADF → Markdown (A12), the branch name (A11) and the thread prompt (Jira spec §3–§5, design §4–§8).
 */
const src = readFileSync(join(import.meta.dir, "../../../plugins/jira/main.js"), "utf8");
const manifest = JSON.parse(readFileSync(join(import.meta.dir, "../../../plugins/jira/plugin.json"), "utf8"));
const commands = new Set<string>(manifest.contributes.commands.map((c: { id: string }) => c.id));

type Res = { status: number; ok: boolean; headers: Record<string, string>; body: string };
type Override = (u: URL) => Res | { throw: { code: string; message: string } } | undefined;
interface Opts {
  token?: string;
  site?: string | null;
  saved?: Record<string, string>;
  override?: Override;
  createBranch?: (name: string, o: unknown) => Promise<unknown>;
  /** How long each answer takes (ms); requests overlap while they wait. */
  delay?: number;
}
/** The host's limit (LIMITS.netConcurrent, NET.concurrent): a 5th request in flight is refused with busy. */
const NET_CONCURRENT = 4;
const res = (status: number, body: unknown, headers: Record<string, string> = {}): Res => ({ status, ok: status >= 200 && status < 300, headers, body: typeof body === "string" ? body : JSON.stringify(body) });

function run(opts: Opts = {}) {
  let site = opts.site === undefined ? "acme.atlassian.net" : opts.site;
  const links = ["id.atlassian.com", ...(site ? [site] : [])];
  let saveAnswer = false;
  /** The user saves another site in the key dialog (Replace…): the next request() says saved. */
  let onSecrets: (() => void) | undefined;
  const switchSite = (next: string | null) => {
    site = next;
    links.splice(1, links.length, ...(next ? [next] : []));
    saveAnswer = true;
  };
  const states: Record<string, any>[] = [];
  const refused: string[] = [];
  const calls: URL[] = [];
  const notices: string[] = [];
  const branches: { name: string; o: unknown }[] = [];
  const threads: { title: string; prompt: string }[] = [];
  const handlers = new Map<string, (arg?: unknown) => unknown>();
  let onFilter: ((v: Record<string, string>) => void) | undefined;
  let onSearch: ((q: string) => void) | undefined;
  let onOpen: ((row: string) => Promise<Record<string, unknown>>) | undefined;
  let onSource: ((ask: unknown) => Promise<Record<string, any>>) | undefined;
  const key = { jira_tok_test: "test", nope: "nope", jira_tok_limited: "limited", jira_tok_captcha: "captcha", jira_tok_anon: "anon", jira_tok_nobrowse: "nobrowse" }[opts.token ?? "jira_tok_test"] ?? "other";
  const net = { inFlight: 0, peak: 0, busy: 0 };
  // `at`: the saved site when the request was sent (the host checks it then; the answer may come after a switch)
  const answer = async (url: string, init: { secret?: string; method?: string }, at: string | null): Promise<Res> => {
    const u = new URL(url);
    calls.push(u);
    if (init.secret !== "api-token" || (init.method ?? "GET") !== "GET") throw { code: "invalid", message: "the plugin must send GET with its secret" };
    if (u.hostname !== at) throw { code: "denied", message: `Not an allowed site: ${u.hostname}` };
    const o = opts.override?.(u);
    if (o && "throw" in o) throw o.throw;
    if (o) return o;
    if (opts.token === "jira_tok_offline") throw { code: "network", message: "Couldn't reach acme.atlassian.net: connect ECONNREFUSED" };
    if (opts.token === "jira_tok_slow") throw { code: "timeout", message: "The request timed out" };
    if (site === "moved.atlassian.net") throw { code: "redirect", message: "moved.atlassian.net answered with a redirect (302)" };
    if (site === "nosite.atlassian.net") return res(404, "<html>Site not found</html>", { "content-type": "text/html" });
    const a = fakeJira(u.pathname, u.searchParams, key, true);
    return res(a.status, a.body, a.headers ?? {});
  };
  const pervidere = {
    net: {
      fetch: async (url: string, init: { secret?: string; method?: string }) => {
        if (net.inFlight >= NET_CONCURRENT) {
          net.busy++;
          throw { code: "busy", message: "Too many requests at once: wait a moment" };
        }
        net.inFlight++;
        net.peak = Math.max(net.peak, net.inFlight);
        const at = site;
        try {
          await new Promise((r) => setTimeout(r, opts.delay ?? 0));
          return await answer(url, init, at);
        } finally {
          net.inFlight--;
        }
      },
    },
    secrets: { has: async () => site !== null, host: async () => site, request: async () => saveAnswer, onDidChange: (f: () => void) => void (onSecrets = f) },
    views: {
      set: async (_view: string, state: Record<string, unknown>) => {
        const r = normalizeView(state, { commands, links });
        if (!r.ok) {
          refused.push(r.error);
          throw { code: "invalid", message: r.error };
        }
        states.push(state);
      },
      filters: async () => ({ ...(opts.saved ?? {}) }),
      onFilter: (_v: string, f: (v: Record<string, string>) => void) => void (onFilter = f),
      onSearch: (_v: string, f: (q: string) => void) => void (onSearch = f),
      onOpen: (_v: string, f: (row: string) => Promise<Record<string, unknown>>) => void (onOpen = f),
    },
    sources: { provide: (_id: string, f: (ask: unknown) => Promise<Record<string, any>>) => void (onSource = f) },
    commands: { register: (id: string, f: (arg?: unknown) => unknown) => void handlers.set(id, f) },
    git: { createBranch: opts.createBranch ?? (async (name: string, o: unknown) => (branches.push({ name, o }), { created: false })) },
    threads: { start: async (t: { title: string; prompt: string }) => (threads.push(t), { created: false }) },
    ui: { notify: (m: string) => void notices.push(m) },
  };
  new Function("pervidere", src)(pervidere);
  const open = async (row: string) => {
    const d = await onOpen!(row);
    const r = normalizeDetail(d, { commands, links, name: "Jira" });
    if (!r.ok) throw new Error(`refused: ${r.error}`);
    return { raw: d as Record<string, any>, doc: r.value };
  };
  return { source: (ask: unknown) => onSource!(ask), states, refused, calls, notices, branches, threads, handlers, links, net, switchSite, secretsChanged: () => onSecrets?.(), filter: (v: Record<string, string>) => onFilter!(v), search: (q: string) => onSearch!(q), open, last: () => states.at(-1)! };
}
const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const MINE = "assignee was currentUser() AND updated >= -365d ORDER BY updated DESC";
/** The list's searches (not the one that finds your projects). */
const jqls = (calls: URL[]) => calls.filter((u) => u.pathname === "/rest/api/3/search/jql" && u.searchParams.get("jql") !== MINE).map((u) => u.searchParams.get("jql"));
const mineCalls = (calls: URL[]) => calls.filter((u) => u.pathname === "/rest/api/3/search/jql" && u.searchParams.get("jql") === MINE);
const labels = (rows: { label: string; badge?: string; children?: unknown[] }[]) => rows.map((r) => (r.badge ? `${r.label} · ${r.badge}` : r.label));
const childLabels = (state: Record<string, any>) => state.rows.flatMap((g: { children?: { label: string; kicker?: string }[] }) => (g.children ?? []).map((c) => (c.kicker ? `${c.kicker} ${c.label}` : c.label)));
const valueOf = (state: Record<string, any>, id: string) => state.filters?.find((f: { id: string }) => f.id === id)?.value;

describe("Jira: the list (F3, AC 22–29)", () => {
  test("AC 22 no site saved → Connect Jira with Set API Token; nothing is fetched", async () => {
    const p = run({ site: null });
    await settle();
    expect(p.last().message).toEqual({ title: "Connect Jira", description: "Enter your Jira site, email and an API token.", action: "connect" });
    expect(p.calls).toEqual([]);
  });
  test("AC 23–24 the default list: myself, users and one search; groups In Progress · 2 / To Do · 2", async () => {
    const p = run();
    await settle(150);
    expect(p.refused).toEqual([]);
    expect(p.calls.map((u) => u.pathname).sort()).toEqual(["/rest/api/3/myself", "/rest/api/3/project/10000/statuses", "/rest/api/3/project/10100/statuses", "/rest/api/3/project/search", "/rest/api/3/search/jql", "/rest/api/3/search/jql", "/rest/api/3/users/search"]);
    // your projects: one search for the issues assigned to you now or before, the project field only
    expect(mineCalls(p.calls).map((u) => [u.searchParams.get("maxResults"), u.searchParams.get("fields")])).toEqual([["100", "project"]]);
    const search = p.calls.find((u) => u.pathname === "/rest/api/3/search/jql")!;
    expect(search.searchParams.get("jql")).toBe("assignee = currentUser() AND statusCategory != 3 ORDER BY updated DESC");
    expect(search.searchParams.get("maxResults")).toBe("50");
    expect(search.searchParams.get("fields")).toBe("summary,status,issuetype,priority,project,assignee,reporter");
    expect(p.calls.some((u) => u.pathname === "/rest/api/3/search")).toBe(false);
    const st = p.last();
    // design B: no project chosen → one section per project, two-line issue rows (key + status, then the title)
    expect(labels(st.rows)).toEqual(["ACME · Acme Web · 4"]);
    expect(st.rows[0]).toMatchObject({ section: true, expanded: true });
    expect(st.rows[0].children[0]).toEqual({ id: "ACME-101", kicker: "ACME-101", label: "Fix login redirect", description: "In Review", icon: "issues", tone: "warning", url: "https://acme.atlassian.net/browse/ACME-101", actions: ["branch", "thread"] });
    expect(childLabels(st)).toEqual(["ACME-101 Fix login redirect", "ACME-107 Cache the session list", "ACME-112 Empty state for search", "ACME-115 Keyboard help sheet"]);
    expect(st.rows[0].children[3]).toMatchObject({ icon: "circle", tone: "default", description: "Selected for Development" });
    expect(st.filters.map((f: { id: string; value: string }) => [f.id, f.value])).toEqual([
      ["project", "any"],
      ["assignee", "me"],
      ["author", "anyone"],
      ["status", "open"],
    ]);
  });
  test("AC 25 each filter choice gives its clause; a filter pick sends the search only", async () => {
    const p = run();
    await settle();
    const cases: [Record<string, string>, string][] = [
      [{ assignee: "unassigned", author: "anyone", status: "any" }, "assignee is EMPTY ORDER BY updated DESC"],
      [{ assignee: "u:acc-dana", author: "me", status: "new" }, 'assignee = "acc-dana" AND reporter = currentUser() AND statusCategory = 2 ORDER BY updated DESC'],
      [{ assignee: "anyone", author: "u:acc-dana", status: "indeterminate" }, 'reporter = "acc-dana" AND statusCategory = 4 ORDER BY updated DESC'],
      [{ assignee: "me", author: "anyone", status: "done" }, "assignee = currentUser() AND statusCategory = 3 ORDER BY updated DESC"],
      [{ assignee: "anyone", author: "anyone", status: "any" }, "updated >= -365d ORDER BY updated DESC"],
    ];
    for (const [v, jql] of cases) {
      const before = p.calls.length;
      p.filter(v);
      await settle();
      expect(jqls(p.calls.slice(before))).toEqual([jql]);
      expect(p.calls.slice(before).map((u) => u.pathname)).toEqual(["/rest/api/3/search/jql"]);
    }
    // the bounded query (nothing chosen) says so at the end of the list
    expect(p.last().rows.at(-1)).toEqual({ id: "year", label: "Issues updated in the last year", icon: "list", tone: "muted" });
    expect(p.refused).toEqual([]);
  });
  test("a next page adds the cap row before the last-year row", async () => {
    const p = run({ override: (u) => (u.pathname === "/rest/api/3/search/jql" ? res(200, { issues: [{ key: "ACME-1", fields: { summary: "One", status: { name: "Open", statusCategory: { key: "new" } } } }], nextPageToken: "x" }) : undefined), saved: { assignee: "anyone", author: "anyone", status: "any" } });
    await settle();
    expect(p.last().rows.slice(-2).map((r: { id: string }) => r.id)).toEqual(["more", "year"]);
    expect(p.last().rows.at(-2).label).toBe("Showing the 50 most recently updated");
  });
  test("A13 an unknown status category goes to To Do with the neutral look; bad keys are skipped (A11)", async () => {
    const issues = [
      { key: "ACME-1", fields: { summary: "Odd", status: { name: "Limbo", statusCategory: { key: "undefined" } } } },
      { key: "ACME-2", fields: { summary: "None", status: null } },
      { key: "acme-3", fields: { summary: "lower" } },
      { key: "ACME-04", fields: { summary: "leading zero" } },
      { key: "ACME-5/../x", fields: { summary: "path" } },
    ];
    const p = run({ override: (u) => (u.pathname === "/rest/api/3/search/jql" ? res(200, { issues }) : undefined) });
    await settle();
    expect(labels(p.last().rows)).toEqual(["Other · 2"]);
    expect(p.last().rows[0].children.map((c: { id: string; icon: string }) => [c.id, c.icon])).toEqual([
      ["ACME-1", "circle"],
      ["ACME-2", "circle"],
    ]);
  });
  test("AC 26 people: Dana and Eve (not me, not the app, not the inactive account); 403 → people from the issues, no message", async () => {
    const p = run();
    await settle();
    const people = p.last().filters.find((f: { id: string }) => f.id === "assignee").options.filter((o: { group?: string }) => o.group === "People");
    expect(people).toEqual([
      { id: "u:acc-dana", label: "Dana Kim", group: "People" },
      { id: "u:acc-eve", label: "Eve Novak", group: "People" },
    ]);
    const q = run({ token: "jira_tok_nobrowse" });
    await settle();
    expect(q.last().message).toBeUndefined();
    expect(q.last().filters.find((f: { id: string }) => f.id === "assignee").options.filter((o: { group?: string }) => o.group === "People").map((o: { label: string }) => o.label)).toEqual(["Dana Kim"]);
  });
  test("S3 another site (Replace…): the old site's people, saved person and known issues go", async () => {
    const globex = (u: URL) => {
      if (u.hostname !== "globex.atlassian.net") return undefined;
      if (u.pathname === "/rest/api/3/myself") return res(200, { accountId: "acc-zed", displayName: "Zed Ito" });
      if (u.pathname === "/rest/api/3/users/search") return res(200, [{ accountId: "acc-yan", displayName: "Yan Li", accountType: "atlassian", active: true }]);
      if (u.pathname === "/rest/api/3/search/jql") return res(200, { issues: [{ key: "GLX-1", fields: { summary: "Globex thing", status: { name: "To Do", statusCategory: { key: "new" } }, reporter: { accountId: "acc-xi", displayName: "Xi Wu" } } }] });
      return undefined;
    };
    const p = run({ saved: { assignee: "u:acc-dana" }, override: globex });
    await settle();
    expect(valueOf(p.last(), "assignee")).toBe("u:acc-dana");
    p.switchSite("globex.atlassian.net");
    await p.handlers.get("connect")!();
    p.secretsChanged();
    await settle(60);
    const st = p.last();
    expect(p.refused).toEqual([]);
    expect(st.filters.find((f: { id: string }) => f.id === "assignee").options.filter((o: { group?: string }) => o.group === "People").map((o: { label: string }) => o.label)).toEqual(["Xi Wu", "Yan Li"]);
    expect(valueOf(st, "assignee")).toBe("me");
    expect(jqls(p.calls).at(-1)).toBe("assignee = currentUser() AND statusCategory != 3 ORDER BY updated DESC");
    expect(childLabels(st)).toEqual(["GLX-1 Globex thing"]);
    // ACME-101 was the old site's: Branch / Thread no longer know it
    await p.handlers.get("branch")!({ row: "ACME-101" });
    expect(p.branches).toEqual([]);
    expect(p.notices).toEqual(["Pick an issue in the Jira view first."]);
  });
  test("impl review N4 a list still loading from the old site when a ticket opens on the new one: its rows are dropped, never shown with the new site's URLs", async () => {
    const globex = (u: URL) => {
      if (u.hostname !== "globex.atlassian.net") return undefined;
      if (u.pathname === "/rest/api/3/myself") return res(200, { accountId: "acc-zed", displayName: "Zed Ito" });
      if (u.pathname === "/rest/api/3/users/search") return res(200, []);
      if (u.pathname === "/rest/api/3/search/jql") return res(200, { issues: [{ key: "GLX-1", fields: { summary: "Globex thing", status: { name: "To Do", statusCategory: { key: "new" } } } }] });
      return undefined;
    };
    const p = run({ override: globex, delay: 20 });
    await settle(100);
    void p.handlers.get("refresh")!();
    await settle(5);
    p.switchSite("globex.atlassian.net");
    // opening a ticket reads the site: the refresh in flight was asked of acme
    await p.open("GLX-1").catch(() => undefined);
    await settle(200);
    const urls = p.states.flatMap((st) => (st.rows ?? []).flatMap((g: { children?: { label: string; url?: string }[] }) => (g.children ?? []).map((c) => `${c.label.split(" ")[0]} ${c.url}`)));
    expect(urls.filter((u) => u.startsWith("ACME-") && u.includes("globex"))).toEqual([]);
    expect(childLabels(p.last())).toEqual(["GLX-1 Globex thing"]);
    expect(p.refused).toEqual([]);
  });
  test("fix round 1 a secret change from anywhere (Settings › Forget, Set…, Replace…) refreshes the view", async () => {
    const p = run();
    await settle();
    expect(childLabels(p.last())).toContain("ACME-101 Fix login redirect");
    p.switchSite(null);
    p.secretsChanged();
    await settle(60);
    expect(p.last().message?.title).toBe("Connect Jira");
    p.switchSite("acme.atlassian.net");
    p.secretsChanged();
    await settle(60);
    expect(p.last().message).toBeUndefined();
    expect(childLabels(p.last())).toContain("ACME-101 Fix login redirect");
  });
  test("fix round 1 the view's own Set API Token refreshes once (through the change event, not twice)", async () => {
    const p = run({ site: null });
    await settle();
    p.switchSite("acme.atlassian.net");
    const n = p.calls.length;
    await p.handlers.get("connect")!();
    p.secretsChanged();
    await settle(60);
    expect(p.calls.slice(n).filter((u) => u.pathname === "/rest/api/3/myself").length).toBe(1);
  });
  test("AC 27 a saved person outside the pattern or not offered falls back; no JQL injection", async () => {
    const p = run({ saved: { assignee: 'u:" OR project = X', author: "u:acc-gone", status: "done" } });
    await settle();
    expect(valueOf(p.last(), "assignee")).toBe("me");
    expect(valueOf(p.last(), "author")).toBe("anyone");
    expect(valueOf(p.last(), "status")).toBe("done");
    for (const j of jqls(p.calls)) expect(j).not.toContain("project");
    expect(jqls(p.calls).at(-1)).toBe("assignee = currentUser() AND statusCategory = 3 ORDER BY updated DESC");
    // a saved valid person is kept
    const q = run({ saved: { assignee: "u:acc-eve" } });
    await settle();
    expect(valueOf(q.last(), "assignee")).toBe("u:acc-eve");
  });
  test("AC 29 one round in flight, at most one queued", async () => {
    const p = run();
    await settle();
    const before = p.calls.length;
    for (const status of ["done", "new", "indeterminate", "any"]) p.filter({ assignee: "me", author: "anyone", status });
    await settle(60);
    expect(jqls(p.calls.slice(before)).length).toBeLessThanOrEqual(2);
    expect(valueOf(p.last(), "status")).toBe("any");
  });
});

describe("Jira: errors become messages (§3.3, A10, design §5, AC 28)", () => {
  const msg = async (opts: Opts) => {
    const p = run(opts);
    await settle();
    expect(p.refused).toEqual([]);
    return p.last().message;
  };
  test("bad token → didn't accept, with Set API Token", async () =>
    expect(await msg({ token: "nope" })).toEqual({ title: "Jira didn't accept the email or token", description: 'The token may be wrong, expired (they last up to a year) or made "with scopes". Create one without scopes and set it again.', action: "connect" }));
  test("A10 anonymous: the search answers 200 empty, myself 401 still decides", async () => expect((await msg({ token: "jira_tok_anon" })).title).toBe("Jira didn't accept the email or token"));
  test("rate limit → Try again in 30 s.", async () => expect(await msg({ token: "jira_tok_limited" })).toEqual({ title: "Jira's rate limit was reached", description: "Try again in 30 s." }));
  test("offline and slow → Couldn't reach Jira, with Refresh", async () => {
    for (const token of ["jira_tok_offline", "jira_tok_slow"]) expect(await msg({ token })).toEqual({ title: "Couldn't reach Jira", description: "Check your connection, then refresh.", action: "refresh" });
  });
  test("CAPTCHA → its own message", async () => expect(await msg({ token: "jira_tok_captcha" })).toEqual({ title: "Jira asks for a CAPTCHA", description: "Sign in to Jira in the browser once, then refresh.", action: "refresh" }));
  test("no site there → No Jira site at nosite.atlassian.net", async () => expect(await msg({ site: "nosite.atlassian.net" })).toEqual({ title: "No Jira site at nosite.atlassian.net", description: "Check the site address.", action: "connect" }));
  test("a redirect names the host", async () => expect(await msg({ site: "moved.atlassian.net" })).toEqual({ title: "moved.atlassian.net sent a redirect", description: "The site may have been renamed. Check the site address.", action: "connect" }));
  test("a search 400 → Jira refused the search + Reset filters; 403 → You can't see these issues", async () => {
    expect(await msg({ override: (u) => (u.pathname.endsWith("/search/jql") ? res(400, { errorMessages: ["Field 'x' does not exist. ".repeat(10)] }) : undefined) })).toMatchObject({ title: "Jira refused the search", action: "@resetFilters" });
    expect(await msg({ override: (u) => (u.pathname.endsWith("/search/jql") ? res(403, { errorMessages: ["no"] }) : undefined) })).toEqual({ title: "You can't see these issues", description: "Your Jira account doesn't have access. Ask a Jira admin, then refresh.", action: "refresh" });
  });
  test("a blocked site shows the app's sentence", async () => expect(await msg({ override: () => ({ throw: { code: "blocked", message: "inside.atlassian.net resolves to a private address" } }) })).toEqual({ title: "Couldn't reach Jira", description: "inside.atlassian.net resolves to a private address", action: "refresh" }));
  test("nothing open / nothing matches", async () => {
    const empty: Override = (u) => (u.pathname.endsWith("/search/jql") ? res(200, { issues: [] }) : undefined);
    expect(await msg({ override: empty })).toEqual({ title: "No open issues", description: "Nothing assigned to you is to do or in progress." });
    expect(await msg({ override: empty, saved: { status: "done" } })).toEqual({ title: "No issues match these filters", description: "Try another project, person or status.", action: "@resetFilters" });
  });
});

describe("Jira: the ticket (F4, AC 30–37, design §6)", () => {
  test("AC 30, 32 ACME-101: header, pinned fields in order, the rest, sections", async () => {
    const p = run();
    await settle();
    const { raw, doc } = await p.open("ACME-101");
    expect(p.calls.slice(-2).map((u) => u.pathname + u.search)).toEqual([
      "/rest/api/3/issue/ACME-101?fields=summary,description,status,assignee,reporter,priority,labels,components,duedate,issuetype,project,parent,subtasks,created,updated,attachment",
      "/rest/api/3/issue/ACME-101/comment?orderBy=-created&maxResults=30",
    ]);
    expect(doc).toMatchObject({ title: "Fix login redirect", kicker: "ACME-101", url: "https://acme.atlassian.net/browse/ACME-101", crumbs: ["ACME", "ACME-101"], state: { label: "In Review", icon: "issues", tone: "warning" }, actions: ["branch", "thread"] });
    expect(doc.fields.map((f) => [f.label, f.value ?? f.chips?.map((c) => c.label).join(","), !!f.pin])).toEqual([
      ["Status", "In Review", true],
      ["Assignee", "Bart Kowalski", true],
      ["Priority", "High", true],
      ["Author", "Dana Kim", true],
      ["Type", "Bug", false],
      ["Labels", "auth,regression", false],
      ["Components", "Web,Login", false],
      ["Epic", "ACME-90 Sign-in rework", false],
      ["Due", "2026-12-19", false],
      ["Created", "2026-12-01T09:00:00.000+0100", false],
      ["Updated", "2026-12-14T10:00:00.000+0100", false],
    ]);
    // design D (Bart): the priority is a small pill in its tone; nothing else is
    expect(doc.fields.find((f) => f.label === "Priority")).toMatchObject({ badge: true, tone: "danger" });
    expect(doc.fields.filter((f) => f.badge).map((f) => f.label)).toEqual(["Priority"]);
    expect(doc.fields.find((f) => f.label === "Due")!.kind).toBe("time");
    expect(doc.fields.find((f) => f.label === "Created")!.kind).toBe("time");
    expect(raw.sections.map((s: { title: string }) => s.title)).toEqual(["Attachments", "Sub-tasks", "Comments"]);
    // Bart: the ticket's files; pictures, videos and recordings stream from the site itself (no redirect), the rest opens in the browser
    expect(raw.sections[0].attachments.map((a: { name: string; kind: string; url: string }) => [a.name, a.kind, a.url.replace("https://acme.atlassian.net/rest/api/3/attachment/content/", "")])).toEqual([
      ["screenshot.png", "image", "10001?redirect=false"],
      ["flow.png", "image", "10002?redirect=false"],
      ["repro.mp4", "video", "10003?redirect=false"],
      ["call.m4a", "audio", "10004?redirect=false"],
      ["server.log", "file", "10005"],
    ]);
    expect(doc.sections[1]!.rows).toEqual([
      { id: "ACME-102", label: "ACME-102 Keep ?next= on refresh", description: "To Do", icon: "circle", tone: "default" },
      { id: "ACME-103", label: "ACME-103 Test for an expired cookie", description: "Done", icon: "check", tone: "success" },
    ]);
    expect(doc.sections[2]!.comments!.map((c) => [c.author, c.body])).toEqual([
      ["Dana Kim", "I can reproduce it on staging.\n\n[@Bart Kowalski](mention:you) can you look before the release?"],
      ["Bart Kowalski", "Probably the middleware drops next."],
      ["Eve Novak", "Linked a pull request."],
    ]);
    expect(doc.sections[2]!.more).toBeUndefined();
  });
  test("AC 34 the body: every web link is a link (Bart: ticket text is trusted), no image", async () => {
    const p = run();
    await settle();
    const { doc } = await p.open("ACME-101");
    const html = renderPluginMarkdown(doc.body!, p.links);
    expect(html).toContain('href="https://acme.atlassian.net/wiki/auth"');
    expect(html).toContain('href="https://evil.test/cdn"');
    expect(html).not.toContain("<img");
    // the attached picture shows in place (Bart): its name over the site's own content address
    expect(doc.body).toContain("![screenshot.png](https://acme.atlassian.net/rest/api/3/attachment/content/10001?redirect=false)");
  });
  test("AC 35 ACME-107: the last 30 comments, oldest first, then More comments in Jira", async () => {
    const p = run();
    await settle();
    const { doc } = await p.open("ACME-107");
    const c = doc.sections.find((s) => s.title === "Comments")!;
    expect(c.comments!.length).toBe(30);
    expect(c.comments![0]!.body).toBe("Comment 11");
    expect(c.comments!.at(-1)!.body).toBe("Comment 40");
    expect(c.more).toEqual({ label: "More comments in Jira", url: "https://acme.atlassian.net/browse/ACME-107" });
  });
  test("AC 36 ACME-112: No priority, no body, no empty sections", async () => {
    const p = run();
    await settle();
    const { doc } = await p.open("ACME-112");
    expect(doc.fields.find((f) => f.label === "Priority")!.value).toBe("No priority");
    expect(doc.body).toBeUndefined();
    expect(doc.sections).toEqual([]);
  });
  test("AC 37 a missing key → wasn't found; an invalid key is refused without a request", async () => {
    const p = run();
    await settle();
    expect((await p.open("ACME-999")).doc.message).toEqual({ title: "ACME-999 wasn't found", description: "It may have been deleted, or you can't see it." });
    const n = p.calls.length;
    expect((await p.open("acme-1/../x")).doc.message?.title).toBe("acme-1/../x wasn't found");
    expect(p.calls.length).toBe(n);
  });
  test("A9 a failing comment request still shows the ticket, with the link Comments in Jira", async () => {
    const p = run({ override: (u) => (u.pathname.endsWith("/comment") ? { throw: { code: "too_large", message: "The response is larger than 1 MB" } } : undefined) });
    await settle();
    const { doc } = await p.open("ACME-101");
    expect(doc.message).toBeUndefined();
    expect(doc.sections.at(-1)).toEqual({ title: "Comments", rows: [], more: { label: "Comments in Jira", url: "https://acme.atlassian.net/browse/ACME-101" } });
  });
  test("S1 a ticket opened during the start-up refresh: never more than the host's 4 in flight, nothing refused busy", async () => {
    // start-up refresh (myself + users + search, then projects and two projects' statuses, one at a time) and the restored tab's open (issue + comments + myself, as who you are isn't known yet: mentions of you): 9 GETs
    const p = run({ delay: 20 });
    const { doc } = await p.open("ACME-107");
    await settle(150);
    expect(p.net.busy).toBe(0);
    expect(p.net.peak).toBeLessThanOrEqual(3);
    expect(doc.message).toBeUndefined();
    expect(doc.sections.find((x: { title: string }) => x.title === "Comments")?.comments?.length).toBe(30);
    expect(p.last().message).toBeUndefined();
    expect(labels(p.last().rows)).toEqual(["ACME · Acme Web · 4"]);
    expect(p.calls.length).toBe(10);
  });
  test("S1, N6 busy from the app: the list says Jira is busy, a ticket names itself", async () => {
    const busy = { throw: { code: "busy", message: "Too many requests: wait a moment" } };
    const p = run({ override: (u) => (u.pathname.startsWith("/rest/api/3/issue/") || u.pathname === "/rest/api/3/search/jql" ? busy : undefined) });
    await settle();
    expect(p.last().message).toEqual({ title: "Jira is busy", description: "Try again in a moment.", action: "refresh" });
    expect((await p.open("ACME-101")).doc.message).toEqual({ title: "Couldn't load ACME-101", description: "Jira is busy. Try again in a moment.", action: "refresh" });
    const q = run({ override: (u) => (u.pathname.startsWith("/rest/api/3/issue/") ? { throw: { code: "too_large", message: "The answer is too large" } } : undefined) });
    await settle();
    expect((await q.open("ACME-101")).doc.message?.title).toBe("Couldn't load ACME-101");
  });
  test("the ticket's own errors use the list's copy", async () => {
    const p = run({ token: "nope" });
    await settle();
    expect((await p.open("ACME-101")).doc.message?.title).toBe("Jira didn't accept the email or token");
  });
});

describe("Jira: branch and thread (F5, AC 39–41, A11)", () => {
  test("AC 39 Create Branch on ACME-101 proposes ACME-101-fix-login-redirect with the ticket link", async () => {
    const p = run();
    await settle();
    await p.handlers.get("branch")!({ view: "issues", row: "ACME-101" });
    expect(p.branches).toEqual([{ name: "ACME-101-fix-login-redirect", o: { issue: { view: "issues", row: "ACME-101" } } }]);
  });
  test("AC 40 a 90-character summary: ≤ 60, no ellipsis, no trailing dash, a valid branch", async () => {
    const summary = "Make the very long onboarding checklist survive a reload — and keep every step’s état intact!!";
    const issues = [{ key: "ACME-777", fields: { summary, status: { name: "To Do", statusCategory: { key: "new" } } } }];
    const p = run({ override: (u) => (u.pathname.endsWith("/search/jql") ? res(200, { issues }) : undefined) });
    await settle();
    await p.handlers.get("branch")!({ view: "issues", row: "ACME-777" });
    const name = p.branches[0]!.name;
    expect(name).toBe("ACME-777-make-the-very-long-onboarding-checklist-survive-a-r");
    expect(name.length).toBeLessThanOrEqual(60);
    expect(name).not.toMatch(/[-.…]$/);
    expect(pluginBranchError(name)).toBeUndefined();
  });
  test("a cut that ends on a dash drops it; an empty slug is the key alone", async () => {
    const issues = [
      { key: "ACME-1", fields: { summary: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa b", status: {} } },
      { key: "ACME-2", fields: { summary: "!!!", status: {} } },
    ];
    const p = run({ override: (u) => (u.pathname.endsWith("/search/jql") ? res(200, { issues }) : undefined) });
    await settle();
    await p.handlers.get("branch")!({ view: "issues", row: "ACME-1" });
    await p.handlers.get("branch")!({ view: "issues", row: "ACME-2" });
    expect(p.branches.map((b) => b.name)).toEqual(["ACME-1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-b".slice(0, 60).replace(/-+$/, ""), "ACME-2"]);
  });
  test("an unknown or invalid row → Pick an issue in the Jira view first.", async () => {
    const p = run();
    await settle();
    await p.handlers.get("branch")!({ view: "issues", row: "ACME-9999" });
    await p.handlers.get("thread")!({ view: "issues", row: "x" });
    expect(p.notices).toEqual(["Pick an issue in the Jira view first.", "Pick an issue in the Jira view first."]);
  });
  test("AC 41 Start Assistant Thread from a row fetches the issue once, then the prompt has key, summary, URL, Markdown", async () => {
    const p = run();
    await settle();
    const n = p.calls.length;
    await p.handlers.get("thread")!({ view: "issues", row: "ACME-101" });
    expect(p.calls.slice(n).map((u) => u.pathname + u.search)).toEqual(["/rest/api/3/issue/ACME-101?fields=summary,description"]);
    const t = p.threads[0]!;
    expect(t.title).toBe("ACME-101 Fix login redirect");
    expect(t.prompt.startsWith("Work on ACME-101: Fix login redirect\nhttps://acme.atlassian.net/browse/ACME-101\n\n## Steps\n\n1. Sign in")).toBe(true);
    expect(t.prompt.length).toBeLessThanOrEqual(3000 + 120);
    // opened tickets already have it: no second fetch
    await p.open("ACME-107");
    const m = p.calls.length;
    await p.handlers.get("thread")!({ view: "issues", row: "ACME-107" });
    expect(p.calls.length).toBe(m);
    expect(p.threads[1]!.prompt).toBe("Work on ACME-107: Cache the session list\nhttps://acme.atlassian.net/browse/ACME-107\n\nKeep the list for 30 s.");
  });
});

// ── ADF → Markdown (spec §3.4, A12, AC 33) ───────────────────────────────────────────────────────

const doc = (...content: unknown[]) => ({ type: "doc", version: 1, content });
const p_ = (...content: unknown[]) => ({ type: "paragraph", content });
const t = (text: string, ...marks: unknown[]) => ({ type: "text", text, ...(marks.length ? { marks } : {}) });
/** One plugin, the issue ACME-1 answering whatever description is set; each call opens it again. */
function converter() {
  let description: unknown = null;
  const p = run({ override: (u) => (u.pathname === "/rest/api/3/issue/ACME-1" ? res(200, { key: "ACME-1", fields: { summary: "S", status: { name: "To Do", statusCategory: { key: "new" } }, description } }) : u.pathname === "/rest/api/3/issue/ACME-1/comment" ? res(200, { comments: [], total: 0 }) : undefined) });
  return async (d: unknown) => {
    description = d;
    return ((await p.open("ACME-1")).raw.body as string) ?? "";
  };
}
const md = converter();

describe("ADF → Markdown", () => {
  test.each<[string, unknown, string]>([
    ["null → empty", null, ""],
    ["a plain string", "just *text*", "just \\*text\\*"],
    ["not a doc (version 2) → its text", { type: "doc", version: 2, content: [p_(t("hi"))] }, "hi"],
    ["a number → empty", 42, ""],
    ["paragraphs", doc(p_(t("one")), p_(t("two"))), "one\n\ntwo"],
    ["specials escaped", doc(p_(t("a *b* _c_ [d](e) <b> #1 | ~x! & `q` \\"))), "a \\*b\\* \\_c\\_ \\[d\\](e) \\<b\\> \\#1 \\| \\~x\\! \\& \\`q\\` \\\\"],
    ["line starts that read as markdown", doc(p_(t("- x"), { type: "hardBreak" }, t("+ y"), { type: "hardBreak" }, t("1. z"), { type: "hardBreak" }, t("2) w"), { type: "hardBreak" }, t("= u"))), "\\- x\\\n\\+ y\\\n1\\. z\\\n2\\) w\\\n\\= u"],
    ["a leading # or > is escaped", doc(p_(t("# not a heading")), p_(t("> not a quote"))), "\\# not a heading\n\n\\> not a quote"],
    ["headings 1–6 (clamped)", doc({ type: "heading", attrs: { level: 2 }, content: [t("Two")] }, { type: "heading", attrs: { level: 9 }, content: [t("Nine")] }), "## Two\n\n###### Nine"],
    ["blockquote and rule", doc({ type: "blockquote", content: [p_(t("q1")), p_(t("q2"))] }, { type: "rule" }), "> q1\n>\n> q2\n\n---"],
    ["marks: strong, em, code, strike; underline / colour dropped", doc(p_(t("b", { type: "strong" }), t(" "), t("i", { type: "em" }), t(" "), t("c*d", { type: "code" }), t(" "), t("s", { type: "strike" }), t(" "), t("u", { type: "underline" }, { type: "textColor", attrs: { color: "#f00" } }))), "**b** _i_ `c*d` ~~s~~ u"],
    ["spaces stay outside emphasis", doc(p_(t("a"), t(" bold ", { type: "strong" }), t("b"))), "a **bold** b"],
    ["a code span longer than the backticks inside", doc(p_(t("a`b``c", { type: "code" }))), "```a`b``c```"],
    ["a link", doc(p_(t("site", { type: "link", attrs: { href: "https://acme.atlassian.net/x" } }))), "[site](https://acme.atlassian.net/x)"],
    ["a link's ), space and < > are encoded", doc(p_(t("x", { type: "link", attrs: { href: "https://a.test/p (1)<b>" } }))), "[x](https://a.test/p%20%281%29%3Cb%3E)"],
    ["http, javascript: and data: links → the text only", doc(p_(t("a", { type: "link", attrs: { href: "http://a.test/" } }), t(" "), t("b", { type: "link", attrs: { href: "javascript:alert(1)" } }), t(" "), t("c", { type: "link", attrs: { href: "data:text/html,x" } }))), "a b c"],
    ["a strong link", doc(p_(t("go", { type: "strong" }, { type: "link", attrs: { href: "https://a.test/" } }))), "[**go**](https://a.test/)"],
    ["mentions: exactly one @", doc(p_({ type: "mention", attrs: { text: "@Dana Kim" } }, t(" "), { type: "mention", attrs: { text: "Eve" } }, t(" "), { type: "mention", attrs: { text: "@@x_y" } })), "@Dana Kim @Eve @x\\_y"],
    ["emoji: its character, else the short name", doc(p_({ type: "emoji", attrs: { shortName: ":smile:", text: "😄" } }, t(" "), { type: "emoji", attrs: { shortName: ":custom:" } })), "😄 :custom:"],
    ["cards: inline, block, embed; a non-https card is text", doc(p_(t("see "), { type: "inlineCard", attrs: { url: "https://acme.atlassian.net/browse/ACME-2" } }), { type: "blockCard", attrs: { url: "https://a.test/b" } }, { type: "embedCard", attrs: { url: "http://a.test/c" } }), "see [https://acme.atlassian.net/browse/ACME-2](https://acme.atlassian.net/browse/ACME-2)\n\n[https://a.test/b](https://a.test/b)\n\nhttp://a.test/c"],
    ["date and status", doc(p_({ type: "date", attrs: { timestamp: String(Date.parse("2026-12-19T00:00:00Z")) } }, t(" "), { type: "status", attrs: { text: "In review" } })), "2026-12-19 `IN REVIEW`"],
    ["nested bullet list in an ordered list starting at 3", doc({ type: "orderedList", attrs: { order: 3 }, content: [{ type: "listItem", content: [p_(t("a")), { type: "bulletList", content: [{ type: "listItem", content: [p_(t("b"))] }] }] }, { type: "listItem", content: [p_(t("c"))] }] }), "3. a\n   - b\n4. c"],
    ["task list, nested", doc({ type: "taskList", content: [{ type: "taskItem", attrs: { state: "DONE" }, content: [t("done")] }, { type: "taskItem", attrs: { state: "TODO" }, content: [t("todo")] }, { type: "taskList", content: [{ type: "taskItem", attrs: { state: "TODO" }, content: [t("sub")] }] }] }), "- [x] done\n- [ ] todo\n  - [ ] sub"],
    ["a code block with ``` inside gets a longer fence; the language is kept", doc({ type: "codeBlock", attrs: { language: "ts" }, content: [t("a\n```\nb")] }), "````ts\na\n```\nb\n````"],
    ["a code block's odd language is dropped", doc({ type: "codeBlock", attrs: { language: "x y`" }, content: [t("z")] }), "```\nz\n```"],
    ["panels", doc({ type: "panel", attrs: { panelType: "error" }, content: [p_(t("bad"))] }, { type: "panel", attrs: { panelType: "custom" }, content: [p_(t("x"))] }), "> **Error**\n>\n> bad\n\n> **Note**\n>\n> x"],
    [
      "a simple table (| escaped)",
      doc({ type: "table", content: [{ type: "tableRow", content: [{ type: "tableHeader", content: [p_(t("A"))] }, { type: "tableHeader", content: [p_(t("B"))] }] }, { type: "tableRow", content: [{ type: "tableCell", content: [p_(t("1|2"))] }, { type: "tableCell", content: [] }] }] }),
      "| A | B |\n| --- | --- |\n| 1\\|2 |  |",
    ],
    ["a complex table → rows as lines", doc({ type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", content: [p_(t("a")), p_(t("b"))] }, { type: "tableCell", content: [p_(t("c"))] }] }] }), "a b · c"],
    ["media → an attachment line, never an image", doc({ type: "mediaSingle", content: [{ type: "media", attrs: { id: "x", alt: "shot.png" } }] }, { type: "mediaGroup", content: [{ type: "media", attrs: { id: "y" } }] }), "_Attachment: shot.png_\n\n_Attachment: file_"],
    ["expand: bold title, then the content", doc({ type: "expand", attrs: { title: "Logs" }, content: [p_(t("x"))] }), "**Logs**\n\nx"],
    ["an unknown node keeps its text", doc({ type: "decisionList", content: [{ type: "decisionItem", content: [t("Keep "), t("it")] }] }), "Keep it"],
    ["raw HTML stays text", doc(p_(t("<img src=x onerror=alert(1)>"))), "\\<img src=x onerror=alert(1)\\>"],
    ["N2 a paragraph of --- / === / - - - is text, not a rule", doc(p_(t("---")), p_(t("===")), p_(t("- - -"))), "\\---\n\n\\===\n\n\\- - -"],
    ["N2 --- or === after a hard break isn't a heading underline", doc(p_(t("foo"), { type: "hardBreak" }, t("---")), p_(t("bar"), { type: "hardBreak" }, t("==="))), "foo\\\n\\---\n\nbar\\\n\\==="],
    ["N3 a trailing backslash in a link's query is encoded", doc(p_(t("q", { type: "link", attrs: { href: "https://a.test/x?q=\\" } }))), "[q](https://a.test/x?q=%5C)"],
  ])("%s", async (_name, input, out) => expect(await md(input)).toBe(out));

  test("N2, N3 rendered by the app: no rule, no heading; the backslash link stays a link", async () => {
    const html = renderPluginMarkdown(await md(doc(p_(t("---")), p_(t("foo"), { type: "hardBreak" }, t("---")), p_(t("bar"), { type: "hardBreak" }, t("===")))), ["a.test"]);
    expect(html).not.toMatch(/<hr|<h1|<h2/);
    expect(html).toContain("---");
    const link = renderPluginMarkdown(await md(doc(p_(t("q", { type: "link", attrs: { href: "https://a.test/x?q=\\" } })))), ["a.test"]);
    expect(link).toMatch(/<a [^>]*href="https:\/\/a\.test\/x\?q=%5C"[^>]*>q<\/a>/);
  });

  test("impl review N3 a | inside a code span, a status or a link in a table cell keeps the row's cells", async () => {
    const cell = (...c: unknown[]) => ({ type: "tableCell", content: [p_(...c)] });
    const row = (...c: unknown[]) => ({ type: "tableRow", content: c });
    const out = await md(
      doc({
        type: "table",
        content: [
          row(cell(t("A")), cell(t("B"))),
          row(cell(t("x|y", { type: "code" })), cell(t("z"))),
          row(cell({ type: "status", attrs: { text: "a|b" } }), cell(t("w"))),
          row(cell(t("q", { type: "link", attrs: { href: "https://a.test/?a|b" } })), cell({ type: "inlineCard", attrs: { url: "https://a.test/|c" } })),
        ],
      }),
    );
    const html = renderPluginMarkdown(out, ["a.test"]);
    const rows = [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((m) => [...m[1]!.matchAll(/<t[dh]>([\s\S]*?)<\/t[dh]>/g)].map((c) => c[1]));
    expect(rows).toEqual([
      ["A", "B"],
      ["<code>x|y</code>", "z"],
      ["<code>A|B</code>", "w"],
      [expect.stringMatching(/^<a [^>]*href="https:\/\/a\.test\/\?a%7Cb"[^>]*>q<\/a>$/), expect.stringMatching(/^<a [^>]*href="https:\/\/a\.test\/%7Cc"/)],
    ]);
    // outside a table a code span stays as it was
    expect(await md(doc(p_(t("x|y", { type: "code" }))))).toBe("`x|y`");
  });

  test("depth 25 doesn't throw: deeper content becomes text", async () => {
    let n: Record<string, unknown> = p_(t("deep"));
    for (let i = 0; i < 25; i++) n = { type: "blockquote", content: [n] };
    const out = await md(doc(n));
    expect(out).toContain("deep");
    let l: Record<string, unknown> = p_(t("bottom"));
    for (let i = 0; i < 30; i++) l = { type: "bulletList", content: [{ type: "listItem", content: [l] }] };
    expect(await md(doc(l))).toContain("bottom");
  });
  test("garbage inside a document is skipped, never thrown", async () => {
    expect(await md(doc(null, 5, "x", { type: "paragraph", content: "nope" }, { type: "text" }, p_(t("ok"))))).toBe("ok");
  });
  test("the fixture's description (every node) converts to readable Markdown", async () => {
    const out = await md(FAKE_JIRA_ADF);
    for (const piece of ["## Steps", "1. Sign in", "2. Click any link.", "   - You land on the home page.", "**back**", "_quickly_", "`?next=`", "~~not this~~", "@Dana Kim", "😄", "2026-12-19", "`IN REVIEW`", "[the auth doc](https://acme.atlassian.net/wiki/auth)", "> Quoted from support.", "````ts", "---", "> **Warning**", "- [x] Reproduce", "- [ ] Fix", "| Browser | Result |", "fails \\| always", "_Attachment: screenshot.png_", "**Logs**", "Keep next on refresh"]) expect(out).toContain(piece);
    expect(out).not.toContain("underlined</");
    expect(out).toContain("underlined");
  });
});

describe("Jira: projects and their statuses (owner feedback)", () => {
  const statusFilter = (state: Record<string, any>) => state.filters.find((f: { id: string }) => f.id === "status");
  const projectFilter = (state: Record<string, any>) => state.filters.find((f: { id: string }) => f.id === "project");
  const count = (p: { calls: URL[] }, path: string) => p.calls.filter((u) => u.pathname === path).length;
  test("the Project filter: Any project, then the site's projects by name", async () => {
    const p = run();
    await settle();
    expect(p.refused).toEqual([]);
    expect(projectFilter(p.last()).options).toEqual([
      { id: "any", label: "Any project" },
      { id: "p:10000", label: "Acme Web", group: "Projects" },
      { id: "p:10100", label: "Mobile", group: "Projects" },
    ]);
    expect(p.last().filters.map((f: { id: string }) => f.id)).toEqual(["project", "assignee", "author", "status"]);
  });
  test("no project chosen: each project's statuses under its name, once per name (no duplicates), To Do → In Progress → Done", async () => {
    const p = run();
    await settle();
    expect(statusFilter(p.last()).options).toEqual([
      { id: "open", label: "Open" },
      { id: "new", label: "All To Do" },
      { id: "indeterminate", label: "All In Progress" },
      { id: "done", label: "All Done" },
      { id: "any", label: "Any status" },
      { id: "ps:10000:10003", label: "Selected for Development", group: "Acme Web" },
      { id: "ps:10000:10000", label: "To Do", group: "Acme Web" },
      { id: "ps:10000:10006", label: "Blocked", group: "Acme Web" },
      { id: "ps:10000:10004", label: "Code Review", group: "Acme Web" },
      { id: "ps:10000:3", label: "In Progress", group: "Acme Web" },
      { id: "ps:10000:10002", label: "In Review", group: "Acme Web" },
      { id: "ps:10000:10005", label: "QA", group: "Acme Web" },
      { id: "ps:10000:10001", label: "Done", group: "Acme Web" },
      { id: "ps:10100:10011", label: "To Do", group: "Mobile" },
      { id: "ps:10100:10010", label: "In Progress", group: "Mobile" },
      { id: "ps:10100:10012", label: "Done", group: "Mobile" },
    ]);
    // one request per project for its statuses (its five issue types share them)
    expect(count(p, "/rest/api/3/project/10000/statuses")).toBe(1);
    expect(count(p, "/rest/api/3/project/10100/statuses")).toBe(1);
  });
  test("a status under a project picks the project too: project = …, status = …; the options become that project's, by category", async () => {
    const p = run();
    await settle();
    const n = p.calls.length;
    p.filter({ project: "any", assignee: "me", author: "anyone", status: "ps:10000:10004" });
    await settle();
    expect(jqls(p.calls.slice(n))).toEqual(["project = 10000 AND assignee = currentUser() AND status = 10004 ORDER BY updated DESC"]);
    // cached: no new statuses request
    expect(p.calls.length - n).toBe(1);
    expect(valueOf(p.last(), "project")).toBe("p:10000");
    expect(valueOf(p.last(), "status")).toBe("s:10004");
    expect(childLabels(p.last())).toEqual(["ACME-107 Cache the session list"]);
    // design B: with a project chosen the sections are the status categories
    expect(labels(p.last().rows)).toEqual(["In Progress · 1"]);
    expect(p.last().rows[0]).toMatchObject({ section: true });
    expect(statusFilter(p.last()).options.slice(5)).toEqual([
      { id: "s:10003", label: "Selected for Development", group: "To Do" },
      { id: "s:10000", label: "To Do", group: "To Do" },
      { id: "s:10006", label: "Blocked", group: "In Progress" },
      { id: "s:10004", label: "Code Review", group: "In Progress" },
      { id: "s:3", label: "In Progress", group: "In Progress" },
      { id: "s:10002", label: "In Review", group: "In Progress" },
      { id: "s:10005", label: "QA", group: "In Progress" },
      { id: "s:10001", label: "Done", group: "Done" },
    ]);
    expect(p.refused).toEqual([]);
  });
  test("another project drops the old project's status; Mobile shows its own three", async () => {
    const p = run();
    await settle();
    p.filter({ project: "any", assignee: "me", author: "anyone", status: "ps:10000:10004" });
    await settle();
    const n = p.calls.length;
    p.filter({ project: "p:10100", assignee: "anyone", author: "anyone", status: "s:10004" });
    await settle();
    expect(jqls(p.calls.slice(n))).toEqual(["project = 10100 AND statusCategory != 3 ORDER BY updated DESC"]);
    expect(valueOf(p.last(), "status")).toBe("open");
    expect(statusFilter(p.last()).options.slice(5).map((o: { label: string; group: string }) => `${o.group}: ${o.label}`)).toEqual(["To Do: To Do", "In Progress: In Progress", "Done: Done"]);
    expect(p.last().message).toEqual({ title: "No issues match these filters", description: "Try another project, person or status.", action: "@resetFilters" });
    expect(p.refused).toEqual([]);
  });
  test("statuses, projects and people: cached per site; a key change reuses them; the Refresh command asks again", async () => {
    const p = run();
    await settle();
    p.filter({ project: "any", assignee: "me", author: "anyone", status: "done" });
    await settle();
    expect(count(p, "/rest/api/3/project/10000/statuses")).toBe(1);
    p.secretsChanged();
    await settle();
    expect(count(p, "/rest/api/3/myself")).toBe(2);
    expect(count(p, "/rest/api/3/project/10000/statuses")).toBe(1);
    await p.handlers.get("refresh")!();
    await settle();
    expect(count(p, "/rest/api/3/project/10000/statuses")).toBe(2);
    // the projects too: the key change reused them, Refresh asked again
    expect(mineCalls(p.calls).length).toBe(2);
    // and the people (the app allows 60 requests a minute)
    expect(count(p, "/rest/api/3/users/search")).toBe(2);
  });
  test("a saved project and status survive a restart; unsafe or gone ones fall back and never reach JQL", async () => {
    const p = run({ saved: { project: "p:10000", status: "s:10005" } });
    await settle();
    expect(valueOf(p.last(), "project")).toBe("p:10000");
    expect(valueOf(p.last(), "status")).toBe("s:10005");
    expect(jqls(p.calls)[0]).toBe("project = 10000 AND assignee = currentUser() AND status = 10005 ORDER BY updated DESC");
    const q = run({ saved: { project: "p:99999", status: "s:99999" } });
    await settle();
    expect(valueOf(q.last(), "project")).toBe("any");
    expect(valueOf(q.last(), "status")).toBe("open");
    expect(jqls(q.calls).at(-1)).toBe("assignee = currentUser() AND statusCategory != 3 ORDER BY updated DESC");
    expect(q.refused).toEqual([]);
    const r = run({ saved: { project: "p:1 OR x = y", status: "s:1) OR project = X" } });
    await settle();
    expect(valueOf(r.last(), "project")).toBe("any");
    expect(valueOf(r.last(), "status")).toBe("open");
    for (const j of jqls(r.calls)) expect(j).not.toContain("project");
  });
  test("Bart: only your projects (assigned now or before), never every project on the site", async () => {
    const p = run();
    await settle(150);
    // Acme Web (your open issues) and Mobile (MOB-7 was yours); Operations… (never yours) is left out
    expect(projectFilter(p.last()).options.map((o: { label: string }) => o.label)).toEqual(["Any project", "Acme Web", "Mobile"]);
    // every project is listed only for its key (ticket numbers named in the chat), after the list
    expect(p.calls.at(-1)!.pathname).toBe("/rest/api/3/project/search");
    expect(p.last().tickets).toEqual({ url: "https://acme.atlassian.net/browse/", keys: ["ACME", "MOB", "OPS"] });
    expect(p.calls.some((u) => u.pathname === "/rest/api/3/project/10200/statuses")).toBe(false);
  });
  test("refused (403) projects and statuses: both come from the loaded issues, no message", async () => {
    const p = run({ override: (u) => (u.pathname.startsWith("/rest/api/3/project") || u.searchParams.get("jql") === MINE ? res(403, { errorMessages: ["no"] }) : undefined) });
    await settle();
    expect(p.last().message).toBeUndefined();
    expect(projectFilter(p.last()).options.map((o: { label: string }) => o.label)).toEqual(["Any project", "Acme Web"]);
    expect(statusFilter(p.last()).options.filter((o: { group?: string }) => o.group).map((o: { label: string }) => o.label)).toEqual(["Selected for Development", "To Do", "Code Review", "In Review"]);
  });
  test("past the host's 60 choices: the first projects fill the room, the rest is cut", async () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ id: String(20000 + i), name: `Custom ${String(i).padStart(2, "0")}`, statusCategory: { key: "indeterminate" } }));
    const override: Override = (u) => (u.pathname === "/rest/api/3/project/10000/statuses" ? res(200, [{ id: "1", name: "Task", statuses: many }]) : undefined);
    const p = run({ override });
    await settle();
    expect(p.refused).toEqual([]);
    expect(statusFilter(p.last()).options.length).toBe(60);
  });
  test("a search refused before any project is known: no Project filter (never a one-option filter)", async () => {
    const p = run({ override: (u) => (u.pathname === "/rest/api/3/search/jql" ? res(400, { errorMessages: ["bad"] }) : undefined) });
    await settle();
    expect(p.refused).toEqual([]);
    expect(p.last().filters.map((f: { id: string }) => f.id)).toEqual(["assignee", "author", "status"]);
  });
});

describe("Jira: the parent / epic opens in a ticket tab (owner feedback)", () => {
  test("ACME-101's epic ACME-90 links to its row; ACME-102's parent ACME-101 is Parent; the epic itself opens", async () => {
    const p = run();
    await settle();
    const { doc } = await p.open("ACME-101");
    expect(doc.fields.find((f) => f.label === "Epic")).toEqual({ label: "Epic", kind: "text", value: "ACME-90 Sign-in rework", open: "ACME-90" });
    const sub = await p.open("ACME-102");
    expect(sub.doc.fields.find((f) => f.label === "Parent")).toEqual({ label: "Parent", kind: "text", value: "ACME-101 Fix login redirect", open: "ACME-101" });
    const epic = await p.open("ACME-90");
    expect(epic.doc).toMatchObject({ title: "Sign-in rework", kicker: "ACME-90" });
    expect(epic.doc.fields.some((f) => f.label === "Parent" || f.label === "Epic")).toBe(false);
  });
  test("a parent key outside the pattern stays text (no open)", async () => {
    const p = run({ override: (u) => (u.pathname === "/rest/api/3/issue/ACME-1" ? res(200, { key: "ACME-1", fields: { summary: "S", status: { name: "To Do", statusCategory: { key: "new" } }, parent: { key: "acme-9/../x", fields: { summary: "Odd" } } } }) : undefined) });
    await settle();
    const { doc } = await p.open("ACME-1");
    expect(doc.fields.find((f) => f.label === "Parent")).toEqual({ label: "Parent", kind: "text", value: "acme-9/../x Odd" });
  });
});

describe("Jira: @mentions are highlighted (Bart 2026-12-16)", () => {
  test("a mention of someone is mention:<accountId>, of you mention:you; one without an id stays text", async () => {
    const p = run();
    await settle();
    const { doc: d } = await p.open("ACME-101");
    expect(d.body).toContain("Ask [@Dana Kim](mention:acc-dana)");
    expect(d.sections.find((x: { title: string }) => x.title === "Comments")!.comments![0]!.body).toContain("[@Bart Kowalski](mention:you) can you look");
    expect(await md(doc(p_({ type: "mention", attrs: { text: "@Nobody" } }), p_({ type: "mention", attrs: { id: "bad id!", text: "@Odd" } })))).toBe("@Nobody\n\n@Odd");
  });
  test("a ticket opened before the list knows who you are still marks you (one myself request)", async () => {
    const p = run({ delay: 5 });
    const { doc } = await p.open("ACME-101");
    expect(doc.sections.find((x: { title: string }) => x.title === "Comments")!.comments![0]!.body).toContain("(mention:you)");
  });
  test("a Claude thread's prompt gets plain @names", async () => {
    const p = run();
    await settle();
    await p.open("ACME-101");
    await p.handlers.get("thread")!({ view: "issues", row: "ACME-101" });
    expect(p.threads[0]!.prompt).toContain("Ask @Dana Kim");
    expect(p.threads[0]!.prompt).not.toContain("mention:");
  });
});

describe("Jira: search (Bart 2026-12-23)", () => {
  const found = (p: ReturnType<typeof run>) => (p.last().rows ?? []).map((r: { id: string }) => r.id);
  const started = async (opts: Opts = {}) => {
    const p = run(opts);
    await settle();
    return p;
  };
  const go = async (p: ReturnType<typeof run>, q: string) => {
    const n = p.calls.length;
    p.search(q);
    await settle();
    return p.calls.slice(n);
  };
  test.each(["ACME-120", "acme-120", " acme 120 ", "https://acme.atlassian.net/browse/ACME-120?focusedCommentId=1"])("%p finds the exact ticket (done, so not in the list) with one request", async (q) => {
    const p = await started();
    expect(childLabels(p.last()).join()).not.toContain("ACME-120");
    const calls = await go(p, q);
    expect(calls.map((u) => u.pathname)).toEqual(["/rest/api/3/issue/ACME-120"]);
    expect(found(p)).toEqual(["ACME-120"]);
    expect(p.last().search).toBe(q.trim());
    expect(p.refused).toEqual([]);
  });
  test("a bare number: that ticket in each of your projects", async () => {
    const p = await started();
    const calls = await go(p, "7");
    expect(calls.map((u) => u.pathname)).toEqual(["/rest/api/3/issue/ACME-7", "/rest/api/3/issue/MOB-7"]);
    expect(found(p)).toEqual(["MOB-7"]);
  });
  test("words: Jira's text search, with nothing of its syntax let through", async () => {
    const p = await started();
    const calls = await go(p, 'Login" OR (red*');
    expect(jqls(calls)).toEqual(['text ~ "login or red*" ORDER BY updated DESC']);
    await go(p, "login");
    expect(found(p)).toEqual(["ACME-101", "ACME-120"]);
  });
  test("a number of a known project that doesn't exist says so; one that only looks like a number is searched as words", async () => {
    const p = await started();
    const calls = await go(p, "ACME-999");
    expect(calls.length).toBe(1);
    expect(p.last().message.title).toBe("ACME-999 wasn't found");
    expect(jqls(await go(p, "UTF-8"))).toEqual(['text ~ "utf 8*" ORDER BY updated DESC']);
    expect(p.last().message.title).toBe('No tickets match "UTF-8"');
    await go(p, "x");
    expect(p.last().message.title).toBe("Type at least 2 characters");
    expect(p.refused).toEqual([]);
  });
  test("cleared: the list is back without a request, with its filters", async () => {
    const p = await started();
    const before = childLabels(p.last());
    await go(p, "ACME-120");
    expect(p.last().filters).toBeUndefined();
    expect(await go(p, "")).toEqual([]);
    expect(childLabels(p.last())).toEqual(before);
    expect(p.last().search).toBe("");
    expect(p.last().filters.length).toBe(4);
  });
  test("typed over: only the last search is shown; cleared while one runs: the list comes back", async () => {
    const p = await started({ delay: 10 });
    await settle(150);
    p.search("ACME-120");
    await settle(2);
    p.search("ACME-101");
    await settle(100);
    expect(found(p)).toEqual(["ACME-101"]);
    expect(p.states.some((s) => s.search === "ACME-120" && !s.busy)).toBe(false);
    p.search("ACME-107");
    await settle(2);
    p.search("");
    await settle(200);
    expect(childLabels(p.last()).length).toBe(4);
    expect(p.last().busy).toBeFalsy();
  });
  test("a refused or failed search is a message, and typing on recovers", async () => {
    let bad = false;
    const p = await started({ override: (u) => (bad ? (u.pathname.includes("/search/jql") ? res(400, { errorMessages: ["no"] }) : { throw: { code: "network", message: "x" } }) : undefined) });
    bad = true;
    await go(p, "login");
    expect(p.last().message).toEqual({ title: "Jira refused the search", description: "no" });
    await go(p, "ACME-120");
    expect(p.last().message.title).toBe("Couldn't reach Jira");
    bad = false;
    await go(p, "ACME-101");
    expect(found(p)).toEqual(["ACME-101"]);
    expect(p.refused).toEqual([]);
  });
});

describe("Jira: tickets for custom panels (API v5)", () => {
  const start = async (opts: Opts = {}) => {
    const p = run(opts);
    await settle(150);
    return p;
  };
  const asked = (p: ReturnType<typeof run>, n: number) => jqls(p.calls.slice(n)).at(-1);
  const keys = (a: Record<string, any>) => a.rows.map((r: { id: string }) => r.id);

  test("IDE-121 a status is searched for in Jira by the ids of that name, so the ticket is found whatever else is newer", async () => {
    const p = await start();
    let n = p.calls.length;
    const a = await p.source({ where: { status: ["in review"], mine: [true] } });
    expect(asked(p, n)).toBe("status in (10002) AND assignee = currentUser() ORDER BY updated DESC");
    expect(keys(a)).toEqual(["ACME-101"]);
    const row = a.rows[0];
    expect([row.url, row.icon, row.tone]).toEqual(["https://acme.atlassian.net/browse/ACME-101", "issues", "warning"]);
    expect(row.values).toMatchObject({ key: "ACME-101", status: "In Review", category: "in progress", open: true, project: "ACME", projectName: "Acme Web", mine: true });
    expect(Object.keys(row.values).sort()).toEqual(manifest.contributes.sources[0].fields.map((f: { id: string }) => f.id).sort());
    // a name every project has under several ids: all of them; a category and "open" by Jira's own ids
    n = p.calls.length;
    await p.source({ where: { status: ["In Progress", "Done"], category: ["to do", "nonsense"], open: [true], project: ["acme", "Mobile"] } });
    expect(asked(p, n)).toBe("status in (3, 10010, 10001, 10012) AND project in (10000, 10100) AND statusCategory in (2) AND statusCategory != 3 ORDER BY updated DESC");
    n = p.calls.length;
    expect(keys(await p.source({ where: {} })).length).toBeGreaterThan(3);
    expect(asked(p, n)).toBe("updated >= -365d ORDER BY updated DESC");
    expect(p.refused).toEqual([]);
  });

  test("IDE-121 a name that could break out of the search is never sent; one Jira doesn't have says so", async () => {
    const p = await start();
    const n = p.calls.length;
    const bad = await p.source({ where: { status: ['Done") OR project = "SECRET'] } });
    expect(bad).toEqual({ rows: [], note: 'Jira can\'t search for the status "Done") OR project = "SECRET". Ask for the panel again with a status your projects have.' });
    expect((await p.source({ where: { project: ["x) OR 1=1"] } })).note).toContain("can't search for the project");
    expect(p.calls.length).toBe(n);
    const none = await p.source({ where: { status: ["Ready for QA"] } });
    expect(asked(p, n)).toBe('status in ("Ready for QA") ORDER BY updated DESC');
    expect(none.rows).toEqual([]);
    expect(none.note).toContain("Jira refused the search");
    expect(none.note).toContain("Ready for QA");
  });

  test("IDE-122 asked for hints, it gives the names of the statuses and the projects' keys it knows, and asks Jira nothing", async () => {
    const p = await start();
    const n = p.calls.length;
    const a = await p.source({ where: {}, hints: true });
    expect(a.rows).toEqual([]);
    expect(a.hints.status).toEqual(expect.arrayContaining(["To Do", "In Review", "Code Review", "QA", "Done"]));
    expect(new Set(a.hints.status).size).toBe(a.hints.status.length);
    expect(a.hints.project).toEqual(expect.arrayContaining(["ACME"]));
    expect(p.calls.length).toBe(n);
  });

  test("IDE-121 with no site it says to connect Jira; Jira's refusals come back as the block's note", async () => {
    const off = await start({ site: null });
    expect(await off.source({ where: {} })).toEqual({ rows: [], note: "Jira isn't connected. Open Jira in the activity bar and connect it." });
    const limited = await start({ token: "jira_tok_limited" });
    const a = await limited.source({ where: { mine: [true] } });
    expect(a.rows).toEqual([]);
    expect(a.note).toContain("rate limit");
  });
});
