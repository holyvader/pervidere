import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { FlowFileHit, FlowFileRule } from "@pervidere/schema";
import { type AgentEvent, agentRunning, parseAgentRequest, runAgent, threadRunning } from "../src/agent.ts";
import { loopVersion, parseLoop } from "../src/agentLoops.ts";
import { fileAction, saveFile } from "../src/codeNav.ts";
import { parseRules } from "../src/flowFileRules.ts";
import { flowFilesRequest, measureText, placeRe, previewRule, rangeHits, takeMark, turnHits } from "../src/flowFiles.ts";
import { createThread, type ThreadsCtx } from "../src/threads.ts";
import { finishThread } from "../src/threadsFinish.ts";

/* A flow's events about files: what an assistant's turn, a commit or a push did (src/flowFiles.ts). */

const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env }).trim();
let tmp: string;
let ctx: ThreadsCtx;
let n = 0;
const put = (r: string, f: string, text: string) => (mkdirSync(dirname(join(r, f)), { recursive: true }), writeFileSync(join(r, f), text));
const lines = (k: number) => "// x\n".repeat(k);
function repo(): string {
  const r = join(tmp, `r${++n}`);
  put(r, "src/a.ts", lines(3));
  put(r, "src/big.ts", lines(20));
  put(r, "src/features/cart/index.ts", lines(1));
  git(r, "init", "-q", "-b", "main");
  git(r, "add", "-A");
  git(r, "commit", "-qm", "init");
  return r;
}
const rule = (on: FlowFileRule["on"], where = "src/**", more: Partial<FlowFileRule> = {}): FlowFileRule => ({ on, where, after: "turn", ...more });
const OVER = rule("fileOver", "src/**", { measure: "lines", limit: 10 });
const ALL = [rule("fileAdded"), rule("fileChanged"), rule("folderAdded", "src/features/*"), OVER];
const found = (hits: FlowFileHit[]) => Object.fromEntries(hits.map((h) => [h.rule.on, h.files.map((f) => f.file)]));
const turn = async (path: string, prompt: string, more: Record<string, unknown> = {}) => {
  const out: AgentEvent[] = [];
  await runAgent({ path, prompt, fileRules: ALL, ...more }, (e) => {
    out.push(e);
    if (e.type === "permission") queueMicrotask(() => void import("../src/agent.ts").then((m) => m.answerPermission(e.id, true)));
  }, { watch: false, threads: ctx });
  return out.flatMap((e) => (e.type === "flow_files" ? e.hits : []));
};

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-flowfiles-")));
  ctx = { threadsRoot: join(tmp, "threads"), dataDir: join(tmp, "data"), running: threadRunning, workingIn: (d) => !!agentRunning(d) };
  process.env.PERVIDERE_FAKE_AGENT = "1";
});
afterAll(() => {
  delete process.env.PERVIDERE_FAKE_AGENT;
  rmSync(tmp, { recursive: true, force: true });
});

test("a place: * is a name, ** any folders, a plain path the file or all in the folder", () => {
  const m = (w: string, f: string, folders = false) => placeRe(w, folders).test(f);
  expect([m("src/*", "src/a.ts"), m("src/*", "src/x/a.ts"), m("src/**", "src/x/a.ts"), m("src/**/*.ts", "src/a.ts"), m("src/**/*.ts", "src/x/y/a.ts"), m("src/**/*.ts", "src/a.tsx")]).toEqual([true, false, true, true, true, false]);
  expect([m("src/lib", "src/lib/x/a.ts"), m("src/lib", "src/library.ts"), m("src/lib", "src/lib/x", true), m("**/*.ts", "a.ts"), m("a.b", "axb")]).toEqual([true, false, false, true, false]);
  for (const where of ["", "/etc/*", "../x", "src//a", "src/", "a\\b"]) expect(typeof parseRules([{ on: "fileAdded", where, after: "turn" }])).toBe("string");
});

test("what is counted: lines, functions with a name, a class's methods, the longest function", () => {
  const src = `export function a() {\n  return [1].map((x) => x);\n}\nconst b = () => {\n  1;\n  2;\n  3;\n};\nclass C {\n  constructor() {}\n  one() {}\n  two = () => 2;\n  field = 3;\n}\nabstract class D { abstract x(): void; y() {} }\n`;
  const m = measureText("x.ts", src);
  expect(m).toMatchObject({ lines: 15, functions: 6, methods: { n: 3, name: "C" }, functionLines: { n: 5, name: "b" } });
  expect(measureText("x.vue", `<template/>\n<script setup lang="ts">\nfunction f() {}\n</script>\n`)).toMatchObject({ lines: 4, functions: 1 });
  expect(measureText("x.md", "a\nb")).toMatchObject({ lines: 2, functions: 0 });
  expect(measureText("x.ts", "function (").functions).toBe(0);
});

describe("an assistant's turn", () => {
  test("IDE-32 what it added, changed and made too big is told once it has finished; a file already over its limit isn't", async () => {
    const r = repo();
    const hits = await turn(r, "[[put src/features/pay/index.ts x]] [[write src/a.ts]] [[write src/big.ts]] [[put src/new.ts x]]");
    expect(found(hits)).toEqual({ fileAdded: ["src/features/pay/index.ts", "src/new.ts"], fileChanged: ["src/a.ts", "src/big.ts"], folderAdded: ["src/features/pay"] });
    // over the limit: with what it was before, once
    writeFileSync(join(r, "src/a.ts"), lines(10));
    const over = (await turn(r, "[[write src/a.ts]]")).find((h) => h.rule.on === "fileOver");
    expect(over?.files).toEqual([{ file: "src/a.ts", before: 10, now: 11 }]);
    expect((await turn(r, "[[write src/a.ts]]")).some((h) => h.rule.on === "fileOver")).toBe(false);
  });
  test("IDE-32 the same with every assistant", async () => {
    for (const engine of ["codex", "gemini"] as const) expect(found(await turn(repo(), "[[put src/new.ts x]] [[write src/a.ts]]", { engine }))).toEqual({ fileAdded: ["src/new.ts"], fileChanged: ["src/a.ts"] });
  });
  test("IDE-32 a turn that failed, one that changed nothing, one with no flow on and one in an isolated thread tell nothing", async () => {
    const r = repo();
    expect(await turn(r, "[[write src/a.ts]] [[fail]]")).toEqual([]);
    expect(await turn(r, "hello")).toEqual([]);
    expect(await turn(r, "[[write src/a.ts]]", { fileRules: undefined })).toEqual([]);
    const t = await createThread(ctx, r, "Apart", true);
    expect(await turn(r, "[[write src/a.ts]]", { thread: t.id })).toEqual([]);
  });
  test("IDE-32 files a command wrote count; those you saved or moved in the app meanwhile, and a checkout's, don't", async () => {
    const r = repo();
    expect(found(await turn(r, "[[shput src/gen.ts made by a command]]"))).toEqual({ fileAdded: ["src/gen.ts"] });
    const mark = await takeMark(r, ALL);
    put(r, "src/cmd.ts", "x");
    expect(saveFile(r, "src/a.ts", "mine").saved).toBe(true);
    expect(fileAction(r, "rename", "src/features/cart", "src/features/basket").ok).toBe(true);
    expect(found(await turnHits(r, mark, ALL, { own: new Set(), ran: true }))).toEqual({ fileAdded: ["src/cmd.ts"] });
    // edited by hand while it only read
    expect(await turnHits(r, mark, ALL, { own: new Set(), ran: false })).toEqual([]);
    // the assistant's own edit counts also when you saved the file too
    expect(found(await turnHits(r, mark, ALL, { own: new Set(["src/a.ts"]), ran: false }))).toEqual({ fileChanged: ["src/a.ts"] });
    git(r, "add", "-A");
    git(r, "commit", "-qm", "two");
    const later = await takeMark(r, ALL);
    git(r, "checkout", "-q", "HEAD~1");
    expect(await turnHits(r, later, ALL, { own: new Set(), ran: true })).toEqual([]);
    // its own commit is no checkout
    const own = await takeMark(r, ALL);
    put(r, "src/c.ts", "x");
    git(r, "add", "-A");
    git(r, "commit", "-qm", "three");
    expect(found(await turnHits(r, own, ALL, { own: new Set(), ran: true }))).toEqual({ fileAdded: ["src/c.ts"] });
  });
  test("a folder with a contract is left out when asked; a folder in a new one is told with it", async () => {
    const r = repo();
    const mark = await takeMark(r, []);
    put(r, "src/features/x/deep/a.ts", "x");
    put(r, "src/features/y/a.ts", "x");
    put(r, "src/features/y/.contracts/behaviour.md", "Y-1 it holds\n");
    const t = { own: new Set(["src/features/x/deep/a.ts", "src/features/y/a.ts", "src/features/y/.contracts/behaviour.md"]), ran: false };
    expect((await turnHits(r, mark, [rule("folderAdded", "src/features/**", { uncovered: true })], t))[0]!.files.map((f) => f.file)).toEqual(["src/features/x"]);
    expect((await turnHits(r, mark, [rule("folderAdded", "src/features/**")], t))[0]!.files.map((f) => f.file)).toEqual(["src/features/x", "src/features/y"]);
  });
});

test("IDE-33 a commit's or a push's files, whoever wrote them, by what they held then", async () => {
  const r = repo();
  const from = git(r, "rev-parse", "HEAD");
  writeFileSync(join(r, "src/a.ts"), lines(12));
  put(r, "src/features/pay/index.ts", "x");
  git(r, "add", "-A");
  git(r, "commit", "-qm", "two");
  const to = git(r, "rev-parse", "HEAD");
  // what isn't committed isn't in it
  writeFileSync(join(r, "src/a.ts"), lines(2));
  const hits = await rangeHits(r, from, to, ALL);
  expect(found(hits)).toEqual({ fileAdded: ["src/features/pay/index.ts"], fileChanged: ["src/a.ts"], folderAdded: ["src/features/pay"], fileOver: ["src/a.ts"] });
  expect(hits.at(-1)!.files[0]).toEqual({ file: "src/a.ts", before: 3, now: 12 });
  // a project that is a folder of the repository: its own files only, by its own paths
  expect(found(await rangeHits(join(r, "src"), from, to, [rule("fileAdded", "**")]))).toEqual({ fileAdded: ["features/pay/index.ts"] });
  expect((await rangeHits(r, undefined, from, [rule("fileAdded")]))[0]!.files).toHaveLength(3);
  // the route; a first push counts from where the branch left main
  git(r, "update-ref", "refs/remotes/origin/main", from);
  const ask = (body: object, sub = "/range") => flowFilesRequest(sub, "POST", "application/json", { path: r, ...body });
  expect((await ask({ onto: "origin/main", to, rules: ALL })).body).toEqual({ hits });
  expect((await ask({ from: "--output=x", to, rules: ALL })).status).toBe(400);
  expect((await ask({ onto: "--x", to, rules: ALL })).status).toBe(400);
  expect((await flowFilesRequest("/range", "POST", "application/json", { path: r, to, rules: ALL }, { knownRoot: () => false })).status).toBe(403);
});

test("what a place holds now, with the files over the limit already", async () => {
  const r = repo();
  expect(await previewRule(r, OVER)).toEqual({ total: 3, files: ["src/a.ts", "src/big.ts", "src/features/cart/index.ts"], over: [{ file: "src/big.ts", now: 20 }] });
  expect(await previewRule(r, rule("folderAdded", "src/features/*"))).toEqual({ total: 1, files: ["src/features/cart"] });
});

test("IDE-34 a copy for a flow after an assistant's work begins with what isn't committed, new files too; its changes go back into it", async () => {
  const r = repo();
  put(r, "src/a.ts", "changed\n");
  put(r, "src/new.ts", "one\n");
  const status = git(r, "status", "--porcelain");
  const t = await createThread(ctx, r, "Refactor", true, true, true);
  expect(readFileSync(join(t.dir!, "src/new.ts"), "utf8")).toBe("one\n");
  expect(readFileSync(join(t.dir!, "src/a.ts"), "utf8")).toBe("changed\n");
  expect(git(r, "status", "--porcelain")).toBe(status);
  put(t.dir!, "src/new.ts", "one\ntwo\n");
  await finishThread(ctx, r, t.id, "apply");
  expect(readFileSync(join(r, "src/new.ts"), "utf8")).toBe("one\ntwo\n");
  expect(readFileSync(join(r, "src/a.ts"), "utf8")).toBe("changed\n");
  // nothing of its own: it goes
  const t2 = await createThread(ctx, r, "Refactor", true, true, true);
  expect(await finishThread(ctx, r, t2.id, "tidy")).not.toHaveProperty("kept");
  expect(existsSync(t2.dir!)).toBe(false);
  // any other thread starts at the last commit
  expect((await createThread(ctx, r, "Mine", true, false, true)).base).toBe(git(r, "rev-parse", "HEAD"));
});

test("the flow's file holds the settings, from version 9, and nothing leads to such an event", () => {
  const g = (files: unknown, version = 9, edges: object[] = [{ id: "e", from: "f", to: "a", when: "always" }]) => ({ version, name: "x", max: 5, layout: "LR", start: "f", nodes: [{ id: "f", kind: "event", on: "fileOver", label: "F", files, x: 0, y: 0 }, { id: "a", kind: "agent", label: "A", agent: "", instructions: "", x: 1, y: 0 }], edges });
  const files = { where: "src/**", after: "turn", measure: "lines", limit: 300 };
  const ok = parseLoop(g(files));
  expect(typeof ok).toBe("object");
  expect(loopVersion(ok as never)).toBe(9);
  expect(parseLoop(g(files, 8))).toContain('"version": 9');
  expect(parseLoop(g({ ...files, limit: 0 }))).toContain("limit");
  expect(parseLoop(g({ ...files, after: "save" }))).toContain("when to look");
  expect(parseLoop(g(files, 9, [{ id: "e", from: "a", to: "f", when: "always" }]))).toContain("only starts");
  expect(parseAgentRequest({ path: "/x", prompt: "x", fileRules: [{ on: "fileAdded", where: "/x", after: "turn" }] })).toHaveProperty("error");
});
