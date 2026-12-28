/**
 * Answering what Claude asks, end to end against the fake agent: its questions (one choice, several, an own
 * answer, previews, a typed message, Skip), "always allow", a refusal with words, an MCP server's form and
 * page; the menus; lite mode. Its own fixture copy and dev server on PORT (default 5423), stopped at the end.
 * Run: PW_CHROMIUM_PATH=<chromium> bun packages/viewer/e2e/questions.ts [screenshots dir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5423);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

// ── Setup: the fixture copy, its scan, the server ────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-questions-e2e-")));
const proj = join(tmp, "next-app");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const pkg = JSON.parse(readFileSync(join(proj, "package.json"), "utf8"));
writeFileSync(join(proj, "package.json"), JSON.stringify({ ...pkg, packageManager: "bun@1", scripts: { ...pkg.scripts, "pv-check": "test -f pv-fixed.txt" } }, null, 2) + "\n");
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
writeFileSync(join(proj, ".gitignore"), ".explorer/\n");
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: snapshots },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
const stopServer = () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, project ${proj})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
};
process.on("exit", stopServer);
for (let i = 0; i < 100; i++) {
  try {
    if ((await fetch(`${url}api/agent`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 2 });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
/** Errors a step expects (a 409 the UI answers): each allowed once. */
const allowed: RegExp[] = [];
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const i = allowed.findIndex((r) => r.test(m.text()));
  if (i >= 0) allowed.splice(i, 1);
  else errors.push(m.text());
});
const bad: string[] = [];
page.on("response", async (r) => {
  if (r.status() < 400) return;
  const body = await r.text().catch(() => "");
  bad.push(`${r.status()} ${r.request().method()} ${r.url()} ${r.request().postData() ?? ""} → ${body.slice(0, 200)}`);
});
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, msg: string) => (cond ? ok(msg) : fail(msg));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));

/** Reloads as a user does: the page asks first (a turn runs). */
page.on("dialog", (d) => void d.accept().catch(() => {}));
const reload = async () => {
  await page.reload();
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvAgent, null, { timeout: 30000 });
};
await page.addInitScript(() => {
  // the system's notifications, kept to look at; the app in front unless a step says it's behind
  const w = window as any;
  w.__notes = [];
  w.Notification = class {
    static permission = "granted";
    title: string;
    body: string;
    closed = false;
    constructor(title: string, o: { body: string }) {
      this.title = title;
      this.body = o.body;
      w.__notes.push(this);
    }
    close() {
      this.closed = true;
    }
  };
  document.hasFocus = () => !w.__behind;
});
await page.addInitScript(() => {
  if (!localStorage.getItem("pervidere.scanMerge")) localStorage.setItem("pervidere.scanMerge", "false");
});
const panel = () => page.getByRole("complementary", { name: "Claude" });
const box = () => page.getByRole("textbox", { name: "Message to Claude" });
const card = (name = "Questions from Claude") => page.getByRole("form", { name });
const idle = () => page.waitForFunction(() => !(window as any).__pvAgent.getState().running, null, { timeout: 20000 });
const said = () => page.evaluate(() => ((window as any).__pvAgent.getState().items.filter((i: any) => i.kind === "text").at(-1)?.text ?? "") as string);
async function send(text: string) {
  await box().click();
  await box().fill(text);
  await page.keyboard.press("Enter");
}
const menuOf = async (at: ReturnType<typeof card>) => {
  await at.click({ button: "right" });
  await page.getByRole("menuitem").first().waitFor();
  const t = await page.getByRole("menuitem").allTextContents();
  await page.keyboard.press("Escape");
  await page.getByRole("menuitem").first().waitFor({ state: "hidden" });
  return t.join("|");
};

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvAgent, null, { timeout: 30000 });
  await page.waitForTimeout(2500);
  await page.getByRole("tab", { name: /^(Show )?Claude/ }).first().click();

  await send("add filters [[ask]]");
  await card().waitFor();
  const go = card().getByRole("button", { name: "Send answers" });
  check(await go.isDisabled(), "Q1 nothing picked: nothing to send");
  await card().getByRole("button", { name: /^Sidebar/ }).click();
  check(await card().locator("[data-option-preview]").getByText(/results/).isVisible(), "Q1 a picked option shows its preview");
  await card().getByRole("button", { name: /^Top bar/ }).click();
  check((await card().locator("[data-option-preview]").count()) === 1 && (await card().locator('[aria-pressed="true"]').count()) === 1, "Q1 one choice: another replaces it");
  await card().getByRole("button", { name: /^Price/ }).click();
  await card().getByRole("button", { name: /^Rating/ }).click();
  await card().getByPlaceholder("Add another answer").fill("Colour");
  await shot("question");
  check(/Send answers\|Skip\|Copy questions/.test(await menuOf(card().getByText("Where should the filters go?"))), "Q2 its right-click menu");
  await panel().getByRole("button", { name: "Lite", exact: true }).click();
  await card().waitFor();
  check((await card().locator('[aria-pressed="true"]').count()) === 3 && (await card().getByPlaceholder("Add another answer").inputValue()) === "Colour", "Q3 lite mode shows it too, with what was picked");
  await shot("question-lite");
  await go.click();
  await idle();
  check((await said()) === 'fake-answers {"answers":{"Where should the filters go?":"Top bar","Which filters do you want first?":"Price, Rating, Colour"}}', `Q3 the answers reach Claude (${await said()})`);
  await page.evaluate(async () => (await import("/src/lib/claudeLite.ts" as string)).openClassic());
  const kept = panel().locator('[data-permission="answered"]');
  check(await kept.getByText("Price, Rating, Colour").isVisible(), "Q4 the conversation keeps what was answered");
  check(/Copy answers/.test(await menuOf(kept.getByText("Price, Rating, Colour"))), "Q4 …and its menu copies it");
  await shot("answered");

  await send("again [[ask]]");
  await card().waitFor();
  check((await box().getAttribute("placeholder")) === "Answer in your own words…", "Q5 the message box takes an answer");
  await send("neither, a dialog please");
  await idle();
  check((await said()).includes('"response":"neither, a dialog please"') && !(await page.evaluate(() => (window as any).__pvAgent.getState().queue?.length)), `Q5 a typed message is the answer, not a queued message (${await said()})`);

  await send("once more [[ask]]");
  await card().getByRole("button", { name: "Skip" }).click();
  await idle();
  check((await said()).startsWith("fake-answers denied: The user skipped"), "Q6 Skip: Claude goes on without");

  await send("[[always ls -la]]");
  const ask = panel().locator('[data-permission="waiting"]');
  await ask.waitFor();
  await page.waitForTimeout(3500);
  const seenTo = await ask.evaluate((el) => {
    const log = el.closest("[data-ai-log]")!;
    return { card: Math.round(el.getBoundingClientRect().bottom), log: Math.round(log.getBoundingClientRect().bottom), left: Math.round(log.scrollHeight - log.scrollTop - log.clientHeight) };
  });
  check(seenTo.card <= seenTo.log, `Q7 a new card is in view to its end (${JSON.stringify(seenTo)})`);
  check(await ask.getByText("Bash(ls:*)").isVisible() && /Always in this project/.test(await menuOf(ask.getByText("Claude wants to use Bash"))), "Q7 Always says which rule it adds, in the menu too");
  await shot("always");
  await ask.getByRole("button", { name: "Always in this project" }).click();
  await idle();
  check((await said()) === "fake-bash allowed always 1", `Q7 …and adds it (${await said()})`);
  await send("[[always rm x]]");
  await ask.getByRole("textbox", { name: "No, do this instead" }).fill("move it to old/");
  await ask.getByRole("button", { name: "Deny and send" }).click();
  await idle();
  check((await said()) === "fake-bash denied: The user said no, and: move it to old/", `Q8 a refusal says what to do instead (${await said()})`);

  await send("[[form]]");
  const form = card("tracker asks");
  await form.getByRole("button", { name: "API" }).click();
  await form.getByRole("spinbutton", { name: "Points" }).fill("12");
  await form.getByRole("button", { name: "Send answers" }).click();
  check(await form.isVisible() && !(await form.getByRole("spinbutton").evaluate((e: HTMLInputElement) => e.validity.valid)), "Q9 a number past the form's limit isn't sent");
  await form.getByRole("spinbutton").fill("3");
  await shot("form");
  await form.getByRole("button", { name: "Send answers" }).click();
  await idle();
  check((await said()) === 'fake-form {"action":"accept","content":{"team":"api","points":3}}', `Q9 an MCP server's form (${await said()})`);
  await send("[[form url]]");
  check(await form.getByText("https://example.com/sign-in").isVisible().catch(() => false) || (await form.getByText("https://example.com/sign-in").waitFor().then(() => true)), "Q10 a page to open: its address first");
  await form.getByRole("button", { name: "Decline" }).click();
  await idle();
  check((await said()) === 'fake-form {"action":"decline"}', "Q10 …declined: not opened");

  // stopped while it waits
  await send("[[ask]]");
  await card().waitFor();
  await panel().getByRole("button", { name: /^Stop/ }).first().click();
  await idle();
  check(!(await card().isVisible()), "Q11 Stop ends a waiting question");

  // the window reloads while it waits: the same question, and the turn goes on with the answer
  await send("[[ask]]");
  await card().waitFor();
  await reload();
  await card().waitFor({ timeout: 20000 });
  check(await page.evaluate(() => (window as any).__pvAgent.getState().running), "Q12 after a reload the question still waits, and the turn still runs");
  check((await panel().getByRole("form", { name: "Questions from Claude" }).count()) === 1, "Q12 …once");
  await card().getByRole("button", { name: "Skip" }).click();
  await idle();
  check((await said()).startsWith("fake-answers"), `Q12 …and Claude gets the answer (${await said()})`);
  // …and while it works
  await send("[[sleep 6000]] [[write app/after-reload.txt]]");
  await page.waitForTimeout(1200);
  const messages = () => page.evaluate(() => (window as any).__pvAgent.getState().items.map((i: any) => i.kind));
  await reload();
  await page.waitForFunction(() => (window as any).__pvAgent?.getState().running, null, { timeout: 20000 });
  await idle();
  const kinds = await messages();
  check(existsSync(join(proj, "app/after-reload.txt")) && kinds.at(-1) === "end", `Q13 a turn that works goes on through a reload, to its end (${kinds.slice(-6).join(", ")})`);

  // the app in the background: a system notification, whose click brings the question forward
  await page.evaluate(() => ((window as any).__behind = true));
  await page.evaluate(() => void (window as any).__pvAgent.getState().send("[[always rm x]]"));
  await ask.waitFor();
  await page.waitForFunction(() => (window as any).__notes.length > 0, null, { timeout: 5000 });
  const notes = await page.evaluate(() => (window as any).__notes.map((n: any) => `${n.title} | ${n.body}`));
  check(notes.length === 1 && notes[0] === "Claude is waiting for you | fixture-next-app\nWants to use Bash", `Q14 one notification, without the command (${JSON.stringify(notes)})`);
  await page.evaluate(() => (window as any).__pvAgent.getState().setOpen(false));
  await page.evaluate(() => (window as any).__notes[0].onclick());
  await ask.waitFor();
  ok("Q14 …and pressing it opens the conversation");
  await ask.getByRole("button", { name: "Deny", exact: true }).click();
  await idle();
  await page.waitForFunction(() => (window as any).__notes[0].closed);
  await page.evaluate(() => ((window as any).__behind = false));
  await page.evaluate(() => void (window as any).__pvAgent.getState().send("[[always rm x]]"));
  await ask.waitFor();
  await page.waitForTimeout(600);
  check((await page.evaluate(() => (window as any).__notes.length)) === 1, "Q15 none while the app is in front");
  await ask.getByRole("button", { name: "Deny", exact: true }).click();
  await idle();
  check(errors.length === 0, `no errors in the console (${errors.join("; ")}${bad.length ? ` · ${bad.join("; ")}` : ""})`);
} catch (e) {
  fail((e as Error).message);
  await shot("failed");
} finally {
  await browser.close();
}
console.log(failures ? `${failures} failed` : "All passed");
process.exit(failures ? 1 : 0);
