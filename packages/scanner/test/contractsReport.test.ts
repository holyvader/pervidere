import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contractsInfo } from "../src/contracts.ts";
import { contractsReport, findingLine, sinceBase, toReview } from "../src/contractsReport.ts";

/* Contracts in a pull request (bun run contracts): what fails it, and what a person must agree with. */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-contracts-report-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
function shop(): string {
  const root = join(tmp, `shop-${++n}`);
  cpSync(join(import.meta.dir, "../../fixtures/contracts-app"), root, { recursive: true });
  return root;
}
const edit = (root: string, file: string, fn: (t: string) => string) => writeFileSync(join(root, file), fn(readFileSync(join(root, file), "utf8")));
const ids = async (root: string, skip: string[] = []) => contractsReport(await contractsInfo(root), skip).errors.map((e) => `${e.file} ${e.text.split(" ")[0]}`);

describe("contractsReport", () => {
  test("a rule and a scenario nothing proves fail; an assumption doesn't, a proven line doesn't", async () => {
    const e = await ids(shop());
    expect(e.some((x) => x.endsWith(" PAY-13"))).toBe(true);
    expect(e.some((x) => x.endsWith(" APP-R2"))).toBe(true);
    expect(e.some((x) => /PAY-A1|PAY-11|ORD-R1/.test(x))).toBe(false);
  });

  test("an import that breaks a rule is named where it is; one recorded as known isn't", async () => {
    const root = shop();
    edit(root, "src/ui/PayButton.tsx", (t) => `import { Ledger } from "../payments/ledger";\n${t}\nexport const l = new Ledger();\n`);
    const r = contractsReport(await contractsInfo(root));
    const bad = r.errors.filter((x) => x.file === "src/ui/PayButton.tsx");
    expect(bad.map((x) => x.line)).toContain(1);
    expect(bad[0]!.text).toContain("this imports src/payments/ledger.ts");
    expect(r.errors.some((x) => x.file === "src/reports/daily.ts")).toBe(false);
  });

  test("a renamed or skipped test leaves its line without proof", async () => {
    const root = shop();
    const T = "src/payments/payment-service.test.ts";
    edit(root, T, (t) => t.replace("PAY-12 ", ""));
    expect(await ids(root)).toContain("src/payments/.contracts/processing.md PAY-12");
  });

  test("a contract that can't be read right fails; a folder left out says nothing", async () => {
    const root = shop();
    edit(root, "src/orders/.contracts/orders.md", (t) => t.replace("never imports: src/payments", "never imports: src/paymnts"));
    expect((await ids(root)).filter((x) => x.startsWith("src/orders/"))).not.toEqual([]);
    expect((await ids(root, ["src/orders"])).filter((x) => x.startsWith("src/orders/"))).toEqual([]);
  });
});

test("toReview: contracts written, changed or deleted, and changed tests behind a line", () => {
  const r = toReview({ "a/.contracts/a.md": "1", "b/.contracts/b.md": "1", "s/.contracts/s.md": "1" }, { "a/.contracts/a.md": "2", "c/.contracts/c.md": "1" }, ["x.test.ts", "y.ts"], ["x.test.ts", "z.test.ts"], ["s"]);
  expect(r.map((x) => [x.file, x.text.split(".")[0]])).toEqual([
    ["a/.contracts/a.md", "A contract changed"],
    ["b/.contracts/b.md", "A contract was deleted"],
    ["c/.contracts/c.md", "A new contract"],
    ["x.test.ts", "Tests that prove a contract changed"],
  ]);
});

test("findingLine: an annotation on GitHub, whose text can't start another command", () => {
  expect(findingLine("error", { file: "a.ts", line: 3, text: "X" }, false)).toBe("✖ a.ts:3  X");
  expect(findingLine("error", { file: "a,b:c.ts", line: 3, text: "50%\n::set-env::x" }, true)).toBe("::error file=a%2Cb%3Ac.ts,line=3::50%25%0A::set-env::x");
});

test("sinceBase and the command: a broken import fails, a changed contract is pointed out", () => {
  const root = shop();
  const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const git = (...a: string[]) => execFileSync("git", ["-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", ...a], { cwd: root, env: ENV, encoding: "utf8" });
  // lines the sample leaves without proof
  edit(root, "src/payments/.contracts/processing.md", (t) => t.slice(0, t.indexOf("## Scenario PAY-13")).trimEnd() + "\n");
  edit(root, ".contracts/rules.md", (t) => t.replace(/^.*APP-R2.*\n(  .*\n)*/m, ""));
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "base");
  const run = (...a: string[]) => spawnSync("bun", [join(import.meta.dir, "../src/contractsCli.ts"), root, "--no-tests", ...a], { encoding: "utf8", env: { ...ENV, GITHUB_ACTIONS: "" } });
  const good = run("--base", "main");
  expect([good.status, good.stdout.trim().split("\n").at(-1)]).toEqual([0, expect.stringContaining("✓ The contracts hold")]);
  git("switch", "-qc", "work");
  edit(root, "src/orders/.contracts/orders.md", (t) => `${t.trimEnd()}\n`.replace(/^# .*/m, "# Orders, again"));
  edit(root, "src/ui/PayButton.tsx", (t) => `import { Ledger } from "../payments/ledger";\n${t}\nexport const l = new Ledger();\n`);
  git("commit", "-qam", "work");
  expect(sinceBase(root, "main").changed.sort()).toEqual(["src/orders/.contracts/orders.md", "src/ui/PayButton.tsx"]);
  const bad = run("--base", "main");
  expect(bad.status).toBe(1);
  expect(bad.stdout).toContain("✖ src/ui/PayButton.tsx:1");
  expect(bad.stdout).toContain("! src/orders/.contracts/orders.md  A contract changed");
  const none = join(tmp, "none");
  cpSync(join(root, "src/ui"), none, { recursive: true });
  expect(spawnSync("bun", [join(import.meta.dir, "../src/contractsCli.ts"), none, "--no-tests"], { encoding: "utf8" }).status).toBe(1);
}, 60_000);
