/**
 * The title bar's Search and Compare (contracts LOOK-R17, IDE-98): an icon each, what they open right
 * under them, and a link pasted into Compare read against the newest default branch. On the Git panel's
 * fixture with the fake gh; origin's main gets a commit this checkout doesn't have.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/topBar.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { makeGitFixture } from "../../scanner/test/gitFixture.ts";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5623);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
if (outDir) mkdirSync(outDir, { recursive: true });
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-topbar-e2e-")));
const fx = makeGitFixture(join(tmp, "fx"), { template: join(repo, "packages/fixtures/react-app"), bulk: false });
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const origin = git(fx.root, "ls-remote", "--get-url", "origin");
// someone else's work on origin: main one commit ahead of this checkout, and a branch only there
const other = join(tmp, "other");
git(tmp, "clone", "-q", "-b", "main", origin, other);
const commit = (file: string, message: string) => {
  writeFileSync(join(other, file), "export const made = 1;\n");
  git(other, "add", "-A");
  git(other, "-c", "user.name=Eve", "-c", "user.email=eve@example.com", "commit", "-qm", message);
  return git(other, "rev-parse", "HEAD");
};
const newest = commit("src/newest.ts", "newest on main");
git(other, "checkout", "-q", "-b", "feat/only-there");
commit("src/there.ts", "only on origin");
git(other, "push", "-q", "origin", "main", "feat/only-there");
const refs = () => git(fx.root, "for-each-ref");
const before = refs();

const snapshots = join(tmp, "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), fx.root, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_FAKE_HOST: "1", PERVIDERE_FAKE_HOST_FILE: fx.worldFile, PERVIDERE_SNAPSHOTS: snapshots },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
process.on("exit", () => {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server, fx.root);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failures = 0;
const check = (ok: boolean, what: string) => (ok ? console.log(`✓ ${what}`) : (failures++, console.error(`✖ ${what}`)));
const shot = (name: string) => outDir && page.screenshot({ path: join(outDir, `${name}.png`) });
const box = (sel: string) => page.locator(sel).first().evaluate((e) => e.getBoundingClientRect().toJSON() as DOMRect);
const under = async (what: string, icon: string, panel: string) => {
  await page.waitForTimeout(250);
  const [i, p] = [await box(icon), await box(panel)];
  check(p.top >= i.bottom && p.top - i.bottom <= 10 && Math.abs(p.right - i.right) <= 9, `LOOK-R17 ${what} opens right under its icon (top ${Math.round(p.top - i.bottom)} px under, right edges ${Math.round(p.right - i.right)} px apart)`);
};
const search = page.locator("[data-search-button]");
const compare = page.locator("[data-compare-button]");
const picker = page.locator(".pv-quickopen");
const panel = page.getByRole("dialog", { name: "Compare", exact: true });
const field = panel.getByRole("textbox", { name: "Paste a link, or find a pull request or branch" });
const paste = (text: string) =>
  field.evaluate((el, t) => {
    const data = new DataTransfer();
    data.setData("text/plain", t);
    if (el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }))) document.execCommand("insertText", false, t);
  }, text);
const comparison = () => page.evaluate(() => (window as any).__pvCompare?.getState().comparison);
type Read = { label: string; error?: string; snapshot?: { diff: { base: { ref: string; sha: string }; files: { path: string }[] } } };
const read = async (): Promise<Read> => {
  for (let i = 0; i < 150; i++) {
    const c = (await comparison()) as Read | undefined;
    if (c?.error || c?.snapshot) return c;
    await page.waitForTimeout(200);
  }
  throw new Error("the comparison wasn't read in 30 s");
};

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  await compare.waitFor();
  await shot("bar");
  check((await search.innerText()) === "" && (await compare.innerText()) === "", "LOOK-R17 Search and Compare are icons");

  await search.click();
  await under("Search", "[data-search-button]", ".pv-quickopen");
  await shot("search");
  await search.click();
  check(!(await picker.isVisible()), "the icon again shuts it");
  await page.keyboard.press("Control+p");
  await under("Search by its keys", "[data-search-button]", ".pv-quickopen");
  await page.keyboard.press("Escape");

  await compare.click();
  await under("Compare", "[data-compare-button]", '[role="dialog"][aria-label="Compare"]');
  check(await field.evaluate((e) => e === document.activeElement), "IDE-98 the field has the focus");
  await panel.locator(".pv-git-pr").first().waitFor();
  await shot("compare");
  await field.fill("search the");
  check((await panel.locator(".pv-git-pr").count()) > 0, "words still search the list");

  await field.fill("");
  await paste("https://github.com/someone/else/pull/3");
  check((await panel.getByRole("alert").innerText()).includes("github.com/someone/else"), "IDE-98 another repository's link says whose it is, and nothing opens");
  await shot("compare-other-repo");

  const first = panel.locator(".pv-git-pr");
  await field.fill("");
  const number = (await first.first().locator(".pv-git-pr__num").innerText()).slice(1);
  await field.fill(`https://github.com/acme/demo/pull/${number}/files`);
  check((await panel.locator("button.pv-cmplink").innerText()).includes("with the latest main"), "IDE-98 a typed link says what Enter compares");
  await panel.locator("button.pv-cmplink").click({ button: "right" });
  const labels = await page.getByRole("menuitem").allInnerTexts();
  check(["Compare with the latest main", "Open in browser", "Copy link"].every((l) => labels.includes(l)), `the link's own menu (${labels.join(" · ")})`);
  await page.keyboard.press("Escape");
  await shot("compare-link");
  await field.fill("");
  await paste(`https://github.com/acme/demo/pull/${number}/files`);
  const pr = await read();
  check(!pr.error && pr.snapshot!.diff.base.sha === newest, `IDE-98 a pasted request is compared with origin's newest main (${pr.error ?? pr.snapshot!.diff.base.ref})`);
  check(pr.label.startsWith(`#${number} `), `IDE-98 it has the request's number and title (${pr.label})`);
  check(!(await panel.isVisible()), "the dropdown is gone");
  await page.waitForTimeout(600);
  await shot("compared");
  // Compare in the one dialog frame: the number is a link with its menu, the diagram's options over it
  const number12 = page.locator("button.pv-allch__title-n");
  await number12.click({ button: "right" });
  check((await page.getByRole("menuitem").allInnerTexts()).includes("Copy link"), "LOOK-R36 the request's number is a link, with a menu");
  await page.keyboard.press("Escape");
  const [tools, canvas] = await page.evaluate(() => [".pv-allch__tools", ".pv-allch__diagram .react-flow"].map((q) => document.querySelector(q)!.getBoundingClientRect()).map((r) => ({ top: r.top, bottom: r.bottom })));
  check(tools!.bottom <= canvas!.top + 0.5, "LOOK-R36 the diagram's options are in a bar over it, not on it");
  await page.keyboard.press("Escape");
  await page.evaluate(() => (window as any).__pvCompare.setState({ open: false, comparison: undefined, source: "worktree" }));
  // the status bar: right-click it to pick what it shows
  const bar = page.locator(".pv-status");
  await bar.click({ button: "right", position: { x: 700, y: 12 } });
  await page.getByRole("menuitem", { name: /^Scripts/ }).click();
  check((await bar.getByRole("button", { name: /Scripts/ }).count()) === 0, "LOOK-R33 Scripts unticked: gone from the status bar");
  await bar.click({ button: "right", position: { x: 700, y: 12 } });
  await page.getByRole("menuitem", { name: /^Scripts/ }).click();
  check((await bar.getByRole("button", { name: /Scripts/ }).count()) === 1, "LOOK-R33 …and ticked: back");

  await compare.click();
  await paste("https://github.com/acme/demo/tree/feat/only-there");
  const branch = await read();
  check(!branch.error && branch.snapshot!.diff.files.map((f) => f.path).join() === "src/there.ts", `IDE-98 a branch only origin has is compared too (${branch.error ?? branch.label})`);
  check(refs() === before, "GIT-1 the repository's branches are as they were");
} catch (e) {
  check(false, `stopped: ${String(e).slice(0, 600)}`);
  await shot("failure");
}
check(!errors.length, `no page errors ${errors.join(" | ")}`);
await browser.close();
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
