import { flowNeeds, inFlow } from "@pervidere/schema/say";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoopGraph } from "@pervidere/schema";
import { agentFromText } from "../src/agentLibrary.ts";
import { LOOP_FILE_MAX, loopsRequest, parseLoop } from "../src/agentLoops.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "pv-loops-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let proj: string;
let home: string;
let k = 0;
beforeEach(() => {
  proj = join(base, `p${k++}`);
  mkdirSync(proj);
  home = join(base, `h${k}`);
  mkdirSync(home);
});

const graph = (extra: Partial<LoopGraph> = {}): LoopGraph => ({
  version: 1,
  name: "pipe",
  max: 5,
  layout: "LR",
  start: "dev",
  handoff: ".handoff/t",
  nodes: [
    { id: "dev", kind: "agent", label: "dev", agent: "developer", instructions: "Do it\nwell", fresh: true, verdict: { pass: "APPROVED", fail: "NEEDS CHANGES" }, writes: "spec-v{round}.md", x: 0, y: 0 },
    { id: "ok", kind: "human", label: "ok?", instructions: "Approve?", x: 220, y: 0 },
    { id: "check", kind: "script", label: "check", script: "test", x: 440, y: 0 },
    { id: "done", kind: "end", label: "done", x: 660, y: 0 },
  ],
  edges: [
    { id: "e1", from: "dev", to: "ok", when: "always" },
    { id: "e2", from: "ok", to: "dev", when: "fail", max: 2 },
    { id: "e3", from: "ok", to: "check", when: "pass" },
    { id: "e4", from: "check", to: "done", when: "pass" },
  ],
  ...extra,
});
const post = (sub: string, body: unknown, ctx = {}, type = "application/json") => loopsRequest(sub, "POST", new URLSearchParams(), type, body, { home, ...ctx });
const save = (g: unknown, create = true, ctx = {}) => post("/save", { path: proj, create, graph: g }, ctx);
const list = () => loopsRequest("", "GET", new URLSearchParams({ path: proj }), "", undefined, { home }).body as { loops: { name: string; scope?: string; steps?: number; graph?: LoopGraph; invalid?: string }[] };
const err = (a: { body: unknown }) => (a.body as { error: string }).error;

describe("save and list (F2.1)", () => {
  test("the same graph back, canonical JSON with a final newline, steps = non-end nodes", () => {
    expect(save(graph()).status).toBe(200);
    const file = join(proj, ".claude", "loops", "pipe.json");
    const text = readFileSync(file, "utf8");
    expect(text).toBe(`${JSON.stringify(graph(), null, 2)}\n`);
    expect(list().loops).toEqual([{ name: "pipe", scope: "project", steps: 3, graph: graph() }]);
    expect(list().loops[0]!.graph!.edges[1]!.max).toBe(2);
  });
  test("an unknown field is dropped; an empty loop saves", () => {
    expect(save({ ...graph(), extra: 1, nodes: [{ ...graph().nodes[0], evil: true }], edges: [] }).status).toBe(200);
    const text = readFileSync(join(proj, ".claude", "loops", "pipe.json"), "utf8");
    expect(text).not.toContain("extra");
    expect(text).not.toContain("evil");
    expect(save({ ...graph({ name: "empty", start: "", nodes: [], edges: [] }) }).status).toBe(200);
  });
  test("a missing folder is an empty list", () => {
    expect(list()).toEqual({ loops: [] });
  });
});

describe("refusals (F2.2)", () => {
  test("names, type, method, exists, missing, unknown root", () => {
    for (const name of ["../x", "a/b", ".x", "Upper", "a".repeat(65)]) expect(save(graph({ name })).status).toBe(400);
    expect(post("/save", { path: proj, create: true, graph: graph() }, {}, "text/plain").status).toBe(415);
    expect(loopsRequest("/save", "GET", new URLSearchParams(), "", undefined).status).toBe(405);
    expect(loopsRequest("", "POST", new URLSearchParams(), "application/json", {}).status).toBe(405);
    expect(post("/save", undefined).status).toBe(400);
    expect(save(graph()).status).toBe(200);
    expect(save(graph()).status).toBe(409);
    expect(err(save(graph()))).toBe("A flow named pipe already exists");
    expect(save(graph({ name: "gone" }), false).status).toBe(404);
    expect(post("/delete", { path: proj, name: "gone" }).status).toBe(404);
    expect(save(graph({ name: "other" }), true, { knownRoot: () => false }).status).toBe(400);
    expect(existsSync(join(proj, ".claude", "loops", "other.json"))).toBe(false);
    expect(save(graph({ name: "other" }), true, { knownRoot: (r: string) => r === proj }).status).toBe(200);
  });
});

describe("links (F2.3)", () => {
  test(".claude or .claude/loops as a link to an outside folder: refused, nothing written there", () => {
    const outside = join(base, `out${k}`);
    mkdirSync(outside);
    symlinkSync(outside, join(proj, ".claude"));
    expect(save(graph()).status).toBe(400);
    expect(readdirSync(outside)).toEqual([]);
    rmSync(join(proj, ".claude"));
    mkdirSync(join(proj, ".claude"));
    symlinkSync(outside, join(proj, ".claude", "loops"));
    expect(save(graph()).status).toBe(400);
    expect(readdirSync(outside)).toEqual([]);
  });
  test("the target file as a link: refused for save and delete, its target unchanged", () => {
    const outside = join(base, `target${k}.json`);
    writeFileSync(outside, "keep");
    mkdirSync(join(proj, ".claude", "loops"), { recursive: true });
    symlinkSync(outside, join(proj, ".claude", "loops", "pipe.json"));
    expect(save(graph(), false).status).toBe(400);
    expect(save(graph(), true).status).toBe(400);
    expect(post("/delete", { path: proj, name: "pipe" }).status).toBe(400);
    expect(readFileSync(outside, "utf8")).toBe("keep");
  });
});

describe("limits (F2.4)", () => {
  const bad = (g: unknown) => {
    const a = save(g);
    expect(a.status).toBe(400);
    return err(a);
  };
  test("each field broken by one names it", () => {
    const n0 = graph().nodes[0]!;
    expect(bad(graph({ nodes: [{ ...n0, label: "a\u0007b" }, ...graph().nodes.slice(1)] }))).toMatch(/label/);
    expect(bad(graph({ nodes: [{ ...n0, label: "x".repeat(61) }, ...graph().nodes.slice(1)] }))).toMatch(/label/);
    expect(bad(graph({ nodes: [{ ...n0, x: Number.NaN }, ...graph().nodes.slice(1)] }))).toMatch(/x \/ y/);
    expect(bad(graph({ nodes: [{ ...n0, y: 100001 }, ...graph().nodes.slice(1)] }))).toMatch(/x \/ y/);
    expect(bad(graph({ nodes: [{ ...n0, instructions: "x".repeat(8001) } as never, ...graph().nodes.slice(1)] }))).toMatch(/instructions/);
    for (const handoff of ["../x", "/abs", "a/../b"]) expect(bad(graph({ handoff }))).toMatch(/handoff folder/);
    for (const handoff of [".claude", "a/.git", "node_modules/x"]) expect(bad(graph({ handoff }))).toStartWith("The handoff folder can't be inside .git, .claude or node_modules.");
    // Case-insensitive file systems (macOS): .GIT is .git.
    for (const handoff of [".Git", ".GIT/hooks", ".CLAUDE", ".Claude/agents", "Node_Modules", "a/.GiT"]) expect(bad(graph({ handoff }))).toStartWith("The handoff folder can't be inside .git, .claude or node_modules.");
    expect(bad(graph({ nodes: [{ ...n0, writes: "a/b.md" } as never, ...graph().nodes.slice(1)] }))).toMatch(/writes/);
    expect(bad(graph({ nodes: [{ ...n0, verdict: { pass: "done", fail: "NO" } } as never, ...graph().nodes.slice(1)] }))).toMatch(/verdict/);
    expect(bad(graph({ nodes: [{ ...n0, verdict: { pass: "SAME", fail: "SAME" } } as never, ...graph().nodes.slice(1)] }))).toMatch(/verdict/);
    for (const max of [0, 11]) expect(bad(graph({ edges: [{ id: "e1", from: "dev", to: "ok", when: "always", max }] }))).toMatch(/edges\[0\]\.max/);
    expect(bad(graph({ max: 11 }))).toMatch(/max should be/);
    expect(bad(graph({ description: "two\nlines" }))).toMatch(/description/);
    expect(bad(graph({ start: "nope" }))).toMatch(/start/);
    expect(bad(graph({ edges: [{ id: "e1", from: "dev", to: "zz", when: "always" }] }))).toMatch(/edges\[0\]/);
    expect(typeof parseLoop(graph())).toBe("object");
  });
  test("LIB-5 a flow keeps a name in any words beside its ID", () => {
    const title = (t: unknown) => parseLoop({ ...graph(), title: t } as never);
    expect(title(" Ship it, then rest ")).toMatchObject({ name: graph().name, title: "Ship it, then rest" });
    expect(title(graph().name)).not.toHaveProperty("title");
    expect(title("")).not.toHaveProperty("title");
    for (const t of ["a\nb", "x".repeat(81), 3]) expect(title(t)).toMatch(/title should be/);
  });
});

describe("reading (F2.5)", () => {
  test("links and bad names skipped; big files and broken JSON listed as invalid; delete removes one file", () => {
    expect(save(graph()).status).toBe(200);
    const dir = join(proj, ".claude", "loops");
    const outside = join(base, `real${k}.json`);
    writeFileSync(outside, readFileSync(join(dir, "pipe.json")));
    symlinkSync(outside, join(dir, "linked.json"));
    writeFileSync(join(dir, "big.json"), " ".repeat(LOOP_FILE_MAX + 1));
    writeFileSync(join(dir, "Bad_Name.json"), "{}");
    writeFileSync(join(dir, "broken.json"), "{");
    const names = list().loops.map((l) => [l.name, l.invalid ?? "ok"]);
    expect(names).toEqual([
      ["big", "larger than 64 KB"],
      ["broken", "not valid JSON"],
      ["pipe", "ok"],
    ]);
    expect(post("/delete", { path: proj, name: "pipe" }).status).toBe(200);
    expect(existsSync(join(dir, "pipe.json"))).toBe(false);
    expect(existsSync(dir)).toBe(true);
  });
});

describe("code-review fixes", () => {
  test("S1: a loop over 64 KB in UTF-8 (but not in UTF-16 units) is refused, and an oversized file is listed, never invisible", () => {
    const n0 = graph().nodes[0]!;
    const nodes = Array.from({ length: 7 }, (_, i) => ({ ...n0, id: `s${i}`, label: `s${i}`, instructions: "ą".repeat(8000) }));
    const big = graph({ name: "big", start: "s0", nodes, edges: [] } as never);
    const a = save(big);
    expect(a.status).toBe(400);
    expect(err(a)).toBe("The flow is larger than 64 KB");
    expect(list().loops).toEqual([]);
    mkdirSync(join(proj, ".claude", "loops"), { recursive: true });
    writeFileSync(join(proj, ".claude", "loops", "big.json"), "ą".repeat(LOOP_FILE_MAX));
    expect(list().loops).toEqual([{ name: "big", scope: "project", invalid: "larger than 64 KB" }]);
  });
  test("N1: duplicate connection ids are refused", () => {
    const e = graph().edges;
    const a = save(graph({ edges: [e[0]!, { ...e[1]!, id: "e1" }] }));
    expect(a.status).toBe(400);
    expect(err(a)).toBe('edges[1].id: "e1" is used twice');
  });
  test("N3: a control character in instructions gets its own message", () => {
    const n0 = graph().nodes[0]!;
    const a = save(graph({ nodes: [{ ...n0, instructions: "a\x1bb" } as never, ...graph().nodes.slice(1)] }));
    expect(err(a)).toBe(inFlow("nodes[0].instructions", "free of control characters other than tab and newline"));
    const b = save(graph({ nodes: [{ ...n0, instructions: "x".repeat(8001) } as never, ...graph().nodes.slice(1)] }));
    expect(err(b)).toBe(inFlow("nodes[0].instructions", "up to 8000 characters"));
  });
});

describe("the fable model (A35)", () => {
  test("a role with model fable isn't locked", () => {
    expect(agentFromText("---\nmodel: fable\n---\n", "a", "project").locked).toBeUndefined();
  });
});

describe("parallel groups and the loop file version (F1, A9)", () => {
  const grouped = (version: 1 | 2 = 2): LoopGraph =>
    graph({
      version,
      start: "dev",
      nodes: [
        { id: "dev", kind: "agent", label: "dev", agent: "", instructions: "", x: 0, y: 0 },
        { id: "reviews", kind: "parallel", label: "reviews", join: "all", x: 220, y: 0 },
        { id: "r1", kind: "agent", label: "r1", agent: "", instructions: "", readOnly: true, group: "reviews", x: 12, y: 44 },
        { id: "r2", kind: "agent", label: "r2", agent: "", instructions: "", writes: "r2.md", group: "reviews", x: 12, y: 128 },
        { id: "done", kind: "end", label: "done", x: 440, y: 0 },
      ],
      edges: [
        { id: "e1", from: "dev", to: "reviews", when: "always" },
        { id: "e2", from: "reviews", to: "done", when: "always" },
      ],
    });
  test("a version 2 graph with a group saves and lists; steps count branches, not the group", () => {
    expect(save(grouped()).status).toBe(200);
    expect(list().loops).toEqual([{ name: "pipe", scope: "project", steps: 3, graph: grouped() }]);
  });
  test("the version written is the lowest that holds the graph", () => {
    // a v2 graph without a group is written as v1, so older builds keep reading it
    expect(save(graph({ version: 2 } as never)).status).toBe(200);
    expect(JSON.parse(readFileSync(join(proj, ".claude", "loops", "pipe.json"), "utf8")).version).toBe(1);
    // listing never writes: a v2 file on disk is listed as found
    writeFileSync(join(proj, ".claude", "loops", "pipe.json"), JSON.stringify(graph({ version: 2 } as never)));
    expect(list().loops[0]!.graph!.version).toBe(2);
  });
  test("a step with a skill needs version 8, and is saved as it", () => {
    const g = graph();
    const nodes = g.nodes.map((n) => (n.kind === "agent" ? { ...n, skill: "notes" } : n));
    expect(err(save({ ...g, nodes, version: 1 }))).toBe(flowNeeds(8, "a step with a skill"));
    expect(save({ ...g, nodes, version: 8 }).status).toBe(200);
    expect(err(save({ ...g, version: 8, nodes: nodes.map((n) => ({ ...n, ...(n.kind === "agent" ? { skill: "../x" } : {}) })) } as never))).toContain("skill should be a skill's name");
  });
  test("version 1 can't hold a group; a newer version is invalid", () => {
    expect(err(save(grouped(1)))).toBe(flowNeeds(2, "parallel groups"));
    expect(err(save({ ...graph(), version: 13 }))).toBe("made by a newer version of the app");
    expect(save({ ...graph(), version: "2" }).status).toBe(400);
  });
  test("a contracts step: version 4, saved without settings, never the start", () => {
    const g = graph();
    const with4 = { ...g, version: 4, nodes: [...g.nodes, { id: "contracts", kind: "contracts", label: "Contracts", script: "rm", x: 0, y: 0 }] };
    expect(err(save({ ...with4, version: 3 }))).toBe(flowNeeds(4, "a contracts step"));
    expect(err(save({ ...with4, start: "contracts" }))).toStartWith("A flow can't start at its contracts step.");
    expect(save(with4).status).toBe(200);
    expect(list().loops[0]!.graph).toMatchObject({ version: 4 });
    expect(list().loops[0]!.graph!.nodes.at(-1)).toEqual({ id: "contracts", kind: "contracts", label: "Contracts", x: 0, y: 0 });
  });
  test("an event step: version 5, one of the four events, may be the start", () => {
    const g = graph();
    const ev = (on: string, version = 5) => ({ ...g, version, start: "e", nodes: [...g.nodes, { id: "e", kind: "event", label: "Push", on, script: "rm", x: 0, y: 0 }] });
    expect(err(save(ev("push", 4)))).toBe(flowNeeds(5, "an event step"));
    expect(err(save(ev("reboot")))).toBe(`nodes[${g.nodes.length}].on: commit, push, request, merged, ciFailed, feedback, reviewAsked, mainMoved, testsFailed, contractBroken, appError, ticket, schedule, manual, folderAdded, fileAdded, fileChanged, fileOver, importForbidden, ruleLoosened, importCycle, packageAdded, apiChanged`);
    expect(err(save(ev("ciFailed")))).toBe(flowNeeds(6, "this event step"));
    expect(save(ev("push")).status).toBe(200);
    expect(list().loops[0]!.graph!.nodes.at(-1)).toEqual({ id: "e", kind: "event", label: "Push", on: "push", x: 0, y: 0 });
    expect(save({ ...ev("ciFailed", 6), name: "newer" }).status).toBe(200);
  });
  test("IDE-73 a manual start: version 11, beside another start, and nothing leads to it", () => {
    const g = graph();
    const first = g.nodes[0]!.id;
    const man = (over: object = {}) => ({ ...g, version: 11, start: "m", nodes: [...g.nodes, { id: "m", kind: "event", label: "Manual", on: "manual", x: 0, y: 0 }, { id: "c", kind: "event", label: "Commit", on: "commit", x: 0, y: 0 }], edges: [...g.edges, { id: "cm", from: "m", to: first, when: "always" }, { id: "cc", from: "c", to: first, when: "always" }], ...over });
    expect(save(man()).status).toBe(200);
    expect(err(save(man({ version: 10 })))).toBe(flowNeeds(11, "a manual start"));
    expect(err(save(man({ start: first, edges: [...g.edges, { id: "cx", from: first, to: "m", when: "always" }] })))).toStartWith("A schedule, a manual start or an event about files only starts a flow, so no line can lead to it.");
  });
  test("a schedule: version 7, its times checked, nothing leads to it; a time limit; a second start", () => {
    const g = graph();
    const first = g.nodes[0]!.id;
    const at = `nodes[${g.nodes.length}].every`;
    const sch = (every: unknown, over: object = {}) => ({ ...g, version: 7, nodes: [...g.nodes, { id: "s", kind: "event", label: "Schedule", on: "schedule", every, rm: 1, x: 0, y: 0 }], edges: [...g.edges, { id: "cs", from: "s", to: first, when: "always" }], ...over });
    for (const bad of [undefined, { every: "hours", hours: 5 }, { every: "day", at: "24:00" }, { every: "day", at: "9:00" }, { every: "week", at: "09:00" }, { every: "week", day: 7, at: "09:00" }, { every: "month", at: "09:00" }, { every: "day", at: "09:00", missed: "maybe" }]) expect(err(save(sch(bad)))).toStartWith(at);
    expect(err(save({ ...sch({ every: "day", at: "09:00" }), version: 6 }))).toBe(flowNeeds(7, "a schedule or a time limit"));
    expect(err(save(sch({ every: "day", at: "09:00" }, { edges: [...g.edges, { id: "cx", from: first, to: "s", when: "always" }] })))).toStartWith("A schedule, a manual start or an event about files only starts a flow, so no line can lead to it.");
    expect(save(sch({ every: "week", day: 1, at: "09:45", missed: "skip", rm: 1 })).status).toBe(200);
    expect(list().loops[0]!.graph).toMatchObject({ version: 7 });
    expect(list().loops[0]!.graph!.nodes.at(-1)).toEqual({ id: "s", kind: "event", label: "Schedule", on: "schedule", every: { every: "week", day: 1, at: "09:45", missed: "skip" }, x: 0, y: 0 });
    expect(err(save({ ...g, version: 7, name: "long", limit: 3 }))).toBe(inFlow("limit", "minutes, a whole number from 5 to 480"));
    expect(save({ ...g, version: 7, name: "long", limit: 60 }).status).toBe(200);
    // two events that both lead somewhere: an older app would start on one only
    expect(save({ ...sch(undefined), version: 5, name: "two", nodes: [...g.nodes, { id: "s", kind: "event", label: "Push", on: "push", x: 0, y: 0 }] }).status).toBe(200);
    expect(list().loops.find((l) => l.name === "two")!.graph).toMatchObject({ version: 7 });
  });
  test("a notification: version 12, one line, one of four kinds; an empty text can be saved", () => {
    const g = graph();
    const at = `nodes[${g.nodes.length}]`;
    const tell = (over: object = {}, version = 12) => ({ ...g, version, nodes: [...g.nodes, { id: "t", kind: "action", label: "Tell", do: "notify", text: "Done", tone: "done", rm: 1, x: 0, y: 0, ...over }] });
    expect(err(save(tell({}, 11)))).toBe(flowNeeds(12, "a notification"));
    for (const text of [undefined, "a\nb", "x".repeat(201)]) expect(err(save(tell({ text })))).toBe(inFlow(`${at}.text`, "one line, up to 200 characters"));
    expect(err(save(tell({ tone: "loud" })))).toBe(inFlow(`${at}.tone`, "done, info, warning, failed"));
    expect(save(tell()).status).toBe(200);
    expect(list().loops[0]!.graph).toMatchObject({ version: 12 });
    expect(list().loops[0]!.graph!.nodes.at(-1)).toEqual({ id: "t", kind: "action", label: "Tell", do: "notify", text: "Done", tone: "done", x: 0, y: 0 });
    expect(save({ ...tell({ text: "" }), name: "empty" }).status).toBe(200);
  });
  test("an action step: version 5, one of the three", () => {
    const g = graph();
    const ac = (d: string, version = 5) => ({ ...g, version, nodes: [...g.nodes, { id: "a", kind: "action", label: "Push", do: d, force: true, x: 0, y: 0 }] });
    expect(err(save(ac("push", 4)))).toBe(flowNeeds(5, "an action step"));
    expect(err(save(ac("force-push")))).toBe(`nodes[${g.nodes.length}].do: commit, push, request, notify`);
    expect(save(ac("push")).status).toBe(200);
    expect(list().loops[0]!.graph!.nodes.at(-1)).toEqual({ id: "a", kind: "action", label: "Push", do: "push", x: 0, y: 0 });
  });
  test("the structural rules: join, group, at most 4 branches, no connection at a branch, no branch start", () => {
    const g = grouped();
    const node = (i: number, patch: object) => ({ ...g, nodes: g.nodes.map((n, j) => (j === i ? { ...n, ...patch } : n)) });
    expect(err(save(node(1, { join: "most" })))).toBe("nodes[1].join: all or any");
    expect(err(save(node(2, { group: "dev" })))).toContain("isn't a parallel group");
    expect(err(save(node(2, { group: "Bad id" })))).toBe(inFlow("nodes[2].group", "a step id"));
    const five = { ...g, nodes: [...g.nodes, ...[3, 4, 5].map((i) => ({ id: `r${i}`, kind: "agent", label: `r${i}`, agent: "", instructions: "", readOnly: true, group: "reviews", x: 0, y: 0 }))] };
    expect(err(save(five))).toBe("At most 4 steps run in parallel");
    expect(err(save({ ...g, edges: [...g.edges, { id: "e3", from: "r1", to: "done", when: "always" }] }))).toStartWith("A line goes to a step inside a parallel group.");
    expect(err(save({ ...g, start: "r1" }))).toStartWith("A flow can't start at a step inside a parallel group.");
    expect(typeof parseLoop(g)).toBe("object");
  });
  test("version 3: tree only true, only on a branch, never read only; v1/v2 can't hold it; the lowest version is written", () => {
    const g = grouped();
    const withTree = (patch: object, version = 3) => ({ ...g, version, nodes: g.nodes.map((n) => (n.id === "r2" ? { ...n, ...patch } : n)) });
    expect(save(withTree({ tree: true })).status).toBe(200);
    expect(JSON.parse(readFileSync(join(proj, ".claude", "loops", "pipe.json"), "utf8")).version).toBe(3);
    expect(err(save(withTree({ tree: true }, 2)))).toBe(flowNeeds(3, "parallel steps that edit"));
    expect(err(save(withTree({ tree: "yes" })))).toBe(inFlow("nodes[3].tree", "true"));
    expect(err(save(withTree({ tree: true, readOnly: true })))).toContain("read-only");
    expect(err(save({ ...g, version: 3, nodes: g.nodes.map((n) => (n.id === "dev" ? { ...n, tree: true } : n)) }))).toContain("only a step inside a parallel group");
    // clearing the last tree saves version 2 again
    expect(save({ ...g, version: 3 }, false).status).toBe(200);
    expect(JSON.parse(readFileSync(join(proj, ".claude", "loops", "pipe.json"), "utf8")).version).toBe(2);
  });
});

describe("user or project (scope)", () => {
  const userFile = (n = "pipe") => join(home, ".claude", "loops", `${n}.json`);
  const projFile = (n = "pipe") => join(proj, ".claude", "loops", `${n}.json`);
  test("a user loop is saved in ~/.claude/loops and listed after the project's, with its scope", () => {
    expect(post("/save", { path: proj, create: true, scope: "user", graph: graph() }).status).toBe(200);
    expect(existsSync(userFile())).toBe(true);
    expect(existsSync(projFile())).toBe(false);
    expect(save(graph({ name: "local" })).status).toBe(200);
    expect(list().loops.map((l) => [l.name, l.scope])).toEqual([
      ["local", "project"],
      ["pipe", "user"],
    ]);
    // an edit in its scope; the same name may exist in both
    expect(post("/save", { path: proj, create: false, scope: "user", graph: graph({ max: 3 }) }).status).toBe(200);
    expect(JSON.parse(readFileSync(userFile(), "utf8")).max).toBe(3);
    expect(save(graph()).status).toBe(200);
    expect(list().loops.filter((l) => l.name === "pipe").map((l) => l.scope)).toEqual(["project", "user"]);
  });
  test("moving: written in the new place, the old file removed; never over a file there (409)", () => {
    expect(save(graph()).status).toBe(200);
    expect(post("/save", { path: proj, create: false, scope: "user", from: "project", graph: graph({ max: 4 }) }).status).toBe(200);
    expect(existsSync(projFile())).toBe(false);
    expect(JSON.parse(readFileSync(userFile(), "utf8")).max).toBe(4);
    expect(save(graph()).status).toBe(200);
    const r = post("/save", { path: proj, create: false, scope: "user", from: "project", graph: graph() });
    expect(r.status).toBe(409);
    expect(err(r)).toContain("~/.claude");
    expect(existsSync(projFile())).toBe(true);
    // the old file must exist
    expect(post("/save", { path: proj, create: false, scope: "project", from: "user", graph: graph({ name: "nope" }) }).status).toBe(404);
    expect(post("/save", { path: proj, create: true, from: "user", graph: graph() }).status).toBe(400);
    expect(post("/save", { path: proj, create: true, scope: "team", graph: graph() }).status).toBe(400);
  });
  test("delete in its scope", () => {
    expect(post("/save", { path: proj, create: true, scope: "user", graph: graph() }).status).toBe(200);
    expect(post("/delete", { path: proj, name: "pipe" }).status).toBe(404);
    expect(post("/delete", { path: proj, name: "pipe", scope: "user" }).status).toBe(200);
    expect(existsSync(userFile())).toBe(false);
    expect(post("/delete", { path: proj, name: "pipe", scope: "nobody" }).status).toBe(400);
  });
  test("a link inside ~/.claude is refused; a ~/.claude that is a link is followed", () => {
    const real = join(base, `dot${k}`);
    mkdirSync(join(real, "loops"), { recursive: true });
    symlinkSync(real, join(home, ".claude"));
    expect(post("/save", { path: proj, create: true, scope: "user", graph: graph() }).status).toBe(200);
    expect(existsSync(join(real, "loops", "pipe.json"))).toBe(true);
    const outside = join(base, `out${k}`);
    mkdirSync(outside);
    rmSync(join(real, "loops"), { recursive: true });
    symlinkSync(outside, join(real, "loops"));
    expect(post("/save", { path: proj, create: true, scope: "user", graph: graph({ name: "x" }) }).status).toBe(400);
    expect(readdirSync(outside)).toEqual([]);
  });
});
