/**
 * Markdown and SVG files, end to end, in Chromium against the Vite dev server (PORT, default 5634): the one
 * switch (Read / Split / Code), the page (its --- table, outline, code blocks, menu), scrolling together.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/markdown.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const section = (n: number) => `## Part ${n}\n\n${`Words of part ${n} that go on for a while. `.repeat(12)}\n\n- one\n- two\n\n\`\`\`ts\nexport const part${n} = "${n}";\n\`\`\`\n`;
const GUIDE = `---\nname: guide\ndescription: How the shop works\n---\n\n# The guide\n\nSee [part 5](#part-5) and [the readme](../README.md).\n\n${Array.from({ length: 12 }, (_, i) => section(i + 1)).join("\n")}`;
const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "shop", dependencies: { react: "19.0.0" } }),
  "src/App.tsx": "export function App() {\n  return <p>Shop</p>;\n}\n",
  "docs/guide.md": GUIDE,
  "README.md": "# Shop\n\nThe shop.\n",
  "logo.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><circle cx="40" cy="40" r="30" fill="teal"/></svg>\n',
};
const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5634);
const outDir = process.argv[2];
const url = `http://localhost:${port}/`;
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-markdown-e2e-")));
const project = join(tmp, "app");
for (const [path, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(project, path)), { recursive: true });
  writeFileSync(join(project, path), text);
}
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.com", ...args], { cwd: project, stdio: "ignore" });
git("init", "-q");
git("add", ".");
git("commit", "-qm", "first");
writeFileSync(join(project, "README.md"), "# Shop\n\nThe best shop.\n");
const snapshots = join(tmp, "snapshots");
mkdirSync(snapshots);
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), project, "--no-types", "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
process.on("exit", () => {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server, project);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const check = (cond: boolean, msg: string, detail?: unknown) => {
  if (!cond) failed++;
  (cond ? console.log : console.error)(`${cond ? "✓" : "✖"} ${msg}${cond || detail === undefined ? "" : ` — got ${JSON.stringify(detail)}`}`);
};
const shot = async (name: string) => outDir && (await page.screenshot({ path: join(outDir, `${name}.png`) }));
const settle = (ms = 350) => page.waitForTimeout(ms);
const open = async (file: string, line = 1) => {
  await page.evaluate((at) => (window as any).__pvCode.openCode(at), { file, line });
  await settle(700);
};
const views = page.locator(".pv-codev__path").getByRole("radio");
const pick = async (name: string) => (await views.filter({ hasText: name }).click(), await settle());
const doc = page.locator(".pv-mdprev");
const menu = page.locator("[role=menu]").last();
/** The heading nearest the page's top, and the source's top line. */
const pageTop = () => doc.evaluate((el) => [...el.querySelectorAll("h1, h2")].filter((h) => h.getBoundingClientRect().top <= el.getBoundingClientRect().top + 60).at(-1)?.textContent);
const codeTop = () =>
  page.locator(".cm-scroller").first().evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const all = [...document.querySelectorAll<HTMLElement>(".cm-lineNumbers .cm-gutterElement")].filter((g) => g.getBoundingClientRect().bottom > top + 2 && g.style.visibility !== "hidden");
    return Number(all[0]?.textContent);
  });
const lineOf = (part: string) => GUIDE.slice(0, GUIDE.indexOf(part)).split("\n").length;

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvCode, null, { timeout: 20000 });
  await settle(2500);
  await open("docs/guide.md");
  await doc.locator("h1").waitFor({ timeout: 10000 });
  check((await views.allInnerTexts()).join() === "Read,Split,Code", "IDE-77 one switch: Read, Split, Code", await views.allInnerTexts());
  check((await views.first().getAttribute("aria-checked")) === "true" && !(await page.locator(".cm-scroller").first().isVisible()), "IDE-77 the first one opens to read");
  check((await doc.locator(".pv-mdprev__front").innerText()).replace(/\s+/g, " ") === "name guide description How the shop works", "IDE-78 the --- block is a table", await doc.locator(".pv-mdprev__front").innerText());
  check((await doc.locator("h1, h2").first().innerText()) === "The guide", "IDE-78 and no heading");
  await doc.locator(".pv-mdprev__code .pv-hl-keyword").first().waitFor({ timeout: 8000 });
  check(true, "code in the editor's colours");
  const outline = doc.locator(".pv-mdprev__outline a");
  check((await outline.count()) === 12, "On this page lists the parts", await outline.count());
  await shot("read");
  await outline.filter({ hasText: "Part 7" }).click();
  await settle();
  check((await pageTop()) === "Part 7" && (await doc.locator("[aria-current]").innerText()) === "Part 7", "a heading in the outline goes there and is marked", await pageTop());

  await pick("Split");
  check(Math.abs((await codeTop()) - lineOf("## Part 7")) <= 2, "IDE-79 Split opens the source where the page was read to", [await codeTop(), lineOf("## Part 7")]);
  await shot("split");
  await doc.hover();
  await page.mouse.wheel(0, 900);
  await settle();
  const near = async () => GUIDE.split("\n").slice(0, (await codeTop()) + 2).filter((l) => l.startsWith("## ")).at(-1)?.slice(3);
  check((await near()) === (await pageTop()), "IDE-79 the source follows the page", [await near(), await pageTop()]);
  await page.locator(".cm-scroller").first().hover();
  await page.mouse.wheel(0, -1200);
  await settle();
  check((await near()) === (await pageTop()), "IDE-79 the page follows the source", [await near(), await pageTop()]);
  await page.mouse.wheel(0, 99999);
  await settle();
  check(await doc.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 3), "IDE-79 both reach the end");

  await pick("Read");
  await open("docs/guide.md", lineOf("## Part 3"));
  check(await doc.locator("#part-3").evaluate((h) => h.getBoundingClientRect().top > 60 && h.getBoundingClientRect().top < innerHeight), "IDE-79 a jump to a line shows its place on the page");
  await doc.locator("#part-3").click({ button: "right" });
  await menu.getByText("Show in the code").click();
  await settle(600);
  check((await near()) === (await pageTop()), "IDE-79 a jump in the code takes the page along", [await near(), await pageTop()]);
  check((await page.locator(".cm-activeLine").first().innerText()) === "## Part 3", "the page's menu shows the block in the code", await page.locator(".cm-activeLine").first().innerText());
  await doc.locator("pre").first().click({ button: "right" });
  check((await menu.innerText()).includes("Copy code block"), "a code block's menu copies it");
  await page.keyboard.press("Escape");
  await views.first().click({ button: "right" });
  check((await menu.innerText()).includes("Split ✓"), "the switch's menu ticks the one shown", await menu.innerText());
  await page.keyboard.press("Escape");
  await settle();

  await pick("Read");
  await open("logo.svg");
  check((await views.allInnerTexts()).join() === "Picture,Split,Code" && (await page.locator(".pv-imgprev img").isVisible()), "IDE-77 an SVG has Picture, Split, Code", await views.allInnerTexts());
  await shot("svg");
  await open("README.md");
  await page.getByRole("button", { name: "Show diff" }).click();
  await settle();
  check((await page.locator(".cm-scroller").first().isVisible()) && (await views.filter({ hasText: "Code" }).getAttribute("aria-checked")) === "true", "IDE-77 its diff is shown in the code");
  await pick("Read");
  check((await doc.isVisible()) && (await page.getByRole("button", { name: "Show diff" }).isVisible()), "Read leaves the diff");
  await page.keyboard.press(process.platform === "darwin" ? "Meta+1" : "Control+1");
  await settle();
  check((await views.filter({ hasText: "Code" }).getAttribute("aria-checked")) === "true", "the Code key shows its source");
  await open("src/App.tsx");
  check((await views.allInnerTexts()).join().startsWith("Code"), "another file has Code, Render tree, Call tree");
  check(errors.length === 0, "no page errors", errors);
} catch (e) {
  failed++;
  console.error(e);
  await shot("failed");
}
await browser.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
