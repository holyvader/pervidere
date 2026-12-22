import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgent, type AgentEvent } from "../src/agent.ts";
import { createBaseline, sessionFiles } from "../src/sessionDiff.ts";

/** AI1: the files Claude changed come from git (baseline → working tree), Bash's changes included. */
const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env }).trim();
let tmp: string;
let n = 0;

const snap = (dir: string) => ({ schemaVersion: 3, createdAt: "2026-01-01T00:00:00.000Z", rootDir: dir, stats: { files: 1, durationMs: 1, phases: {}, cacheHits: 0, types: false }, nodes: {}, edges: [] });

function repo(): { dir: string; snaps: string } {
  const dir = join(tmp, `r${++n}`);
  mkdirSync(join(dir, "src"), { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "src/a.ts"), "export const a = 1;\n");
  writeFileSync(join(dir, "README.md"), "# r\n");
  writeFileSync(join(dir, ".gitignore"), ".snaps/\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  const snaps = join(dir, ".snaps");
  mkdirSync(snaps);
  writeFileSync(join(snaps, "s.json"), JSON.stringify(snap(dir)));
  return { dir, snaps };
}

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-changes-")));
  process.env.PERVIDERE_FAKE_AGENT = "1";
  process.env.PERVIDERE_CLAUDE_PATH = "/bin/sh";
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.PERVIDERE_FAKE_AGENT;
  delete process.env.PERVIDERE_CLAUDE_PATH;
});

describe("sessionFiles", () => {
  test("every file changed since the baseline: whitespace-only edits, untracked files, deletions; not the user's earlier edits", async () => {
    const { dir, snaps } = repo();
    writeFileSync(join(dir, "src/mine.ts"), "the user's own, before\n");
    const b = await createBaseline(dir, join(snaps, "s.json"));
    expect(await sessionFiles(b)).toEqual([]);
    writeFileSync(join(dir, "src/a.ts"), "export const a = 1; \n"); // a formatter's whitespace
    writeFileSync(join(dir, "gen.json"), "{}\n"); // codegen, untracked
    rmSync(join(dir, "README.md"));
    expect((await sessionFiles(b)).sort()).toEqual(["README.md", "gen.json", "src/a.ts"]);
  });

  test("a project in a subfolder: only its files, relative to it", async () => {
    const { dir } = repo();
    const sub = join(dir, "app");
    mkdirSync(sub);
    writeFileSync(join(sub, "x.ts"), "x\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "app");
    const snapPath = join(tmp, `sub${n}.json`);
    writeFileSync(snapPath, JSON.stringify(snap(sub)));
    const b = await createBaseline(sub, snapPath);
    writeFileSync(join(sub, "x.ts"), "y\n");
    writeFileSync(join(dir, "outside.ts"), "o\n");
    expect(await sessionFiles(b)).toEqual(["x.ts"]);
  });
});

describe("runAgent: the changes event", () => {
  test("a Bash command's file is listed with the edit tool's, at the turn's end", async () => {
    const { dir, snaps } = repo();
    const events: AgentEvent[] = [];
    let reads = 0;
    await runAgent(
      { path: dir, prompt: "[[write src/a.ts]] [[shput docs/notes.md generated]] [[shput src/gen.ts export const g = 1;]]", snapshot: "s.json", mode: "bypass" },
      (e) => events.push(e),
      {
        watch: false,
        follow: { debounceMs: 10, maxWaitMs: 50 },
        snapshotsDir: snaps,
        refresh: async (file, types) => {
          reads++;
          writeFileSync(join(snaps, file), JSON.stringify(snap(dir)));
          return { file, ms: 1, typed: types, nodeCount: 0 };
        },
      },
    );
    // the edit tool's file only, from the hook
    expect(events.flatMap((e) => (e.type === "file" ? [e.path] : []))).toEqual(["src/a.ts"]);
    const changes = events.filter((e): e is Extract<AgentEvent, { type: "changes" }> => e.type === "changes");
    expect(changes.at(-1)?.files).toEqual(["docs/notes.md", "src/a.ts", "src/gen.ts"]);
    // before the turn ends
    expect(events.findLastIndex((e) => e.type === "changes")).toBeLessThan(events.findIndex((e) => e.type === "done"));
    // the files new to the list are read into the diagram
    expect(reads).toBeGreaterThan(0);
    const refreshed = new Set(events.flatMap((e) => (e.type === "refresh" ? e.files : [])));
    expect(refreshed.has("src/gen.ts")).toBe(true);
    expect(refreshed.has("docs/notes.md")).toBe(true);
  });

  test("no git baseline (no snapshot to compare with): no changes event", async () => {
    const { dir } = repo();
    const events: AgentEvent[] = [];
    await runAgent({ path: dir, prompt: "[[shput x.md hi]]", mode: "bypass" }, (e) => events.push(e), { watch: false });
    expect(events.some((e) => e.type === "changes")).toBe(false);
  });
});
