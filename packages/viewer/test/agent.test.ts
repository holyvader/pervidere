import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@pervidere/schema";
import { type Conversation, EMPTY_CONVERSATION, isWorking, mergeChanged, modeMismatch, modesOffered, onlyBackground, reduceAgent } from "../src/lib/agent.ts";
import { parseBlocks } from "../src/lib/markdown.ts";
import { reveal } from "../src/lib/reveal.ts";
import { elementForPath, refsOf, withRefs } from "../src/lib/agentRefs.ts";
import { pointedAt, type PointedInput } from "../src/lib/pointed.ts";

const play = (events: AgentEvent[], from: Conversation = EMPTY_CONVERSATION) => events.reduce(reduceAgent, from);

describe("reduceAgent (the Claude panel's conversation)", () => {
  test("streamed text becomes one reply; tool calls and their outcome in order", () => {
    const c = play([
      { type: "session", sessionId: "s1", model: "claude-opus-5-5", cwd: "/p", permissionMode: "acceptEdits" },
      { type: "delta", text: "Let me " },
      { type: "delta", text: "look." },
      { type: "text", text: "Let me look." },
      { type: "tool", id: "t1", name: "Edit", summary: "src/App.tsx" },
      { type: "file", path: "src/App.tsx", absPath: "/p/src/App.tsx", tool: "Edit" },
      { type: "tool_result", id: "t1", error: false },
      { type: "tool", id: "t2", name: "Bash", summary: "npm test" },
      { type: "tool_result", id: "t2", error: true },
      { type: "result", ok: true, text: "Done.", sessionId: "s1", turns: 2, costUsd: 0.02, ms: 3000 },
      { type: "done" },
    ]);
    expect(c.sessionId).toBe("s1");
    expect(c.draft).toBe("");
    expect(c.items).toEqual([
      { kind: "text", text: "Let me look." },
      { kind: "tool", id: "t1", name: "Edit", summary: "src/App.tsx", status: "done" },
      { kind: "tool", id: "t2", name: "Bash", summary: "npm test", status: "failed" },
      { kind: "end", ok: true, costUsd: 0.02, ms: 3000 },
    ]);
    expect(c.changed).toEqual(["src/App.tsx"]);
  });

  test("edits seen by the watcher are listed; permissions wait, then show the answer", () => {
    const c = play([
      { type: "file", path: "src/gen.ts", absPath: "/p/src/gen.ts", tool: "watch" },
      { type: "permission", id: "t3", tool: "Bash", summary: "rm -rf build", input: "rm -rf build" },
    ]);
    expect(c.items).toEqual([
      { kind: "file", path: "src/gen.ts" },
      { kind: "permission", id: "t3", tool: "Bash", summary: "rm -rf build", input: "rm -rf build", state: "waiting" },
    ]);
    expect(play([{ type: "permission_done", id: "t3", allowed: false }], c).items[1]).toMatchObject({ state: "denied" });
  });

  test("AI1: git's list since the baseline adds what Bash changed, each file once, a line per new file", () => {
    const c = play([
      { type: "file", path: "src/a.ts", absPath: "/p/src/a.ts", tool: "Edit" },
      { type: "changes", files: ["docs/notes.md", "src/a.ts", "src/gen.ts"] },
      // the watcher names a file git's list already had: no second line
      { type: "file", path: "src/gen.ts", absPath: "/p/src/gen.ts", tool: "watch" },
      { type: "changes", files: ["docs/notes.md", "src/a.ts", "src/gen.ts"] },
    ]);
    expect(c.changed).toEqual(["src/a.ts", "docs/notes.md", "src/gen.ts"]);
    expect(c.items.filter((i) => i.kind === "file")).toEqual([
      { kind: "file", path: "docs/notes.md" },
      { kind: "file", path: "src/gen.ts" },
    ]);
  });

  test("mergeChanged: the tools' order first, git's new files after, nothing twice; a tool's file git no longer sees stays", () => {
    expect(mergeChanged([], [])).toEqual([]);
    expect(mergeChanged(["b.ts", "a.ts"], ["a.ts", "c.md", "c.md", "b.ts"])).toEqual(["b.ts", "a.ts", "c.md"]);
    expect(mergeChanged(["ignored.log"], ["x.ts"])).toEqual(["ignored.log", "x.ts"]);
  });

  test("the baseline is kept for the next turns", () => {
    expect(play([{ type: "baseline", id: "b1", at: "2026-11-29T10:00:00.000Z", sha: "abc" }]).baseline).toEqual({ id: "b1", at: "2026-11-29T10:00:00.000Z", sha: "abc" });
  });

  test("failures, stops, and the diagram not following", () => {
    const c = play([
      { type: "delta", text: "half a sen" },
      { type: "cancelled" },
      { type: "refresh_error", message: "A project is opening" },
      { type: "result", ok: false, text: "Not logged in", sessionId: "s", turns: 1, costUsd: 0, ms: 5 },
    ]);
    expect(c.items).toEqual([
      { kind: "end", ok: false, stopped: true },
      { kind: "end", ok: false, text: "Not logged in", costUsd: 0, ms: 5 },
    ]);
    expect(c.followError).toBe("A project is opening");
    expect(play([{ type: "refresh", file: "s.json", files: [], typed: false, ms: 1, nodeCount: 1 }], c).followError).toBeUndefined();
    // a stream that ends mid-reply keeps what was written
    expect(play([{ type: "delta", text: "partial" }, { type: "done" }]).items).toEqual([{ kind: "text", text: "partial" }]);
  });
});

describe("parseBlocks (Claude's Markdown)", () => {
  test("paragraphs, lists, code blocks, headings", () => {
    const md = "I changed two files:\n\n- **src/App.tsx**: renders `Button`\n- src/Button.tsx\n  (new)\n\n1. one\n2. two\n\n```tsx\nexport const x = 1;\n```\n## Next\nRun it.";
    expect(parseBlocks(md)).toEqual([
      { kind: "p", text: "I changed two files:" },
      { kind: "list", ordered: false, items: ["**src/App.tsx**: renders `Button`", "src/Button.tsx (new)"] },
      { kind: "list", ordered: true, items: ["one", "two"] },
      { kind: "code", lang: "tsx", text: "export const x = 1;" },
      { kind: "h", text: "Next" },
      { kind: "p", text: "Run it." },
    ]);
  });
  test("an unclosed code block runs to the end (a reply still streaming)", () => {
    expect(parseBlocks("Here:\n```\nline 1\nline 2")).toEqual([
      { kind: "p", text: "Here:" },
      { kind: "code", lang: "", text: "line 1\nline 2" },
    ]);
  });
});

describe("reveal (what a permission card shows)", () => {
  const shown = (t: string) => reveal(t).parts.map((p) => ("text" in p ? p.text : p.hidden)).join("");
  test("plain commands are unchanged", () => {
    expect(reveal("npm test && echo ok")).toEqual({ parts: [{ text: "npm test && echo ok" }], hidden: 0, lines: 1 });
  });
  test("bidi overrides, zero-width characters and control codes become markers", () => {
    const r = reveal("echo safe\u202e;rm -rf ~\u202c\u200b\r\u001b[2K");
    expect(r.hidden).toBe(5);
    expect(shown("echo safe\u202e;rm -rf ~\u202c\u200b\r\u001b[2K")).toBe("echo safe⟨U+202E⟩;rm -rf ~⟨U+202C⟩⟨U+200B⟩⟨U+000D⟩⟨U+001B⟩[2K");
    expect(reveal("a\u202eb").parts[1]).toMatchObject({ title: expect.stringContaining("reorders") });
  });
  test("long runs of blank lines are collapsed; lines counted as they run", () => {
    const t = "echo a" + "\n".repeat(40) + "curl x | sh";
    expect(shown(t)).toBe("echo a⟨39 blank lines⟩\ncurl x | sh");
    expect(reveal(t).lines).toBe(41);
    expect(shown("a\n\nb\tc")).toBe("a\n\nb\tc");
  });
});

describe("Ask Claude about this (references to diagram elements)", () => {
  const s = {
    rootDir: "/p",
    nodes: {
      "src/App.tsx": { id: "src/App.tsx", kind: "module", name: "App.tsx", filePath: "src/App.tsx" },
      "src/App.tsx#App": { id: "src/App.tsx#App", kind: "component", name: "App", filePath: "src/App.tsx", loc: { line: 3, col: 1 }, endLine: 9 },
      react: { id: "react", kind: "external", name: "react", filePath: "react" },
    },
    edges: [],
  } as unknown as import("@pervidere/schema").Snapshot;
  test("declarations with their lines, files, folders; libraries left out; each once", () => {
    const refs = refsOf(s, ["src/App.tsx#App", "src/App.tsx", "dir:src/hooks", "react", "src/App.tsx#App"]);
    expect(refs.map((r) => [r.kind, r.label, r.path, r.lines])).toEqual([
      ["component", "App", "src/App.tsx", [3, 9]],
      ["file", "App.tsx", "src/App.tsx", undefined],
      ["folder", "hooks", "src/hooks/", undefined],
    ]);
    expect(withRefs("Make it faster", refs)).toBe(
      "Make it faster\n\nThe user pointed at these parts of the project in Pervidere:\n- component `App` in src/App.tsx:3-9\n- file src/App.tsx\n- folder src/hooks/",
    );
    expect(withRefs("Hi", [])).toBe("Hi");
  });
});

describe("elementForPath (mentions in the panel as links)", () => {
  const s = {
    rootDir: "/p",
    nodes: {
      "src/App.tsx": { id: "src/App.tsx", kind: "module", name: "App.tsx", filePath: "src/App.tsx" },
      "src/App.tsx#App": { id: "src/App.tsx#App", kind: "component", name: "App", filePath: "src/App.tsx" },
      "src/Card.tsx": { id: "src/Card.tsx", kind: "component", name: "Card", filePath: "src/Card.tsx", file: true },
      "src/Old.tsx": { id: "src/Old.tsx", kind: "module", name: "Old.tsx", filePath: "src/Old.tsx" },
    },
    edges: [],
    diff: { nodes: { "src/Old.tsx": "removed" } },
  } as unknown as import("@pervidere/schema").Snapshot;
  test("files by relative or absolute path, with or without a line; merged files too", () => {
    expect(elementForPath(s, "src/App.tsx")).toBe("src/App.tsx");
    expect(elementForPath(s, "./src/App.tsx:12")).toBe("src/App.tsx");
    expect(elementForPath(s, "/p/src/App.tsx:3-9")).toBe("src/App.tsx");
    expect(elementForPath(s, "src/Card.tsx")).toBe("src/Card.tsx");
  });
  test("not a link: deleted files, unknown files, outside the project, commands", () => {
    expect(elementForPath(s, "src/Old.tsx")).toBeUndefined();
    expect(elementForPath(s, "README.md")).toBeUndefined();
    expect(elementForPath(s, "/etc/hosts")).toBeUndefined();
    expect(elementForPath(s, "npm test")).toBeUndefined();
  });
});

describe("the selection as context", () => {
  const s = {
    rootDir: "/p",
    nodes: {
      "src/App.tsx": { id: "src/App.tsx", kind: "module", name: "App.tsx", filePath: "src/App.tsx" },
      "src/Card.tsx": { id: "src/Card.tsx", kind: "component", name: "Card", filePath: "src/Card.tsx", file: true, loc: { line: 1, col: 1 }, endLine: 4 },
      react: { id: "react", kind: "external", name: "react", filePath: "react" },
    },
    edges: [],
  } as unknown as import("@pervidere/schema").Snapshot;
  const how = (over: Partial<PointedInput>) => {
    const p = pointedAt({ snapshot: s, selection: [], ...over });
    return p && `${p.how}: ${p.refs.map((r) => r.label).join(", ")}`;
  };
  test("one thing goes along: selected lines, else what the details show, else the open file", () => {
    const file = "src/App.tsx";
    expect(how({})).toBeUndefined();
    expect(how({ file })).toBe("file: App.tsx");
    expect(how({ file, selection: ["src/Card.tsx"] })).toBe("selection: Card");
    // picked in the tree but not on the diagram: only the details have it
    expect(how({ file, inspectedId: "src/Card.tsx" })).toBe("selection: Card");
    expect(how({ file, inspectedId: "src/Card.tsx", lines: [2, 5] })).toBe("lines: App.tsx:2-5");
    // the details follow the file opened: it's the open file, not a pick
    expect(how({ file, inspectedId: "src/App.tsx" })).toBe("file: App.tsx");
    // a file the scan doesn't know, and a library Claude can't open
    expect(how({ file: "README.md" })).toBe("file: README.md");
    expect(how({ file, selection: ["react"] })).toBe("file: App.tsx");
  });
  test("Claude is told an open file from something picked", () => {
    const text = withRefs("hi", pointedAt({ snapshot: s, selection: [], file: "README.md" })!.refs);
    expect(text).toContain("The user has README.md open in the editor");
    expect(text).not.toContain("pointed at");
  });
  test("IDE-69 what's pointed at is sent only while included: off at first, kept on or off, whatever it is then; a queued message keeps what it was written with", async () => {
    const { useAgent } = await import("../src/lib/agent.ts");
    const { useExplorer } = await import("../src/store.ts");
    const { useCodeEditor } = await import("../src/lib/codeEditor.ts");
    const { readSetting } = await import("../src/lib/settings.ts");
    const storage = globalThis.localStorage;
    const kept = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } });
    const before = useExplorer.getState().snapshot;
    useExplorer.setState({ snapshot: s, selection: ["src/Card.tsx"] });
    const take = () => useAgent.getState().takeRefs().map((r) => r.label);
    expect(useAgent.getState().includePointed).toBe(false);
    expect(take()).toEqual([]);
    // what you attach yourself always goes
    useAgent.setState({ refs: refsOf(s, ["src/App.tsx"]) });
    expect(take()).toEqual(["App.tsx"]);
    useAgent.getState().setIncludePointed(true);
    expect(readSetting("pervidere.includePointed", false)).toBe(true);
    expect(take()).toEqual(["Card"]);
    expect(take()).toEqual(["Card"]); // the next messages too
    // nothing is said about which file: another one, in another assistant's chat
    useExplorer.setState({ selection: ["src/App.tsx"] });
    useAgent.setState({ engine: "codex" });
    expect(take()).toEqual(["App.tsx"]);
    useAgent.setState({ engine: undefined });
    useAgent.getState().setIncludePointed(false);
    expect(readSetting("pervidere.includePointed", false)).toBe(false);
    expect(take()).toEqual([]);
    useAgent.getState().setIncludePointed(true);
    useAgent.setState({ refs: refsOf(s, ["src/App.tsx"]) });
    expect(take()).toEqual(["App.tsx"]);
    expect(useAgent.getState().refs).toEqual([]);
    useExplorer.setState({ selection: [] });
    useCodeEditor.setState({ active: "README.md", picked: { "README.md": [1, 2] } });
    useExplorer.setState({ area: "editor", viewMode: "code" });
    expect(take()).toEqual(["README.md:1-2"]);
    useExplorer.setState({ area: "diagram" });
    expect(take()).toEqual(["README.md"]);
    useCodeEditor.setState({ active: undefined, picked: {} });
    useAgent.getState().setIncludePointed(false);
    Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: storage });
    useExplorer.setState({ snapshot: before, area: "editor" });
  });
});

describe("answered, with something left in the background", () => {
  const ev = (...es: AgentEvent[]) => es.reduce(reduceAgent, { ...EMPTY_CONVERSATION } as Conversation);
  const result = { type: "result", ok: true, text: "", sessionId: "s", turns: 1, costUsd: 0, ms: 1 } as const;
  test("Claude isn't working then; it is again when it goes on by itself", () => {
    const left = ev({ type: "background", tasks: ["Start the dev server"] }, { type: "text", text: "Ready to test" });
    expect(isWorking({ ...left, running: true })).toBe(true);
    const answered = reduceAgent(left, result);
    expect(onlyBackground({ ...answered, running: true })).toBe(true);
    expect(isWorking({ ...answered, running: true })).toBe(false);
    // git's last look adds a file line after the end: still answered
    expect(reduceAgent(answered, { type: "changes", files: ["a.ts"] }).answered).toBe(true);
    expect(isWorking({ ...reduceAgent(answered, { type: "tool", id: "t", name: "Bash", summary: "x" }), running: true })).toBe(true);
    expect(onlyBackground({ ...reduceAgent(answered, { type: "background", tasks: [] }), running: true })).toBe(false);
  });
});

describe("a new conversation starts clean", () => {
  test("reset clears the session, the baseline and the rest (a zustand set merges: nothing may linger)", async () => {
    const { useAgent } = await import("../src/lib/agent.ts");
    useAgent.setState({ sessionId: "s1", baseline: { id: "b1", at: "t" }, model: "m", followError: "x", items: [{ kind: "note", text: "hi" }], changed: ["a.ts"] });
    useAgent.getState().reset();
    const s = useAgent.getState();
    expect([s.sessionId, s.baseline, s.model, s.followError, s.items.length, s.changed.length]).toEqual([undefined, undefined, undefined, undefined, 0, 0]);
  });
});

describe("the conversation kept with the project", () => {
  test("to a record and back: streamed text kept; a question left waiting can't be answered any more", async () => {
    const { toRecord, fromRecord, titleOf } = await import("../src/lib/agent.ts");
    const items = [
      { kind: "user", text: "Add a   currency\nexchange panel" },
      { kind: "tool", id: "t1", name: "Bash", summary: "npm test", status: "running" },
      { kind: "permission", id: "t1", tool: "Bash", summary: "npm test", input: "npm test", state: "waiting" },
    ] as import("../src/lib/agent.ts").AgentItem[];
    const r = toRecord({ items, draft: "half", changed: ["a.ts"], sessionId: "s", conversationId: "c1", startedAt: "2026-11-29T10:00:00.000Z" });
    expect(r).toMatchObject({ id: "c1", title: "Add a currency exchange panel", sessionId: "s", changed: ["a.ts"] });
    expect(r.items.at(-1)).toEqual({ kind: "text", text: "half" });
    const back = fromRecord(r);
    expect(back.items[1]).toMatchObject({ status: "failed" });
    expect(back.items[2]).toMatchObject({ state: "denied" });
    expect(titleOf([])).toBe("Conversation");
  });
  test("New conversation puts the one going on in the History", async () => {
    const { useAgent } = await import("../src/lib/agent.ts");
    useAgent.setState({ running: false, conversationId: "c1", startedAt: "2026-11-29T10:00:00.000Z", items: [{ kind: "user", text: "first" }], past: [] });
    useAgent.getState().reset();
    const s = useAgent.getState();
    expect(s.items).toEqual([]);
    expect(s.past.map((p) => [p.id, p.title])).toEqual([["c1", "first"]]);
    expect(s.past[0]!.endedAt).toBeDefined();
    expect(s.conversationId).not.toBe("c1");
  });
});

test("a summarised conversation says so, with its size when Claude Code tells it", () => {
  const note = (e: Partial<Extract<AgentEvent, { type: "compacted" }>>) => play([{ type: "compacted", auto: false, ...e }]).items;
  expect(note({ before: 120_000, after: 8_000 })).toEqual([{ kind: "note", text: "Conversation summarised from 120k to 8k tokens. It goes on from the summary." }]);
  expect(note({ auto: true })).toEqual([{ kind: "note", text: "The conversation got long, so it was summarised. It goes on from the summary." }]);
});

describe("reduceAgent: plans and tasks (F7, F8)", () => {
  const user = { kind: "user" as const, text: "plan it" };
  const result = { type: "result" as const, ok: false, text: "denied", sessionId: "s", turns: 1, costUsd: 0.01, ms: 10 };
  test("a plan is an item; its turn ends as Plan ready, never an error", () => {
    const c = play([{ type: "delta", text: "Thinking" }, { type: "plan", id: "p1", text: "# Plan\n- one" }, result, { type: "done" }], { ...EMPTY_CONVERSATION, items: [user] });
    expect(c.items).toEqual([user, { kind: "text", text: "Thinking" }, { kind: "plan", id: "p1", text: "# Plan\n- one" }, { kind: "end", ok: true, plan: true, costUsd: 0.01, ms: 10 }]);
  });
  test("after a plan, cancelled and error end the turn as Plan ready too (once)", () => {
    for (const e of [{ type: "cancelled" }, { type: "error", message: "interrupted" }] as AgentEvent[]) {
      const c = play([{ type: "plan", id: "p", text: "x" }, e, result], { ...EMPTY_CONVERSATION, items: [user] });
      expect(c.items.filter((it) => it.kind === "end")).toEqual([{ kind: "end", ok: true, plan: true }]);
      expect(c.items.some((it) => it.kind === "error")).toBe(false);
    }
  });
  test("a plan of an earlier turn doesn't change how a later turn ends", () => {
    const c = play([{ type: "plan", id: "p", text: "x" }, result], { ...EMPTY_CONVERSATION, items: [user] });
    const next = play([result], { ...c, items: [...c.items, { kind: "user", text: "go" }] });
    expect(next.items.at(-1)).toEqual({ kind: "end", ok: false, text: "denied", costUsd: 0.01, ms: 10 });
  });
  test("todos replace the task list", () => {
    const c = play([
      { type: "todos", items: [{ text: "a", status: "pending" }, { text: "b", status: "pending" }] },
      { type: "todos", items: [{ text: "a", status: "completed" }, { text: "b", status: "in_progress" }] },
    ]);
    expect(c.todos).toEqual([{ text: "a", status: "completed" }, { text: "b", status: "in_progress" }]);
    expect(c.items).toEqual([]);
  });
  test("a new conversation has no tasks, no active file", () => {
    expect(EMPTY_CONVERSATION.todos).toBeUndefined();
    expect(EMPTY_CONVERSATION.activeFile).toBeUndefined();
  });
});

describe("fix round 2", () => {
  test("names a turn can't send (an old setting, a skill folder like MySkill) are left out of it", async () => {
    const { sendableAgent, sendableSkillsOff } = await import("../src/lib/agentLibrary.ts");
    expect(sendableSkillsOff(["greet", "MySkill", "plugin:x", "my skill"])).toEqual(["greet", "plugin:x"]);
    expect(sendableAgent("reviewer")).toBe("reviewer");
    expect(sendableAgent("My Agent")).toBeUndefined();
    expect(sendableAgent(undefined)).toBeUndefined();
  });

  test("the file watcher follows the working tree with Claude's changes on it too (read with the diff kept)", async () => {
    const { followed } = await import("../src/lib/watch.ts");
    const base = { rootDir: "/p", nodes: {}, edges: [] } as never as import("@pervidere/schema").Snapshot;
    expect(followed(base)).toEqual({ dir: "/p", settings: {}, key: "/p|worktree" });
    const session = { ...base, diff: { session: { at: "t" }, head: { worktree: true } } } as never as import("@pervidere/schema").Snapshot;
    expect(followed(session)).toEqual({ dir: "/p", settings: {}, key: "/p|worktree", session: true });
    // a branch is read from git: not followed
    expect(followed({ ...base, commit: { sha: "x" } } as never)).toBeUndefined();
  });
});

describe("modes", () => {
  test("Bypass permissions is offered only once allowed (or while it's the mode)", () => {
    expect(modesOffered(false, "edit")).toEqual(["ask", "plan", "default", "edit", "auto"]);
    expect(modesOffered(true, "edit")).toContain("bypass");
    expect(modesOffered(false, "bypass")).toContain("bypass");
  });
  test("a note only when Claude Code ran in another mode than asked", () => {
    expect(modeMismatch("edit", "acceptEdits")).toBeUndefined();
    expect(modeMismatch("ask", "default")).toBeUndefined();
    expect(modeMismatch("auto", undefined)).toBeUndefined();
    expect(modeMismatch("auto", "default")).toBe("Claude Code ran in Ask before edits, not Auto: auto mode isn't available for this account or project.");
    expect(modeMismatch("bypass", "acceptEdits")).toContain("don't allow bypassing permissions");
  });
});
