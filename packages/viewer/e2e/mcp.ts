/**
 * Settings › MCP servers end to end, in Chromium against the Vite dev server on PORT (default 5621), with a
 * home folder and a project of its own and the fake assistants. Steps: a server from the repository is asked
 * about over the message box; the page lists what's in the three assistants' files; add to all, edit one set
 * up differently, add to one more, remove from two; each time the files are read from disk and what wasn't
 * asked for is still there; a broken file; Check connections; the right-click menus (mouse and ⇧F10).
 * Stops the server it started. Run: PW_CHROMIUM_PATH=<chromium binary> bun run e2e:mcp [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";
import { fixtureLogin, keepTrusted, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5621);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
if (outDir) mkdirSync(outDir, { recursive: true });
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-mcp-e2e-")));
const app = join(tmp, "web-app");
cpSync(join(repo, "packages/fixtures/next-app"), app, { recursive: true });
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const files = { claude: join(tmp, ".claude.json"), codex: join(tmp, ".codex/config.toml"), gemini: join(tmp, ".gemini/settings.json"), repo: join(app, ".mcp.json"), local: join(app, ".claude/settings.local.json") };
const put = (f: string, t: string) => (mkdirSync(join(f, ".."), { recursive: true }), writeFileSync(f, t));
const read = (f: string) => readFileSync(f, "utf8");
put(files.claude, JSON.stringify({ numStartups: 7, mcpServers: { sentry: { type: "http", url: "https://mcp.sentry.example/mcp" }, context7: { command: "npx", args: ["-y", "context7"], env: { KEY: "s3cret" } } } }, null, 2));
const CODEX = `# mine\nmodel = "gpt-5"\n\n[mcp_servers.sentry] # the team's\nurl = "https://mcp.sentry.example/mcp/acme"\ntool_timeout_sec = 90\n\n[projects.${JSON.stringify(app)}]\ntrust_level = "trusted"\n`;
put(files.codex, CODEX);
put(files.gemini, '{\n  // my look\n  "theme": "x",\n  "security": { "folderTrust": { "enabled": false } }\n}\n');
put(files.repo, '{\n  "mcpServers": {\n    "database": { "command": "node", "args": ["./tools/db.js"] }\n  }\n}\n');
put(join(app, ".contracts/rules.md"), "# Shop\n\n## Always\nSHOP-1 an order keeps its number\n");
for (const a of [["init", "-q", "-b", "main"], ["add", "."], ["commit", "-qm", "first"]]) execFileSync("git", a, { cwd: app, env: gitEnv, stdio: "ignore" });
const snapshots = join(tmp, "snapshots");
mkdirSync(snapshots);
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), app, "--no-types", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const env: NodeJS.ProcessEnv = { ...gitEnv, HOME: tmp, PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_FAKE_AGENT: "1" };
for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "GEMINI_CLI_HOME"]) delete env[k];
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
process.on("exit", () => {
  try {
    process.kill(-server.pid!, "SIGKILL");
  } catch {
    /* gone already */
  }
  rmSync(tmp, { recursive: true, force: true });
});

let failed = 0;
const check = (ok: unknown, msg: string) => {
  if (ok) return console.log(`✓ ${msg}`);
  failed++;
  console.error(`✖ ${msg}`);
};
const seen = (l: Locator, timeout = 8000) => l.first().waitFor({ state: "visible", timeout }).then(() => true, () => false);
const gone = (l: Locator, timeout = 8000) => l.first().waitFor({ state: "hidden", timeout }).then(() => true, () => false);
const until = async (f: () => boolean) => {
  for (let i = 0; i < 80; i++) {
    try {
      if (f()) return true;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};

await signIn(server, app);
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1440, height: 900 }, httpCredentials: fixtureLogin(url) });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = async (n: string) => outDir && (await page.screenshot({ path: join(outDir, `${n}.png`) }));
const menu = () => page.getByRole("menu").last();
const closeMenu = async () => (await page.keyboard.press("Escape"), await gone(page.getByRole("menu")));

try {
  await keepTrusted(page, new URL(url).origin, app); // saving servers changes the assistant files
  await page.goto(url);
  await page.getByRole("tab", { name: /^Explorer/ }).waitFor({ timeout: 60000 });
  await page.waitForTimeout(2500);

  // Q: the question over the message box
  const ask = page.locator('[data-mcp-ask="database"]');
  check(await seen(ask, 15000), "Q1 a server from the repository is asked about over the message box");
  check((await ask.innerText()).includes("node ./tools/db.js"), "Q1 …with the command it would run");
  await shot("ask");
  await ask.click({ button: "right", position: { x: 30, y: 10 } });
  check((await seen(menu().getByText("Use it", { exact: true }))) && (await menu().getByText("Copy command").isVisible()), "Q2 its right-click menu");
  await closeMenu();
  await ask.getByRole("button", { name: "Show in Settings" }).click();

  const dialog = page.getByRole("dialog");
  const row = (n: string) => dialog.locator(`[data-mcp-row$=" ${n}"]`);
  const state = (n: string, who: string) => row(n).locator(`[data-mcp-state="${who}"]`);
  check(await seen(row("sentry")), "L1 the page lists the assistants' servers");
  check((await state("sentry", "codex").innerText()).includes("Different address"), "L1 …a different address is said");
  check(!(await dialog.innerText()).includes("s3cret"), "L2 MCP-3 a secret in a file isn't on the screen");
  check((await state("database", "claude").innerText()).includes("Waiting for your OK"), "L3 the repository's server waits");
  await page.waitForTimeout(500);
  await shot("list");
  await row("database").getByRole("button", { name: "Use it", exact: true }).click();
  check(await until(() => JSON.parse(read(files.local)).enabledMcpjsonServers[0] === "database"), "L3 MCP-4 Use it is kept in Claude Code's own settings");
  check(await gone(row("database").getByRole("button", { name: "Use it", exact: true })), "L3 …and it isn't asked again");

  // A: add to all three
  await dialog.getByRole("button", { name: "Add server" }).click();
  await page.keyboard.type("linear");
  await dialog.getByRole("textbox", { name: "Address" }).fill("https://mcp.linear.example/sign-in");
  await dialog.getByRole("button", { name: "Add a header" }).click();
  await dialog.getByLabel("Name of header 1").fill("Authorization");
  await dialog.getByLabel("Value of header 1").fill("Bearer $LINEAR_TOKEN");
  await shot("add");
  await dialog.getByRole("button", { name: "Add to 3 assistants" }).click();
  check(await seen(row("linear")), "A1 the new server is a row");
  check(JSON.parse(read(files.claude)).mcpServers.linear.headers.Authorization === "Bearer ${LINEAR_TOKEN}" && JSON.parse(read(files.claude)).numStartups === 7, "A1 MCP-1 Claude's file has it, and the rest of it");
  check(read(files.codex).startsWith(CODEX) && read(files.codex).includes('bearer_token_env_var = "LINEAR_TOKEN"'), "A1 MCP-1 Codex's file has it, and every other character of it");
  check(read(files.gemini).includes("// my look") && read(files.gemini).includes("https://mcp.linear.example/sign-in"), "A1 MCP-1 Gemini's file has it, with its comment");
  check(await row("linear").evaluate((el) => el === document.activeElement), "A2 the keyboard is on the new row");
  await dialog.getByRole("button", { name: "Add server" }).click();
  await page.keyboard.type("linear");
  await dialog.getByRole("textbox", { name: "Address" }).fill("https://x.example");
  await dialog.getByRole("button", { name: "Add to 3 assistants" }).click();
  check(await seen(dialog.getByText("already has a server named linear")), "A3 the same name again is refused");
  await dialog.getByRole("button", { name: "Back to the list" }).click();

  // E: edit one set up differently
  await row("sentry").getByRole("button", { name: "Edit sentry" }).click();
  check(await seen(dialog.getByText("Codex has a different address")), "E1 the edit says what differs");
  check(await dialog.getByText("kept as it is: tool_timeout_sec").isVisible(), "E1 …and what the app doesn't show");
  await shot("edit");
  await dialog.getByRole("button", { name: "Use Claude's for all" }).click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  check(await until(() => read(files.codex).startsWith(CODEX.replace("/mcp/acme", "/mcp"))), "E2 MCP-2 only that address changed in Codex's file");
  check((await seen(row("sentry"))) && !(await state("sentry", "codex").innerText()).includes("Different"), "E2 …and the row says so");
  await row("context7").getByRole("button", { name: "Add to Gemini" }).click();
  const hint = (who: string) => dialog.getByText(`${who}: Use an environment variable such as $TOKEN instead of a credential in the file.`);
  check((await seen(hint("Gemini"))) && !read(files.gemini).includes("s3cret"), "E3 a secret written in one file isn't copied to another, and it says what to do");
  await row("context7").getByRole("button", { name: "Edit context7" }).click();
  await dialog.getByRole("textbox", { name: "Command" }).fill('npx -y context7 "two words"');
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  check((await seen(hint("Claude"))) && JSON.parse(read(files.claude)).mcpServers.context7.env.KEY === "s3cret", "E4 MCP-3 …nor given to another command: the file stays as it was");
  await dialog.getByLabel("Value of variable 1").fill("$CONTEXT7_KEY");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  check(await until(() => JSON.parse(read(files.claude)).mcpServers.context7.args[2] === "two words"), "E4 a command's arguments, its secret now a variable of the computer");
  check(!read(files.claude).includes("s3cret") && read(files.claude).includes("CONTEXT7_KEY"), "E4 …and the secret is out of the file");

  // C: check, menus
  await dialog.getByRole("button", { name: "Check connections" }).click();
  check((await seen(state("context7", "claude").getByText("Connected"))) && (await state("linear", "codex").innerText()).includes("Sign in needed") && (await row("linear").getByRole("button", { name: "Sign in", exact: true }).isVisible()), "C1 Check connections says how each does");
  check(await dialog.getByRole("listitem", { name: "Notion" }).isVisible(), "C2 a server from the account is there, read only");
  await shot("checked");
  await row("linear").click({ button: "right", position: { x: 200, y: 20 } });
  const texts = await menu().innerText();
  check(["Edit", "Check connections", "Sign in to it in Codex…", "Copy", "Ask Claude about it", "Remove…"].every((t) => texts.includes(t)), "M1 the row's right-click menu");
  await shot("menu");
  await closeMenu();
  check(await row("linear").isVisible(), "M1 Esc closes the menu only");
  await row("linear").focus();
  await page.keyboard.press("Shift+F10");
  check(await seen(menu().getByText("Remove…")), "M2 …from the keyboard too");
  await closeMenu();
  await dialog.locator("[data-mcp-page]").click({ button: "right", position: { x: 300, y: 4 } });
  check(await seen(menu().getByText("Read again")), "M3 the page's own menu");
  await closeMenu();
  await dialog.getByRole("listitem", { name: "Notion" }).click({ button: "right" });
  check(await seen(menu().getByText("Copy address")), "M4 a read-only row's menu");
  await closeMenu();

  // R: remove from two
  await row("linear").getByRole("button", { name: "Remove linear" }).click();
  const box = dialog.getByRole("group", { name: "Remove linear" });
  await box.getByText("Gemini", { exact: true }).click();
  await shot("remove");
  await box.getByRole("button", { name: "Remove from 2" }).click();
  check(await until(() => !read(files.codex).includes("linear") && !read(files.claude).includes("linear")), "R1 MCP-2 it's gone from the two picked");
  check(read(files.gemini).includes("linear") && read(files.codex) === CODEX.replace("/mcp/acme", "/mcp"), "R1 …and still in the third; Codex's file is as it was");

  // changed outside: read again when the window comes back
  put(files.codex, `${read(files.codex)}\n[mcp_servers.outside]\ncommand = "x"\n`);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  check(await seen(row("outside")), "O1 MCP-1 what's added in the assistant itself shows up");
  put(files.codex, `x = = 1\n${CODEX}`);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const broken = dialog.locator('[data-mcp-broken="codex"]');
  check((await seen(broken)) && (await broken.innerText()).includes("line 1"), "O2 a file that can't be read is named with its line");
  await broken.click({ button: "right", position: { x: 300, y: 12 } });
  check(await seen(menu().getByText("Copy path")), "O2 …with its menu");
  await closeMenu();
  await shot("broken");
  await dialog.getByRole("button", { name: "Add server" }).click();
  check(await dialog.getByText("The file can't be read").isVisible(), "O3 nothing can be added to it");
  await dialog.getByRole("button", { name: "Back to the list" }).click();

  await page.keyboard.press("Escape");
  check((await gone(dialog)) && !(await ask.isVisible()), "Q3 the question over the message box is gone");

  // S: the servers' commands in the "/" list
  await dialog.waitFor({ state: "hidden" }).catch(() => {});
  const msg = page.getByRole("textbox", { name: "Message to Claude" });
  const slash = page.getByTestId("slash-skills");
  const option = (n: string | RegExp) => slash.getByRole("option", { name: n });
  await msg.click();
  await page.keyboard.type("/mcp");
  const asked: string[] = [];
  page.on("request", (r) => r.url().includes("/api/mcp/commands") && asked.push(r.url()));
  check((await seen(option("Show the MCP servers' commands"))) && !asked.length, "S1 MCP-6 the commands aren't asked for unasked");
  await option("Show the MCP servers' commands").click({ button: "right" });
  check(await seen(menu().getByText("Show the MCP servers", { exact: true })), "S1 …the row has a menu");
  await closeMenu();
  await option("Show the MCP servers' commands").click();
  check(await seen(option(/mcp__github__pr_review/)), "S2 asked, they're in the list");
  await shot("slash");
  await option(/mcp__github__triage/).click({ button: "right" });
  check(await seen(menu().getByText("Write in the message box")), "S2 …each with its menu");
  await closeMenu();
  await msg.fill("");
  await msg.click();
  await page.keyboard.type("/pr_re");
  await page.keyboard.press("Enter");
  check((await msg.inputValue()) === "/mcp__github__pr_review ", "S3 found by its own name, a pick writes it and waits");
  const sentTurns: string[] = [];
  page.on("request", (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/agent" && sentTurns.push(r.postDataJSON().prompt));
  await page.keyboard.type("456");
  await page.keyboard.press("Enter");
  check((await until(() => sentTurns.length > 0)) && sentTurns[0] === "/mcp__github__pr_review 456", `S4 MCP-5 it's sent with nothing added (${JSON.stringify(sentTurns[0])})`);
  await page.waitForFunction(() => !(window as any).__pvAgent.getState().running);
  await msg.click();
  await page.keyboard.type("hello [[mcp]]");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  await page.waitForFunction(() => !(window as any).__pvAgent.getState().running);
  await page.keyboard.type("/ord");
  check((sentTurns[1]?.length ?? 0) > "hello [[mcp]]".length, "S4 …where a plain message gets the contracts");
  check((await seen(option(/mcp__shop__orders/))) && !(await option(/mcp__github/).count()), "S5 a conversation tells the ones there are now");
  await msg.fill("");

  check(existsSync(files.local) && !existsSync(join(app, ".explorer")), "Q3 nothing else was written into the project");
} catch (e) {
  failed++;
  console.error(e);
  if (outDir) await page.screenshot({ path: join(outDir, "crash.png") });
}
check(!errors.length, `no page errors ${errors.slice(0, 3).join(" | ")}`);
await browser.close();
console.log(failed ? `✖ ${failed} failed` : "✔ mcp e2e passed");
process.exit(failed ? 1 : 0);
