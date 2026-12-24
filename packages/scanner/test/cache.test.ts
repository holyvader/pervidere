import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cacheDir, cachePath, cacheRoot, removeDeadCaches } from "../src/cache.ts";
import { scan } from "../src/scan.ts";

const tmp = mkdtempSync(join(tmpdir(), "pv-cache-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
let app = "";
const put = (rel: string, text = "{}") => {
  mkdirSync(join(app, rel, ".."), { recursive: true });
  writeFileSync(join(app, rel), text);
};
const files = () => (readdirSync(app, { recursive: true }) as string[]).sort();
const run = () => scan(app, { types: false });

beforeEach(() => {
  app = join(tmp, `app${n++}`);
  mkdirSync(app);
  put("package.json", '{"name":"app","dependencies":{"react":"19"}}');
  put("src/App.tsx", "export function App() { return <p>hi</p>; }");
});

describe("the cache stays out of the project", () => {
  test("FILE-1 a scan writes nothing into it, and the next one uses the cache", async () => {
    const before = files();
    expect((await run()).stats.cacheHits).toBe(0);
    expect(files()).toEqual(before);
    expect(existsSync(cachePath(app))).toBe(true);
    expect((await run()).stats.cacheHits).toBe(1);
  });

  test("an old cache is used once, then its folder is gone", async () => {
    const before = files();
    await run();
    mkdirSync(join(app, ".explorer/cache"), { recursive: true });
    renameSync(cachePath(app), join(app, ".explorer/cache", cachePath(app).split(/[\\/]/).at(-1)!));
    put(".explorer/cache/extract-v3.json", "[]");
    put(".explorer/.DS_Store", "");
    expect((await run()).stats.cacheHits).toBe(1);
    expect(files()).toEqual(before);
  });

  test("anything else in an old .explorer stays", async () => {
    put(".explorer/cache/extract-v3.json", "[]");
    put(".explorer/cache/mine.json");
    put(".explorer/snapshots/index.json", "[]");
    put(".explorer/agent-history/a.json");
    await run();
    expect(files().filter((f) => f.startsWith(".explorer"))).toEqual([".explorer", ".explorer/agent-history", ".explorer/agent-history/a.json", ".explorer/cache", ".explorer/cache/mine.json", ".explorer/snapshots", ".explorer/snapshots/index.json"]);
  });

  test("a linked .explorer isn't followed", async () => {
    const elsewhere = join(tmp, `elsewhere${n}`);
    mkdirSync(join(elsewhere, "cache"), { recursive: true });
    writeFileSync(join(elsewhere, "cache/extract-v3.json"), "[]");
    symlinkSync(elsewhere, join(app, ".explorer"));
    await run();
    expect(existsSync(join(elsewhere, "cache/extract-v3.json"))).toBe(true);
  });

  test("a cache folder that can't be written doesn't fail the scan, and the old cache stays", async () => {
    put(".explorer/cache/extract-v3.json", "[]");
    const saved = process.env.PERVIDERE_CACHE_DIR;
    process.env.PERVIDERE_CACHE_DIR = join(app, "package.json");
    try {
      expect((await run()).stats.files).toBe(1);
    } finally {
      process.env.PERVIDERE_CACHE_DIR = saved;
    }
    expect(existsSync(join(app, ".explorer/cache/extract-v3.json"))).toBe(true);
  });

  test("caches of deleted projects go, others and foreign folders stay", async () => {
    await run();
    const gone = cacheDir(app);
    const kept = join(tmp, "kept");
    cpSync(app, kept, { recursive: true });
    await scan(kept, { types: false });
    const foreign = join(cacheRoot(), "foreign");
    mkdirSync(foreign, { recursive: true });
    writeFileSync(join(foreign, "project.json"), '{"rootDir":"/nowhere"}');
    rmSync(app, { recursive: true });
    removeDeadCaches();
    expect([gone, cacheDir(kept), foreign].map((d) => existsSync(d))).toEqual([false, true, true]);
  });

  test("the folder per system", () => {
    expect(cacheRoot({}, "darwin", "/Users/b")).toBe("/Users/b/Library/Caches/dev.pervidere.app/projects");
    expect(cacheRoot({}, "linux", "/home/b")).toBe("/home/b/.cache/dev.pervidere.app/projects");
    expect(cacheRoot({ XDG_CACHE_HOME: "/c" }, "linux", "/home/b")).toBe("/c/dev.pervidere.app/projects");
  });

  test("FILE-1 the CLI without --out writes where the dev server reads, not into the project", () => {
    const before = files();
    const out = join(tmp, "dev-snapshots");
    execFileSync("bun", [resolve(import.meta.dir, "../src/cli.ts"), app, "--no-types"], { env: { ...process.env, PERVIDERE_SNAPSHOTS: out }, stdio: "ignore" });
    expect(existsSync(join(out, "index.json"))).toBe(true);
    expect(files()).toEqual(before);
  });
});
