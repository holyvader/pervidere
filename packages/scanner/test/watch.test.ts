import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { affectsScan, watchProject } from "../src/watch.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "pv-watch-")));
mkdirSync(join(dir, "src"), { recursive: true });
mkdirSync(join(dir, "node_modules", "x"), { recursive: true });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The next batch the watcher reports (or [] after `ms`). */
const nextBatch = (stop: { fn?: () => void }, act: () => void, ms = 3000) =>
  new Promise<string[]>((ok) => {
    const t = setTimeout(() => (stop.fn?.(), ok([])), ms);
    stop.fn = watchProject(dir, (files) => (clearTimeout(t), stop.fn?.(), ok(files.sort())), { quietMs: 150 });
    setTimeout(act, 100);
  });

describe("file watcher", () => {
  test("what a scan reads differently: sources and settings, not tests, assets, dependencies or git", () => {
    expect(affectsScan("src/App.tsx")).toBe(true);
    expect(affectsScan("package.json")).toBe(true);
    expect(affectsScan("tsconfig.app.json")).toBe(true);
    expect(affectsScan("next.config.mjs")).toBe(true);
    expect(affectsScan("src/App.test.tsx")).toBe(false);
    expect(affectsScan("src/types.d.ts")).toBe(false);
    expect(affectsScan("src/logo.svg")).toBe(false);
    expect(affectsScan("node_modules/x/index.js")).toBe(false);
    expect(affectsScan(".git/index")).toBe(false);
    expect(affectsScan("vite.config.ts")).toBe(false);
  });

  test("a burst of saves is one batch; what a scan doesn't read isn't in it", async () => {
    const stop: { fn?: () => void } = {};
    const files = await nextBatch(stop, () => {
      writeFileSync(join(dir, "src", "A.tsx"), "export const A = () => <div />;\n");
      writeFileSync(join(dir, "src", "B.ts"), "export const b = 1;\n");
      writeFileSync(join(dir, "src", "A.tsx"), "export const A = () => <span />;\n");
      writeFileSync(join(dir, "node_modules", "x", "index.js"), "module.exports = 1;\n");
      writeFileSync(join(dir, "src", "A.test.tsx"), "test;\n");
    });
    expect(files).toEqual(["src/A.tsx", "src/B.ts"]);
  });

  test("onDisk names every file written (Markdown, tests, a folder called coverage), not dependencies", async () => {
    mkdirSync(join(dir, "src", "coverage"), { recursive: true });
    const scan: string[] = [];
    const disk = new Set<string>();
    const stop = watchProject(dir, (f) => scan.push(...f), { quietMs: 100, onDisk: (f) => f.forEach((x) => disk.add(x)) });
    try {
      await Bun.sleep(100);
      writeFileSync(join(dir, "README.md"), "# hi\n");
      writeFileSync(join(dir, "src", "A.test.tsx"), "test;\n");
      writeFileSync(join(dir, "src", "coverage", "Bar.tsx"), "export const Bar = 1;\n");
      writeFileSync(join(dir, "node_modules", "x", "index.js"), "module.exports = 2;\n");
      await Bun.sleep(700);
      for (const f of ["README.md", "src/A.test.tsx", "src/coverage/Bar.tsx"]) expect(disk.has(f)).toBe(true);
      expect([...disk].some((f) => f.startsWith("node_modules"))).toBe(false);
      expect(scan).toEqual([]);
    } finally {
      stop();
    }
  });

  test("only ignored changes: nothing reported", async () => {
    const stop: { fn?: () => void } = {};
    const files = await nextBatch(stop, () => writeFileSync(join(dir, "node_modules", "x", "other.js"), "1;\n"), 1200);
    expect(files).toEqual([]);
  });
});

describe("a replaced file is still watched (git checkout, Discard, an atomic save)", () => {
  const replaceThenEdit = (root: string) => {
    const { renameSync, appendFileSync } = require("node:fs") as typeof import("node:fs");
    writeFileSync(join(root, "src", "R.tsx.tmp"), "export const R = 1;\n");
    renameSync(join(root, "src", "R.tsx.tmp"), join(root, "src", "R.tsx"));
    return () => appendFileSync(join(root, "src", "R.tsx"), "export const S = 2;\n");
  };

  test("one watcher per folder: replaced files and new folders are seen", async () => {
    const { watchTree } = await import("../src/watch.ts");
    writeFileSync(join(dir, "src", "R.tsx"), "export const R = 0;\n");
    const seen: (string | null)[] = [];
    const stop = watchTree(dir, (rel) => seen.push(rel), { perFolder: true });
    try {
      const edit = replaceThenEdit(dir);
      await Bun.sleep(200);
      seen.length = 0;
      edit();
      await Bun.sleep(300);
      expect(seen).toContain("src/R.tsx");
      mkdirSync(join(dir, "src", "deep"));
      await Bun.sleep(200);
      writeFileSync(join(dir, "src", "deep", "D.tsx"), "export const D = 1;\n");
      await Bun.sleep(300);
      expect(seen).toContain("src/deep/D.tsx");
      // dependencies aren't watched
      writeFileSync(join(dir, "node_modules", "x", "y.js"), "1;\n");
      await Bun.sleep(300);
      expect(seen.some((r) => r?.startsWith("node_modules/x/"))).toBe(false);
    } finally {
      stop();
    }
  });

  test("under Node (the Vite dev server), the default watcher reports an edit after the file was replaced", () => {
    const { execFileSync } = require("node:child_process") as typeof import("node:child_process");
    const script = `
      import { mkdirSync, mkdtempSync, writeFileSync, renameSync, appendFileSync } from "node:fs";
      import { tmpdir } from "node:os";
      import { join } from "node:path";
      const { watchProject } = await import(${JSON.stringify(join(import.meta.dir, "../src/watch.ts"))});
      const root = mkdtempSync(join(tmpdir(), "pv-watch-node-"));
      mkdirSync(join(root, "src"));
      writeFileSync(join(root, "src", "R.tsx"), "export const R = 0;\\n");
      const batches = [];
      const stop = watchProject(root, (f) => batches.push(f), { quietMs: 100 });
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      await sleep(200);
      writeFileSync(join(root, "src", "R.tmp"), "export const R = 1;\\n");
      renameSync(join(root, "src", "R.tmp"), join(root, "src", "R.tsx"));
      await sleep(400);
      batches.length = 0;
      appendFileSync(join(root, "src", "R.tsx"), "export const S = 2;\\n");
      await sleep(400);
      stop();
      console.log(JSON.stringify(batches.flat()));
    `;
    let node: string | undefined;
    try {
      node = execFileSync("which", ["node"], { encoding: "utf8" }).trim();
    } catch {
      return; // no Node here: nothing to check
    }
    const out = execFileSync(node, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 20000 });
    expect(JSON.parse(out.trim().split("\n").at(-1)!)).toContain("src/R.tsx");
  });
});

