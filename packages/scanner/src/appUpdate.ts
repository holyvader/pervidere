import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AppRelease, AppUpdateState } from "@pervidere/schema";

/*
 * The desktop app updating itself (Settings › Updates). Electron's own updater needs an app signed
 * with a paid Apple certificate. The custom installer pins the running app’s publisher:
 *   check     GitHub's public release list: the newest `desktop-v<version>` with an archive for this CPU
 *   download  the .zip, its size and SHA-256 checked against what GitHub lists for it
 *   verify    unpacked: the bundle id, the version and the signature's integrity
 *   install   handed to the shell (`onInstall`), which quits, swaps the bundles and opens the new one
 *             (packages/desktop/update.cjs); a swap that failed is read back from last.json next launch
 * The checksum checks the transfer. Publisher trust comes from the installed app.
 */

export const REPO = "holyvader/pervidere";
const TAG = /^desktop-v(\d+\.\d+\.\d+)$/;
const APP = "Pervidere.app";
const BUNDLE_ID = "dev.pervidere.app";
const MAX_SIZE = 1_500_000_000;

/** Compares two plain versions number by number. */
export function newer(a: string, b: string): boolean {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** The archive package.ts makes for a version and CPU. */
export const archiveName = (version: string, arch: string) => `Pervidere_${version}_${arch}.zip`;

export interface UpdateFeed {
  releases: string;
  changelog: (tag: string) => string;
  /** What a download's address must start with. */
  assets: string;
}

const GITHUB: UpdateFeed = {
  releases: `https://api.github.com/repos/${REPO}/releases?per_page=30`,
  changelog: (tag) => `https://raw.githubusercontent.com/${REPO}/${tag}/CHANGELOG.md`,
  assets: `https://github.com/${REPO}/releases/download/`,
};

/** Tests' own release list (PERVIDERE_UPDATE_FEED): loopback http only, anything else is GitHub. */
export function feedFrom(value: string | undefined): UpdateFeed {
  try {
    const u = new URL(value ?? "");
    if (u.protocol === "http:" && u.hostname === "127.0.0.1" && u.port && !u.username && !u.password) return { releases: `${u.origin}/releases`, changelog: (tag) => `${u.origin}/changelog/${tag}`, assets: `${u.origin}/download/` };
  } catch {
    /* not set */
  }
  return GITHUB;
}

export interface Found {
  tag: string;
  version: string;
  page: string;
  url: string;
  size: number;
  sha256: string;
}

/** The newest release after `current` that this Mac can install; checked field by field, since it's another machine's answer. */
export function pickRelease(list: unknown, current: string, arch: string, assets: string): Found | undefined {
  if (!Array.isArray(list)) return undefined;
  let best: Found | undefined;
  for (const r of list as Record<string, unknown>[]) {
    const version = typeof r?.tag_name === "string" ? TAG.exec(r.tag_name)?.[1] : undefined;
    if (!version || r.draft || !newer(version, best?.version ?? current) || !Array.isArray(r.assets)) continue;
    const a = (r.assets as Record<string, unknown>[]).find((x) => x?.name === archiveName(version, arch));
    const sha256 = typeof a?.digest === "string" ? /^sha256:([0-9a-f]{64})$/.exec(a.digest)?.[1] : undefined;
    if (!a || !sha256 || typeof a.browser_download_url !== "string" || !a.browser_download_url.startsWith(assets)) continue;
    if (typeof a.size !== "number" || a.size <= 0 || a.size > MAX_SIZE) continue;
    best = { tag: r.tag_name as string, version, page: `https://github.com/${REPO}/releases/tag/desktop-v${version}`, url: a.browser_download_url, size: a.size, sha256 };
  }
  return best;
}

/** Why the app can't be replaced where it runs from; undefined when it can. */
export function blockedReason(app: string): string | undefined {
  if (app.includes("/AppTranslocation/") || app.startsWith("/Volumes/")) return "Move Pervidere to the Applications folder first, then open it from there.";
  try {
    accessSync(dirname(app), constants.W_OK);
    accessSync(app, constants.W_OK);
  } catch {
    return `Your account can't change ${dirname(app)}.`;
  }
  return undefined;
}

type Run = (cmd: string, args: string[]) => Promise<string>;
const execRun: Run = (cmd, args) =>
  new Promise((ok, no) => execFile(cmd, args, { timeout: 180_000, maxBuffer: 1_000_000 }, (e, out, err) => (e ? no(new Error(String(err || e.message).trim())) : ok(String(out).trim()))));

/** Only the installed bundle selects the update policy. Missing or invalid settings fail closed. */
export async function verifyUpdateBundle(installed: string, staged: string, run: Run = execRun) {
  const team = await run("/usr/bin/plutil", ["-extract", "PervidereTeam", "raw", "-o", "-", join(installed, "Contents/Info.plist")]);
  if (team === "adhoc") {
    // The local signature covers integrity only. Developer ID builds never take this path.
    const appRule = `-R=identifier "${BUNDLE_ID}"`;
    for (const app of [installed, staged])
      await run("/usr/bin/codesign", ["--verify", "--strict", "--deep", appRule, app]);
    await run("/usr/bin/codesign", ["--verify", "--strict", join(staged, "Contents/Resources/pervidere-server")]);
    return;
  }
  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error("No verified Developer ID. Install a signed build manually.");
  const signer = `anchor apple generic and certificate leaf[subject.OU] = "${team}" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`;
  const verify = (path: string, req: string) => run("/usr/bin/codesign", ["--verify", "--strict", "--deep", "-R=" + req, path]);
  const appRule = `identifier "${BUNDLE_ID}" and ${signer}`;
  await verify(installed, appRule);
  await verify(staged, appRule);
  await verify(join(staged, "Contents/Resources/pervidere-server"), signer);
  await run("/usr/sbin/spctl", ["--assess", "--type", "execute", staged]);
}

export interface UpdaterOptions {
  /** The running bundle (…/Pervidere.app). */
  app: string;
  version: string;
  /** The updater's own folder: archive, unpacked bundle, last.json. */
  dir: string;
  onInstall: (update: { staged: string; version: string }) => void;
  onLog?: (m: string) => void;
  feed?: UpdateFeed;
  arch?: string;
  run?: Run;
}

export class AppUpdater {
  private s: AppUpdateState;
  private found?: Found;
  private abort?: AbortController;
  private checking?: Promise<void>;
  private readonly o: Required<UpdaterOptions>;

  constructor(options: UpdaterOptions) {
    this.o = { onLog: () => {}, feed: GITHUB, arch: process.arch === "arm64" ? "arm64" : "x64", run: execRun, ...options };
    this.s = { supported: true, phase: "idle", version: this.o.version };
    const last = this.takeLast();
    if (last) this.s.error = last;
    // what an earlier update left (an archive, an unpacked app)
    for (const f of ["staged", "update.zip"]) rmSync(join(this.o.dir, f), { recursive: true, force: true });
  }

  /** The previous swap's result (update.cjs writes it), read once: its error, unless this is the new version. */
  private takeLast(): string | undefined {
    const file = join(this.o.dir, "last.json");
    if (!existsSync(file)) return undefined;
    try {
      const r = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown; error?: unknown };
      if (typeof r.error === "string" && r.error && r.version !== this.o.version) return `The update to ${String(r.version)} wasn't installed: ${r.error}`;
    } catch {
      /* cut short: nothing to say */
    } finally {
      rmSync(file, { force: true });
    }
    return undefined;
  }

  state(): AppUpdateState {
    const blocked = this.s.release ? blockedReason(this.o.app) : undefined;
    return { ...this.s, ...(blocked ? { blocked } : {}) };
  }

  private get busy() {
    return this.s.phase === "downloading" || this.s.phase === "verifying" || this.s.phase === "ready";
  }

  /** Asks GitHub; a second check meanwhile waits for the first, and one during a download changes nothing. */
  async check(): Promise<AppUpdateState> {
    if (!this.busy) await (this.checking ??= this.ask().finally(() => (this.checking = undefined)));
    return this.state();
  }

  private async ask() {
    const release = this.s.release;
    this.set({ phase: "checking", error: undefined });
    try {
      const res = await fetch(this.o.feed.releases, { headers: { Accept: "application/vnd.github+json", "User-Agent": "Pervidere" }, signal: AbortSignal.timeout(20_000) });
      if (res.status === 403 || res.status === 429) throw new Error("GitHub is limiting requests from this network. Try again in an hour.");
      if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
      const found = pickRelease(await res.json(), this.o.version, this.o.arch, this.o.feed.assets);
      this.found = found;
      let next: AppRelease | undefined;
      if (found) {
        const changelog = await this.changelog(found.tag);
        next = { version: found.version, page: found.page, size: found.size, ...(changelog ? { changelog } : {}) };
      }
      this.set({ phase: found ? "available" : "idle", release: next, checkedAt: Date.now() });
      this.o.onLog(`update: ${found ? `${found.version} is available` : "up to date"}`);
    } catch (e) {
      const m = e instanceof Error && e.name !== "TimeoutError" ? e.message : "no answer in time.";
      this.o.onLog(`update: check failed: ${m}`);
      this.set({ phase: release ? "available" : "idle", error: `Couldn't check for updates: ${m}` });
    }
  }

  private async changelog(tag: string): Promise<string | undefined> {
    try {
      const res = await fetch(this.o.feed.changelog(tag), { signal: AbortSignal.timeout(10_000) });
      const text = res.ok ? await res.text() : "";
      return text && text.length < 2_000_000 ? text : undefined;
    } catch {
      return undefined; // the update is offered without its list
    }
  }

  /** Starts the download and returns at once; `state()` says how far it is. */
  download(): AppUpdateState {
    if (this.s.phase !== "available" || !this.found) return this.state();
    if (blockedReason(this.o.app)) return this.state();
    this.abort = new AbortController();
    this.set({ phase: "downloading", received: 0, error: undefined });
    void this.fetchAndVerify(this.found, this.abort.signal);
    return this.state();
  }

  cancel(): AppUpdateState {
    if (this.s.phase === "downloading") this.abort?.abort();
    return this.state();
  }

  private async fetchAndVerify(f: Found, signal: AbortSignal) {
    const zip = join(this.o.dir, "update.zip");
    const staged = join(this.o.dir, "staged");
    try {
      mkdirSync(this.o.dir, { recursive: true });
      rmSync(staged, { recursive: true, force: true });
      const res = await fetch(f.url, { signal });
      if (!res.ok || !res.body) throw new Error(`GitHub answered ${res.status}.`);
      const hash = createHash("sha256");
      const file = await open(zip, "w", 0o600);
      let received = 0;
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          received += chunk.length;
          if (received > f.size) throw new Error("the file is larger than GitHub lists.");
          hash.update(chunk);
          await file.writeFile(chunk);
          this.s.received = received;
        }
      } finally {
        await file.close();
      }
      if (signal.aborted) throw signal.reason;
      if (received !== f.size) throw new Error("the connection ended early.");
      if (hash.digest("hex") !== f.sha256) throw new Error("the file's checksum doesn't match GitHub's.");
      this.set({ phase: "verifying", received: undefined });
      mkdirSync(staged, { recursive: true });
      await this.o.run("/usr/bin/ditto", ["-x", "-k", zip, staged]);
      const app = join(staged, APP);
      const plist = join(app, "Contents", "Info.plist");
      const read = (key: string) => this.o.run("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plist]);
      if ((await read("CFBundleIdentifier")) !== BUNDLE_ID) throw new Error("the archive holds another app.");
      if ((await read("CFBundleShortVersionString")) !== f.version) throw new Error("the archive holds another version.");
      await verifyUpdateBundle(this.o.app, app, this.o.run);
      this.set({ phase: "ready" });
      this.o.onLog(`update: ${f.version} downloaded and checked`);
    } catch (e) {
      rmSync(staged, { recursive: true, force: true });
      const cancelled = signal.aborted;
      if (!cancelled) this.o.onLog(`update: download failed: ${(e as Error).message}`);
      this.set({ phase: "available", received: undefined, error: cancelled ? undefined : `Couldn't download the update: ${(e as Error).message}` });
    } finally {
      rmSync(zip, { force: true });
    }
  }

  /** Hands the checked bundle to the shell. Still "ready" after: the user may stay (unsaved files). */
  install(): AppUpdateState {
    if (this.s.phase === "ready" && this.found) this.o.onInstall({ staged: join(this.o.dir, "staged", APP), version: this.found.version });
    return this.state();
  }

  private set(p: Partial<AppUpdateState>) {
    this.s = { ...this.s, ...p };
  }
}

/** /api/app-update for both servers; without an updater (the web version, from source) nothing is supported. */
export async function appUpdateRequest(updater: AppUpdater | undefined, op: string, method: string, contentType: string): Promise<{ status: number; body: AppUpdateState | { error: string } }> {
  const off: AppUpdateState = { supported: false, phase: "idle" };
  if (op === "") return method === "GET" ? { status: 200, body: updater?.state() ?? off } : { status: 405, body: { error: "GET only" } };
  if (op !== "check" && op !== "download" && op !== "cancel" && op !== "install") return { status: 404, body: { error: "Not found" } };
  if (method !== "POST") return { status: 405, body: { error: "POST only" } };
  if (!contentType.startsWith("application/json")) return { status: 415, body: { error: "Content-Type must be application/json" } };
  return { status: 200, body: updater ? await updater[op]() : off };
}
