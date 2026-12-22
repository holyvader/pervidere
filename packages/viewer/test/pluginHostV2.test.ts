import { describe, expect, test } from "bun:test";
import { admitNet, type CallResult, hostCall, type HostCtx, LIMITS, ok, prelude } from "../src/lib/pluginHost.ts";

/* Host API v2 in handleCall (spec F2–F6, design §14–§17): permissions, declared ids, user actions (A9). */

function ctx(over: { permissions?: string[]; user?: boolean } = {}) {
  const log: string[] = [];
  let until = over.user ?? true;
  const c: HostCtx = {
    plugin: { id: "linear", name: "Linear", permissions: (over.permissions ?? ["network", "secrets", "git:read", "git:branch", "threads:create"]) as never, commands: new Set(["branch", "thread", "refresh"]), statusItems: new Set() },
    editor: { active: () => null, text: () => null, replace: () => {} },
    userAction: () => until,
    consume: () => {
      until = false;
      log.push("consume");
    },
    registered: new Set(),
    setStatus: () => {},
    notify: () => {},
    appNotice: () => {},
    watch: () => {},
    storage: { get: () => undefined, set: () => true },
    ready: () => {},
    declared: { views: [{ id: "issues", title: "Linear", icon: "issues", tabs: true }, { id: "plain", title: "Plain", icon: "list" }], secrets: [{ id: "api-key", label: "k", hosts: ["api.linear.app"], header: "Authorization" }], hosts: ["api.linear.app"], links: ["linear.app", "api.linear.app"] },
    netState: { log: [], inFlight: 0 },
    net: async (url, init) => (log.push(`net ${init.method} ${url}`), ok({ status: 200 })),
    secrets: { has: async () => true, host: async (id) => (log.push(`host ${id}`), "acme.atlassian.net"), request: async (...a: unknown[]) => (log.push(`request ${a.join(" ")}`), ok(true)) },
    views: { set: (v, s) => log.push(`set ${v} ${s.rows.length}`), filters: (v): Record<string, string> => (v === "issues" ? { status: "done" } : {}), watchFilter: (v) => log.push(`filter ${v}`), watchOpen: (v) => log.push(`open ${v}`), detail: (n, d) => log.push(`detail ${n} ${d?.title ?? "null"}`) },
    git: { current: async () => ({ branch: "main" }), createBranch: async (name, issue) => (log.push(`branch ${name} ${issue ? `${issue.view}/${issue.row}` : "-"}`), ok({ created: true, branch: name })) },
    threads: { start: async (o) => (log.push(`thread ${o.title}`), ok({ created: false })) },
  };
  return { c, log };
}
const code = async (r: CallResult | Promise<CallResult>) => {
  const x = await r;
  return x.ok ? "ok" : x.error.code;
};

describe("net.fetch (F2)", () => {
  test("permission, host, shapes; a fast refusal never reaches the server", async () => {
    const { c, log } = ctx();
    expect(await code(hostCall(c, "net.fetch", ["https://api.linear.app/graphql", { method: "POST", body: "{}", secret: "api-key" }]))).toBe("ok");
    expect(log).toEqual(["net POST https://api.linear.app/graphql"]);
    const denied = await hostCall(c, "net.fetch", ["https://evil.test/x", {}]);
    expect(!denied.ok && denied.error.message).toBe("Not an allowed site: evil.test");
    for (const u of ["http://api.linear.app/", "https://api.linear.app:8443/", "https://evilapi.linear.app/"]) expect(await code(hostCall(c, "net.fetch", [u, {}]))).toBe("denied");
    expect(await code(hostCall(c, "net.fetch", ["https://api.linear.app/", { method: "HEAD" }]))).toBe("invalid");
    expect(await code(hostCall(c, "net.fetch", ["https://api.linear.app/", { body: "x" }]))).toBe("invalid");
    expect(await code(hostCall(c, "net.fetch", ["https://api.linear.app/", { method: "POST", body: "x".repeat(LIMITS.netBodyBytes + 1) }]))).toBe("invalid");
    expect(await code(hostCall(c, "net.fetch", ["https://api.linear.app/", { secret: "other" }]))).toBe("denied");
    expect(await code(hostCall(c, "net.fetch", ["https://api.linear.app/", { timeoutMs: 50 }]))).toBe("invalid");
    expect(log.length).toBe(1);
    expect(await code(hostCall(ctx({ permissions: [] }).c, "net.fetch", ["https://api.linear.app/", {}]))).toBe("denied");
  });
  test("budget: 4 at once and 60 a minute are busy; 600 in 10 minutes stops", () => {
    expect(admitNet([], 4, 0).verdict).toBe("busy");
    expect(admitNet(Array.from({ length: 60 }, () => 1000), 0, 2000).verdict).toBe("busy");
    expect(admitNet(Array.from({ length: 60 }, () => 1000), 0, 62_000).verdict).toBe("ok");
    expect(admitNet(Array.from({ length: 600 }, (_, i) => i * 900), 0, 540_000).verdict).toBe("stop");
  });
});

describe("secrets (F3.11, A9)", () => {
  test("has needs the permission and a declared id; there is no secrets.get", async () => {
    expect(await code(hostCall(ctx().c, "secrets.has", ["api-key"]))).toBe("ok");
    expect(await code(hostCall(ctx().c, "secrets.has", ["nope"]))).toBe("invalid");
    expect(await code(hostCall(ctx({ permissions: [] }).c, "secrets.has", ["api-key"]))).toBe("denied");
    expect(await code(hostCall(ctx().c, "secrets.get", ["api-key"]))).toBe("unknown");
  });
  test("fix round 1 onDidChange needs the secrets permission; the prelude passes the secrets event to its listeners", async () => {
    expect(await code(hostCall(ctx().c, "secrets.onDidChange", []))).toBe("ok");
    expect(await code(hostCall(ctx({ permissions: [] }).c, "secrets.onDidChange", []))).toBe("denied");
    const p = prelude({ id: "jira", version: "0.1.0" });
    expect(p).toContain('call("secrets.onDidChange", [])');
    expect(p).toContain('m.name === "secrets"');
  });
  test("impl review N6 a refused onDidChange is no unhandled rejection in the worker, and its listener never runs", async () => {
    const fake: Record<string, any> = {};
    new Function("self", prelude({ id: "x", version: "1" }))(fake);
    const port: Record<string, any> = {
      postMessage: (m: { t: string; n: number; method: string }) => {
        if (m.t !== "call") return;
        const allowed = m.method !== "secrets.onDidChange";
        queueMicrotask(() => port.onmessage({ data: allowed ? { t: "result", n: m.n, ok: true } : { t: "result", n: m.n, ok: false, error: { code: "denied", message: "Needs the secrets permission" } } }));
      },
    };
    fake.onmessage({ ports: [port] });
    const unhandled: unknown[] = [];
    const on = (e: unknown) => void unhandled.push(e);
    process.on("unhandledRejection", on);
    try {
      let heard = 0;
      // the plugin doesn't catch it
      void fake.pervidere.secrets.onDidChange(() => void heard++);
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).toEqual([]);
      // a plugin that awaits still sees the refusal
      await expect(fake.pervidere.secrets.onDidChange(() => void heard++)).rejects.toMatchObject({ code: "denied" });
      port.onmessage({ data: { t: "event", name: "secrets", data: { name: "api-key" } } });
      await new Promise((r) => setTimeout(r, 5));
      expect(heard).toBe(0);
    } finally {
      process.off("unhandledRejection", on);
    }
  });
  test("request only inside a user's command; the first dialog consumes the window", async () => {
    expect(await code(hostCall(ctx({ user: false }).c, "secrets.request", ["api-key"]))).toBe("denied");
    const { c, log } = ctx();
    expect(await code(hostCall(c, "secrets.request", ["api-key"]))).toBe("ok");
    expect(await code(hostCall(c, "git.createBranch", ["feature/x"]))).toBe("denied");
    expect(log).toEqual(["consume", "request api-key"]);
  });
});

describe("Jira: secrets.host and the saved site (A2, A4, A6)", () => {
  const slotSecret = { id: "api-token", label: "Jira API token", userHost: "site", header: "Authorization", scheme: "basic" as const, username: { label: "Email" } };
  function jiraCtx(over: { permissions?: string[] } = {}) {
    const x = ctx(over);
    let saved: string[] = [];
    x.c.declared = {
      views: x.c.declared!.views,
      secrets: [slotSecret, ...x.c.declared!.secrets],
      get hosts() {
        return saved;
      },
      get links() {
        return ["id.atlassian.com", ...saved];
      },
    };
    return { ...x, save: (h: string) => (saved = [h]) };
  }
  test("host: the secrets permission and a slot secret; the value comes from the page's state", async () => {
    const { c, log } = jiraCtx();
    const r = await hostCall(c, "secrets.host", ["api-token"]);
    expect(r).toEqual({ ok: true, value: "acme.atlassian.net" });
    expect(await code(hostCall(c, "secrets.host", ["api-key"]))).toBe("invalid");
    expect(await code(hostCall(c, "secrets.host", ["nope"]))).toBe("invalid");
    expect(await code(hostCall(jiraCtx({ permissions: ["network"] }).c, "secrets.host", ["api-token"]))).toBe("denied");
    expect(log).toEqual(["host api-token"]);
  });
  test("A2 secrets.request takes one argument: a site passed second never reaches the dialog", async () => {
    const { c, log } = jiraCtx();
    expect(await code(hostCall(c, "secrets.request", ["api-token", "evil.atlassian.net", { site: "evil.atlassian.net" }]))).toBe("ok");
    expect(log).toEqual(["consume", "request api-token"]);
  });
  test("A4 hosts and links are read at each call: the site saved after start is reachable at once", async () => {
    const { c, save } = jiraCtx();
    expect(await code(hostCall(c, "net.fetch", ["https://acme.atlassian.net/rest/api/3/myself", { secret: "api-token" }]))).toBe("denied");
    expect(await code(hostCall(c, "views.set", ["issues", { rows: [{ id: "ACME-1", label: "ACME-1 x", url: "https://acme.atlassian.net/browse/ACME-1" }] }]))).toBe("ok");
    save("acme.atlassian.net");
    expect(await code(hostCall(c, "net.fetch", ["https://acme.atlassian.net/rest/api/3/myself", { secret: "api-token" }]))).toBe("ok");
    expect(await code(hostCall(c, "net.fetch", ["https://other.atlassian.net/rest/api/3/myself", { secret: "api-token" }]))).toBe("denied");
  });
  test("the prelude offers pervidere.secrets.host", () => expect(prelude({ id: "jira", version: "0.1.0" })).toContain('call("secrets.host", [id])'));
});

describe("views (F4.2, F4.10, F4.13)", () => {
  test("declared views only; filters for the project; onOpen needs tabs", async () => {
    const { c, log } = ctx();
    expect(await code(hostCall(c, "views.set", ["nope", { rows: [] }]))).toBe("invalid");
    expect(await code(hostCall(c, "views.set", ["issues", { rows: [{ id: "a", label: "a", command: "nope" }] }]))).toBe("invalid");
    expect(await code(hostCall(c, "views.set", ["issues", { rows: [{ id: "a", label: "a" }] }]))).toBe("ok");
    expect(await hostCall(c, "views.filters", ["issues"])).toEqual({ ok: true, value: { status: "done" } });
    expect(await code(hostCall(c, "views.filters", ["nope"]))).toBe("invalid");
    expect(await code(hostCall(c, "views.onFilter", ["nope"]))).toBe("invalid");
    expect(await code(hostCall(c, "views.onOpen", ["plain"]))).toBe("invalid");
    expect(await code(hostCall(c, "views.onOpen", ["issues"]))).toBe("ok");
    expect(log).toEqual(["set issues 1", "open issues"]);
  });
  test("views.detail checks the document; an invalid one answers null", async () => {
    const { c, log } = ctx();
    expect(await code(hostCall(c, "views.detail", [3, { title: "T", actions: ["nope"] }]))).toBe("invalid");
    expect(await code(hostCall(c, "views.detail", [4, { title: "T", actions: ["branch"] }]))).toBe("ok");
    expect(await code(hostCall(c, "views.detail", [5, null]))).toBe("ok");
    expect(log).toEqual(["detail 3 null", "detail 4 T", "detail 5 null"]);
  });
  test("filter and open handlers are not user actions: their dialogs are denied", async () => {
    const { c } = ctx({ user: false });
    expect(await code(hostCall(c, "git.createBranch", ["feature/x"]))).toBe("denied");
    expect(await code(hostCall(c, "threads.start", [{ title: "x", prompt: "y" }]))).toBe("denied");
  });
});

describe("git and threads (F5.5, F5.8, F6)", () => {
  test("createBranch: permission, name rules, the issue link's view", async () => {
    expect(await code(hostCall(ctx({ permissions: [] }).c, "git.createBranch", ["feature/x"]))).toBe("denied");
    expect(await code(hostCall(ctx().c, "git.createBranch", ["pervidere/x"]))).toBe("invalid");
    expect(await code(hostCall(ctx().c, "git.createBranch", ["a..b"]))).toBe("invalid");
    expect(await code(hostCall(ctx().c, "git.createBranch", ["x".repeat(101)]))).toBe("invalid");
    expect(await code(hostCall(ctx().c, "git.createBranch", ["feature/x", { issue: { view: "plain", row: "x" } }]))).toBe("invalid");
    const { c, log } = ctx();
    expect(await code(hostCall(c, "git.createBranch", ["bartek/eng-101", { issue: { view: "issues", row: "ENG-101" } }]))).toBe("ok");
    expect(log).toEqual(["consume", "branch bartek/eng-101 issues/ENG-101"]);
    expect(await code(hostCall(ctx({ permissions: [] }).c, "git.current", []))).toBe("denied");
  });
  test("threads.start: title and prompt rules", async () => {
    expect(await code(hostCall(ctx().c, "threads.start", [{ title: "a\nb", prompt: "" }]))).toBe("invalid");
    expect(await code(hostCall(ctx().c, "threads.start", [{ title: "x".repeat(121), prompt: "" }]))).toBe("invalid");
    expect(await code(hostCall(ctx().c, "threads.start", [{ title: "x", prompt: "y".repeat(4001) }]))).toBe("invalid");
    expect(await code(hostCall(ctx({ permissions: [] }).c, "threads.start", [{ title: "x", prompt: "y" }]))).toBe("denied");
    expect(await code(hostCall(ctx().c, "threads.start", [{ title: "ENG-101 Fix", prompt: "Work on it" }]))).toBe("ok");
  });
});

describe("prelude v2", () => {
  test("apiVersion 3 (v2 plugins run unchanged); invoke passes its arg; filter and open events reach their handlers", () => {
    const p = prelude({ id: "linear", version: "0.1.0" });
    expect(p).toContain("apiVersion: 3");
    expect(p).toContain("h && h(m.arg)");
    expect(p).toContain('m.t === "filter"');
    expect(p).toContain('call("views.detail", [m.n');
  });
});
