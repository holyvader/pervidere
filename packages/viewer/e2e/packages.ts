/**
 * Outdated packages, end to end, in Chromium against the Vite dev server on PORT (default 5631): a git
 * copy of the next-app fixture whose pnpm-lock.yaml moved on since its install, with a subfolder that
 * installs by itself. The `pnpm` on the server's PATH is a stand-in that writes the lockfile's versions
 * to node_modules (no network). Steps: the status bar's chip and list, their right-click menus (mouse
 * and ⇧F10), the Welcome step, the suggestion under a script that failed because of them, installing (a failure, one folder,
 * all), a package.json edited on disk, Settings › Project.
 * Stops the server it started (its process group). KEEP=1 leaves server and folder.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun run e2e:packages [outDir]   (in packages/viewer)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";
import { fixtureLogin, sessionFetch, signIn, trustWhenAsked } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5631);
const devPort = port + 100;
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-packages-e2e-")));
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: gitEnv, stdio: "ignore" });
const app = join(tmp, "web-app");
cpSync(join(repo, "packages/fixtures/next-app"), app, { recursive: true });
const write = (file: string, text: string) => (mkdirSync(join(app, file, ".."), { recursive: true }), writeFileSync(join(app, file), text));
const put = (dir: string, versions: Record<string, string>) => Object.entries(versions).forEach(([name, version]) => write(join(dir, "node_modules", name, "package.json"), JSON.stringify({ name, version })));
const lock = (versions: Record<string, string>, specs: Record<string, string>) =>
  `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n${Object.entries(versions).map(([n, v]) => `      ${n}:\n        specifier: ${specs[n]}\n        version: ${v}\n`).join("")}\npackages:\n`;
const deps = { next: "^15.1.0", react: "^19.0.0", zod: "^3.0.0" };
write("package.json", JSON.stringify({ name: "web-app", version: "3.0.0", scripts: { dev: "node dev-server.cjs", report: "node report.cjs", broken: "node broken.cjs" }, dependencies: deps }, null, 2));
write("pnpm-lock.yaml", lock({ next: "15.3.0", react: "19.1.0", zod: "3.24.0" }, deps));
put("", { next: "15.1.0", react: "19.0.0", zod: "3.24.0" });
write("tools/package.json", JSON.stringify({ name: "tools", dependencies: { tsx: "^4.0.0" } }, null, 2));
write("tools/pnpm-lock.yaml", lock({ tsx: "4.20.0" }, { tsx: "^4.0.0" }));
put("tools", { tsx: "4.1.0" });
write("dev-server.cjs", `require("http").createServer((q, r) => (r.setHeader("content-type", "text/html"), r.end("<h1>web-app</h1>"))).listen(${devPort}, () => console.log("ready on http://localhost:${devPort}/ with react", require("./node_modules/react/package.json").version));\n`);
write("report.cjs", `const { version } = require("./node_modules/react/package.json");\nif (version !== "19.1.0") throw new Error("Cannot find module 'react/compiler-runtime'");\nconsole.log("report with react", version);\n`);
write("broken.cjs", `console.error("the database is down");\nprocess.exit(1);\n`);
write(".gitignore", "node_modules\n");
// the stand-in: `pnpm install` puts the lockfile's versions in place (fails once when told to), `pnpm run x` runs the script
mkdirSync(join(tmp, "bin"));
writeFileSync(
  join(tmp, "bin/pnpm"),
  `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
if (process.argv[2] === "run") return require("child_process").spawn("sh", ["-c", JSON.parse(fs.readFileSync("package.json", "utf8")).scripts[process.argv[3]]], { stdio: "inherit" }).on("exit", (c) => process.exit(c ?? 1));
console.log("Lockfile is up to date, resolution step is skipped");
setTimeout(() => {
  if (fs.existsSync(${JSON.stringify(join(tmp, "fail"))})) return fs.rmSync(${JSON.stringify(join(tmp, "fail"))}), console.log("ERR_PNPM_FETCH_404  no such version"), process.exit(1);
  for (const m of fs.readFileSync("pnpm-lock.yaml", "utf8").matchAll(/^ {6}(\\S+):\\n.*\\n {8}version: (.*)$/gm)) {
    fs.mkdirSync(path.join("node_modules", m[1]), { recursive: true });
    fs.writeFileSync(path.join("node_modules", m[1], "package.json"), JSON.stringify({ name: m[1], version: m[2] }));
  }
  console.log("Done in 1.2s");
}, 1200);
`,
);
// a login shell that keeps this PATH (the server asks it for the user's)
writeFileSync(join(tmp, "bin/shell"), `#!/bin/sh\n[ "$1" = -ilc ] && exec /bin/sh -c "$2"\nexec /bin/sh "$@"\n`);
for (const f of ["pnpm", "shell"]) chmodSync(join(tmp, "bin", f), 0o755);
git(app, "init", "-q", "-b", "main");
git(app, "add", ".");
git(app, "commit", "-qm", "first");
const snapshots = join(tmp, "snapshots");
mkdirSync(snapshots, { recursive: true });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), app, "--no-types", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...gitEnv, HOME: tmp, SHELL: join(tmp, "bin/shell"), PATH: `${join(tmp, "bin")}:${process.env.PATH}`, PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_FAKE_AGENT: "1" },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
process.on("exit", () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, folder ${tmp})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server, app);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1500, height: 950 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
await trustWhenAsked(page);
page.setDefaultTimeout(6000);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const check = (cond: boolean, what: string, got?: unknown) => {
  if (cond) return console.log(`✓ ${what}`);
  failed++;
  console.error(`✖ ${what}${got === undefined ? "" : `: ${JSON.stringify(got)}`}`);
};
const shot = async (name: string) => {
  if (!outDir) return;
  mkdirSync(outDir, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(outDir, `${name}.png`) });
};
const menu = page.locator("[role=menu]").last();
async function menuOf(target: Locator, how: "mouse" | "keyboard" = "mouse", at?: { x: number; y: number }): Promise<string[]> {
  if (how === "mouse") await target.click({ button: "right", position: at });
  else {
    await target.focus();
    await page.keyboard.press("Shift+F10");
  }
  await menu.waitFor({ state: "visible", timeout: 3000 });
  return (await menu.locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim().split("\n")[0]!.trim());
}
const closeMenu = async () => {
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
};
const has = (got: string[], ...want: string[]) => want.every((w) => got.includes(w));
const installed = (path: string) => (JSON.parse(readFileSync(join(app, path, "package.json"), "utf8")) as { version: string }).version;
const chip = page.locator(".pv-status__warnings");
const list = page.locator(".pv-warnings__packages");
const chipSays = (text: string | RegExp, timeout = 8000) => page.locator(".pv-status__warnings", { hasText: text }).waitFor({ timeout }).then(() => true, () => false);
const palette = async (text: string) => {
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type(text);
  await page.waitForTimeout(250);
  await page.keyboard.press("Enter");
};

try {
  await page.goto(url);
  await page.getByRole("tab", { name: /^Explorer/ }).waitFor({ timeout: 20000 });
  check(await chipSays("3 packages to install"), "the status bar says how many packages to install", await chip.allInnerTexts());

  // ── the list ─────────────────────────────────────────────────────────────────────────────────
  let m = await menuOf(chip);
  check(has(m, "Show the packages", "Open in Welcome", "Install all", "Install in", "Check again", "Copy the list", "Ask Claude what changed", "Dismiss until they change"), "the chip's menu", m);
  await closeMenu();
  await chip.click();
  await list.waitFor({ timeout: 5000 });
  const text = await list.innerText();
  check(text.includes("3 packages in 2 folders differ from what is installed") && text.includes("The lockfiles changed since the last install") && /next\s+15\.1\.0\s+→\s+15\.3\.0/.test(text) && /tsx\s+4\.1\.0\s+→\s+4\.20\.0/.test(text) && !text.includes("zod"), "the list: each folder's packages, what is installed and what is asked for", text);
  await shot("1-list");
  m = await menuOf(list.getByRole("button", { name: /^react/ }));
  check(has(m, "Go to its line in package.json", "Open pnpm-lock.yaml", "Install here", "Copy name and version", "Ask Claude about this update"), "a package's menu", m);
  await closeMenu();
  if (!(await list.isVisible())) await chip.click();
  m = await menuOf(list.locator(".pv-packages__folder").nth(1), "keyboard");
  check(has(m, "Open package.json", "Install here", "Copy the command", "Ignore this folder"), "a folder's menu from the keyboard (⇧F10)", m);
  await closeMenu();
  if (!(await list.isVisible())) await chip.click();
  await list.getByRole("button", { name: /^react/ }).click();
  await page.getByRole("tab", { name: /package\.json/ }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(600);
  const line = await page.evaluate(() => {
    const s = (window as unknown as { __pvEditor?: { state: { selection: { main: { head: number } }; doc: { lineAt: (n: number) => { text: string } } } } }).__pvEditor?.state;
    return s ? s.doc.lineAt(s.selection.main.head).text : "";
  });
  check(line.includes('"react"'), "a package opens its line in package.json", line);

  // ── a script and its packages ────────────────────────────────────────────────────────────────
  const card = page.locator(".pv-packages__failure");
  const scripts = page.locator(".pv-scripts");
  await palette("Run Script: dev");
  await page.locator(".pv-scripts", { hasText: "with react 19.0.0" }).waitFor({ timeout: 10000 });
  check(!(await card.isVisible()) && installed("node_modules/react") === "19.0.0", "dev starts at once with outdated packages: no question, nothing installed");
  await palette("Run Script: broken");
  await page.locator(".pv-scripts", { hasText: "the database is down" }).waitFor({ timeout: 10000 });
  await scripts.getByText(/failed · exit 1/).waitFor({ timeout: 5000 });
  await page.waitForTimeout(1200);
  check(!(await card.isVisible()), "a script that failed for something else: no suggestion");
  await palette("Run Script: report");
  await card.waitFor({ timeout: 10000 });
  check((await card.innerText()).includes("report failed because react is 19.0.0 and should be 19.1.0") && (await scripts.innerText()).includes("react/compiler-runtime"), "one that failed because of an outdated package: why, over its output", await card.innerText());
  await shot("2-failure");
  m = await menuOf(card, "mouse", { x: 8, y: 6 });
  check(has(m, "Install and run again", "Package settings…", "Copy the reason", "Copy the list", "Not now"), "the suggestion's menu", m);
  await closeMenu();
  m = await menuOf(card, "keyboard");
  check(has(m, "Install and run again"), "and from the keyboard (⇧F10)", m);
  await closeMenu();
  await card.getByRole("button", { name: "Not now" }).click();
  await card.waitFor({ state: "hidden" });
  check((await scripts.innerText()).includes("react/compiler-runtime"), "Not now: the suggestion goes, the output stays");

  // ── Welcome ──────────────────────────────────────────────────────────────────────────────────
  await page.keyboard.press("Escape");
  await palette("Help: Welcome");
  const step = page.locator('[data-step="install"]');
  await step.waitFor({ timeout: 5000 });
  check((await step.innerText()).includes("Update packages") && (await page.locator(".pv-welcome__packages").innerText()).includes("tools"), "Welcome's install step is Update packages, with the list under it", await step.innerText());
  m = await menuOf(step);
  check(has(m, "Install all", "Install in", "Check again", "Skip this step", "Package settings…"), "the step's menu", m);
  await closeMenu();
  await shot("3-welcome");

  // ── installing ───────────────────────────────────────────────────────────────────────────────
  writeFileSync(join(tmp, "fail"), "");
  await chip.click();
  await list.getByRole("button", { name: "Install in tools" }).click();
  check(await chipSays("Installing"), "the chip says Installing");
  await list.getByText("ERR_PNPM_FETCH_404").waitFor({ timeout: 8000 });
  check((await list.getByRole("button", { name: "Install in tools" }).innerText()) === "Try again", "a failed install says why, with Try again");
  await shot("4-failed");
  await list.getByRole("button", { name: "Install in tools" }).click();
  check((await chipSays("2 packages to install")) && installed("tools/node_modules/tsx") === "4.20.0", "one folder installed: the other's are left", await chip.allInnerTexts());
  await list.getByRole("button", { name: "Install", exact: true }).click();
  await list.getByText("Packages are up to date").waitFor({ timeout: 8000 });
  check((await list.innerText()).includes("dev still runs with the old ones") && installed("node_modules/next") === "15.3.0", "all installed; dev still has the old ones", await list.innerText());
  await shot("5-up-to-date");
  await list.getByRole("button", { name: "Restart dev" }).click();
  await chip.waitFor({ state: "hidden", timeout: 5000 });
  check((await step.getAttribute("data-state")) === "done", "Welcome's step is done, the chip is gone");
  const devRuns = async () => ((await sessionFetch(`${url}api/scripts?path=${encodeURIComponent(app)}`).then((r) => r.json())) as { runs: { script: string; status: string }[] }).runs.filter((r) => r.script === "dev");
  let again = false;
  for (let i = 0; i < 40 && !again; i++) {
    await page.waitForTimeout(250);
    again = (await devRuns()).some((r) => r.status === "running") && /with react 19\.1\.0/.test(await page.locator(".pv-scripts").innerText());
  }
  check(again, "Restart dev started it again, with the new ones", await devRuns());

  // ── an edit on disk ──────────────────────────────────────────────────────────────────────────
  write("package.json", JSON.stringify({ name: "web-app", version: "3.0.0", scripts: { dev: "node dev-server.cjs", report: "node report.cjs" }, dependencies: { ...deps, zod: "^4.0.0" } }, null, 2));
  check(await chipSays("1 package to install"), "package.json edited on disk: the chip comes back by itself");
  await menuOf(chip);
  await menu.getByRole("menuitem", { name: "Dismiss until they change" }).click();
  await chip.waitFor({ state: "hidden", timeout: 3000 });
  write("package.json", JSON.stringify({ name: "web-app", version: "3.0.0", scripts: { dev: "node dev-server.cjs", report: "node report.cjs" }, dependencies: { ...deps, zod: "^4.1.0" } }, null, 2));
  check(await chipSays("1 package to install"), "another change brings it back");

  // ── install and run again ────────────────────────────────────────────────────────────────────
  put("", { react: "19.0.0" });
  await palette("Run Script: report");
  await card.waitFor({ timeout: 10000 });
  await card.getByRole("button", { name: "Install and run again" }).click();
  await page.locator(".pv-scripts", { hasText: "report with react 19.1.0" }).waitFor({ timeout: 15000 });
  check(!(await card.isVisible()) && installed("node_modules/react") === "19.1.0", "Install and run again: installed, the script ran, the suggestion is gone");

  // ── the setting ──────────────────────────────────────────────────────────────────────────────
  await menuOf(chip);
  await menu.getByRole("menuitem", { name: "Package settings…" }).click();
  const row = page.getByRole("dialog").locator('[data-setting="packages"]');
  await row.waitFor({ timeout: 5000 });
  await row.scrollIntoViewIfNeeded();
  m = await menuOf(row);
  check(has(m, "Check now"), "the setting's menu", m);
  await closeMenu();
  await shot("6-settings");
  await page.getByRole("switch", { name: /Tell me when packages are outdated/ }).or(page.getByRole("checkbox", { name: /Tell me when packages are outdated/ })).first().press("Space");
  await chip.waitFor({ state: "hidden", timeout: 3000 });
  check(!(await page.getByRole("dialog").locator('[data-setting="packages-start"]').isVisible()), "switched off: no chip, and the other two settings go");
  check(!errors.length, "no page errors", errors);
} catch (e) {
  failed++;
  console.error(e);
  await shot("failed");
} finally {
  await browser.close();
}
console.log(failed ? `${failed} failed` : "all good");
process.exit(failed ? 1 : 0);
