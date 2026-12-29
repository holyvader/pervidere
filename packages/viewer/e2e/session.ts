/**
 * The dev server asks for a login (a password it prints for each run) and runs nothing in a project before it
 * is trusted. A script here signs in with these: `signIn` for the server it started, `openViewer` for one given
 * in VIEWER_URL (with its password in VIEWER_PASSWORD) or, without it, one started on a fixture. Then the page
 * gets `httpCredentials: fixtureLogin(url)` and the script's own calls go through `sessionFetch`.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { fixtureLogin, ready, keepLogin, waitFor } from "../../scanner/test/localSession.ts";

export { fixtureLogin, sessionFetch } from "../../scanner/test/localSession.ts";

/** Waits for the server a script started (stdout and stderr piped), signs in and trusts these projects. */
export async function signIn(server: ChildProcess, ...roots: string[]) {
  const base = await waitFor(server, /(http:\/\/localhost:\d+)\//, 60_000);
  for (const root of roots) await ready(base, root);
  if (process.env.KEEP) console.log(`(KEEP=1: sign in at ${base}/ as ${fixtureLogin(base).username}, password ${fixtureLogin(base).password})`);
}

/** Trusts a project again: writing its agents, skills or flows takes the trust back, as in the app. */
export const trustAgain = (url: string, root: string) => ready(url, root);

/**
 * Trusts the project again before each thing the page runs in it: for a script that keeps saving flows, agents and
 * skills, each of which takes the trust back.
 */
export async function keepTrusted(page: Page, url: string, root: string) {
  await page.route(/\/api\/(agent|threads|scripts|tests|git|terminal|mcp)(\/|\?|$)/, async (route) => {
    if (route.request().method() === "POST") await trustAgain(url, root).catch(() => undefined);
    await route.fallback();
  });
}

/** Answers the trust dialog (IDE-67) each time another project of the script opens: trusted, as its first one is. Returns what stops it. */
export async function trustWhenAsked(page: Page, answer: "Trust for this session" | "Stay in Restricted mode" = "Trust for this session") {
  const yes = page.locator("[role=dialog]", { has: page.locator("[data-trust]") }).getByRole("button", { name: answer });
  // (the button is off while the answer is on its way, and gone after it)
  await page.addLocatorHandler(yes, () => yes.click({ timeout: 2000 }).catch(() => undefined));
  return () => page.removeLocatorHandler(yes);
}

/** A server that already runs (VIEWER_URL + VIEWER_PASSWORD). */
export function givenViewer() {
  const url = process.env.VIEWER_URL;
  if (!url) return undefined;
  if (!process.env.VIEWER_PASSWORD) throw new Error("VIEWER_URL needs VIEWER_PASSWORD: the password that server printed when it started");
  keepLogin(url, process.env.VIEWER_PASSWORD);
  return url.endsWith("/") ? url : `${url}/`;
}

const freePort = () =>
  new Promise<number>((ok, fail) => {
    const s = createServer().once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => ok(port));
    });
  });

/** The given server, or one of its own, stopped when the script ends: on PERVIDERE_SNAPSHOTS when set, else on a fixture of packages/fixtures. */
export async function openViewer(fixture = "next-app") {
  const given = givenViewer();
  if (given) return given;
  const repo = realpathSync(join(import.meta.dir, "../../.."));
  const root = join(repo, "packages/fixtures", fixture);
  const own = process.env.PERVIDERE_SNAPSHOTS;
  const snapshots = own ?? mkdtempSync(join(realpathSync(tmpdir()), "pv-viewer-"));
  if (!own) execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), root, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
  const port = await freePort();
  const server = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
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
    if (!own) rmSync(snapshots, { recursive: true, force: true });
  });
  await signIn(server, ...(own ? [] : [root]));
  // the scripts using this end by running out of work, not with process.exit: the server must not hold them
  server.unref();
  for (const s of [server.stdout, server.stderr]) (s as unknown as { unref?(): void }).unref?.();
  return `http://localhost:${port}/`;
}
