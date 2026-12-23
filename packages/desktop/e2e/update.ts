/**
 * The packaged macOS app updating itself, for real: a copy of the built app in a temp folder finds a
 * higher version in a local release list (PERVIDERE_UPDATE_FEED), downloads and verifies it, quits,
 * is swapped and opens again as the new version. macOS only, after `bun run desktop:build`:
 *   bun packages/desktop/e2e/update.ts
 * Uses a HOME of its own; ends the app processes it started (by the temp folder's path).
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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
const versionOf = (app: string) => sh("plutil", "-extract", "CFBundleShortVersionString", "raw", "-o", "-", plist(app));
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
  sh("codesign", "--force", "--deep", "--sign", "-", newApp);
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

  const home = join(tmp, "home");
  mkdirSync(home);
  const child = spawn(join(app, "Contents/MacOS/Pervidere"), [`--user-data-dir=${join(tmp, "profile")}`], { env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home, PERVIDERE_UPDATE_FEED: `http://127.0.0.1:${feed.port}` }, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (d) => {
    process.stdout.write(d);
    out += d;
  });
  const base = await until("the app opens its page", 60_000, () => /opening (http:\S+)/.exec(out)?.[1]);
  await Bun.sleep(3000); // the page loads: closing the window goes through it
  const api = async (op: string) => (await (await fetch(new URL(`/api/app-update${op}`, base), op ? { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" } : {})).json()) as AppUpdateState;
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
  await until("the new version is in place", 60_000, () => existsSync(plist(app)) && versionOf(app) === next);
  sh("codesign", "--verify", "--deep", "--strict", app);
  console.log(`✓ replaced by ${next}`);
  await until("the new version opens", 60_000, () => pids().some((p) => p !== before));
  for (const left of [".Pervidere-old.app", ".Pervidere-new.app"]) if (existsSync(join(tmp, "Applications", left))) throw new Error(`${left} was left behind`);
  console.log("✓ and opened again");
} finally {
  for (const p of pids()) process.kill(p, "SIGTERM");
  await feed?.stop(true);
  await Bun.sleep(1500);
  rmSync(tmp, { recursive: true, force: true });
}
