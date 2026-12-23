/**
 * The Code view's feedback batch (PR 2 of Bart's 2026-12-21 plan), end to end:
 * - CV4 the change bars' quick diff: a click on a bar opens the peek (old vs new lines, Next, Revert,
 *   Copy old text, Esc), a right-click on a bar its menu (CLAUDE.md's standing rule);
 * - CV1 the selection's colour comes from the theme's Code › Selection seed;
 * - AC5 no hover over a diff tab's removed lines (it answered for the line after them);
 * - AC6 ⌘F in the diff tab, in the All changes window's Code tab (Esc keeps the window) and from the
 *   desktop menu's Edit › Find;
 * - CM3 + CV2 the Code dialog's real editor: type hover, ⌘F, a same-file name's ⌘-click as a dialog
 *   step, its right-click menu.
 * It sets everything up itself: a git copy of packages/fixtures/next-app with uncommitted edits,
 * scanned, and a dev server on PORT (default 5299), stopped at the end.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/codeView.ts [outDir]
 * SAFETY_ONLY=1 runs just the document lifecycle and layout checks.
 * KEEP=1 leaves the server and the folder for a look afterwards.
 */
import { documentSafety } from "./documentSafety.ts";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5299);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

// ── Setup: the fixture with uncommitted edits, its scan, the server ──────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-codeview-e2e-")));
const app = join(tmp, "next-app");
const snapshots = join(tmp, "snapshots");
cpSync(join(repo, "packages/fixtures/next-app"), app, { recursive: true, filter: (src) => !src.includes(".explorer") });
writeFileSync(join(app, ".gitignore"), ".explorer/\nnode_modules/\n");
mkdirSync(join(app, "safety"));
writeFileSync(join(app, "safety/a.ts"), "// Alpha\r\n");
writeFileSync(join(app, "safety/b.ts"), "// Beta");
writeFileSync(join(app, "safety/long.ts"), "export const originalName = 1;\n" + "// another line\n".repeat(220));
const format = join(app, "lib/format.ts");
// a top-level statement right after a line we'll remove: the line a hover there used to describe
writeFileSync(format, `${readFileSync(format, "utf8")}export const legacy = 1;\nstore.add("x");\n`);
const git = (...args: string[]) => execFileSync("git", args, { cwd: app, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
git("init", "-q", "-b", "main");
git("add", "-A");
git("commit", "-qm", "init");
const item = join(app, "components/TodoItem.tsx");
writeFileSync(
  item,
  readFileSync(item, "utf8")
    .replace("  const toggle = (next: boolean): void => setDone(next);\n", "  const label = formatTitle(todo.title.trim());\n  const toggle = (next: boolean): void => {\n    setDone(next);\n  };\n")
    .replace("<span>{formatTitle(todo.title)}</span>", "<span>{label}</span>"),
);
writeFileSync(format, readFileSync(format, "utf8").replace("export const legacy = 1;\n", ""));
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), app, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: "ignore" });
const stop = () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, folder ${tmp})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
};
process.on("exit", stop);
for (let i = 0; i < 150; i++) {
  try {
    if ((await fetch(`${url}api/snapshots`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1500, height: 950 }, deviceScaleFactor: 2 });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, msg: string) => (cond ? ok(msg) : fail(msg));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const until = async (fn: () => Promise<boolean>, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(100)) if (await fn().catch(() => false)) return true;
  return false;
};
const menu = page.locator("[role=menu]").last();
async function expectMenu(what: string, target: Locator, items: string[]) {
  try {
    await target.first().click({ button: "right", timeout: 5000 });
    await menu.waitFor({ state: "visible", timeout: 3000 });
  } catch {
    return fail(`${what}: no menu opened`);
  }
  const text = (await menu.innerText()).replace(/\s+/g, " ");
  const missing = items.filter((i) => !text.includes(i));
  if (missing.length) fail(`${what}: menu lacks ${missing.join(", ")} (has: ${text.slice(0, 200)})`);
  else ok(`${what}: right-click menu`);
  await page.waitForTimeout(150);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
}
const doc = () => page.evaluate(() => (window as any).__pvEditor.state.doc.toString() as string);
/** The middle of the first `word` in the shown lines (`deleted`: in a diff's removed lines). */
const wordAt = (word: string, scope: string, lineHas = word) =>
  page.evaluate(
    ({ word, scope, lineHas }) => {
      for (const l of document.querySelectorAll(scope)) {
        if (!l.textContent!.includes(lineHas)) continue;
        const w = document.createTreeWalker(l, NodeFilter.SHOW_TEXT);
        let n: Node | null;
        while ((n = w.nextNode())) {
          const i = n.textContent!.indexOf(word);
          if (i < 0) continue;
          const r = document.createRange();
          r.setStart(n, i + 1);
          r.setEnd(n, i + 2);
          const b = r.getBoundingClientRect();
          return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
        }
      }
      return null;
    },
    { word, scope, lineHas },
  );
const hoverText = async (p: { x: number; y: number } | null) => {
  if (!p) return "(word not found)";
  await page.mouse.move(5, 5);
  await page.waitForTimeout(150);
  await page.mouse.move(p.x, p.y);
  await page.waitForTimeout(1300);
  return page.evaluate(() => [...document.querySelectorAll(".cm-tooltip-hover")].map((t) => t.textContent).join(" | "));
};

try {
  page.setDefaultTimeout(45000);
  await page.goto(url, { timeout: 90000 });
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvCode, null, { timeout: 90000 });
  // (the right panels are kept between runs: the editor at full width)
  await page.evaluate(() => {
    const e = (window as any).__pv.getState();
    e.setPanel("diagram", false);
    e.setPanel("preview", false);
  });

  if (process.env.SAFETY_ONLY) {
    await documentSafety(page, app);
    if (errors.length) throw new Error(errors.join(" | "));
    await browser.close();
    process.exit(0);
  }
  // ── CV4: the change bars' quick diff ──────────────────────────────────────────────────────────
  await page.evaluate(() => (window as any).__pvCode.openCode({ file: "components/TodoItem.tsx", line: 1 }));
  const bars = page.locator(".cm-pvDiff[data-live]");
  check(await until(async () => (await bars.count()) >= 3, 10000), "CV4 live change bars beside the edited lines");
  await expectMenu("CV4 a change bar", bars.first(), ["Show change", "Previous change", "Next change", "Copy old text", "Ask Claude about this change", "Revert this change"]);
  await bars.first().hover();
  check(await until(async () => (await bars.first().evaluate((el) => el.getBoundingClientRect().width)) > 5, 2000), "CV4 a bar widens under the pointer");
  await bars.first().click();
  const peek = page.locator(".pv-qdiff");
  check(await until(async () => (await peek.count()) === 1, 3000), "CV4 a click on a bar opens the quick diff");
  const peekText = (await peek.innerText().catch(() => "")).replace(/\s+/g, " ");
  check(peekText.includes("setDone(next);") && peekText.includes("formatTitle(todo.title.trim())") && peekText.includes("1 / 2"), `CV4 the peek: old and new lines, 1 / 2 (${peekText.slice(0, 120)})`);
  await shot("cv4-quick-diff");
  await expectMenu("CV4 the peek", peek, ["Previous change", "Next change", "Close", "Copy old text", "Revert this change"]);
  await page.getByRole("button", { name: "Next change" }).click();
  check(await until(async () => (await page.locator(".pv-qdiff__at").innerText()).includes("2 / 2"), 2000), "CV4 Next change steps to the second change");
  await page.getByRole("button", { name: /Revert this change/ }).click();
  check(await until(async () => (await doc()).includes("{formatTitle(todo.title)}"), 2000), "CV4 Revert this change puts the committed line back");
  check((await peek.count()) === 0, "CV4 the peek closes after Revert");
  await page.keyboard.press("Control+z");
  check(await until(async () => (await doc()).includes("{label}"), 2000), "CV4 undo brings the change back (an ordinary edit)");
  await bars.first().click();
  await peek.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
  await page.keyboard.press("Escape");
  check(await until(async () => (await peek.count()) === 0, 2000), "CV4 Esc closes the peek");

  // ── CV1: the selection's colour is the theme's seed ───────────────────────────────────────────
  await page.locator(".cm-content .cm-line").nth(8).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  const selBg = await page.evaluate(() => {
    const el = document.querySelector(".cm-editor.cm-focused .cm-selectionBackground");
    const probe = document.createElement("div");
    probe.style.color = "var(--chakra-colors-editor-selection)";
    document.body.append(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return { got: el ? getComputedStyle(el).backgroundColor : "", want };
  });
  check(!!selBg.got && selBg.got === selBg.want, `CV1 the selection is the theme's Code › Selection (${selBg.got} vs ${selBg.want})`);
  await shot("cv1-selection");

  // ── AC5: no hover over a diff tab's removed lines ─────────────────────────────────────────────
  await page.evaluate(async (m) => (await import(m)).openDiff("lib/format.ts", 1), "/src/lib/gitStatus.ts");
  check(await until(async () => (await page.locator(".cm-deletedChunk .cm-deletedLine").count()) > 0, 8000), "AC5 the diff tab shows the removed line");
  await page.evaluate(() => document.querySelector(".cm-deletedChunk")?.scrollIntoView({ block: "center" }));
  const overOld = await hoverText(await wordAt("const", ".cm-deletedChunk .cm-deletedLine"));
  check(overOld === "", `AC5 hovering \`const\` on the removed line shows nothing (was the next line's hint: "${overOld.slice(0, 80)}")`);
  const overNew = await hoverText(await wordAt("formatTitle", ".cm-content > .cm-line"));
  check(overNew.includes("formatTitle"), `AC5 a current line's hover still works (${overNew.slice(0, 60)})`);

  // ── AC6: ⌘F in the diff tab, the All changes window, the desktop menu ─────────────────────────
  await page.locator(".cm-content > .cm-line").first().click();
  await page.keyboard.press("Control+f");
  check(await until(async () => (await page.locator(".cm-search").count()) === 1, 2000), "AC6 Ctrl+F opens the find bar in the diff tab");
  await page.keyboard.press("Escape");
  await page.locator(".cm-content > .cm-line").first().click();
  await page.evaluate(() => (window as any).__pvMenu.run("edit.find"));
  check(await until(async () => (await page.locator(".cm-search").count()) === 1, 2000), "AC6 Edit › Find (the desktop menu's ⌘F) opens it in the diff tab");
  await page.keyboard.press("Escape");
  await page.evaluate(async (m) => (await import(m)).openAllChanges(), "/src/lib/compareDialog.ts");
  await page.locator(".pv-allch__view").waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
  await page.getByRole("radio", { name: /^Code/ }).first().click();
  await page.waitForTimeout(800);
  await page.keyboard.press("Control+f");
  await page.keyboard.type("setDone");
  check(await until(async () => /of \d+/.test(await page.locator(".pv-find__count").innerText()), 3000), "AC6 Ctrl+F finds in the All changes window's Code tab");
  await shot("ac6-all-changes-find");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check((await page.locator(".pv-find").count()) === 0 && (await page.locator(".pv-allch__view").count()) === 1, "AC6 Esc closes the find bar, not the window");
  await page.evaluate(() => (window as any).__pvMenu.run("edit.find"));
  check(await until(async () => (await page.locator(".pv-find").count()) === 1, 2000), "AC6 Edit › Find opens the window's find bar");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator(".pv-allch__view").waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});

  // ── CM3 + CV2: the Code dialog's real editor ──────────────────────────────────────────────────
  await page.evaluate(() => {
    const s = (window as any).__pv.getState();
    s.showCode("components/TodoItem.tsx#TodoItem");
  });
  const dlg = page.locator("[role=dialog]");
  check(await until(async () => (await dlg.locator(".cm-content").innerText()).includes("const label"), 8000), "CM3 the Code dialog shows the editor");
  const hint = await hoverText(await wordAt("label", "[role=dialog] .cm-content > .cm-line", "const label"));
  check(hint.includes("label") && hint.includes("string"), `CM3 hovering a name shows its type (${hint.slice(0, 60)})`);
  await shot("cm3-dialog-hover");
  await dlg.locator(".cm-content > .cm-line").nth(2).click();
  await page.keyboard.press("Control+f");
  check(await until(async () => (await dlg.locator(".cm-search").count()) === 1, 2000), "CM3 Ctrl+F opens the editor's search in the dialog");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  check((await dlg.locator(".cm-search").count()) === 0 && (await dlg.count()) === 1, "CM3 Esc closes the search, not the dialog");
  // CV2: a name declared in the same file, ⌘ / Ctrl-clicked: a step of the dialog, at its line
  const use = await wordAt("toggle", "[role=dialog] .cm-content > .cm-line", "onChange");
  if (use) {
    await page.keyboard.down("Control");
    await page.mouse.click(use.x, use.y);
    await page.keyboard.up("Control");
  }
  check(
    await until(async () => (await page.evaluate(() => { const v = (window as any).__pv.getState().codeView; return v.stack.length === 2 && v.stack[1].line === 10; })), 5000),
    "CV2 Ctrl-click on a name declared in the same file goes to its line (a step of the dialog's Back / Forward)",
  );
  await expectMenu("CM3 the dialog's editor", dlg.locator(".cm-content > .cm-line").nth(9), ["Open in Code at this line", "Copy line"]);
  const name = await wordAt("setDone", "[role=dialog] .cm-content > .cm-line", "setDone(next)");
  if (name) {
    await page.mouse.click(name.x, name.y, { button: "right" });
    await menu.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
    const text = (await menu.innerText().catch(() => "")).replace(/\s+/g, " ");
    check(text.includes("Go to declaration of setDone"), `CM3 right-click on a name: Go to declaration (${text.slice(0, 80)})`);
    await page.keyboard.press("Escape");
  } else fail("CM3 setDone not found in the dialog");
  await shot("cm3-dialog");
  await page.keyboard.press("Escape");
  await dlg.waitFor({ state: "hidden" });
  await documentSafety(page, app);
} catch (e) {
  fail(`threw: ${(e as Error).stack ?? e}`);
}
if (errors.length) fail(`page errors: ${errors.join(" | ")}`);
await browser.close();
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
