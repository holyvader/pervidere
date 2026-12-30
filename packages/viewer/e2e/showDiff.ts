/**
 * Show diff in Code, end to end, in Chromium against the Vite dev server (PORT, default 5653): every kind of
 * changed file picked in Changes shows its changes, one after another, from a tree and with an assistant's
 * changes on screen too; and the path row names only the file (contracts IDE-132, IDE-133).
 * Self-contained: a small repository on a branch, with committed, staged, unstaged, renamed and new files.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/showDiff.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5653);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-diff-e2e-")));
const proj = join(tmp, "shop");
const snapshots = join(tmp, "snapshots");
mkdirSync(snapshots);
const write = (file: string, text: string) => (mkdirSync(dirname(join(proj, file)), { recursive: true }), writeFileSync(join(proj, file), text));
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });

/** A page long enough that its change, near the end, is off the first screen. */
const page = (name: string, say: string) => `import { useState } from "react";

export default function ${name}() {
  const [open, setOpen] = useState(false);
${Array.from({ length: 90 }, (_, i) => `  const step${i} = open ? ${i} : -${i};`).join("\n")}
  const flip = () => setOpen(toggled(open));
  return <main onClick={flip}><Note${name} />{step0}${say}</main>;
}

function toggled(open: boolean) {
  return !same(open);
}
function same(open: boolean) {
  return open;
}
function Note${name}() {
  return <p>note</p>;
}
`;
const PAGE = "src/app/[appBasePath]/[locale]/(public)/payment/[id]/status/page.tsx";
const FAILED = "src/app/[appBasePath]/[locale]/(public)/payment/[id]/failed/page.tsx";
const CRLF = "src/windows.ts";
const MOVED = "src/lib/moved.ts";
const lib = (n: number) => Array.from({ length: 12 }, (_, i) => `export const value${i} = ${i === 5 ? n : i};`).join("\n") + "\n";
write("package.json", `{ "name": "shop", "version": "1.0.0", "dependencies": { "react": "19.0.0", "next": "16.0.0" } }\n`);
write("next.config.js", "module.exports = {};\n");
write(PAGE, page("StatusPage", "old"));
write(FAILED, page("FailedPage", "old"));
write("src/lib/old.ts", lib(5));
write("src/lib/staged.ts", lib(5));
write("src/lib/fetch.mjs", lib(5));
write("src/same.ts", lib(5));
write(CRLF, lib(5).replace(/\n/g, "\r\n"));
write("src/styles.css", "a { color: red; }\nb { color: blue; }\n");
write("src/data.json", `{\n  "a": 1,\n  "b": { "c": 2 }\n}\n`);
write("README.md", "# Shop\n\nold\n");
write("src/gone.ts", "export function goodbye() {\n  return \"see you\";\n}\n");
git("init", "-q", "-b", "master");
git("add", "-A");
git("commit", "-qm", "start");
git("checkout", "-qb", "feature");
write(PAGE, page("StatusPage", "committed"));
write("src/lib/fetch.mjs", lib(50));
git("commit", "-qam", "on the branch");
write(FAILED, page("FailedPage", "new"));
renameSync(join(proj, "src/lib/old.ts"), join(proj, MOVED));
write(MOVED, lib(51));
git("add", "-A");
write("src/lib/staged.ts", lib(52));
git("add", "src/lib/staged.ts");
write(CRLF, lib(53).replace(/\n/g, "\r\n"));
write("src/styles.css", "a { color: green; }\nb { color: blue; }\n");
write("src/data.json", `{\n  "a": 1,\n  "b": { "c": 3 }\n}\n`);
write("README.md", "# Shop\n\nnew\n");
write("src/new.ts", lib(54));
rmSync(join(proj, "src/gone.ts"));
/** Changed since master, each with one change. */
const CHANGED = [PAGE, FAILED, MOVED, "src/lib/staged.ts", "src/lib/fetch.mjs", CRLF, "src/styles.css", "src/data.json", "README.md", "src/new.ts"];

execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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
const pg = await browser.newPage({ viewport: { width: 1500, height: 760 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
pg.setDefaultTimeout(6000);
await pg.addInitScript(() => {
  localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false");
  localStorage.setItem("pervidere.changesAgainst", JSON.stringify("base"));
});
const errors: string[] = [];
pg.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const check = (cond: boolean, msg: string, detail?: unknown) => {
  if (!cond) failed++;
  console[cond ? "log" : "error"](`${cond ? "✓" : "✖"} ${msg}${cond || detail === undefined ? "" : ` — got ${JSON.stringify(detail)}`}`);
};
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await pg.screenshot({ path: join(outDir, `${name}.png`) }));
const row = (f: string) => pg.locator(`.pv-scm__row[title^="${f} ·"]`);
const pathRow = pg.locator(".pv-codev__path");
const toggle = pathRow.locator(".pv-codev__diff-toggle");
/** What the diff says and shows: its count, and a changed line on screen. */
const diffState = () =>
  pg.evaluate(() => {
    const box = document.querySelector(".cm-scroller")?.getBoundingClientRect();
    const lines = [...document.querySelectorAll(".cm-changedLine, .cm-deletedChunk")].map((e) => e.getBoundingClientRect());
    return { row: document.querySelector(".pv-codev__diff")?.textContent ?? "", lines: lines.length, seen: !!box && lines.some((r) => r.bottom > box.top && r.top < box.bottom) };
  });
const shows = async () => {
  await pg.waitForFunction(() => /\d+ changes?|change \d/.test(document.querySelector(".pv-codev__diff")?.textContent ?? "") && !!document.querySelector(".cm-changedLine, .cm-deletedChunk"), null, { timeout: 4000 }).catch(() => undefined);
  await pg.waitForTimeout(250);
  const s = await diffState();
  return { ok: s.lines > 0 && s.seen, s };
};

try {
  await pg.goto(url);
  await pg.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvCode, null, { timeout: 30000 });
  await pg.evaluate(() => (window as any).__pv.getState().setTreeView("diff"));
  await row(PAGE).waitFor({ timeout: 10000 });

  for (const f of CHANGED) {
    await row(f).click();
    const r = await shows();
    check(r.ok, `IDE-132 a click in Changes shows what changed in ${f}`, r.s);
    if (f === PAGE) await shot("diff");
  }
  // the tabs again, where each was a diff
  for (const f of [PAGE, "src/lib/fetch.mjs", MOVED]) {
    await pg.locator(`.pv-rtree__tab-open[title^="${f}"]`).first().click();
    const r = await shows();
    check(r.ok, `IDE-132 its tab picked again still shows them: ${f}`, r.s);
  }
  // quickly from row to row
  for (const f of CHANGED) await row(f).click({ noWaitAfter: true });
  await row(FAILED).click();
  const quick = await shows();
  check(quick.ok, "IDE-132 rows picked quickly: the last one shows its changes", quick.s);

  // from a tree: the diff is in the code
  for (const view of ["calls", "tree"] as const) {
    await row(PAGE).click();
    await shows();
    await toggle.click();
    await pg.evaluate((v) => (window as any).__pv.getState().setFileView(v), view);
    await pg.waitForTimeout(300);
    await toggle.click();
    const r = await shows();
    check(r.ok, `IDE-132 Show diff in the ${view === "calls" ? "Call tree" : "Render tree"} shows the diff in Code`, r.s);
    // a diff tab met while the group is in a tree
    await pg.evaluate((v) => (window as any).__pv.getState().setFileView(v), view);
    await pg.waitForTimeout(300);
    check(/Show diff/.test(await toggle.innerText()), "IDE-132 a tree never says it shows a diff", await toggle.innerText());
  }

  // with an assistant's changes on screen (the snapshot's own diff)
  await pg.evaluate(() => {
    const ex = (window as any).__pv;
    const snap = ex.getState().snapshot;
    const side = { ref: "x", sha: "0".repeat(40) };
    ex.setState({ snapshot: { ...snap, diff: { base: side, head: { ...side, worktree: true }, compared: "0".repeat(40), files: [], nodes: {}, edges: {}, session: { at: Date.now() } } } });
  });
  for (const f of [FAILED, MOVED]) {
    await row(f).click();
    const r = await shows();
    check(r.ok, `IDE-132 with an assistant's changes on screen too: ${f}`, r.s);
  }

  // a deleted file: what was in it, in All changes
  await row("src/gone.ts").click();
  const goneFile = pg.locator('.pv-allch__file[data-path="src/gone.ts"]');
  await goneFile.getByText("see you", { exact: false }).first().waitFor({ timeout: 5000 }).catch(() => undefined);
  await pg.waitForTimeout(600);
  const placed = await goneFile.evaluate((e) => {
    const box = e.closest(".pv-allch__code")!.getBoundingClientRect();
    const r = e.getBoundingClientRect();
    return { said: e.textContent!.includes("see you"), top: r.top - box.top, bottom: r.bottom - box.bottom };
  }).catch(() => undefined);
  check(!!placed?.said && placed.top >= -2 && placed.bottom <= 2, "IDE-132 a deleted file shows what was in it, on screen", placed);
  await shot("deleted");
  await pg.keyboard.press("Escape");
  await pg.getByRole("dialog").waitFor({ state: "hidden" });
  await row("src/gone.ts").click({ button: "right" });
  check((await pg.getByRole("menuitem", { name: "Open diff" }).count()) === 1, "and its menu has Open diff");
  await pg.keyboard.press("Escape");

  // the path row: the file only, and the button stays where it is
  await row(PAGE).click();
  await shows();
  const at = async (line: number) => {
    await pg.evaluate(([f, l]) => (window as any).__pvCode.openCode({ file: f, line: l }), [PAGE, line] as const);
    await pg.waitForTimeout(300);
    return { text: (await pathRow.locator(".pv-codev__crumbs").innerText()).replace(/\s+/g, ""), x: (await toggle.boundingBox())!.x };
  };
  const spots = [await at(1), await at(20), await at(108)];
  check(spots.every((s) => s.text === PAGE.split("/").join("›")), "IDE-133 the path row names the file, not what the caret is in", spots);
  check(new Set(spots.map((s) => s.x)).size === 1, "IDE-133 Show file stays in its place", spots);
  await shot("path");
  // a key breadcrumb doesn't move it either
  await row("src/data.json").click();
  await shows();
  const key = async (line: number) => {
    await pg.evaluate((l) => (window as any).__pvCode.openCode({ file: "src/data.json", line: l, col: 9 }), line);
    await pg.waitForTimeout(300);
    return { keys: await pathRow.locator("[data-key-level]").count(), x: (await toggle.boundingBox())!.x };
  };
  const keys = [await key(1), await key(3)];
  check(keys[0]!.keys !== keys[1]!.keys && keys[0]!.x === keys[1]!.x, "IDE-133 nor do a JSON file's keys move it", keys);
  await shot("json");
  check(errors.length === 0, "no page errors", errors);
} catch (e) {
  failed++;
  console.error(e);
  await shot("crash");
} finally {
  await browser.close();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
