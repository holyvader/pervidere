import { afterAll, afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appUpdateRequest, AppUpdater, archiveName, blockedReason, feedFrom, newer, pickRelease } from "../src/appUpdate.ts";

/* The desktop app updating itself: which release is offered, and that only a checked download gets through. */

const ASSETS = "https://github.com/holyvader/pervidere/releases/download/";
const sha = "a".repeat(64);
const release = (v: string, asset: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  tag_name: `desktop-v${v}`,
  assets: [{ name: archiveName(v, "arm64"), size: 10, digest: `sha256:${sha}`, browser_download_url: `${ASSETS}desktop-v${v}/${archiveName(v, "arm64")}`, ...asset }],
  ...extra,
});

const tmp = mkdtempSync(join(tmpdir(), "pv-app-update-"));
const servers: { stop: (force?: boolean) => unknown }[] = [];
afterEach(() => void servers.splice(0).forEach((s) => s.stop(true)));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

test("versions compare number by number", () => {
  expect(newer("0.10.0", "0.9.9")).toBe(true);
  expect(newer("0.8.0", "0.8.0")).toBe(false);
  expect(newer("0.7.9", "0.8.0")).toBe(false);
});

test("the newest release with an archive for this CPU is offered", () => {
  const pick = (list: unknown, current = "0.8.0") => pickRelease(list, current, "arm64", ASSETS)?.version;
  expect(pick([release("0.8.1"), release("0.10.0"), release("0.9.0")])).toBe("0.10.0");
  expect(pick([release("0.8.0"), release("0.7.0")])).toBeUndefined();
  // older releases had the .dmg only; another CPU's archive; a draft; another tag
  expect(pick([release("0.9.0", { name: "Pervidere_0.9.0_arm64.dmg" })])).toBeUndefined();
  expect(pick([release("0.9.0", { name: archiveName("0.9.0", "x64") })])).toBeUndefined();
  expect(pick([release("0.9.0", {}, { draft: true })])).toBeUndefined();
  expect(pick([{ ...release("0.9.0"), tag_name: "v0.9.0" }])).toBeUndefined();
  // no checksum, or a file from elsewhere
  expect(pick([release("0.9.0", { digest: null })])).toBeUndefined();
  expect(pick([release("0.9.0", { browser_download_url: "https://example.com/x.zip" })])).toBeUndefined();
  expect(pick({ message: "Not Found" })).toBeUndefined();
});

test("another release list is taken from loopback http only", () => {
  expect(feedFrom("http://127.0.0.1:4000").releases).toBe("http://127.0.0.1:4000/releases");
  for (const bad of [undefined, "", "https://127.0.0.1:1", "http://example.com:80", "http://127.0.0.1", "http://localhost:1", "http://a:b@127.0.0.1:1"]) expect(feedFrom(bad).assets).toBe(ASSETS);
});

test("an app on its installer or moved aside by macOS can't be replaced", () => {
  expect(blockedReason("/Volumes/Pervidere 0.8.0/Pervidere.app")).toContain("Applications");
  expect(blockedReason("/private/var/folders/x/AppTranslocation/1/d/Pervidere.app")).toContain("Applications");
  expect(blockedReason(join(tmp, "nowhere", "Pervidere.app"))).toContain("can't change");
});

const body = Buffer.alloc(3_000_000, "pervidere");
let n = 0;
function updater(opts: { team?: string; digest?: string; size?: number; bundle?: string; version?: string; fail?: string; slow?: boolean; releases?: () => Response } = {}) {
  const dir = join(tmp, String(n++));
  const app = join(dir, "Applications", "Pervidere.app");
  mkdirSync(app, { recursive: true });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const { pathname, origin } = new URL(req.url);
      if (pathname === "/releases")
        return opts.releases?.() ?? Response.json([release("0.9.0", { size: opts.size ?? body.length, digest: opts.digest ?? `sha256:${createHash("sha256").update(body).digest("hex")}`, browser_download_url: `${origin}/download/a.zip` })]);
      if (pathname === "/changelog/desktop-v0.9.0") return new Response("## 0.9.0\n- New: X\n");
      if (!opts.slow) return new Response(body);
      return new Response(new ReadableStream({ start: (c) => c.enqueue(body.subarray(0, 1000)) }));
    },
  });
  servers.push(server);
  const installs: unknown[] = [];
  const cmds: string[] = [];
  const u = new AppUpdater({
    app,
    version: "0.8.0",
    dir: join(dir, "update"),
    arch: "arm64",
    feed: feedFrom(`http://127.0.0.1:${server.port}`),
    onInstall: (x) => installs.push(x),
    run: async (cmd, args) => {
      const name = cmd.split("/").pop()!;
      cmds.push(name);
      if (name === opts.fail) throw new Error(`${name} said no`);
      if (name === "ditto") mkdirSync(join(args[3]!, "Pervidere.app"));
      if (args.includes("PervidereTeam")) return opts.team ?? "TESTTEAM01";
      return args.includes("CFBundleIdentifier") ? (opts.bundle ?? "dev.pervidere.app") : (opts.version ?? "0.9.0");
    },
  });
  const settle = async () => {
    for (let i = 0; i < 200 && ["downloading", "verifying"].includes(u.state().phase); i++) await Bun.sleep(20);
    return u.state();
  };
  return { u, dir: join(dir, "update"), installs, cmds, settle };
}

test("check, download, verify, install", async () => {
  const { u, dir, installs, cmds, settle } = updater();
  expect(u.install().phase).toBe("idle"); // nothing to install yet
  expect(await u.check()).toMatchObject({ phase: "available", release: { version: "0.9.0", size: body.length, changelog: "## 0.9.0\n- New: X\n" } });
  expect(u.download().phase).toBe("downloading");
  expect((await settle()).phase).toBe("ready");
  expect(cmds).toEqual(["ditto", "plutil", "plutil", "plutil", "codesign", "codesign", "codesign", "spctl"]);
  expect(existsSync(join(dir, "update.zip"))).toBe(false);
  // a check now keeps what's ready
  expect((await u.check()).phase).toBe("ready");
  u.install();
  expect(installs).toEqual([{ staged: join(dir, "staged", "Pervidere.app"), version: "0.9.0" }]);
});

test("ad hoc installations still verify both bundles and the sidecar before installing", async () => {
  const { u, installs, cmds, settle } = updater({ team: "adhoc" });
  await u.check();
  u.download();
  expect((await settle()).phase).toBe("ready");
  expect(cmds).toEqual(["ditto", "plutil", "plutil", "plutil", "codesign", "codesign", "codesign"]);
  u.install();
  expect(installs).toHaveLength(1);
});

test.each([
  ["invalid local signing mode", { team: "unknown" }, "Developer ID"],
  ["a damaged ad hoc signature", { team: "adhoc", fail: "codesign" }, "codesign said no"],
  ["a wrong checksum", { digest: `sha256:${sha}` }, "checksum"],
  ["a file cut short", { size: body.length + 1 }, "ended early"],
  ["a file too long", { size: 1000 }, "larger"],
  ["another app", { bundle: "com.example" }, "another app"],
  ["another version", { version: "0.8.5" }, "another version"],
  ["an unapproved application", { fail: "spctl" }, "spctl said no"],
  ["a broken signature", { fail: "codesign" }, "codesign said no"],
] as const)("%s is never offered for install", async (_name, opts, message) => {
  const { u, dir, installs, settle } = updater(opts);
  await u.check();
  u.download();
  const s = await settle();
  expect(s.phase).toBe("available");
  expect(s.error).toContain(message);
  expect(existsSync(join(dir, "staged"))).toBe(false);
  u.install();
  expect(installs).toEqual([]);
});

test("a cancelled download can start again", async () => {
  const { u, settle } = updater({ slow: true });
  await u.check();
  u.download();
  await Bun.sleep(100);
  u.cancel();
  const s = await settle();
  expect(s.phase).toBe("available");
  expect(s.error).toBeUndefined();
  expect(u.download().phase).toBe("downloading");
  u.cancel();
  await settle();
});

test("GitHub's limit and errors are said; up to date is not an error", async () => {
  expect((await updater({ releases: () => new Response("", { status: 403 }) }).u.check()).error).toContain("limiting");
  expect((await updater({ releases: () => new Response("", { status: 500 }) }).u.check()).error).toContain("500");
  const ok = await updater({ releases: () => Response.json([]) }).u.check();
  expect(ok).toMatchObject({ phase: "idle", version: "0.8.0" });
  expect(ok.error).toBeUndefined();
  expect(ok.checkedAt).toBeGreaterThan(0);
});

test("a swap that failed on the last quit is said once", () => {
  const dir = join(tmp, "last");
  mkdirSync(dir);
  const make = () => new AppUpdater({ app: tmp, version: "0.8.0", dir, onInstall: () => {} }).state().error;
  writeFileSync(join(dir, "last.json"), '{"version":"0.9.0","error":"macOS said no."}');
  expect(make()).toBe("The update to 0.9.0 wasn't installed: macOS said no.");
  expect(make()).toBeUndefined();
  writeFileSync(join(dir, "last.json"), '{"version":"0.8.0","error":""}');
  expect(make()).toBeUndefined();
});

test("the routes: GET the state, POST JSON to act; nothing without an updater", async () => {
  const off = { supported: false, phase: "idle" };
  expect(await appUpdateRequest(undefined, "", "GET", "")).toEqual({ status: 200, body: off as never });
  expect(await appUpdateRequest(undefined, "check", "POST", "application/json")).toEqual({ status: 200, body: off as never });
  expect((await appUpdateRequest(undefined, "", "POST", "application/json")).status).toBe(405);
  expect((await appUpdateRequest(undefined, "check", "GET", "")).status).toBe(405);
  expect((await appUpdateRequest(undefined, "install", "POST", "text/plain")).status).toBe(415);
  expect((await appUpdateRequest(undefined, "state", "POST", "application/json")).status).toBe(404);
});
