import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { type AgentEvent, answerPermission, appWorktree, readsWorktree, runAgent } from "../src/agent.ts";
import { findClaude } from "../src/assistantRun.ts";
import type { ThreadsCtx } from "../src/threads.ts";

/* A monorepo's worktree made by the app, opened at apps/web: what it uses is in the worktree's node_modules. */
const REASON = "Path is outside allowed working directories"; // Claude Code 2.1.358's words
let tmp: string;
let tree: string;
let app: string;
let lib: string;
let ctx: ThreadsCtx;

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-tree-reads-")));
  ctx = { threadsRoot: join(tmp, "data/threads"), worktreesRoot: join(tmp, "data/worktrees"), dataDir: join(tmp, "data") };
  tree = join(tmp, "data/worktrees/shop-1/sk-1");
  app = join(tree, "apps/web");
  lib = join(tree, "node_modules/.pnpm/@acme+ui@file/node_modules/@acme/ui");
  for (const d of [app, lib, join(tree, "../sk-2"), join(tmp, "main/apps/web"), join(tmp, "main/.git")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(tree, ".git"), "gitdir: elsewhere\n");
  writeFileSync(join(lib, "proxy.ts"), "x");
  writeFileSync(join(tmp, "outside.ts"), "x");
  symlinkSync(tmp, join(tree, "out"));
  process.env.PERVIDERE_CLAUDE_PATH = "/bin/sh"; // any executable: the fake query never starts it
  findClaude(true);
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.PERVIDERE_CLAUDE_PATH;
  findClaude(true);
});

describe("SEC-12 reading in the app's own worktree", () => {
  test("SEC-12 only a worktree the app made counts", () => {
    expect(appWorktree(app, ctx)).toBe(tree);
    expect(appWorktree(tree, ctx)).toBe(tree);
    expect(appWorktree(join(tmp, "main/apps/web"), ctx)).toBeUndefined();
    expect(appWorktree(join(tmp, "data/worktrees"), ctx)).toBeUndefined();
    expect(appWorktree(app)).toBeUndefined();
  });

  test("SEC-12 reads inside it go ahead; outside it, through a link out, writes, commands and your own rules don't", () => {
    const ok = (tool: string, input: Record<string, unknown>, reason: string | undefined = REASON) => readsWorktree(tree, app, tool, input, reason);
    expect(ok("Glob", { pattern: "**/*{Persistence,roxy}*", path: lib })).toBe(true);
    expect(ok("Grep", { pattern: "x", path: lib })).toBe(true);
    expect(ok("Read", { file_path: join(lib, "proxy.ts") })).toBe(true);
    expect(ok("Read", { file_path: "../../package.json" })).toBe(true);
    for (const file_path of [join(tmp, "outside.ts"), join(tree, "out/outside.ts"), join(tree, "../sk-2/a.ts"), `${tree}-2/a.ts`, "../../../sk-2/a.ts"]) expect(ok("Read", { file_path })).toBe(false);
    for (const pattern of [join(tmp, "*.ts"), "../../../*", "~/*", "{/etc,src}/*", undefined]) expect(ok("Glob", { pattern, path: lib })).toBe(false);
    expect(ok("Grep", { pattern: "x", path: tmp })).toBe(false);
    expect(ok("Read", {})).toBe(false);
    for (const tool of ["Write", "Edit", "NotebookEdit", "Bash", "mcp__files__read"]) expect(ok(tool, { file_path: join(tree, "a.ts"), command: "cat a.ts" })).toBe(false);
    // a question of the user's own rule comes without this reason
    expect(readsWorktree(tree, app, "Read", { file_path: join(tree, "a.ts") }, undefined)).toBe(false);
    expect(readsWorktree(undefined, app, "Read", { file_path: join(tree, "a.ts") }, REASON)).toBe(false);
  });

  test("SEC-12 a flow's review searches node_modules without a question, a parallel step too; a write is still asked about", async () => {
    for (const lane of [{}, { lane: "review", scope: ".handoff/review.md" }]) {
      const asked: string[] = [];
      const decisions: unknown[] = [];
      const query = (({ options }: { options: Options }) =>
        (async function* () {
          const can = (tool: string, input: Record<string, unknown>) => options.canUseTool!(tool, input, { signal: new AbortController().signal, toolUseID: `t${decisions.length}`, decisionReason: REASON } as never);
          for (const path of [lib, join(tree, "node_modules")]) decisions.push((await can("Glob", { pattern: "**/*roxy*", path }))?.behavior);
          decisions.push((await can("Write", { file_path: join(tree, "new.ts"), content: "" }))?.behavior);
          decisions.push((await can("Read", { file_path: join(tmp, "outside.ts") }))?.behavior);
          yield { type: "result", subtype: "success", result: "", num_turns: 1, total_cost_usd: 0, duration_ms: 1, session_id: "s" } as unknown as SDKMessage;
        })()) as never;
      const onEvent = (e: AgentEvent) => {
        if (e.type !== "permission") return;
        asked.push(e.tool);
        setTimeout(() => answerPermission(e.id, false), 0);
      };
      await runAgent({ path: app, prompt: "review", ...lane }, onEvent, { query, watch: false, threads: ctx });
      expect(asked).toEqual(["Write", "Read"]);
      expect(decisions).toEqual(["allow", "allow", "deny", "deny"]);
    }
  });
});
