import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PANEL_FORMAT, PANEL_LIMITS, PANEL_SOURCES, type Panel, type PanelRow, panelAnswer, panelGroups, panelNameOf, panelRows, panelSourcesOf, parsePanel } from "@pervidere/schema/panels";
import { fakePanel, listPanels, panelDraftRequest, panelFromAnswer, panelPrompt, panelsRequest, savePanel, deletePanel } from "../src/panels.ts";

const good = { version: 1, name: "my-day", title: "My day", blocks: [{ type: "list", source: "git.requests", where: { mine: true } }] };
const problems = (v: unknown) => {
  const r = parsePanel(v);
  return Array.isArray(r) ? r : [];
};

describe("the recipe", () => {
  test("a panel of the four blocks is taken as it is", () => {
    const p = parsePanel({ ...fakePanel("My day"), name: "my-day", version: 1 });
    expect(Array.isArray(p)).toBe(false);
    expect((p as Panel).blocks.map((b) => b.type)).toEqual(["count", "heading", "list", "list", "table", "list"]);
    expect(panelSourcesOf(p as Panel).sort()).toEqual(["git.changes", "git.requests", "scripts", "tests.results"]);
  });

  test("IDE-91 a panel holds only what the format has: code, HTML, addresses and unknown keys are refused, each named", () => {
    expect(problems({ ...good, script: "fetch('x')" }).join(" ")).toContain('"script"');
    expect(problems({ ...good, blocks: [{ type: "html", text: "<img src=x onerror=alert(1)>" }] }).join(" ")).toContain('"type"');
    expect(problems({ ...good, blocks: [{ ...good.blocks[0], url: "https://evil.example/{title}" }] }).join(" ")).toContain('"url"');
    expect(problems({ ...good, blocks: [{ ...good.blocks[0], onClick: "run()" }] }).join(" ")).toContain('"onClick"');
    expect(problems({ ...good, blocks: [{ type: "list", source: "fs.read" }] }).join(" ")).toContain('"source"');
    expect(problems({ ...good, blocks: [{ type: "list", source: "git.requests", where: { password: "x" } }] }).join(" ")).toContain("password");
    expect(problems({ ...good, blocks: [{ type: "table", source: "git.changes", columns: ["path", "secret"] }] }).join(" ")).toContain('"columns"');
    expect(problems({ ...good, icon: "https://evil.example/i.png" }).length).toBe(1);
    expect(problems({ ...good, name: "../x" }).length).toBe(1);
    expect(problems({ ...good, version: 2 }).length).toBe(1);
    expect(problems({ ...good, blocks: Array.from({ length: PANEL_LIMITS.blocks + 1 }, () => good.blocks[0]) }).length).toBe(1);
    for (const v of [null, [], "x", 3, {}]) expect(problems(v).length).toBeGreaterThan(0);
  });

  test("IDE-91 no source's row has a field a panel could use to write an address: links are the source's own", () => {
    for (const s of PANEL_SOURCES) expect(s.fields.map((f) => f.id)).not.toContain("url");
    expect(PANEL_FORMAT).not.toMatch(/https?:\/\//);
  });

  test("a title becomes a file name", () => {
    expect(panelNameOf("My day!")).toBe("my-day");
    expect(panelNameOf("  Żółć / PRs  ")).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    expect(panelNameOf("///")).toMatch(/^[a-z0-9][a-z0-9-]*$/);
  });

  test("an answer is the JSON in it, fenced or not", () => {
    expect(panelAnswer('Here it is:\n```json\n{"title":"A"}\n```')).toEqual({ title: "A" });
    expect(panelAnswer('{"title":"A"}')).toEqual({ title: "A" });
    expect(panelAnswer("no")).toBeUndefined();
  });
});

describe("rows", () => {
  const now = Date.parse("2026-01-12T00:00:00Z");
  const row = (id: string, values: PanelRow["values"]): PanelRow => ({ id, values });
  const rows = [
    row("1", { number: 1, title: "Fix login", author: "eve", mine: true, draft: false, checks: "passed", updated: "2026-01-11T00:00:00Z" }),
    row("2", { number: 2, title: "Search", author: "bob", mine: false, draft: true, checks: "failed", updated: "2025-12-01T00:00:00Z" }),
    row("3", { number: 3, title: "Faster search", author: "bob", mine: false, draft: false, checks: "failed", updated: "2026-01-09T00:00:00Z" }),
  ];
  const keys = (q: Parameters<typeof panelRows>[1]) => panelRows(rows, q, now).rows.map((r) => r.id);

  test("where keeps the rows that pass every test, newest first as the source says", () => {
    expect(keys({ source: "git.requests", where: { mine: true } })).toEqual(["1"]);
    expect(keys({ source: "git.requests", where: { author: ["bob", "amy"], draft: false } })).toEqual(["3"]);
    expect(keys({ source: "git.requests", where: { checks: { not: "failed" } } })).toEqual(["1"]);
    expect(keys({ source: "git.requests", where: { title: { contains: "SEARCH" } } })).toEqual(["3", "2"]);
    expect(keys({ source: "git.requests", where: { number: { over: 1 } } })).toEqual(["3", "2"]);
    expect(keys({ source: "git.requests", where: { number: { under: 2 } } })).toEqual(["1"]);
    expect(keys({ source: "git.requests", where: { updated: { newer: "7d" } } })).toEqual(["1", "3"]);
    expect(keys({ source: "git.requests", where: { updated: { older: "7d" } } })).toEqual(["2"]);
  });

  test("sort and limit, with how many were left out", () => {
    expect(keys({ source: "git.requests", sort: { by: "number", desc: true } })).toEqual(["3", "2", "1"]);
    expect(keys({ source: "git.requests", sort: { by: "title" } })).toEqual(["3", "1", "2"]);
    const cut = panelRows(rows, { source: "git.requests", limit: 2 }, now);
    expect([cut.rows.length, cut.more]).toEqual([2, 1]);
  });

  test("groups keep the rows' order", () => {
    expect(panelGroups(rows, "author").map((g) => [g.label, g.rows.map((r) => r.id)])).toEqual([["eve", ["1"]], ["bob", ["2", "3"]]]);
    expect(panelGroups(rows, undefined)).toEqual([{ rows }]);
  });
});

describe("the panels' files", () => {
  let dir = "";
  let home = "";
  const old = process.env.PERVIDERE_FAKE_AGENT;
  beforeAll(() => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-panels-")));
    dir = join(tmp, "project");
    home = join(tmp, "home");
    mkdirSync(dir);
    mkdirSync(home);
    process.env.PERVIDERE_FAKE_AGENT = "1";
  });
  afterAll(() => {
    if (old === undefined) delete process.env.PERVIDERE_FAKE_AGENT;
    else process.env.PERVIDERE_FAKE_AGENT = old;
    rmSync(join(dir, ".."), { recursive: true, force: true });
  });
  const ctx = (known = true) => ({ knownRoot: () => known, home });
  const file = (name: string, where = dir) => join(where, ".claude/panels", `${name}.json`);
  const names = () => (listPanels(dir, home).body as { panels: { name: string; scope: string; invalid?: string }[] }).panels;

  test("IDE-90 saved in the project or for the user, listed from both, deleted from where it is", () => {
    expect(savePanel({ path: dir, scope: "project", create: true, panel: good }, ctx()).status).toBe(200);
    expect(savePanel({ path: dir, scope: "user", create: true, panel: { ...good, name: "mine" } }, ctx()).status).toBe(200);
    expect(JSON.parse(readFileSync(file("my-day"), "utf8")).title).toBe("My day");
    expect(existsSync(file("mine", home))).toBe(true);
    expect(names().map((p) => `${p.scope}/${p.name}`).sort()).toEqual(["project/my-day", "user/mine"]);
    expect(savePanel({ path: dir, scope: "project", create: true, panel: good }, ctx()).status).toBe(409);
    expect(savePanel({ path: dir, scope: "project", create: false, panel: { ...good, name: "none" } }, ctx()).status).toBe(404);
    expect(deletePanel({ path: dir, scope: "user", name: "mine" }, ctx()).status).toBe(200);
    expect(existsSync(file("mine", home))).toBe(false);
    expect(deletePanel({ path: dir, scope: "user", name: "mine" }, ctx()).status).toBe(200);
  });

  test("IDE-91 a file that isn't a panel is listed with what is wrong, and one can't be saved", () => {
    writeFileSync(file("evil"), JSON.stringify({ ...good, name: "evil", script: "x" }));
    writeFileSync(file("broken"), "{");
    const bad = names().filter((p) => p.invalid);
    expect(bad.map((p) => p.name).sort()).toEqual(["broken", "evil"]);
    expect(bad.find((p) => p.name === "evil")!.invalid).toContain('"script"');
    expect(savePanel({ path: dir, scope: "project", create: true, panel: { ...good, name: "x", script: "y" } }, ctx()).status).toBe(400);
    expect(existsSync(file("x"))).toBe(false);
  });

  test("refuses what isn't a request for an open project, or a name that leaves the folder", async () => {
    expect(savePanel({ path: dir, scope: "project", create: true, panel: { ...good, name: "y" } }, ctx(false)).status).toBe(400);
    expect(savePanel({ path: dir, scope: "other", create: true, panel: { ...good, name: "y" } }, ctx()).status).toBe(400);
    expect(deletePanel({ path: dir, scope: "project", name: "../../x" }, ctx()).status).toBe(400);
    expect((await panelsRequest("/nope", "GET", new URLSearchParams(), "", undefined, ctx())).status).toBe(404);
    expect((await panelDraftRequest("GET", "", undefined, ctx())).status).toBe(405);
    expect((await panelDraftRequest("POST", "text/plain", {}, ctx())).status).toBe(415);
    for (const bad of [{ ask: "" }, { ask: "x".repeat(PANEL_LIMITS.ask + 1) }, { engine: "other" }, { model: "--x" }, { panel: { name: "x" } }]) expect((await panelDraftRequest("POST", "application/json", { path: dir, ask: "x", ...bad }, ctx())).status).toBe(400);
  });

  test("IDE-195 a listed panel says what its file holds now, and a project's who changed it last and when, from the repository", () => {
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "commit.gpgsign=false", ...args], { stdio: "ignore", env: { ...process.env, GIT_AUTHOR_NAME: "Ann\u0007 Lee", GIT_AUTHOR_EMAIL: "ann@example.com", GIT_COMMITTER_NAME: "Ann Lee", GIT_COMMITTER_EMAIL: "ann@example.com" } });
    savePanel({ path: dir, scope: "project", create: true, panel: { ...good, name: "shared" } }, ctx());
    savePanel({ path: dir, scope: "user", create: true, panel: { ...good, name: "own" } }, ctx());
    type Row = { name: string; scope: string; digest?: string; by?: string; when?: string };
    const rows = () => (listPanels(dir, home).body as { panels: Row[] }).panels;
    const before = rows().find((p) => p.name === "shared")!;
    expect(before.digest).toMatch(/^[0-9a-f]{16}$/);
    expect(before.by).toBeUndefined();
    git("init", "-q");
    git("add", ".claude/panels/shared.json");
    git("commit", "-q", "-m", "panel");
    const after = rows().find((p) => p.name === "shared")!;
    // the author's name is text: control characters never reach the list
    expect(after.by).toBe("Ann  Lee");
    expect(Number.isNaN(Date.parse(after.when!))).toBe(false);
    expect(after.digest).toBe(before.digest!);
    // the file changed: another digest; a user's panel has no author
    savePanel({ path: dir, scope: "project", create: false, panel: { ...good, name: "shared", title: "Shared, changed" } }, ctx());
    expect(rows().find((p) => p.name === "shared")!.digest).not.toBe(before.digest!);
    expect(rows().find((p) => p.name === "own")!.by).toBeUndefined();
    deletePanel({ path: dir, scope: "project", name: "shared" }, ctx());
    deletePanel({ path: dir, scope: "user", name: "own" }, ctx());
    rmSync(join(dir, ".git"), { recursive: true, force: true });
  });

  test("IDE-193 an answer with a button that commits and pushes goes back, and is refused when it stays; buttons for commands that look and run are taken", async () => {
    const ask = (words: string) => panelDraftRequest("POST", "application/json", { path: dir, ask: words }, ctx());
    const made = await ask("[[buttons]] Do next");
    expect(made.status).toBe(200);
    expect((made.body as { panel: Panel }).panel.blocks.find((b) => b.type === "buttons")).toMatchObject({ items: ["side.changes", "tests.runAll", "coverage.next"] });
    const never = await ask("[[commit]] Push it");
    expect(never.status).toBe(502);
    expect((never.body as { error: string }).error).toContain("git.commitPush");
    expect(existsSync(file("push-it"))).toBe(false);
  });

  test("IDE-91 an answer with a script and an HTML block goes back once; one that never is a panel is refused; nothing is saved", async () => {
    const ask = (words: string, panel?: unknown) => panelDraftRequest("POST", "application/json", { path: dir, ask: words, ...(panel ? { panel } : {}) }, ctx());
    const made = await ask("[[code]] Reviews");
    expect(made.status).toBe(200);
    const panel = (made.body as { panel: Panel & { script?: string } }).panel;
    expect([panel.name, panel.title, panel.script]).toEqual(["reviews", "Reviews", undefined]);
    expect(existsSync(file("reviews"))).toBe(false);
    const never = await ask("[[never]] x");
    expect(never.status).toBe(502);
    expect((never.body as { error: string }).error).toContain("can't be used as a panel");
    const changed = await ask("Waiting on me", parsePanel(good));
    expect((changed.body as { panel: Panel }).panel.name).toBe("my-day");
    expect((changed.body as { panel: Panel }).panel.blocks[0]).toEqual({ type: "heading", text: "Waiting on me" });
  });

  test("an answer keeps the name of the panel it changes, whatever it says", () => {
    const p = panelFromAnswer(JSON.stringify({ name: "other", title: "T", blocks: good.blocks }), "my-day");
    expect((p as Panel).name).toBe("my-day");
    expect(Array.isArray(panelFromAnswer("sorry, no"))).toBe(true);
  });
});

test("IDE-92 the assistant is given the list of what there is and the ask, never the project's data", () => {
  const p = panelPrompt({ ask: "my open MRs", panel: parsePanel(good) as Panel, again: { text: "{}", problems: ["The panel has no blocks"] } });
  for (const has of ["my open MRs", "git.requests", "tests.results", "The panel has no blocks"]) expect(p).toContain(has);
  for (const s of PANEL_SOURCES) expect(PANEL_FORMAT).toContain(s.id);
  // a prompt is built from the ask and the recipe alone: it takes no rows
  expect(Object.keys({ ask: "", panel: undefined, again: undefined } satisfies Parameters<typeof panelPrompt>[0]).sort()).toEqual(["again", "ask", "panel"]);
});
