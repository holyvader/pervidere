/**
 * What's open follows the disk: files written by something else (a script, Claude in Main, Claude in
 * another thread) show their new text in the code, diff, picture and tree views; unsaved text stays.
 * Sets up its own fixture copy and dev server on PORT (default 5429), stopped at the end.
 * Run: PW_CHROMIUM_PATH=<chromium> bun packages/viewer/e2e/diskChanges.ts
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, sessionFetch, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5429);
const url = `http://localhost:${port}/`;
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-disk-e2e-")));
const proj = join(tmp, "next-app");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const at = (f: string) => join(proj, f);
writeFileSync(at("README.md"), "# First\n");
writeFileSync(at("notes.test.ts"), "// first\n");
const png = (b64: string) => writeFileSync(at("dot.png"), Buffer.from(b64, "base64"));
png("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==");
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: proj, encoding: "utf8" });
writeFileSync(at(".gitignore"), ".explorer/\n");
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");
const snapshots = join(tmp, "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: snapshots },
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
await signIn(server, proj);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, httpCredentials: fixtureLogin(url) });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
const check = (ok: boolean, msg: string) => {
  console[ok ? "log" : "error"](`${ok ? "✔" : "✖"} ${msg}`);
  if (!ok) process.exitCode = 1;
};
/* eslint-disable @typescript-eslint/no-explicit-any */
const doc = () => page.evaluate(() => (window as any).__pvEditor?.state.doc.toString() ?? "");
/** Waits for it; how long it took, or false. */
async function until(what: () => Promise<boolean>, ms = 4000): Promise<number | false> {
  const from = Date.now();
  while (Date.now() - from < ms) {
    if (await what().catch(() => false)) return Date.now() - from;
    await page.waitForTimeout(40);
  }
  return false;
}
const open = async (file: string, has: string) => {
  await page.evaluate((f) => (window as any).__pvCode.openCode({ file: f, line: 1 }), file);
  if (!(await until(async () => (await doc()).includes(has), 10_000))) throw new Error(`${file} didn't open`);
};
const follows = async (msg: string, has: string, ms?: number) => {
  const t = await until(async () => (await doc()).includes(has), ms);
  check(t !== false, `${msg}${t === false ? "" : ` (${t} ms)`}`);
};
const settled = () => page.waitForTimeout(1500);

await page.goto(url);
await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvAgent && (window as any).__pvCode, null, { timeout: 30_000 });
await settled();

// 1. files no scan reads, and one it does; replaced whole (an atomic save) too
await open("README.md", "# First");
writeFileSync(at("README.md"), "# Second\n");
await follows("Markdown", "# Second");
writeFileSync(at("README.tmp"), "# Third\n");
renameSync(at("README.tmp"), at("README.md"));
await follows("a replaced file", "# Third");
await open("app/globals.css", "");
appendFileSync(at("app/globals.css"), "\n.fresh { color: red; }\n");
await follows("a style sheet", ".fresh");
await open("notes.test.ts", "// first");
writeFileSync(at("notes.test.ts"), "// second\n");
await follows("a test", "// second");
await open("components/Header.tsx", "Header");
appendFileSync(at("components/Header.tsx"), "// from outside\n");
await follows("a component", "// from outside");

// 2. a tab in the background: its new text when it's shown again
writeFileSync(at("README.md"), "# Fourth\n");
await open("README.md", "# Fourth").then(() => check(true, "a background tab"), () => check(false, "a background tab"));

// 3. unsaved text stays, and a save isn't undone by a read around it
await page.evaluate(() => {
  const v = (window as any).__pvEditor;
  v.dispatch({ changes: { from: 0, insert: "mine " }, userEvent: "input.type" });
});
writeFileSync(at("README.md"), "# Theirs\n");
await settled();
check((await doc()) === "mine # Fourth\n", "unsaved text is kept");
writeFileSync(at("README.md"), "# Fourth\n");
await settled();
await page.evaluate(() => (window as any).__pvEditor.focus());
await page.keyboard.press("ControlOrMeta+s");
check(!!(await until(async () => readFileSync(at("README.md"), "utf8") === "mine # Fourth\n")), "it saves");
await settled();
check((await doc()) === "mine # Fourth\n", "the saved text stays");

// 4. with "Follow file changes" off
await page.evaluate(() => (window as any).__pv.getState().setWatchFiles(false));
await page.waitForTimeout(300);
writeFileSync(at("README.md"), "# Fifth\n");
await follows("with Follow file changes off", "# Fifth");
await page.evaluate(() => (window as any).__pv.getState().setWatchFiles(true));

// 5. a picture
await page.evaluate(() => (window as any).__pvCode.openCode({ file: "dot.png", line: 1 }));
const width = () => page.locator(".pv-imgprev img").evaluate((i) => (i as HTMLImageElement).naturalWidth);
check(!!(await until(async () => (await width()) === 1)), "a picture opens");
const two = await page.evaluate(() => {
  const c = document.createElement("canvas");
  c.width = c.height = 2;
  return c.toDataURL("image/png").split(",")[1]!;
});
png(two);
check(!!(await until(async () => (await width()) === 2)), "a picture");

// 6. Claude: in Main (a shell command's file, an edit), then in another thread, while it works and after
await open("README.md", "# Fifth");
const send = (text: string, thread?: string) =>
  page.evaluate(([t, th]) => {
    const { snapshot } = (window as any).__pv.getState();
    void (window as any).__pvAgent.getState().send(t, { mode: "auto", ...(th ? { target: { root: snapshot.rootDir, thread: th } } : {}) });
  }, [text, thread] as const);
const idle = () => until(async () => !(await page.evaluate(() => (window as any).__pvAgent.getState().running)), 20_000);
await send("[[write README.md]]");
await follows("Claude's edit", "// fake edit", 10_000);
await idle();
await settled();

const nodes = (file: string) => page.evaluate((f) => Object.values((window as any).__pv.getState().snapshot.nodes).filter((n: any) => n.filePath === f).map((n: any) => n.name), file);
await open("components/Stats.tsx", "Stats");
const created = (await (await sessionFetch(`${url}api/threads`, { method: "POST", headers: { "Content-Type": "application/json", Origin: url.slice(0, -1) }, body: JSON.stringify({ path: proj, title: "Side work" }) })).json()) as { id?: string };
check(!!created.id, "a thread is made");
if (created.id) {
  await send("[[sleep 6000]] working", created.id);
  await page.waitForTimeout(1500);
  appendFileSync(at("components/Stats.tsx"), "export function Extra() { return <i>extra</i>; }\n");
  await follows("the code while another thread works", "function Extra");
  check(!!(await until(async () => (await nodes("components/Stats.tsx")).includes("Extra"), 4000)), "the trees' project while another thread works");
}

check(!errors.length, `no page errors${errors.length ? `: ${errors.join("; ")}` : ""}`);
await browser.close();
process.exit(process.exitCode ?? 0);
