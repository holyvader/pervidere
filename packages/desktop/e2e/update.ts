/**
 * The packaged macOS app updating itself, for real: a copy of the built app in a temp folder finds a
 * higher version in a local release list (PERVIDERE_UPDATE_FEED), downloads and verifies it, quits,
 * is swapped and opens again as the new version. macOS only, after `bun run desktop:build`:
 *   bun packages/desktop/e2e/update.ts
 * In CI it also saves a (made-up) Jira sign-in in the real keychain and checks that the new build, which
 * macOS sees as another program, reads it without a prompt; elsewhere your keychain is left alone.
 * Uses a HOME of its own (but in CI); ends the app processes it started (by the temp folder's path).
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AppUpdateState } from "@pervidere/schema";
import { archiveName } from "../../scanner/src/appUpdate.ts";

if (process.platform !== "darwin") throw new Error("macOS only");
const desktop = resolve(import.meta.dir, "..");
const arch = process.arch === "arm64" ? "arm64" : "x64";
const { version } = (await Bun.file(join(desktop, "package.json")).json()) as { version: string };
const next = `${version.split(".")[0]}.${Number(version.split(".")[1]) + 1}.0`;
const built = join(desktop, "out", `Pervidere-darwin-${arch}`, "Pervidere.app");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-update-")));
const sh = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { encoding: "utf8" }).trim();
const plist = (app: string) => join(app, "Contents/Info.plist");
/** The version of an app that may be moving away right now (the swap is two renames): undefined while it isn't there. */
const versionIfThere = (app: string) => {
  const r = spawnSync("plutil", ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", plist(app)], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : undefined;
};
const pids = () => {
  try {
    return sh("pgrep", "-f", join(tmp, "Applications", "Pervidere.app", "Contents/MacOS/Pervidere")).split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
};
async function until<T>(what: string, ms: number, f: () => T | Promise<T>): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(300)) {
    const v = await f();
    if (v) return v as NonNullable<T>;
  }
  throw new Error(`Timed out: ${what}`);
}

/** Whether a server reads the saved Jira sign-in at once: a keychain prompt nobody answers is "asked". */
async function signIn(base: string): Promise<"read" | "asked" | "not set" | "refused"> {
  try {
    const r = await fetch(new URL("/api/plugins/secrets?id=jira", base), { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return "refused";
    return ((await r.json()) as { secrets: { set: boolean }[] }).secrets.every((x) => x.set) ? "read" : "not set";
  } catch (e) {
    return (e as Error).name === "TimeoutError" ? "asked" : "refused";
  }
}

/** The real keychain and data folder: on a throwaway machine only. */
const keychain = process.env.CI === "true";
const dataDir = join(homedir(), "Library/Application Support/dev.pervidere.app");
let feed: ReturnType<typeof Bun.serve> | undefined;
try {
  // the installed app, and the "new version": the same build with a higher number, signed again
  const app = join(tmp, "Applications", "Pervidere.app");
  const newApp = join(tmp, "new", "Pervidere.app");
  for (const [to, dir] of [[app, "Applications"], [newApp, "new"]] as const) {
    mkdirSync(join(tmp, dir));
    sh("ditto", built, to);
  }
  sh("plutil", "-replace", "CFBundleShortVersionString", "-string", next, plist(newApp));
  // another identifier: another code hash, as a really newer build has
  const serverOf = (a: string) => join(a, "Contents/Resources/pervidere-server");
  sh("codesign", "--force", "--sign", "-", "--identifier", "pervidere-server-next", serverOf(newApp));
  sh("codesign", "--force", "--deep", "--sign", "-", newApp);
  const cdhash = (f: string) => /CDHash=(\w+)/.exec(spawnSync("codesign", ["-dvvv", f], { encoding: "utf8" }).stderr)?.[1];
  if (!cdhash(serverOf(app)) || cdhash(serverOf(app)) === cdhash(serverOf(newApp))) throw new Error("The new build has the old one's code hash: the keychain check would prove nothing");
  const zip = join(tmp, archiveName(next, arch));
  sh("ditto", "-c", "-k", "--sequesterRsrc", "--keepParent", newApp, zip);
  const digest = `sha256:${createHash("sha256").update(readFileSync(zip)).digest("hex")}`;
  feed = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const { pathname, origin } = new URL(req.url);
      if (pathname === "/releases") return Response.json([{ tag_name: `desktop-v${next}`, draft: false, assets: [{ name: archiveName(next, arch), size: Bun.file(zip).size, digest, browser_download_url: `${origin}/download/app.zip` }] }]);
      if (pathname === "/download/app.zip") return new Response(Bun.file(zip));
      return new Response(`# Changelog\n\n## ${next}\n- New: A test release\n`);
    },
  });

  const home = keychain ? homedir() : join(tmp, "home");
  mkdirSync(home, { recursive: true });
  const child = spawn(join(app, "Contents/MacOS/Pervidere"), [`--user-data-dir=${join(tmp, "profile")}`], { env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home, PERVIDERE_UPDATE_FEED: `http://127.0.0.1:${feed.port}` }, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (d) => {
    process.stdout.write(d);
    out += d;
  });
  const base = await until("the app opens its page", 60_000, () => /opening (http:\S+)/.exec(out)?.[1]);
  await Bun.sleep(3000); // the page loads: closing the window goes through it
  const api = async (op: string) => (await (await fetch(new URL(`/api/app-update${op}`, base), op ? { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" } : {})).json()) as AppUpdateState;
  if (keychain) {
    const { plugins } = (await (await fetch(new URL("/api/plugins", base))).json()) as { plugins: { id: string; integrity: string }[] };
    const r = await fetch(new URL("/api/plugins/secrets/set", base), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "jira", integrity: plugins.find((p) => p.id === "jira")!.integrity, name: "api-token", host: "e2e.atlassian.net", username: "e2e@example.test", value: "made-up" }),
    });
    if (!r.ok) throw new Error(`Couldn't save the sign-in: ${await r.text()}`);
    if ((await signIn(base)) !== "read") throw new Error("The build can't read what it saved");
    // the check means something only if the new build is refused (or asks) without the hand-over
    const other = spawn(serverOf(newApp), ["--port", "0", "--snapshots", join(dataDir, "snapshots"), "--builtin-plugins", join(newApp, "Contents/Resources/builtin-plugins")], { stdio: ["pipe", "pipe", "ignore"] });
    let said = "";
    other.stdout.on("data", (d) => (said += d));
    const at = await until("the new build's server", 30_000, () => /PERVIDERE_SERVER_URL=(\S+)/.exec(said)?.[1]);
    const before = await signIn(at);
    other.kill("SIGKILL");
    if (before === "read") throw new Error("The new build reads the sign-in without a hand-over: the check proves nothing");
    console.log(`✓ without a hand-over the new build can't read the sign-in (${before})`);
  }
  let s = await api("/check");
  if (s.phase !== "available" || s.release?.version !== next || s.blocked) throw new Error(`Not offered: ${JSON.stringify(s)}`);
  console.log(`✓ ${version} is offered ${next}`);
  await api("/download");
  s = await until("the download", 180_000, async () => {
    const x = await api("");
    return x.phase === "downloading" || x.phase === "verifying" ? undefined : x;
  });
  if (s.phase !== "ready") throw new Error(`Not ready: ${JSON.stringify(s)}`);
  console.log("✓ downloaded and verified");
  const before = child.pid!;
  await api("/install");
  await until("the app quits", 30_000, () => child.exitCode !== null || child.signalCode !== null);
  await until("the new version is in place", 60_000, () => versionIfThere(app) === next);
  sh("codesign", "--verify", "--deep", "--strict", app);
  console.log(`✓ replaced by ${next}`);
  await until("the new version opens", 60_000, () => pids().some((p) => p !== before));
  if (keychain) {
    const port = await until("the new version's server", 60_000, () => {
      const pid = spawnSync("pgrep", ["-f", `${serverOf(app)} --port`], { encoding: "utf8" }).stdout.trim().split("\n")[0];
      return pid ? /127\.0\.0\.1:(\d+)/.exec(spawnSync("lsof", ["-a", "-p", pid, "-iTCP", "-sTCP:LISTEN", "-P", "-n"], { encoding: "utf8" }).stdout)?.[1] : undefined;
    });
    const after = await signIn(`http://127.0.0.1:${port}`);
    if (after !== "read") throw new Error(`The new version can't read the sign-in without asking (${after})`);
    console.log("✓ the new version reads the saved sign-in without a prompt");
  }
  for (const left of [".Pervidere-old.app", ".Pervidere-new.app"]) if (existsSync(join(tmp, "Applications", left))) throw new Error(`${left} was left behind`);
  console.log("✓ and opened again");
} finally {
  for (const p of pids()) process.kill(p, "SIGTERM");
  await feed?.stop(true);
  await Bun.sleep(1500);
  rmSync(tmp, { recursive: true, force: true });
}
