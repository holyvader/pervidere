import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeDetail, normalizeView } from "../src/lib/pluginViews.ts";

/*
 * plugins/linear/main.js run against a fake `pervidere` whose views.set checks states as the host does
 * (normalizeView): code review S4 (a saved person no longer offered; an error inside refresh).
 */
const src = readFileSync(join(import.meta.dir, "../../../plugins/linear/main.js"), "utf8");
const manifest = JSON.parse(readFileSync(join(import.meta.dir, "../../../plugins/linear/plugin.json"), "utf8"));
const ctx = { commands: new Set<string>(manifest.contributes.commands.map((c: { id: string }) => c.id)), links: [...manifest.links, ...manifest.network.hosts] };

const USERS = [
  { id: "me", name: "Bart", displayName: "bart" },
  { id: "dana", name: "Dana Kim", displayName: "dana" },
];
const ISSUE = { id: "i1", identifier: "ENG-1", title: "One", url: "https://linear.app/acme/issue/ENG-1", branchName: "eng-1", priority: 0, description: "", state: { name: "Todo", type: "unstarted" }, team: { key: "ENG" } };

function run(opts: { saved?: Record<string, string>; refuse?: (state: Record<string, unknown>) => boolean; createBranch?: () => Promise<unknown>; issue?: Record<string, unknown> }) {
  const notices: string[] = [];
  const states: Record<string, unknown>[] = [];
  const refused: string[] = [];
  const handlers = new Map<string, (arg?: unknown) => unknown>();
  let onFilter: ((v: Record<string, string>) => void) | undefined;
  let onSearch: ((q: string) => void) | undefined;
  let onOpen: ((row: string) => Promise<Record<string, unknown>>) | undefined;
  let onSource: ((ask: unknown) => Promise<Record<string, any>>) | undefined;
  const requests: { filter: unknown }[] = [];
  const terms: string[] = [];
  const finds: unknown[] = [];
  const panelAsks: unknown[] = [];
  let keySet = true;
  let onSecrets: (() => void) | undefined;
  const pervidere = {
    net: {
      fetch: async (_url: string, init: { body: string }) => {
        const { variables, query } = JSON.parse(init.body);
        if (variables.term !== undefined) {
          terms.push(variables.term);
          return { status: 200, ok: true, headers: {}, body: JSON.stringify({ data: { searchIssues: { nodes: variables.term === "one" ? [ISSUE] : [], pageInfo: { hasNextPage: false } } } }) };
        }
        if (String(query).includes("query PanelNames")) return { status: 200, ok: true, headers: {}, body: JSON.stringify({ data: { workflowStates: { nodes: [{ name: "Todo" }, { name: "In Review" }, { name: "Todo" }] }, teams: { nodes: [{ key: "ENG" }, { key: "OPS" }] } } }) };
        if (String(query).includes("query PanelIssues")) {
          panelAsks.push(variables.filter);
          const node = { ...ISSUE, updatedAt: "2026-12-29T10:00:00.000Z", priorityLabel: "High", state: { name: "In Review", type: "started" }, team: { key: "ENG", name: "Engineering" }, project: { name: "Web app" }, assignee: { name: "Bart", isMe: true }, creator: { name: "Dana Kim", isMe: false } };
          return { status: 200, ok: true, headers: {}, body: JSON.stringify({ data: { issues: { nodes: [node, { identifier: 7 }], pageInfo: { hasNextPage: true } } } }) };
        }
        if (String(query).includes("query Find")) {
          finds.push(variables.filter);
          return { status: 200, ok: true, headers: {}, body: JSON.stringify({ data: { issues: { nodes: variables.filter.number.eq === 1 ? [ISSUE] : [], pageInfo: { hasNextPage: false } } } }) };
        }
        requests.push({ filter: variables.filter });
        const data: Record<string, unknown> = { viewer: { id: "me", name: "Bart" }, issues: { nodes: [ISSUE], pageInfo: { hasNextPage: false } } };
        if (variables.people) Object.assign(data, { users: { nodes: USERS }, organization: { urlKey: "acme" }, teams: { nodes: [{ key: "ENG" }, { key: "OPS" }] } });
        if (variables.id) return { status: 200, ok: true, headers: {}, body: JSON.stringify({ data: { viewer: { id: "me", name: "Bart", displayName: "bart", url: "https://linear.app/acme/profiles/bart" }, issue: { ...ISSUE, ...opts.issue, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z" } } }) };
        return { status: 200, ok: true, headers: {}, body: JSON.stringify({ data }) };
      },
    },
    secrets: { has: async () => keySet, request: async () => false, onDidChange: (f: () => void) => void (onSecrets = f) },
    views: {
      set: async (_view: string, state: Record<string, unknown>) => {
        const r = normalizeView(state, ctx);
        if (!r.ok || opts.refuse?.(state)) {
          refused.push(r.ok ? "refused" : r.error);
          throw { code: "invalid", message: r.ok ? "refused" : r.error };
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
    git: { createBranch: opts.createBranch ?? (async () => ({ created: false })) },
    threads: { start: async () => ({ created: false }) },
    ui: { notify: (m: string) => void notices.push(m) },
  };
  new Function("pervidere", src)(pervidere);
  return { source: (ask: unknown) => onSource!(ask), panelAsks, states, refused, handlers, requests, terms, finds, notices, setKey: (v: boolean) => ((keySet = v), onSecrets?.()), filter: (v: Record<string, string>) => onFilter!(v), search: (q: string) => onSearch!(q), open: (row: string) => onOpen!(row) };
}
const settle = () => new Promise((r) => setTimeout(r, 30));
const valueOf = (state: Record<string, unknown> | undefined, id: string) => (state?.filters as { id: string; value: string }[] | undefined)?.find((f) => f.id === id)?.value;

describe("Linear: a key changed anywhere (fix round 1)", () => {
  test("Forget in Settings → Connect Linear; Set… → the list again, without Refresh", async () => {
    const p = run({});
    await settle();
    expect(p.states.at(-1)!.message).toBeUndefined();
    p.setKey(false);
    await settle();
    expect((p.states.at(-1)!.message as { title: string }).title).toBe("Connect Linear");
    const n = p.requests.length;
    p.setKey(true);
    await settle();
    expect(p.states.at(-1)!.message).toBeUndefined();
    expect(p.requests.length).toBeGreaterThan(n);
  });
});

describe("Linear: saved filters (code review S4)", () => {
  test("a saved person who isn't offered any more falls back to the default; the view settles", async () => {
    const p = run({ saved: { assignee: "u:gone", author: "u:dana", status: "started" } });
    await settle();
    expect(p.refused).toEqual([]);
    const last = p.states.at(-1)!;
    expect(last.busy).toBeFalsy();
    expect(valueOf(last, "assignee")).toBe("me");
    expect(valueOf(last, "author")).toBe("u:dana");
    expect(valueOf(last, "status")).toBe("started");
    // the shown rows were fetched with the values the chips show
    expect(p.requests.at(-1)!.filter).toEqual({ assignee: { isMe: { eq: true } }, creator: { id: { eq: "dana" } }, state: { type: { eq: "started" } } });
  });
  test("a filter event with a person not offered falls back too", async () => {
    const p = run({});
    await settle();
    p.filter({ assignee: "u:gone", author: "anyone", status: "open" });
    await settle();
    expect(p.refused).toEqual([]);
    expect(valueOf(p.states.at(-1), "assignee")).toBe("me");
    expect(p.states.at(-1)!.busy).toBeFalsy();
  });
  test("an error inside refresh shows a message with Refresh, not a view busy forever", async () => {
    let once = true;
    const p = run({ refuse: (s) => !s.busy && !s.message && once && !(once = false) });
    await settle();
    const last = p.states.at(-1)!;
    expect(last.busy).toBeFalsy();
    expect(last.message).toMatchObject({ action: "refresh" });
    await p.handlers.get("refresh")!();
    await settle();
    expect(p.states.at(-1)!.rows).toHaveLength(1);
  });
});

describe("Linear: Create Branch refused (fix round 1, bug 1)", () => {
  const branchWith = async (error: { code: string; message: string }) => {
    const p = run({ createBranch: () => Promise.reject(error) });
    await settle();
    const before = p.states.length;
    // the handler settles (no rejection lost in the sandbox) and the list isn't refreshed
    await expect(Promise.resolve(p.handlers.get("branch")!({ view: "issues", row: "ENG-1" }))).resolves.toBeUndefined();
    expect(p.states.length).toBe(before);
    return p.notices;
  };
  test("refusals the app shows itself (exists, busy): no second notice", async () => {
    expect(await branchWith({ code: "exists", message: "A branch named eng-1 already exists." })).toEqual([]);
    expect(await branchWith({ code: "busy", message: "This project isn't in git." })).toEqual([]);
  });
  test("a name the app refused: the plugin says why", async () => {
    expect(await branchWith({ code: "invalid", message: "Branch names can't contain spaces" })).toEqual(["Couldn't create the branch: Branch names can't contain spaces"]);
  });
});

describe("Linear: the ticket pins Status, Assignee, Priority, Author (owner feedback; impl review SF1)", () => {
  const pinned = async (issue: Record<string, unknown>) => {
    const p = run({ issue });
    await settle();
    const doc = await p.open("ENG-1");
    return (doc.fields as { label: string; value?: string; pin?: boolean }[]).filter((f) => f.pin).map((f) => `${f.label}: ${f.value}`);
  };
  test("an issue with no priority still pins Priority, as No priority", async () => {
    expect(await pinned({ priority: 0, priorityLabel: "No priority", creator: { name: "Dana Kim" } })).toEqual(["Status: Todo", "Assignee: Unassigned", "Priority: No priority", "Author: Dana Kim"]);
    expect(await pinned({ priority: 0 })).toContain("Priority: No priority");
  });
  test("design D: a set priority is a badge in its tone (Urgent/High danger, Medium warning, Low muted); No priority is plain", async () => {
    const prio = async (issue: Record<string, unknown>) => {
      const p = run({ issue });
      await settle();
      const doc = await p.open("ENG-1");
      const f = (doc.fields as { label: string; badge?: boolean; tone?: string }[]).find((x) => x.label === "Priority")!;
      return [f.badge ?? false, f.tone ?? null];
    };
    expect(await prio({ priority: 1, priorityLabel: "Urgent" })).toEqual([true, "danger"]);
    expect(await prio({ priority: 3, priorityLabel: "Medium" })).toEqual([true, "warning"]);
    expect(await prio({ priority: 4, priorityLabel: "Low" })).toEqual([true, "muted"]);
    expect(await prio({ priority: 0 })).toEqual([false, null]);
  });
  test("a set priority shows its label", async () => {
    expect(await pinned({ priority: 2, priorityLabel: "High" })).toContain("Priority: High");
  });
});

describe("Linear: the parent issue is a link to its ticket tab (owner feedback)", () => {
  test("Parent: ENG-101 Fix login redirect, opening ENG-101; none without a parent", async () => {
    const p = run({ issue: { parent: { identifier: "ENG-101", title: "Fix login redirect" } } });
    await settle();
    const doc = await p.open("ENG-1");
    const r = normalizeDetail(doc, { ...ctx, name: "Linear" });
    if (!r.ok) throw new Error(r.error);
    expect(r.value.fields.find((f) => f.label === "Parent")).toEqual({ label: "Parent", kind: "text", value: "ENG-101 Fix login redirect", open: "ENG-101" });
    const q = run({});
    await settle();
    expect(((await q.open("ENG-1")).fields as { label: string }[]).some((f) => f.label === "Parent")).toBe(false);
  });
});

describe("Linear: @mentions are highlighted (Bart 2026-12-16)", () => {
  const text = [
    "[@Bart](https://linear.app/acme/profiles/bart) and [Dana Kim](https://linear.app/acme/profiles/dana), @dana. @bart, mail dana@acme.test, @stranger",
    "`@dana` stays code, [doc](https://linear.app/acme/doc/x) stays a link",
    "```",
    "@bart in a fence",
    "```",
  ].join("\n");
  test("profile links and @names of people Linear listed become mention links; you are mention:you; code, mail and strangers stay", async () => {
    const p = run({ issue: { description: text, comments: { nodes: [{ body: "@bart look", createdAt: "2026-01-01T00:00:00Z", user: { name: "Dana Kim" }, botActor: null }], pageInfo: { hasNextPage: false } } } });
    await settle();
    const d = (await p.open("ENG-1")) as { body: string; sections: { title: string; comments?: { body: string }[] }[] };
    expect(d.body.split("\n")).toEqual([
      "[@Bart](mention:you) and [@Dana Kim](mention:u-dana), [@dana](mention:u-dana). [@bart](mention:you), mail dana@acme.test, @stranger",
      "`@dana` stays code, [doc](https://linear.app/acme/doc/x) stays a link",
      "```",
      "@bart in a fence",
      "```",
    ]);
    expect(d.sections.find((s) => s.title === "Comments")!.comments![0]!.body).toBe("[@bart](mention:you) look");
  });
});

describe("Linear: search (Bart 2026-12-23)", () => {
  const rows = (p: ReturnType<typeof run>) => ((p.states.at(-1)!.rows ?? []) as { id: string }[]).map((r) => r.id);
  test("the workspace's address and every team's key come with the list", async () => {
    const p = run({});
    await settle();
    expect(p.states.at(-1)!.tickets).toEqual({ url: "https://linear.app/acme/issue/", keys: ["ENG", "OPS"] });
  });
  test.each([
    ["eng-1", { team: { key: { eq: "ENG" } }, number: { eq: 1 } }],
    ["https://linear.app/acme/issue/ENG-1/one", { team: { key: { eq: "ENG" } }, number: { eq: 1 } }],
    ["#1", { number: { eq: 1 } }],
  ])("%p is looked up by its number", async (q, filter) => {
    const p = run({});
    await settle();
    p.search(q);
    await settle();
    expect(p.finds).toEqual([filter]);
    expect(p.terms).toEqual([]);
    expect(rows(p)).toEqual(["ENG-1"]);
    expect(p.refused).toEqual([]);
  });
  test("words, or a number nobody has, go to Linear's search; cleared: the list without a request", async () => {
    const p = run({});
    await settle();
    const n = p.requests.length;
    p.search("one");
    await settle();
    expect(rows(p)).toEqual(["ENG-1"]);
    p.search("404");
    await settle();
    expect(p.terms).toEqual(["one", "404"]);
    expect((p.states.at(-1)!.message as { title: string }).title).toBe('No tickets match "404"');
    p.search("");
    await settle();
    expect(rows(p)).toEqual(["g:unstarted"]);
    expect(p.requests.length).toBe(n);
  });
  test("another key while searching: the next list asks for the people and teams again", async () => {
    const p = run({});
    await settle();
    p.search("one");
    await settle();
    p.setKey(true);
    await settle();
    p.search("");
    await settle();
    expect(p.states.at(-1)!.tickets).toBeDefined();
    expect(rows(p)).toEqual(["g:unstarted"]);
  });
});

describe("Linear: tickets for custom panels (API v5)", () => {
  test("IDE-141 what a block wants equal becomes Linear's filter, as variables: status by name, stage, team, mine", async () => {
    const p = run({});
    await settle();
    const a = await p.source({ where: { status: ["In Review", 'x" } evil'], stage: ["in progress", "canceled"], team: ["eng"], mine: [true], authored: [false], title: ["no"] } });
    expect(p.panelAsks).toEqual([{ state: { name: { in: ["In Review", 'x" } evil'] }, type: { in: ["started", "canceled", "duplicate"] } }, team: { key: { in: ["ENG"] } }, assignee: { isMe: { eq: true } } }]);
    expect(a.note).toBe("Showing the 100 most recently updated");
    expect(a.rows).toEqual([
      {
        id: "ENG-1",
        url: "https://linear.app/acme/issue/ENG-1",
        icon: "issues",
        tone: "warning",
        values: { key: "ENG-1", title: "One", status: "In Review", stage: "in progress", open: true, team: "ENG", project: "Web app", priority: "High", assignee: "Bart", author: "Dana Kim", mine: true, authored: false, updated: "2026-12-29T10:00:00.000Z" },
      },
    ]);
    await p.source({ where: { open: [true] } });
    expect(p.panelAsks.at(-1)).toEqual({ state: { type: { in: ["triage", "backlog", "unstarted", "started"] } } });
    await p.source({});
    expect(p.panelAsks.at(-1)).toEqual({});
  });

  test("IDE-142 asked for hints, it gives the names of the statuses and teams, each once, and no ticket", async () => {
    const p = run({});
    await settle();
    expect(await p.source({ where: {}, hints: true })).toEqual({ rows: [], hints: { status: ["Todo", "In Review"], team: ["ENG", "OPS"] } });
    expect(p.panelAsks).toEqual([]);
  });

  test("IDE-141 with no key it says to connect Linear, and asks nothing", async () => {
    const p = run({});
    await settle();
    p.setKey(false);
    expect(await p.source({ where: {} })).toEqual({ rows: [], note: "Linear isn't connected. Open Linear in the activity bar and connect it." });
    expect(p.panelAsks).toEqual([]);
  });

  test("the manifest declares what the handler gives", async () => {
    const p = run({});
    await settle();
    const [row] = (await p.source({ where: {} })).rows;
    const decl = manifest.contributes.sources[0];
    expect(Object.keys(row.values).sort()).toEqual(decl.fields.map((f: { id: string }) => f.id).sort());
    expect(manifest.apiVersion).toBe(5);
  });
});
