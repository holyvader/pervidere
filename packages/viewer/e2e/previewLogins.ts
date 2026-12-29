/**
 * Saved logins in the live preview, end to end: its own small React app (a sign-in form, a two-step one,
 * a page without one) behind vite on APP_PORT, the viewer's dev server on PORT with a keychain in memory.
 * Saves a login from the key button (it's filled in at once), fills it with one click after a reload,
 * the two-step form, the page without a form, the right-click menu, edit and delete; and checks that the
 * password never comes back to the viewer.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/previewLogins.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const viewer = join(repo, "packages/viewer");
const port = Number(process.env.PORT ?? 5431);
const appPort = Number(process.env.APP_PORT ?? 5432);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];

const app = realpathSync(mkdtempSync(join(tmpdir(), "pv-logins-app-")));
symlinkSync(join(viewer, "node_modules"), join(app, "node_modules"), "dir");
const files: Record<string, string> = {
  "package.json": JSON.stringify({ name: "logins-app", private: true, type: "module", dependencies: { react: "*", "react-dom": "*" } }),
  "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", strict: true, module: "ESNext", moduleResolution: "bundler", target: "ES2022", skipLibCheck: true }, include: ["src"] }),
  "vite.config.mjs": "export default { esbuild: { jsx: 'automatic' }, cacheDir: '.vite-cache' };\n",
  "index.html": '<!doctype html><html><body style="font-family:system-ui;padding:40px"><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n',
  "src/main.tsx": 'import { createRoot } from "react-dom/client";\nimport { App } from "./App";\ncreateRoot(document.getElementById("root")!).render(<App />);\n',
  "src/App.tsx": `import { useState } from "react";
export function App() {
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [second, setSecond] = useState(false);
  const at = location.pathname;
  if (at === "/none") return <p>Nothing to sign in to</p>;
  const steps = at === "/steps";
  return (
    <form onSubmit={(e) => (e.preventDefault(), setSecond(true))}>
      <h1>Sign in</h1>
      {!steps && <p><input aria-label="search" /></p>}
      {(!steps || !second) && <p><input aria-label="user" name="email" value={user} onChange={(e) => setUser(e.target.value)} /></p>}
      {(!steps || second) && <p><input aria-label="pass" type="password" value={pass} onChange={(e) => setPass(e.target.value)} /></p>}
      <button>Continue</button>
      <output>{user}/{pass}</output>
    </form>
  );
}
`,
};
for (const [f, text] of Object.entries(files)) {
  mkdirSync(join(app, f, ".."), { recursive: true });
  writeFileSync(join(app, f), text);
}
const snapshots = join(app, ".explorer/snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), app, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const spawnGroup = (cmd: string, args: string[], cwd: string, env: Record<string, string> = {}): ChildProcess => spawn(cmd, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
const appServer = spawnGroup(join(viewer, "node_modules/.bin/vite"), ["--port", String(appPort), "--strictPort"], app);
appServer.stdout!.resume();
appServer.stderr!.resume();
const server = spawnGroup("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], repo, { PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_FAKE_KEYCHAIN: "1" });
process.on("exit", () => {
  for (const p of [appServer, server])
    try {
      process.kill(-p.pid!, "SIGTERM");
    } catch {
      /* gone */
    }
  rmSync(app, { recursive: true, force: true });
});
const waitFor = async (u: string) => {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(u)).ok) return;
    } catch {
      /* not yet */
    }
    await Bun.sleep(200);
  }
  throw new Error(`${u} didn't start`);
};
await waitFor(`http://localhost:${appPort}/`);
await signIn(server, app);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, args: ["--site-per-process"] });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
await ctx.addInitScript(([key, target]) => localStorage.setItem(key!, JSON.stringify(target)), [`pervidere.previewTarget:${app}`, `http://localhost:${appPort}`]);
const page = await ctx.newPage();
page.setDefaultTimeout(8000);
const answers: string[] = [];
page.on("response", (r) => r.url().includes("/api/preview-logins") && void r.text().then((t) => answers.push(t), () => {}));
const shot = async (name: string) => void (outDir && (await page.screenshot({ path: join(outDir, `${name}.png`) }).catch(() => {})));
const fail = async (why: string): Promise<never> => {
  await shot("logins-fail");
  console.error(`FAIL: ${why}`);
  process.exit(1);
};
const step = (s: string) => console.log(`✓ ${s}`);
const frame = page.frameLocator("iframe.pv-preview__frame");
const shows = (text: string, why: string) => frame.locator("output", { hasText: new RegExp(`^${text}$`) }).waitFor({ timeout: 6000 }).catch(() => fail(why));
const key = (name: RegExp) => page.locator(".pv-preview__bar").getByRole("button", { name });
const goTo = async (path: string) => {
  await page.locator(".pv-addr__show").click();
  await page.locator(".pv-addr__input").fill(`http://localhost:${appPort}${path}`);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
};

await page.goto(url);
await page.waitForFunction(() => (window as unknown as { __pv?: { getState(): { snapshot?: unknown } } }).__pv?.getState().snapshot, null, { timeout: 30_000 });
await page.evaluate(() => (window as unknown as { __pv: { getState(): { setViewMode(v: string): void } } }).__pv.getState().setViewMode("preview"));
await frame.locator("output").waitFor({ timeout: 20_000 });
await page.waitForTimeout(1500);

// the address's suggestions lie over the route bar and the page, also in a narrow panel (nothing clips them)
await page.locator(".pv-addr__show").click();
await page.locator(".pv-addr__drop").waitFor({ timeout: 3000 }).catch(() => fail("no suggestions"));
const covered = await page.evaluate(() => {
  const drop = document.querySelector(".pv-addr__drop")!;
  const r = drop.getBoundingClientRect();
  const over = [0.02, 0.5, 0.98].flatMap((x) => [0.05, 0.5, 0.95].map((y) => document.elementFromPoint(r.left + r.width * x, r.top + r.height * y)));
  return r.height < 30 || r.right > innerWidth || r.bottom > innerHeight || over.some((el) => !el || !drop.contains(el));
});
await shot("address-suggestions");
if (covered) await fail("the suggestions are hidden or cut off");
await page.locator(".pv-addr__drop .pv-addr__chip--new").click();
await page.getByText("New address", { exact: true }).waitFor({ timeout: 3000 }).catch(() => fail("a click in the suggestions did nothing"));
await page.getByRole("button", { name: "Cancel", exact: true }).click();
step("the address's suggestions lie over the page");

// no login yet: the key opens the dialog; saved, it's filled in
await key(/^Save a login for this address/).click();
await page.getByLabel("User name or email").fill("ada@example.com");
await page.locator("[name=pv-login-password]").fill("s3cret");
await shot("logins-dialog");
await page.getByRole("button", { name: "Save and fill in" }).click();
await shows("ada@example.com/s3cret", "not filled in after saving");
if (await frame.getByLabel("search").inputValue()) await fail("the search field was filled in");
await shot("logins-filled");
step("save a login: filled in, and React saw it");

// a new page: one click
await page.locator(".pv-preview__bar").getByRole("button", { name: "Reload", exact: true }).click();
await shows("/", "the reload kept the fields");
await page.waitForTimeout(800);
await key(/^Fill in ada@example\.com/).click();
await shows("ada@example.com/s3cret", "one click didn't fill it in");
step("one click fills it in");

// two steps: the user name, then the password
await goTo("/steps");
await key(/^Fill in ada/).click();
await shows("ada@example.com/", "the first step's user name");
await page.getByText("Click the key again when the page asks for the password").waitFor({ timeout: 3000 }).catch(() => fail("no hint after the first step"));
await frame.getByRole("button", { name: "Continue" }).focus();
await page.keyboard.press("Enter");
await frame.getByLabel("pass").waitFor();
await key(/^Fill in ada/).click();
await shows("ada@example.com/s3cret", "the second step's password");
step("a two-step sign-in");

await goTo("/none");
await key(/^Fill in ada/).click();
await page.getByText("There's no sign-in form on this page.").waitFor({ timeout: 5000 }).catch(() => fail("no notice on a page without a form"));
step("a page without a sign-in form says so");

// right-click: the menu; edit; delete
const menu = page.getByRole("menu").first();
await key(/^Fill in ada/).click({ button: "right" });
await menu.getByRole("menuitem", { name: /Fill in ada/ }).waitFor({ timeout: 3000 }).catch(() => fail("no menu on the key"));
await shot("logins-menu");
await menu.getByRole("menuitem", { name: "Edit" }).click();
await page.getByRole("menuitem", { name: "ada@example.com", exact: true }).click();
await page.getByLabel("User name or email").fill("bob");
await page.getByRole("button", { name: "Save", exact: true }).click();
await key(/^Fill in bob/).waitFor({ timeout: 3000 }).catch(() => fail("the edit didn't show"));
await key(/^Fill in bob/).click({ button: "right" });
await menu.getByRole("menuitem", { name: "Delete" }).click();
await page.getByRole("menuitem", { name: "bob", exact: true }).click();
await key(/^Save a login for this address/).waitFor({ timeout: 3000 }).catch(() => fail("still there after Delete"));
step("the menu: edit, delete");

if (!answers.length || answers.some((a) => a.includes("s3cret"))) await fail("a password came back to the viewer");
step("the password never came back to the viewer");
await browser.close();
process.exit(0);
