import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { FlowFileHit, FlowFileRule } from "@pervidere/schema";
import { type AgentEvent, runAgent } from "../src/agent.ts";
import { cyclesIn, loosenedRules, newCycles } from "../src/architecture.ts";
import { contractsRequest } from "../src/contractsRoutes.ts";
import { flowFilesRequest, previewRule, rangeHits, stillThere, takeMark, turnHits } from "../src/flowFiles.ts";
import { loopVersion, parseLoop } from "../src/agentLoops.ts";

/* A flow's events about the import rules (src/architecture.ts), on a copy of the sample shop. */

setDefaultTimeout(30_000);

const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env }).trim();
let tmp: string;
let n = 0;
const put = (r: string, f: string, text: string) => (mkdirSync(dirname(join(r, f)), { recursive: true }), writeFileSync(join(r, f), text));
const edit = (r: string, f: string, a: string, b: string) => {
  const t = readFileSync(join(r, f), "utf8");
  expect(t).toContain(a);
  writeFileSync(join(r, f), t.replace(a, b));
};
function shop(): string {
  const r = join(tmp, `s${++n}`);
  cpSync(join(import.meta.dir, "../../fixtures/contracts-app"), r, { recursive: true });
  git(r, "init", "-q", "-b", "main");
  git(r, "add", "-A");
  git(r, "commit", "-qm", "init");
  return r;
}
const rule = (on: FlowFileRule["on"], more: Partial<FlowFileRule> = {}): FlowFileRule => ({ on, where: "**", after: "turn", ...more });
const BOTH = [rule("importForbidden"), rule("ruleLoosened")];
const flat = (hits: FlowFileHit[]) => hits.flatMap((h) => h.files.map((f) => (h.rule.on === "ruleLoosened" ? `${f.rule}: ${f.note}` : `${f.rule} ${f.file}:${f.line} -> ${f.to}`)));
const RAN = { own: new Set<string>(), ran: true };
const ORDERS = "src/orders/.contracts/orders.md";

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-arch-")));
  process.env.PERVIDERE_FAKE_AGENT = "1";
});
afterAll(() => {
  delete process.env.PERVIDERE_FAKE_AGENT;
  rmSync(tmp, { recursive: true, force: true });
});

describe("a forbidden import", () => {
  test("IDE-36 told with its line and rule when it is new; what was there before isn't, nor a file outside the place or the chosen rules", async () => {
    const r = shop();
    put(r, "src/orders/old.ts", `import "../payments/payment-service";\n`);
    const mark = await takeMark(r, BOTH);
    put(r, "src/orders/new.ts", `// x\nimport { a } from "../payments/payment-service";\n`);
    put(r, "src/orders/old.ts", `import "../payments/payment-service";\nexport const b = 1;\n`);
    const hits = await turnHits(r, mark, BOTH, RAN);
    const id = hits[0]!.files[0]!.rule!;
    expect(flat(hits)).toEqual([`${id} src/orders/new.ts:2 -> src/payments/payment-service.ts`]);
    expect(hits[0]!.files[0]).toMatchObject({ source: ORDERS });
    expect(await turnHits(r, mark, [rule("importForbidden", { where: "src/ui/**" }), rule("importForbidden", { rules: ["XX-1"] })], RAN)).toEqual([]);
    expect(flat(await turnHits(r, mark, [rule("importForbidden", { rules: [id] })], RAN))).toHaveLength(1);
    // still there; then put right
    expect(flat(await stillThere(r, hits))).toEqual(flat(hits));
    put(r, "src/orders/new.ts", "export {};\n");
    expect(await stillThere(r, hits)).toEqual([]);
  });
  test("IDE-36 the rule removed in the same change doesn't hide it, and an import that moved with its file isn't new", async () => {
    const r = shop();
    put(r, "src/orders/old.ts", `import "../payments/payment-service";\n`);
    const mark = await takeMark(r, BOTH);
    rmSync(join(r, "src/orders/old.ts"));
    put(r, "src/orders/moved.ts", `import "../payments/payment-service";\n`);
    expect(await turnHits(r, mark, BOTH, RAN)).toEqual([]);
    put(r, "src/ui/x.ts", `import "node:fs";\n`);
    rmSync(join(r, ".contracts/rules.md"));
    const said = flat(await turnHits(r, mark, BOTH, RAN));
    expect(said.some((s) => s.endsWith("src/ui/x.ts:1 -> node:fs"))).toBe(true);
    expect(said.filter((s) => s.endsWith("the rule is gone")).length).toBeGreaterThan(1);
  });
  test("IDE-36 with every assistant, at the end of a turn that ended well", async () => {
    for (const engine of ["claude", "codex", "gemini"] as const) {
      const r = shop();
      const out: AgentEvent[] = [];
      await runAgent({ path: r, engine, prompt: `[[put src/orders/new.ts import "../payments/payment-service";]]`, fileRules: BOTH }, (e) => out.push(e), { watch: false });
      expect(flat(out.flatMap((e) => (e.type === "flow_files" ? e.hits : [])))).toHaveLength(1);
    }
  });
  test("IDE-36 in a commit: by the rules of the commit before it, also when it isn't on disk any more", async () => {
    const r = shop();
    const from = git(r, "rev-parse", "HEAD");
    put(r, "src/payments/extra.ts", "export {};\n");
    put(r, "src/orders/new.ts", `import "../payments/extra";\n`);
    writeFileSync(join(r, ORDERS), "# Orders\n");
    git(r, "add", "-A");
    git(r, "commit", "-qm", "two");
    const to = git(r, "rev-parse", "HEAD");
    rmSync(join(r, "src/payments/extra.ts"));
    rmSync(join(r, "src/orders/new.ts"));
    const said = flat(await rangeHits(r, from, to, BOTH));
    expect(said.filter((s) => s.includes("src/orders/new.ts:1 -> src/payments/extra.ts"))).toHaveLength(2);
    expect(said.some((s) => s.endsWith("the rule is gone"))).toBe(true);
    // back again: nothing new
    expect(flat(await rangeHits(r, to, from, BOTH))).toEqual([]);
  });
});

describe("a loosened rule", () => {
  const say = (a: string, b: string, more: Record<string, string> = {}) => loosenedRules({ "src/pay/.contracts/c.md": `# Pay\n\n## Rules\n${a}` }, { "src/pay/.contracts/c.md": `# Pay\n\n## Rules\n${b}`, ...more }).map((x) => `${x.rule}: ${x.note}`);
  const NEVER = "PAY-R1 no cart\n  never imports: src/cart, react\n";
  test("IDE-37 fewer things forbidden, more files allowed, an exception, a narrower place", () => {
    expect(say(NEVER, NEVER)).toEqual([]);
    expect(say(NEVER, "PAY-R1 other words\n  never imports: react, src/cart, zod\n")).toEqual([]);
    expect(say(NEVER, "PAY-R1 no cart\n  never imports: src, react\n")).toEqual([]);
    expect(say(NEVER, "PAY-R1 no cart\n  never imports: src/cart\n")).toEqual(["PAY-R1: no longer forbids react"]);
    expect(say(NEVER, "PAY-R1 no cart\n")).toEqual(["PAY-R1: the rule is gone"]);
    expect(say(NEVER, `${NEVER}  known: a.ts -> src/cart/x.ts\n`)).toEqual(["PAY-R1: accepts a.ts -> src/cart/x.ts as known"]);
    expect(say(`${NEVER}  locked: yes\n`, NEVER)).toEqual(["PAY-R1: folders below may exempt themselves now"]);
    const only = (f: string, t = "stripe") => `PAY-R2 one client\n  only ${f} imports: ${t}\n`;
    expect(say(only("client.ts"), only("client.ts, other.ts"))).toEqual(["PAY-R2: other.ts may import stripe now"]);
    expect(say(only("client.ts"), only("client.ts", "zod"))).toEqual(["PAY-R2: any file may import stripe now"]);
    const outside = (f: string) => `PAY-R3 the service\n  outside uses only: ${f}\n`;
    expect(say(outside("a.ts"), outside("a.ts, b.ts"))).toEqual(["PAY-R3: other folders may use b.ts now"]);
    expect(say(outside("a.ts, b.ts"), outside("a.ts"))).toEqual([]);
    expect(say(NEVER, "", { "src/pay/in/.contracts/c.md": `# In\n\n## Rules\n${NEVER}` })).toEqual(["PAY-R1: it is about src/pay/in now, not src/pay"]);
    expect(say(NEVER, "", { "src/.contracts/c.md": `# All\n\n## Rules\n${NEVER}` })).toEqual([]);
    expect(say(NEVER, NEVER, { "src/pay/in/.contracts/c.md": "# In\n\n## Exempt\nPAY-R1 a reason\n" })).toEqual(["PAY-R1: src/pay/in is exempt from it now"]);
  });
  test("IDE-37 a contract you changed yourself meanwhile isn't told; one put back since isn't either", async () => {
    const r = shop();
    const mark = await takeMark(r, BOTH);
    const was = readFileSync(join(r, ORDERS), "utf8");
    edit(r, ORDERS, "never imports: src/payments", "never imports: src/ui");
    const hits = await turnHits(r, mark, BOTH, RAN);
    expect(flat(hits)[0]).toContain("no longer forbids src/payments");
    expect(await stillThere(r, hits)).toHaveLength(1);
    writeFileSync(join(r, ORDERS), was);
    expect(await stillThere(r, hits)).toEqual([]);
    // through the app: by hand
    const ask = (sub: string, body: object) => contractsRequest(sub, "POST", new URLSearchParams(), "application/json", { path: r, ...body }, { knownRoot: () => true });
    expect((await ask("/restore", { file: ORDERS, text: "# Orders\n", now: was })).status).toBe(200);
    expect(await turnHits(r, mark, BOTH, RAN)).toEqual([]);
  });
});

describe("circles", () => {
  const FILES = rule("importCycle");
  const FOLDERS = rule("importCycle", { folders: true });
  const E = (s: string) => s.split(" ").map((x) => ({ from: x.split(">")[0]!, to: x.split(">")[1]!, specifier: x, line: 1 }));
  test("IDE-39 only one a change closed: not one that was there, nor a longer way round in it", () => {
    const mine = new Set(["a", "b", "c"]);
    expect(newCycles(E("a>b b>c"), E("a>b b>c c>a"), mine, false).map((c) => c.cycle)).toEqual([["a", "b", "c", "a"]]);
    expect(newCycles(E("a>b b>a"), E("a>b b>a"), mine, false)).toEqual([]);
    expect(newCycles(E("a>b b>c c>a"), E("a>b b>c c>a a>c"), mine, false)).toEqual([]);
    // somebody else's import closed it
    expect(newCycles(E("a>b"), E("a>b b>a"), new Set(["x"]), false)).toEqual([]);
    expect(cyclesIn(E("a>b b>a b>c c>d d>b x>a"), false)).toEqual([["a", "b", "a"], ["b", "c", "d", "b"]]);
    // folders: one inside another is the same place
    expect(cyclesIn(E("p/a>q/b q/c>p/d p/a>p/in/x p/in/x>p/a"), true)).toEqual([["p", "q", "p"]]);
  });
  test("IDE-39 in a turn and in a commit, with the line that closed it; types only don't", async () => {
    const r = shop();
    put(r, "src/m/a.ts", `import "../n/b";\n`);
    put(r, "src/n/b.ts", "export const b = 1;\n");
    put(r, "src/n/c.ts", "export const c = 1;\n");
    git(r, "add", "-A");
    git(r, "commit", "-qm", "two");
    const from = git(r, "rev-parse", "HEAD");
    const rules = [FILES, FOLDERS];
    const mark = await takeMark(r, rules);
    put(r, "src/n/b.ts", `import type { A } from "../m/a";\nexport const b = 1;\n`);
    expect(await turnHits(r, mark, rules, RAN)).toEqual([]);
    put(r, "src/n/c.ts", `// x\nimport "../m/a";\n`);
    const folders = await turnHits(r, mark, rules, RAN);
    expect(folders.map((h) => h.files.map((f) => f.cycle))).toEqual([[["src/n", "src/m", "src/n"]]]);
    put(r, "src/n/b.ts", `import "../m/a";\nexport const b = 1;\n`);
    const both = await turnHits(r, mark, rules, RAN);
    expect(both[0]!.files).toEqual([{ file: "src/n/b.ts", line: 1, to: "src/m/a.ts", cycle: ["src/n/b.ts", "src/m/a.ts", "src/n/b.ts"] }]);
    expect(await stillThere(r, both)).toEqual(both);
    git(r, "add", "-A");
    git(r, "commit", "-qm", "three");
    const to = git(r, "rev-parse", "HEAD");
    // what is on disk since doesn't matter
    put(r, "src/m/a.ts", "export {};\n");
    expect(await stillThere(r, both)).toEqual([]);
    expect((await rangeHits(r, from, to, rules)).map((h) => h.files[0]!.cycle)).toEqual(both.map((h) => h.files[0]!.cycle));
    expect((await previewRule(r, FILES)).cycles).toEqual([]);
    expect(await rangeHits(r, to, from, rules)).toEqual([]);
  });
});

test("IDE-40 a package a package.json didn't list; the project's own and, unless asked, devDependencies don't count", async () => {
  const r = shop();
  const rules = [rule("packageAdded"), rule("packageAdded", { dev: true })];
  const json = JSON.parse(readFileSync(join(r, "package.json"), "utf8")) as { dependencies?: object; devDependencies?: object };
  const from = git(r, "rev-parse", "HEAD");
  const mark = await takeMark(r, rules);
  const write = (more: object) => put(r, "package.json", JSON.stringify({ ...json, ...more }));
  write({ version: "9.9.9" });
  expect(await turnHits(r, mark, rules, RAN)).toEqual([]);
  write({ dependencies: { ...json.dependencies, "left-pad": "^1.0.0", mine: "workspace:*" }, devDependencies: { ...json.devDependencies, tiny: "2" } });
  const hits = await turnHits(r, mark, rules, RAN);
  expect(hits.map((h) => h.files.map((f) => `${f.to} ${f.note}`))).toEqual([["left-pad ^1.0.0"], ["left-pad ^1.0.0", "tiny devDependencies 2"]]);
  git(r, "commit", "-qam", "two");
  expect(await rangeHits(r, from, git(r, "rev-parse", "HEAD"), rules)).toEqual(hits);
  expect(await stillThere(r, hits)).toEqual(hits);
  write({});
  expect(await stillThere(r, hits)).toEqual([]);
  expect((await previewRule(r, rules[0]!)).packages).toHaveLength(1);
});

test("IDE-41 a limit on imports: how many files one imports, and how many import it, also when only the others changed", async () => {
  const r = shop();
  for (const f of ["a", "b"]) put(r, `src/m/${f}.ts`, `import "./hub";\n`);
  put(r, "src/m/hub.ts", "export {};\n");
  put(r, "src/m/c.ts", "export {};\n");
  const limit = (measure: "imports" | "importedBy", n: number) => rule("fileOver", { where: "src/m/**", measure, limit: n });
  const rules = [limit("importedBy", 2), limit("imports", 1)];
  const mark = await takeMark(r, rules);
  put(r, "src/m/c.ts", `import "./hub";\nimport type { X } from "./a";\nimport "react";\n`);
  const hits = await turnHits(r, mark, rules, RAN);
  expect(hits.map((h) => h.files)).toEqual([[{ file: "src/m/hub.ts", before: 2, now: 3 }], [{ file: "src/m/c.ts", before: 0, now: 2 }]]);
  expect(await stillThere(r, hits)).toEqual(hits);
  expect((await previewRule(r, rules[0]!)).over).toEqual([{ file: "src/m/hub.ts", now: 3 }]);
});

test("IDE-38 a rule added from the editor: its two lines in the folder's contract, and nothing when it can't be checked", async () => {
  const r = shop();
  const add = (body: object) => contractsRequest("/rule", "POST", new URLSearchParams(), "application/json", { path: r, ...body }, { knownRoot: () => true });
  const was = readFileSync(join(r, ORDERS), "utf8");
  const a = await add({ dir: "src/orders", kind: "never", targets: "src/reports", text: "orders don't know the reports" });
  expect(a.status).toBe(200);
  const { id, file } = a.body as { id: string; file: string };
  expect(file).toBe(ORDERS);
  expect(readFileSync(join(r, ORDERS), "utf8")).toContain(`${id} orders don't know the reports\n  never imports: src/reports\n`);
  expect(was).not.toContain(id);
  // a folder with none gets one
  const b = await add({ dir: "src/ui", kind: "outside", files: "Button.tsx", text: "x" });
  const made = b.status === 200;
  expect(existsSync(join(r, "src/ui/.contracts/contract.md"))).toBe(made);
  for (const bad of [{ dir: "src/none", kind: "never", targets: "react", text: "x" }, { dir: "src/orders", kind: "never", targets: "src/nowhere/at-all", text: "x" }, { dir: "src/orders", kind: "never", targets: "", text: "x" }, { dir: "src/orders", kind: "never", targets: "react\n## Exempt", text: "x" }, { dir: "../x", kind: "never", targets: "react", text: "x" }]) {
    const before = readFileSync(join(r, ORDERS), "utf8");
    expect((await add(bad)).status).toBe(400);
    expect(readFileSync(join(r, ORDERS), "utf8")).toBe(before);
  }
  const p = await previewRule(r, rule("importForbidden"));
  expect(p.rules!.map((x) => x.id)).toContain(id);
});

test("the flow's file holds them from version 10; what is asked again is checked", async () => {
  const g = (files: object, version = 10) => ({ version, name: "x", max: 5, layout: "LR", start: "f", nodes: [{ id: "f", kind: "event", on: "importForbidden", label: "F", files, x: 0, y: 0 }], edges: [] });
  const ok = parseLoop(g({ where: "**", after: "turn", rules: ["PAY-R1"] }));
  expect(ok).toMatchObject({ nodes: [{ files: { rules: ["PAY-R1"] } }] });
  expect(loopVersion(ok as never)).toBe(10);
  expect(parseLoop(g({ where: "**", after: "turn" }, 9))).toContain('"version": 10');
  expect(parseLoop(g({ where: "**", after: "turn", rules: [] }))).toContain("at least one rule");
  const still = (hits: unknown) => flowFilesRequest("/still", "POST", "application/json", { path: tmp, hits });
  expect((await still([{ rule: rule("importForbidden"), files: [{ file: "../x" }] }])).status).toBe(400);
  expect((await still([{ rule: { on: "x" }, files: [] }])).status).toBe(400);
});
