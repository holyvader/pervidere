import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type CheckedLine, contractFolderOf, contractText, type ContractsInfo, idsOfTitle, inheritedLines, parseContract, parseReasons, proofOf, setTags, splitReasons } from "@pervidere/schema/contracts";
import type { TestResult } from "@pervidere/schema/tests";
import { contractsCheck, contractsInfo, importsOf } from "../src/contracts.ts";
import { contractsRequest } from "../src/contractsRoutes.ts";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-contracts-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
/** A copy of the sample shop (packages/fixtures/contracts-app), outside git, with files changed. */
function shop(change: Record<string, (text: string) => string> = {}): string {
  const root = join(tmp, `shop-${++n}`);
  cpSync(join(import.meta.dir, "../../fixtures/contracts-app"), root, { recursive: true });
  for (const [f, fn] of Object.entries(change)) edit(root, f, fn);
  return root;
}
function edit(root: string, file: string, fn: (text: string) => string) {
  const abs = join(root, file);
  mkdirSync(dirname(abs), { recursive: true });
  let text = "";
  try {
    text = readFileSync(abs, "utf8");
  } catch {
    /* a new file */
  }
  const next = fn(text);
  expect(next).not.toBe(text);
  writeFileSync(abs, next);
}
const lineOf = (info: ContractsInfo, id: string): CheckedLine => info.folders.flatMap((f) => f.files.flatMap((c) => c.lines)).find((l) => l.id === id)!;
const broken = (l: CheckedLine) => l.imports!.violations.filter((v) => !v.known).map((v) => `${v.from}:${v.line} -> ${v.to}`);
const messages = (info: ContractsInfo) => info.problems.map((p) => `${p.file}:${p.line} ${p.message}`);

describe("parseContract", () => {
  test("sections, names, wrapped lines, settings, scenarios", () => {
    const c = parseContract(
      `# Processing a payment

A payment can be
processed.

Not the intro.

## Requires
- PAY-1 confirmed: the order is confirmed
PAY-2 the order isn't paid, and no other
  payment for it is running

## Assumes
PAY-A1 the provider keeps numbers
  because: its documentation says so

## Rules
PAY-R1 only the service is used
  outside uses only: \`payment-service.ts\`
  never imports: src/ui, react
  only client.ts imports: @acme/pay
  known: src/a.ts -> src/payments/b.ts
  locked: yes

## Scenario PAY-11 The customer clicks Pay twice
Given an order
  that is confirmed
When they click twice
Then one charge

## Exempt
APP-1 old code,
  moved next month
`,
    );
    expect(c.problems).toEqual([]);
    expect(c.title).toBe("Processing a payment");
    expect(c.intro).toBe("A payment can be processed.");
    expect(c.lines.map((l) => [l.id, l.section, l.name, l.text])).toEqual([
      ["PAY-1", "requires", "confirmed", "the order is confirmed"],
      ["PAY-2", "requires", undefined, "the order isn't paid, and no other payment for it is running"],
      ["PAY-A1", "assumes", undefined, "the provider keeps numbers"],
      ["PAY-R1", "rules", undefined, "only the service is used"],
      ["PAY-11", "scenario", undefined, "The customer clicks Pay twice"],
    ]);
    expect(c.lines[2]!.because).toBe("its documentation says so");
    expect(c.lines[3]).toMatchObject({
      checks: [
        { kind: "outside", files: ["payment-service.ts"] },
        { kind: "never", targets: ["src/ui", "react"] },
        { kind: "only", files: ["client.ts"], targets: ["@acme/pay"] },
      ],
      known: [{ from: "src/a.ts", to: "src/payments/b.ts" }],
      locked: true,
      line: 18,
      endLine: 23,
    });
    expect(c.lines[4]!.steps).toEqual(["Given an order that is confirmed", "When they click twice", "Then one charge"]);
    expect(c.exempt).toEqual([{ id: "APP-1", reason: "old code, moved next month", line: 32 }]);
  });

  test("comments and fenced examples are not contract lines", () => {
    const c = parseContract("# A\n\n## Requires\n<!--\nPAY-1 no\n-->\n```\nPAY-2 no\n```\n<!-- PAY-3 no -->\nPAY-4 yes <!-- why -->\n");
    expect(c.lines.map((l) => [l.id, l.text])).toEqual([["PAY-4", "yes"]]);
    expect(c.problems).toEqual([]);
  });

  test("what can't be read is said, with its line", () => {
    const c = parseContract("# A\n## Requires\nthe order is confirmed\n## Require\nPAY-1 x\n## Scenario no id\n## Rules\nPAY-2 y\n  never import: react\n  known: a b\n");
    expect(c.problems.map((p) => p.line)).toEqual([3, 5, 6, 9, 10]);
    expect(c.problems[1]!.message).toContain("under “Require”");
    expect(c.lines.map((l) => l.id)).toEqual(["PAY-2"]);
  });

  test("the starter reads as an empty contract without problems", async () => {
    const root = shop();
    const r = await contractsRequest("/create", "POST", new URLSearchParams(), "application/json", { path: root, dir: "src/ui" }, { knownRoot: () => true });
    expect(r).toEqual({ status: 200, body: { file: "src/ui/.contracts/contract.md" } });
    const c = parseContract(readFileSync(join(root, "src/ui/.contracts/contract.md"), "utf8"));
    expect([c.title, c.lines, c.problems]).toEqual(["Ui", [], []]);
  });
});

test("idsOfTitle: the IDs a name starts with, whole ones only", () => {
  expect(idsOfTitle("PAY-2 PAY-11 a second click")).toEqual(["PAY-2", "PAY-11"]);
  expect(idsOfTitle("[PAY-A1] trusted")).toEqual(["PAY-A1"]);
  expect(idsOfTitle("PAY-1: PAY, then")).toEqual(["PAY-1"]);
  expect(idsOfTitle("PAY-1x no")).toEqual([]);
  expect(idsOfTitle("PAY-1-2 no")).toEqual([]);
  expect(idsOfTitle("pays PAY-1")).toEqual([]);
});

test("importsOf: imports, re-exports and import() with their lines", () => {
  expect(importsOf("a.tsx", `import type { A } from "./a";\n// import "./no"\nexport * from "./b";\nexport { c } from "./c";\nconst d = () => import("./d");\nimport(x);\nimport(\`./e\`);\n`)).toEqual([
    { specifier: "./a", line: 1, type: true },
    { specifier: "./b", line: 3 },
    { specifier: "./c", line: 4 },
    { specifier: "./d", line: 5 },
    { specifier: "./e", line: 7 },
  ]);
});

describe("the sample shop", () => {
  test("holds as written: no problems, one known violation, tests linked, one scenario open", async () => {
    const info = await contractsInfo(shop());
    expect(messages(info)).toEqual([]);
    expect(info.folders.map((f) => f.dir)).toEqual(["", "src/orders", "src/payments", "src/reports"]);
    expect(info.folders[0]!.concepts).toEqual([{ name: "Left to pay", file: ".contracts/concepts/left-to-pay.md", text: expect.any(String) }]);
    for (const l of info.folders.flatMap((f) => f.files.flatMap((c) => c.lines))) if (l.imports) expect(broken(l)).toEqual([]);
    expect(lineOf(info, "PAY-R1").imports!.violations).toEqual([{ from: "src/reports/daily.ts", line: 3, to: "src/payments/ledger.ts", known: true }]);
    expect(lineOf(info, "PAY-11").tests.map((t) => t.titles)).toEqual([["PAY-2 PAY-11 the customer clicks Pay twice"]]);
    expect(lineOf(info, "PAY-9").tests).toHaveLength(1);
    expect(lineOf(info, "PAY-13").tests).toEqual([]);
  });

  test("a screen that reaches into payments breaks the payments rule, though nobody touched payments", async () => {
    const info = await contractsInfo(shop({ "src/ui/PayButton.tsx": (t) => `import { Ledger } from "../payments/ledger";\n${t}\nexport const l = new Ledger();\n` }));
    expect(broken(lineOf(info, "PAY-R1"))).toEqual(["src/ui/PayButton.tsx:1 -> src/payments/ledger.ts"]);
  });

  test("never / only: a file, a folder and a package", async () => {
    const info = await contractsInfo(
      shop({
        "src/orders/order.ts": (t) => `import { PaymentService } from "../payments/payment-service.ts";\nimport { useState } from "react";\n${t}`,
        "src/money.ts": (t) => `import https from "node:https";\nimport { readFileSync } from "node:fs";\n${t}`,
      }),
    );
    expect(broken(lineOf(info, "ORD-R1"))).toEqual(["src/orders/order.ts:1 -> src/payments/payment-service.ts"]);
    expect(broken(lineOf(info, "APP-R1"))).toEqual(["src/orders/order.ts:2 -> react"]);
    expect(broken(lineOf(info, "PAY-R2"))).toEqual(["src/money.ts:1 -> node:https"]);
    // the reports are exempt from it, src/money.ts isn't
    expect(broken(lineOf(info, "APP-R3"))).toEqual(["src/money.ts:2 -> node:fs"]);
  });

  test("a test may import what app code may not", async () => {
    const info = await contractsInfo(shop({ "src/ui/pay.test.ts": () => `import { Ledger } from "../payments/ledger.ts";\nimport { test } from "bun:test";\ntest("x", () => void new Ledger());\n` }));
    expect(broken(lineOf(info, "PAY-R1"))).toEqual([]);
  });

  test("renaming a test takes its proof away", async () => {
    const info = await contractsInfo(shop({ "src/payments/payment-service.test.ts": (t) => t.replace("PAY-12 the provider", "the provider") }));
    expect(lineOf(info, "PAY-12").tests).toEqual([]);
    expect(proofOf(lineOf(info, "PAY-12"), info, { results: {}, fileResults: {} }).state).toBe("noproof");
  });

  test("levels: the rules above come down, an exemption shows its reason, a locked rule refuses it", async () => {
    const root = shop();
    const down = (i: ContractsInfo, dir: string) => inheritedLines(i.folders, dir).map((x) => [x.line.id, x.exempt]);
    const info = await contractsInfo(root);
    expect(down(info, "src/reports")).toEqual([
      ["APP-R1", undefined],
      ["APP-R2", undefined],
      ["APP-R3", "reports are written to files for the accountant"],
    ]);
    // a service's own lines don't: nothing of payments shows in orders
    expect(down(info, "src/orders").some(([id]) => String(id).startsWith("PAY"))).toBe(false);
    edit(root, ".contracts/rules.md", (t) => `${t.trimEnd()}\n  locked: yes\n`);
    const locked = await contractsInfo(root);
    expect(down(locked, "src/reports")[2]).toEqual(["APP-R3", undefined]);
    expect(broken(lineOf(locked, "APP-R3"))).toEqual(["src/reports/daily.ts:1 -> node:fs"]);
    expect(messages(locked)).toEqual(["src/reports/.contracts/rules.md:4 APP-R3 is locked in .contracts/rules.md, so this exemption doesn't count"]);
  });

  test("a rule that can't be checked is never called checked", async () => {
    const info = await contractsInfo(
      shop({
        "src/orders/.contracts/orders.md": (t) => t.replace("never imports: src/payments", "never imports: src/paymnts"),
        "src/payments/.contracts/rules.md": (t) => t.replace("uses only: payment-service.ts", "uses only: service.ts"),
        ".contracts/rules.md": (t) => t.replace("never imports: node:fs", "never imports: payments"),
      }),
    );
    for (const id of ["ORD-R1", "PAY-R1", "APP-R3"]) expect([id, proofOf(lineOf(info, id), info, { results: {}, fileResults: {} }).state]).toEqual([id, "noproof"]);
    expect(messages(info).join("\n")).toContain("If you mean the folder, write src/payments");
  });

  test("a repeated ID, an exemption without a reason, a known import that's gone", async () => {
    const info = await contractsInfo(
      shop({
        "src/orders/.contracts/orders.md": (t) => `${t}PAY-1 twice\n`,
        "src/reports/.contracts/rules.md": () => "# Reports\n## Exempt\nAPP-R3\nPAY-R1 not above\n",
        "src/reports/daily.ts": (t) => t.replace('import type { Ledger } from "../payments/ledger.ts";', "type Ledger = { payments: any[] };"),
      }),
    );
    expect(messages(info)).toEqual([
      "src/payments/.contracts/processing.md:7 PAY-1 is already used in src/orders/.contracts/orders.md, line 12",
      "src/payments/.contracts/rules.md:5 PAY-R1: src/reports/daily.ts no longer imports src/payments/ledger.ts. Remove its “known:” line",
      "src/reports/.contracts/rules.md:3 The exemption from APP-R3 needs a reason",
      "src/reports/.contracts/rules.md:4 PAY-R1 isn't a rule from a folder above",
    ]);
  });

  test("in a package of a monorepo, paths start at the package and `only` stays in it", async () => {
    const root = join(tmp, "mono");
    cpSync(shop(), join(root, "apps/shop"), { recursive: true });
    mkdirSync(join(root, "apps/other"));
    writeFileSync(join(root, "package.json"), "{}");
    writeFileSync(join(root, "apps/other/package.json"), "{}");
    writeFileSync(join(root, "apps/other/a.ts"), 'import "react";\nimport "node:https";\n');
    const info = await contractsInfo(root);
    expect(messages(info)).toEqual([]);
    for (const l of info.folders.flatMap((f) => f.files.flatMap((c) => c.lines))) if (l.imports) expect([l.id, broken(l)]).toEqual([l.id, []]);
  });
});

describe("a line's state", () => {
  const at = Date.now() + 60_000;
  const result = (info: ContractsInfo, id: string, over: Partial<TestResult> = {}): Record<string, TestResult> => {
    const t = lineOf(info, id).tests[0]!;
    return { [t.id]: { id: t.id, file: t.file, titles: t.titles, status: "passed", run: "r", at, ...over } };
  };
  const state = (info: ContractsInfo, id: string, results: Record<string, TestResult>) => proofOf(lineOf(info, id), info, { results, fileResults: {} });

  test("not run, tested, broken, out of date, assumed, checked, known", async () => {
    const root = shop();
    const info = await contractsInfo(root);
    expect(state(info, "PAY-11", {}).state).toBe("notrun");
    expect(state(info, "PAY-11", result(info, "PAY-11")).state).toBe("tested");
    const bad = state(info, "PAY-11", result(info, "PAY-11", { status: "failed", errors: [{ message: "2 charges", frames: [{ file: "src/payments/payment-service.test.ts", line: 33, own: true }] }] }));
    expect(bad).toMatchObject({ state: "broken", tests: [{ state: "failed", message: "2 charges", failedLine: 33 }] });
    expect(state(info, "PAY-11", result(info, "PAY-11", { status: "skipped" })).state).toBe("notrun");
    expect(state(info, "PAY-A1", {}).state).toBe("assumed");
    expect(state(info, "APP-R1", {}).state).toBe("checked");
    expect(state(info, "PAY-R1", {}).state).toBe("known");
    // money.ts is two imports away from the test: a change there makes its pass old
    utimesSync(join(root, "src/money.ts"), new Date(at + 1000), new Date(at + 1000));
    const later = await contractsInfo(root);
    expect(state(later, "PAY-11", result(later, "PAY-11")).state).toBe("outdated");
  });

  test("each case of a test.each counts, and one failing case breaks the line", async () => {
    const info = await contractsInfo(shop());
    const t = lineOf(info, "PAY-3").tests[0]!;
    const cases = (last: TestResult["status"]) => Object.fromEntries([100, 249.99, 250.01].map((v, i) => [`c${i}`, { id: `c${i}`, file: t.file, titles: [`PAY-3 paying ${v} PLN of 250 is refused`], status: i === 2 ? last : ("passed" as const), run: "r", at }]));
    expect(state(info, "PAY-3", cases("passed")).state).toBe("tested");
    expect(state(info, "PAY-3", cases("failed")).state).toBe("broken");
  });

  test("a test file that doesn't load breaks its lines", async () => {
    const info = await contractsInfo(shop());
    const file = lineOf(info, "PAY-11").tests[0]!.file;
    expect(proofOf(lineOf(info, "PAY-11"), info, { results: {}, fileResults: { [file]: { file, status: "failed", run: "r", at, errors: [{ message: "Cannot find module", frames: [] }] } } })).toMatchObject({ state: "broken", tests: [{ message: "Cannot find module" }] });
  });
});

describe("/api/contracts", () => {
  const ask = (sub: string, method: string, body: unknown, ok = true) => contractsRequest(sub, method, new URLSearchParams(method === "GET" ? { path: String(body) } : {}), "application/json", body, { knownRoot: () => ok });

  test("the gates", async () => {
    expect((await ask("", "POST", {})).status).toBe(405);
    expect((await ask("/nope", "POST", {})).status).toBe(404);
    expect((await ask("/known", "GET", "/x")).status).toBe(405);
    expect((await contractsRequest("/known", "POST", new URLSearchParams(), "text/plain", {}, { knownRoot: () => true })).status).toBe(415);
    expect((await ask("/known", "POST", undefined)).status).toBe(400);
    expect((await ask("", "GET", tmp, false)).status).toBe(403);
  });

  test("known: writes the new violations under the rule, once", async () => {
    const file = "src/payments/.contracts/rules.md";
    const root = shop({ "src/ui/PayButton.tsx": (t) => `import "../payments/ledger.ts";\n${t}` });
    for (let i = 0; i < 2; i++) {
      const r = await ask("/known", "POST", { path: root, file, id: "PAY-R1" });
      expect(r.status).toBe(200);
      expect(broken(lineOf(r.body as ContractsInfo, "PAY-R1"))).toEqual([]);
    }
    expect(readFileSync(join(root, file), "utf8")).toContain("  known: src/reports/daily.ts -> src/payments/ledger.ts\n  known: src/ui/PayButton.tsx -> src/payments/ledger.ts\nPAY-R2");
    expect((await ask("/known", "POST", { path: root, file: "package.json", id: "PAY-R1" })).status).toBe(400);
  });

  test("create: only a folder of the project, never over a contract", async () => {
    const root = shop();
    symlinkSync(tmpdir(), join(root, "out"));
    for (const dir of ["../x", "/etc", "nope", "package.json", "out", "src/orders/.contracts"]) expect([dir, (await ask("/create", "POST", { path: root, dir })).status]).toEqual([dir, 400]);
    const file = join(root, "src/ui/.contracts/contract.md");
    await ask("/create", "POST", { path: root, dir: "src/ui" });
    writeFileSync(file, "# Mine\n");
    expect((await ask("/create", "POST", { path: root, dir: "src/ui" })).status).toBe(200);
    expect(readFileSync(file, "utf8")).toBe("# Mine\n");
  });
});

describe("a check of an AI's turn", () => {
  const post = (root: string, sub: string, body: Record<string, unknown>) => contractsRequest(sub, "POST", new URLSearchParams(), "application/json", { path: root, ...body }, { knownRoot: (d) => d === root });
  const RULES = "src/payments/.contracts/rules.md";

  test("held texts count, not the ones on disk: a rule taken out still breaks", async () => {
    const root = shop();
    const before = await contractsCheck(root);
    expect(Object.keys(before.texts)).toContain(RULES);
    expect(Object.keys(before.texts).some((f) => f.includes("/concepts/"))).toBe(false);
    edit(root, RULES, () => "# Nothing to see\n");
    edit(root, "src/ui/PayButton.tsx", (t) => `import { Ledger } from "../payments/ledger.ts";\n${t}`);
    expect(lineOf((await contractsCheck(root)).info, "PAY-R1")).toBeUndefined();
    const r = await post(root, "/check", { texts: before.texts });
    const after = r.body as Awaited<ReturnType<typeof contractsCheck>>;
    expect(broken(lineOf(after.info, "PAY-R1"))).toEqual(["src/ui/PayButton.tsx:1 -> src/payments/ledger.ts"]);
    expect(after.texts[RULES]).toBe("# Nothing to see\n");
    expect(after.stamp).not.toBe(before.stamp);
  });

  test("a new contract doesn't count, a deleted one still does", async () => {
    const root = shop();
    const { texts } = await contractsCheck(root);
    edit(root, "src/ui/.contracts/new.md", () => "# UI\n\n## Exempt\nAPP-R1 because I say so\n");
    rmSync(join(root, "src/payments/.contracts"), { recursive: true });
    const { info } = await contractsCheck(root, undefined, texts);
    expect(info.folders.map((f) => f.dir)).not.toContain("src/ui");
    expect(lineOf(info, "PAY-11")).toBeDefined();
  });

  test("the stamp and the tests' own times move with the files", async () => {
    const root = shop();
    const a = await contractsCheck(root);
    expect((await contractsCheck(root)).stamp).toBe(a.stamp);
    utimesSync(join(root, "src/payments/ledger.ts"), new Date(), new Date(Date.now() + 5000));
    const b = await contractsCheck(root);
    expect(b.stamp).not.toBe(a.stamp);
    expect(b.testsAt).toEqual(a.testsAt);
    expect(b.info.changedAt["src/payments/payment-service.test.ts"]).not.toBe(a.info.changedAt["src/payments/payment-service.test.ts"]);
  });

  test("restore: puts it back, deletes a new one, leaves one changed since", async () => {
    const root = shop();
    const was = readFileSync(join(root, RULES), "utf8");
    edit(root, RULES, () => "x");
    expect((await post(root, "/restore", { file: RULES, text: was, now: "y" })).status).toBe(409);
    expect((await post(root, "/restore", { file: RULES, text: was, now: "x" })).status).toBe(200);
    expect(readFileSync(join(root, RULES), "utf8")).toBe(was);
    rmSync(join(root, "src/payments/.contracts"), { recursive: true });
    expect((await post(root, "/restore", { file: RULES, text: was, now: null })).status).toBe(200);
    expect(readFileSync(join(root, RULES), "utf8")).toBe(was);
    expect((await post(root, "/restore", { file: RULES, text: null, now: was })).status).toBe(200);
    expect(() => readFileSync(join(root, RULES))).toThrow();
  });

  test("only contract files of the project are written or taken", async () => {
    const root = shop();
    const out = realpathSync(mkdtempSync(join(tmp, "out-")));
    mkdirSync(join(root, "src/link"));
    symlinkSync(out, join(root, "src/link/.contracts"));
    for (const file of ["src/money.ts", "../.contracts/a.md", "/tmp/.contracts/a.md", ".contracts/concepts/left-to-pay.md", "src/link/.contracts/a.md", 3]) expect([file, (await post(root, "/restore", { file, text: "x", now: null })).status]).toEqual([file, 400]);
    for (const texts of [[], { "src/money.ts": "x" }, { "a/.contracts/b.md": 1 }]) expect((await post(root, "/check", { texts })).status).toBe(400);
  });

  test("what an AI reads: the folder's lines and the rules from above, nothing of its neighbours", async () => {
    const { folders } = await contractsInfo(shop());
    const { text, lines } = contractText(folders, "src/payments");
    expect(text).toContain("Scenario PAY-11 The customer clicks Pay twice\n  Given order");
    expect(text).toContain("- PAY-R1 the rest of the app uses only the payment service\n  Other folders import only payment-service.ts");
    expect(text).toContain("APP-R1");
    expect(text).not.toContain("ORD-1 ");
    expect(text).not.toContain("known:");
    expect(lines).toBe(text.match(/^(?:- [A-Z]+-|Scenario )/gm)!.length);
    expect(contractFolderOf(folders, "src/payments/deep/x.ts")?.dir).toBe("src/payments");
    expect(contractFolderOf(folders, "src/money.ts")?.dir).toBe("");
  });
});

describe("how, why and tickets", () => {
  test("any line has them; how and why go on in the next lines, and a scenario's steps after them stay steps", () => {
    const c = parseContract("# A\n\n## Ensures\nPAY-1 it is\n  paid\n  how: when the provider\n    confirms\n  because: a declined card\n    was paid\n  tickets: SHOP-214, #45, https://acme.dev/i/7\n  ticket: #45\nPAY-2 next\n\n## Scenario PAY-3 Twice\nGiven a\n  because: they did\n    it often\nThen b\n  c\ntickets: acme/shop#9");
    expect(c.problems).toEqual([]);
    expect(c.lines[0]).toMatchObject({ text: "it is paid", how: "when the provider confirms", because: "a declined card was paid", tickets: ["SHOP-214", "#45", "https://acme.dev/i/7"] });
    expect(c.lines[1]).toEqual({ id: "PAY-2", section: "ensures", text: "next", line: 12, endLine: 12 });
    expect(c.lines[2]).toMatchObject({ because: "they did it often", steps: ["Given a", "Then b c"], tickets: ["acme/shop#9"] });
  });
  test("what isn't a ticket, and why: instead of because:, are said", () => {
    const c = parseContract("# A\n## Always\nPAY-1 x\n  tickets: SHOP-1, soon\n  why: y");
    expect(c.lines[0]!.tickets).toBeUndefined();
    expect(c.problems.map((p) => p.message)).toEqual([expect.stringContaining("“soon” isn't one"), expect.stringContaining("“because:”")]);
  });
  test("a concept's text comes along, without its title", async () => {
    const info = await contractsInfo(shop());
    expect(info.folders.find((f) => !f.dir)!.concepts[0]).toMatchObject({ name: "Left to pay", text: expect.stringMatching(/^The order's total/) });
  });
});

describe("reasons in a file of their own", () => {
  const WHY = "src/payments/.contracts/why/processing.md";
  const FILE = "src/payments/.contracts/processing.md";
  test("paragraphs, lists and tickets are read; a heading without an ID is said", () => {
    const { reasons, problems } = parseReasons("# Why\nfree text\n## PAY-3 the amount\nOne\ntwo.\n\nThen:\n- a\n- b\ntickets: #4, SHOP-1\n## Later\nx\n## PAY-4\ntickets: soon");
    expect(reasons).toEqual([{ id: "PAY-3", text: "the amount", line: 3, because: "One two.\n\nThen:\n- a\n- b", tickets: ["#4", "SHOP-1"] }, { id: "PAY-4", line: 13 }]);
    expect(problems.map((p) => p.line)).toEqual([11, 14]);
  });
  test("a line has the reason from the file beside its contract", async () => {
    const l = lineOf(await contractsInfo(shop()), "PAY-3");
    expect(l).toMatchObject({ why: { file: WHY, line: 3 }, tickets: ["SHOP-214", "#45"], because: expect.stringContaining("both were right then.\n\nWe thought") });
  });
  test("IDE-46 a reason left over from a line that is gone, or that says something else now, is said where it stands", async () => {
    const other = await contractsInfo(shop({ [FILE]: (t) => t.replace("the amount equals what is left to pay", "the amount is at most what is left to pay") }));
    expect(messages(other)).toEqual([expect.stringMatching(/why\/processing\.md:3 PAY-3 says something else now/)]);
    const twice = await contractsInfo(shop({ [WHY]: (t) => `${t}\n## PAY-99 gone\nx\n## PAY-3\ny\n` }));
    expect(messages(twice)).toEqual([expect.stringContaining("PAY-99 isn't a line"), expect.stringContaining("PAY-3 has its reason in")]);
  });
  test("IDE-47 moving them keeps every word, what is there already, how, assumptions and the rest of the contract", async () => {
    const root = shop({ [FILE]: (t) => t.replace("PAY-1 confirmed: the order is confirmed\n", "PAY-1 confirmed: the order is confirmed\n  how: by the shop\n  because: drafts were\n    paid\n  tickets: SHOP-9\n").replace("And both requests return the same payment\n", "And both requests return the same payment\n  because: people click twice\n") });
    const ctx = { knownRoot: () => true };
    const move = () => contractsRequest("/reasons", "POST", new URLSearchParams(), "application/json", { path: root, file: FILE }, ctx);
    const before = await contractsInfo(root);
    const was = readFileSync(join(root, WHY), "utf8");
    const r = await move();
    expect(r.status).toBe(200);
    const told = (i: ContractsInfo) => i.folders.flatMap((f) => f.files.flatMap((c) => c.lines.map((l) => [l.id, l.text, l.how, l.because, l.tickets, l.steps])));
    const after = await contractsInfo(root);
    expect(told(after)).toEqual(told(before));
    expect(messages(after)).toEqual([]);
    const why = readFileSync(join(root, WHY), "utf8");
    expect(why.startsWith(was.trimEnd())).toBe(true);
    expect(why).toContain("## PAY-1 the order is confirmed\ndrafts were paid\ntickets: SHOP-9\n\n## PAY-11 The customer clicks Pay twice\npeople click twice\n");
    const contract = readFileSync(join(root, FILE), "utf8");
    expect(contract).toContain("  how: by the shop\nPAY-2");
    expect(contract).toContain("because: the provider's documentation says so");
    expect(contract).not.toMatch(/drafts were|SHOP-9|click twice\n/);
    // nothing left to move
    await move();
    expect(readFileSync(join(root, WHY), "utf8")).toBe(why);
    expect((await contractsRequest("/reasons", "POST", new URLSearchParams(), "application/json", { path: root, file: WHY }, ctx)).status).toBe(400);
  });
  test("a reason already in the file stays, and the one under the line stays too", () => {
    expect(splitReasons("# A\n## Always\nPAY-1 x\n  because: new", "# Why\n\n## PAY-1 x\nold\n")).toBeUndefined();
  });
  test("IDE-10 a changed file of reasons is a contract's edit: it's among the texts a turn is compared by", async () => {
    expect(Object.keys((await contractsCheck(shop())).texts)).toContain(WHY);
  });
});

describe("tags", () => {
  const C = "# Pay\n\nIntro.\n\n## Always\nPAY-1 a line\n  that goes on\n  how: so\nPAY-2 another\n\n## Scenario PAY-3 Twice\nWhen a\nThen b\n";
  test("a contract's and a line's; # and capitals don't make another; the intro stays", () => {
    const c = parseContract("# Pay\ntags: #Payments, payments, money in\nIntro.\n\n## Always\nPAY-1 a line\n  tags: refunds\nPAY-2 b\n\n## Scenario PAY-3 Twice\nWhen a\ntags: races\nThen b\n");
    expect(c.problems).toEqual([]);
    expect([c.tags, c.intro]).toEqual([["Payments", "money in"], "Intro."]);
    expect(c.lines.map((l) => l.tags)).toEqual([["refunds"], undefined, ["races"]]);
    expect(c.lines[2]!.steps).toEqual(["When a", "Then b"]);
    expect(parseContract("# Pay\ntags:\n").problems[0]!.message).toContain("words to group by");
  });
  test("writing them changes nothing else, and taking them off puts the file back", () => {
    for (const text of [C, C.replaceAll("\n", "\r\n"), C.trimEnd()])
      for (const line of [undefined, 6, 9, 11]) {
        const on = setTags(text, line, ["x", "y z"])!;
        const c = parseContract(on);
        expect(c.problems).toEqual([]);
        expect(line ? c.lines.find((l) => l.tags)?.id : c.tags && "contract").toBe(line ? { 6: "PAY-1", 9: "PAY-2", 11: "PAY-3" }[line]! : "contract");
        expect(line ? c.lines.find((l) => l.tags)!.tags : c.tags).toEqual(["x", "y z"]);
        const again = parseContract(setTags(on, line && c.lines.find((l) => l.tags)!.line, ["q"])!);
        expect(line ? again.lines.find((l) => l.tags)!.tags : again.tags).toEqual(["q"]);
        expect(setTags(on, line && c.lines.find((l) => l.tags)!.line, [])).toBe(text);
      }
    expect(setTags(C, 7, ["x"])).toBeUndefined();
  });
  test("the route writes only a contract's, and says what can't be a tag", async () => {
    const root = shop();
    const file = "src/payments/.contracts/processing.md";
    const post = (b: object) => contractsRequest("/tags", "POST", new URLSearchParams(), "application/json", { path: root, ...b }, { knownRoot: () => true });
    const read = () => readFileSync(join(root, file), "utf8");
    const was = read();
    expect((await post({ file: "src/payments/ledger.ts", tags: ["x"] })).status).toBe(400);
    expect((await post({ file: "src/payments/.contracts/why/processing.md", tags: ["x"] })).status).toBe(400);
    expect((await post({ file, tags: ["a,b"] })).status).toBe(400);
    expect((await post({ file, tags: ["x"], id: "PAY-99" })).status).toBe(409);
    expect(read()).toBe(was);
    const r = await post({ file, tags: ["money"], id: "PAY-3", line: 1 });
    const now = (r.body as ContractsInfo).folders.find((f) => f.dir === "src/payments")!.files.find((f) => f.file === file)!;
    expect([now.tags, now.lines.find((l) => l.id === "PAY-3")!.tags]).toEqual([["payments"], ["money"]]);
    await post({ file, tags: [], id: "PAY-3" });
    expect(read()).toBe(was);
  });
  test("IDE-51 an assistant isn't sent them", async () => {
    const { folders } = await contractsInfo(shop());
    expect(folders.find((x) => x.dir === "src/payments")!.files.every((f) => f.tags?.includes("payments"))).toBe(true);
    const { text } = contractText(folders, "src/payments");
    expect(text).toContain("PAY-9");
    expect(text).not.toMatch(/tags:|refunds$/m);
  });
});
