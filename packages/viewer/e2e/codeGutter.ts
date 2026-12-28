/**
 * The columns left of the code keep their width while a file scrolls (contract LOOK-R9): the fold arrows,
 * the tests' run markers and the coverage strips are only on some lines. Self-contained, against the fake
 * test runner, as coverageLens.ts: its own copy of packages/fixtures/tests-app and dev server on PORT (default 5631).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/codeGutter.ts [outDir]   (KEEP=1 leaves server and folder)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5631);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

// ── Setup ─────────────────────────────────────────────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-gutter-e2e-")));
const proj = join(tmp, "tests-app");
cpSync(join(repo, "packages/fixtures/tests-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
writeFileSync(join(proj, ".gitignore"), ".explorer/\nnode_modules/\n");
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");
// far below, lines with nothing to mark: no fold, no test, no coverage (price.ts is changed, so its lines have the ⚠ too)
const plain = (n: number) => Array.from({ length: n }, (_, i) => `// ${i}`).join("\n");
const P = "packages/shop/src";
for (const f of ["price.ts", "price.test.ts"]) writeFileSync(join(proj, P, f), `${readFileSync(join(proj, P, f), "utf8").replaceAll("\n", f === "price.ts" ? " // x\n" : "\n")}${plain(400)}\n`);
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_FAKE_TESTS: "1", PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_THREADS_DIR: join(tmp, "threads") }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
process.on("exit", () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, project ${proj})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
for (let i = 0; i < 150; i++) {
  try {
    if ((await fetch(`${url}api/agent`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

// ── Browser and helpers ───────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 2 });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const check = (cond: boolean, msg: string, detail?: unknown) => {
  if (!cond) failed++;
  console[cond ? "log" : "error"](`${cond ? "✓" : "✖"} ${msg}${cond || detail === undefined ? "" : ` — got ${JSON.stringify(detail)}`}`);
};
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));

const open = async (file: string) => {
  await page.evaluate((f) => (window as any).__pvCode.openCode({ file: f, line: 1, col: 0 }), file);
  await page.locator(`.pv-codev__code[aria-label="Code of ${file}"] .cm-line`).first().waitFor({ timeout: 8000 });
  await page.waitForTimeout(500);
};
/** Every column's width (by its class) at the top of the file and far below. */
const widths = async () => {
  const out: Record<string, number>[] = [];
  for (const top of [0, 4000]) {
    await page.locator(".cm-scroller").first().evaluate((el, y) => void (el.scrollTop = y), top);
    await page.waitForTimeout(300);
    out.push(
      await page.evaluate(() => {
        const w = (el: Element) => Math.round(el.getBoundingClientRect().width * 100) / 100;
        const box = document.querySelector(".cm-gutters")!;
        return Object.fromEntries([["all", w(box)], ...[...box.children].map((g) => [g.className.replace("cm-gutter ", ""), w(g)])]);
      }),
    );
  }
  await page.locator(".cm-scroller").first().evaluate((el) => void (el.scrollTop = 0));
  await page.waitForTimeout(300);
  return out as [Record<string, number>, Record<string, number>];
};
const steady = async (what: string, ...columns: string[]) => {
  const [top, below] = await widths();
  check(JSON.stringify(top) === JSON.stringify(below) && columns.every((c) => top[c]! > 0), `LOOK-R9 the columns keep their width while scrolling: ${what}`, { top, below });
  return top;
};

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvCode && (window as any).__pvTests?.store.getState().info?.packages.length && (window as any).__pvCoverage, null, { timeout: 30000 });
  await page.evaluate(() => (window as any).__pv.getState().setViewMode("code"));

  await open(`${P}/price.ts`);
  const before = await steady("a file with folds", "cm-foldGutter");
  check(before["cm-pvCovGutter"] === 0 && before["cm-pvRiskGutter"] === 0, "no room is kept for coverage while there is none", before);
  await shot("folds");

  await open(`${P}/price.test.ts`);
  await page.locator(".cm-pvTest").first().waitFor({ timeout: 8000 });
  await steady("a test file", "cm-pvTestGutter");
  await shot("tests");

  await open(`${P}/price.ts`);
  await page.getByRole("toolbar", { name: "Tests for price.ts" }).locator("[data-act=bar-coverage]").click();
  await page.waitForFunction(() => Object.keys((window as any).__pvCoverage.getState().summaries).includes("packages/shop"), null, { timeout: 20000 });
  for (const mode of ["all", "changed"]) {
    await page.evaluate((m) => (window as any).__pvCoverage.setState({ mode: m }), mode);
    await page.locator(mode === "all" ? ".cm-pvCov" : ".cm-pvRisk").first().waitFor({ timeout: 8000 });
    await page.waitForTimeout(500);
    await steady(`coverage, ${mode} lines`, "cm-pvCovGutter", ...(mode === "all" ? [] : ["cm-pvRiskGutter"]));
    await shot(`coverage-${mode}`);
  }
} catch (e) {
  check(false, String(e));
  await shot("failure");
}
check(errors.length === 0, "no page errors", errors);
await browser.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
