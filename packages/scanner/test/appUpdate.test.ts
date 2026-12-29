import { afterAll, afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appUpdateRequest, AppUpdater, archiveName, blockedReason, feedFrom, newer, readUpdateFile, updateFile } from "../src/appUpdate.ts";

/* The desktop app updating itself: which release is offered, and that only a checked download gets through. */

const ASSETS = "https://github.com/holyvader/pervidere/releases/download/";
const sha = "a".repeat(64);
const release = (version: string, archive: Record<string, unknown> = {}) => ({ version, archives: [{ name: archiveName(version, "arm64"), size: 10, sha256: sha, ...archive }] });

const tmp = mkdtempSync(join(tmpdir(), "pv-app-update-"));
const servers: { stop: (force?: boolean) => unknown }[] = [];
afterEach(() => void servers.splice(0).forEach((s) => s.stop(true)));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

test("versions compare number by number", () => {
  expect(newer("0.10.0", "0.9.9")).toBe(true);
  expect(newer("0.8.0", "0.8.0")).toBe(false);
  expect(newer("0.7.9", "0.8.0")).toBe(false);
});

test("a newer release with an archive for this CPU is offered", () => {
  const pick = (f: unknown, current = "0.8.0") => readUpdateFile(f, current, "arm64", ASSETS);
  expect(pick(release("0.10.0"), "0.9.0")).toEqual({
    tag: "desktop-v0.10.0",
    version: "0.10.0",
    page: "https://github.com/holyvader/pervidere/releases/tag/desktop-v0.10.0",
    url: `${ASSETS}desktop-v0.10.0/Pervidere_0.10.0_arm64.zip`,
    size: 10,
    sha256: sha,
  });
  expect(pick(release("0.8.0"))).toBeUndefined();
  expect(pick(release("0.7.0"))).toBeUndefined();
  expect(pick(release("0.9.0", { name: archiveName("0.9.0", "x64") }))).toBeUndefined();
  // what isn't an update file is an error, not "up to date"
  for (const bad of [undefined, null, [], { message: "Not Found" }, { version: "0.9.0" }, release("0.9.0/../x"), release("0.9.0", { sha256: null }), release("0.9.0", { size: 0 }), release("0.9.0", { size: 1e12 })])
    expect(() => pick(bad)).toThrow("can't be read");
});

test("the updater reads the file the build writes", () => {
  const text = updateFile("0.9.0", { name: archiveName("0.9.0", "arm64"), size: 10, sha256: sha });
  expect(readUpdateFile(JSON.parse(text), "0.8.0", "arm64", ASSETS)).toMatchObject({ version: "0.9.0", size: 10, sha256: sha });
});

test("UPD-4 updates are read from the release's own files, not GitHub's API", () => {
  const { latest, assets, changelog } = feedFrom(undefined);
  expect(latest).toBe("https://github.com/holyvader/pervidere/releases/latest/download/latest.json");
  for (const url of [latest, assets, changelog("desktop-v0.9.0")]) expect(new URL(url).hostname).not.toBe("api.github.com");
  // the release workflow publishes that file
  expect(readFileSync(join(import.meta.dir, "../../../.github/workflows/release.yml"), "utf8")).toMatch(/gh release create .* out\/latest\.json /);
});

test("another feed is taken from loopback http only", () => {
  expect(feedFrom("http://127.0.0.1:4000").latest).toBe("http://127.0.0.1:4000/latest.json");
  for (const bad of [undefined, "", "https://127.0.0.1:1", "http://example.com:80", "http://127.0.0.1", "http://localhost:1", "http://a:b@127.0.0.1:1"]) expect(feedFrom(bad).assets).toBe(ASSETS);
});

test("an app on its installer or moved aside by macOS can't be replaced", () => {
  expect(blockedReason("/Volumes/Pervidere 0.8.0/Pervidere.app")).toContain("Applications");
  expect(blockedReason("/private/var/folders/x/AppTranslocation/1/d/Pervidere.app")).toContain("Applications");
  expect(blockedReason(join(tmp, "nowhere", "Pervidere.app"))).toContain("can't change");
});

const body = Buffer.alloc(3_000_000, "pervidere");
let n = 0;
function updater(opts: { team?: string; sha256?: string; size?: number; bundle?: string; version?: string; fail?: string; slow?: boolean; latest?: () => Response } = {}) {
  const dir = join(tmp, String(n++));
  const app = join(dir, "Applications", "Pervidere.app");
  mkdirSync(app, { recursive: true });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/latest.json")
        return opts.latest?.() ?? Response.json(release("0.9.0", { size: opts.size ?? body.length, sha256: opts.sha256 ?? createHash("sha256").update(body).digest("hex") }));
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
  ["a wrong checksum", { sha256: sha }, "checksum"],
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

test("A refusal and errors are said; up to date is not an error", async () => {
  expect((await updater({ latest: () => new Response("", { status: 403 }) }).u.check()).error).toContain("refused (403)");
  expect((await updater({ latest: () => new Response("", { status: 500 }) }).u.check()).error).toContain("500");
  expect((await updater({ latest: () => new Response("<html>") }).u.check()).error).toContain("can't be read");
  const ok = await updater({ latest: () => Response.json(release("0.8.0")) }).u.check();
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
