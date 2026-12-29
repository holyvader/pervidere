/** macOS only. Reject tampered bundles and publisher mismatches, then check the release ZIP. */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AppUpdater, archiveName, feedFrom, verifyUpdateBundle } from "../../scanner/src/appUpdate.ts";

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
  // another identifier: another code hash, as a really newer build has
  const serverOf = (a: string) => join(a, "Contents/Resources/pervidere-server");
  sh("codesign", "--force", "--sign", "-", "--identifier", "pervidere-server-next", serverOf(newApp));
  sh("codesign", "--force", "--deep", "--sign", "-", newApp);
  const cdhash = (f: string) => /CDHash=(\w+)/.exec(spawnSync("codesign", ["-dvvv", f], { encoding: "utf8" }).stderr)?.[1];
  if (!cdhash(serverOf(app)) || cdhash(serverOf(app)) === cdhash(serverOf(newApp))) throw new Error("The new build has the old one's code hash: the keychain check would prove nothing");
  // In ad hoc CI, modifying the sealed plist must fail even with a matching ZIP digest.
  // Developer ID CI instead checks rejection of an intact ad hoc replacement.
  if (!process.env.PERVIDERE_TEAM_ID) sh("plutil", "-insert", "TestAfterSigning", "-bool", "YES", plist(newApp));
  let offered = next;
  let zip = join(tmp, archiveName(next, arch));
  sh("ditto", "-c", "-k", "--sequesterRsrc", "--keepParent", newApp, zip);
  let digest = `sha256:${createHash("sha256").update(readFileSync(zip)).digest("hex")}`;
  feed = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const { pathname, origin } = new URL(req.url);
      if (pathname === "/releases") return Response.json([{ tag_name: `desktop-v${offered}`, draft: false, assets: [{ name: archiveName(offered, arch), size: Bun.file(zip).size, digest, browser_download_url: `${origin}/download/app.zip` }] }]);
      if (pathname === "/download/app.zip") return new Response(Bun.file(zip));
      return new Response(`# Changelog\n\n## ${offered}\n- New: A test release\n`);
    },
  });
  if (process.env.PERVIDERE_TEAM_ID) await verifyUpdateBundle(built, app);
  let installed = false;
  const updater = new AppUpdater({
    app, version, dir: join(tmp, "updates"), arch,
    feed: feedFrom(`http://127.0.0.1:${feed.port}`),
    onInstall: () => { installed = true; },
  });
  if ((await updater.check()).phase !== "available") throw new Error("Missing test release");
  if (updater.download().phase !== "downloading") throw new Error("Download failed to start");
  await until("verification", 180_000, () => !["downloading", "verifying"].includes(updater.state().phase));
  const result = updater.install();
  if (installed || !result.error || result.phase !== "available" || versionIfThere(app) !== version)
    throw new Error("Unexpected update candidate was not rejected");
  if (!/PervidereTeam|Developer ID|requirement|signature|signed|code object|invalid|modified|sealed|Info.plist/i.test(result.error))
    throw new Error(result.error);
  console.log("The original build was retained. No handover requested.");

  // Check the actual release ZIP in both modes. Keep real secrets out of CI.
  {
    offered = version;
    zip = join(desktop, "out", archiveName(version, arch));
    digest = `sha256:${createHash("sha256").update(readFileSync(zip)).digest("hex")}`;
    const valid = new AppUpdater({
      app, version: "0.0.0", dir: join(tmp, "signed"), arch,
      feed: feedFrom(`http://127.0.0.1:${feed.port}`),
      onInstall: update => { installed = update.version === version; },
    });
    if ((await valid.check()).phase !== "available" || valid.download().phase !== "downloading")
      throw new Error("Missing test archive");
    await until("signed verification", 180_000, () => !["downloading", "verifying"].includes(valid.state().phase));
    const checked = valid.install();
    if (!installed || checked.phase !== "ready") throw new Error(checked.error ?? "Release archive was rejected");
  }
} finally {
  await feed?.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
