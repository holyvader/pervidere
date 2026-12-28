import { afterEach, describe, expect, test } from "bun:test";
import type { WorktreeList } from "@pervidere/schema";
import { WORKTREE_RULE, worktreeBlock } from "../../scanner/src/worktreeRule.ts";
import { appendPrompt } from "../../scanner/src/agent.ts";
import { worktreeCardEntries } from "../src/components/agent/worktreeMenu.tsx";
import { branchFromText, readWorktreeAsk, worktreeBlockOf, worktreeOn } from "../src/lib/chatWorktree.ts";
import { EMPTY_CONVERSATION, folderHolder, threadHooks, useAgent } from "../src/lib/agent.ts";
import { createThread, useThreads } from "../src/lib/threads.ts";
import { useExplorer } from "../src/store.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  useThreads.setState({ byProject: {}, self: {}, shown: undefined });
});

describe("IDE-64 a new thread is another chat in the same folder", () => {
  test("IDE-64 the app never asks for a copy of the project for it", async () => {
    const sent: unknown[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "POST" && url === "/api/threads") sent.push(JSON.parse(init.body as string));
      return new Response(JSON.stringify({ id: "abcd1234", rootDir: "/p", title: "Next", createdAt: "", isolated: false, past: [], threads: [] }));
    }) as unknown as typeof fetch;
    const before = useExplorer.getState().snapshot;
    try {
      useExplorer.setState({ snapshot: { rootDir: "/p", nodes: {}, edges: [] } as never });
      await createThread("Next");
      expect(sent).toEqual([{ path: "/p", title: "Next", isolated: false }]);
      expect(threadHooks.cwdOf("/p", "abcd1234")).toBe("/p");
    } finally {
      useExplorer.setState({ snapshot: before });
      useAgent.setState({ ...EMPTY_CONVERSATION });
    }
  });
  test("IDE-64 nobody holds a folder while nothing runs", () => expect(folderHolder({ root: "/p", thread: "main" })).toBeUndefined());
});

describe("IDE-65 a worktree asked for in a chat", () => {
  test("IDE-65 the assistant's block is read, whatever is around it", () => {
    const text = `I'll go on there.\n\n${worktreeBlock({ branch: "fix/header", task: " Fix the header " })}\n`;
    expect(readWorktreeAsk(worktreeBlockOf(text)!)).toEqual({ branch: "fix/header", task: "Fix the header" });
    expect(worktreeBlockOf("```json\n{}\n```")).toBeUndefined();
  });
  test("IDE-65 what can't be made says why", () => {
    expect(readWorktreeAsk("{")).toBe("It isn't valid JSON.");
    expect(readWorktreeAsk("[]")).toBe("It isn't an object.");
    expect(readWorktreeAsk('{"branch":"no spaces"}')).toContain("isn't a valid branch name");
    expect(readWorktreeAsk('{"branch":"pervidere/x"}')).toContain("belong to assistant threads");
    expect(readWorktreeAsk('{"branch":"a","base":"--upload-pack=x"}')).toContain("Where it starts from");
  });
  test("AI-1 every assistant is told the same rule, and only the user can ask", () => {
    expect(WORKTREE_RULE).toContain("Only when the user asks");
    expect(WORKTREE_RULE).not.toContain("Claude");
    expect(appendPrompt("edit", "codex")).not.toContain("git worktree");
  });
  test("a waiting message names its branch by its first words", () => {
    expect(branchFromText("Popraw nagłówek: żółty kolor!")).toBe("popraw-naglowek-zolty-kolor");
    expect(branchFromText("Fix the header spacing on the product page and in the cart")).toBe("fix-the-header-spacing-on-the-product");
    expect(branchFromText("???")).toBe("chat");
  });
  test("the card finds the worktree on its branch, a monorepo package's folder in it", () => {
    const list = { folders: [{ path: "/w/apps/web", repo: "k", sub: "apps/web" }], repos: [{ key: "k", top: "/w", worktrees: [{ tree: "/w", dir: "/w", kind: "main", branch: "main" }, { tree: "/t/fix", dir: "/t/fix", kind: "worktree", branch: "fix" }, { tree: "/t/gone", dir: "/t/gone", kind: "worktree", branch: "gone", missing: true }] }] } as WorktreeList;
    expect(worktreeOn("/w/apps/web", "fix", list)).toBe("/t/fix/apps/web");
    expect(worktreeOn("/w/apps/web", "gone", list)).toBeUndefined();
    expect(worktreeOn("/w/apps/web", "main", list)).toBeUndefined();
  });
  test("the card's menu", () => {
    const labels = (a: Parameters<typeof worktreeCardEntries>[1]) => worktreeCardEntries({ branch: "fix", task: "Do it" }, a).map((e) => (e.type === "separator" ? "|" : String(e.label)));
    expect(labels({ open: () => {} })).toEqual(["Open worktree", "|", "Copy branch name", "Copy task"]);
    expect(labels({ create: () => {} })).toEqual(["Create and open", "|", "Copy branch name", "Copy task"]);
  });
});
