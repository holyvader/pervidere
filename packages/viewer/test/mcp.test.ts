import { describe, expect, test } from "bun:test";
import { MCP_KEPT, type McpAssistant, type McpEntry, type McpList, type McpServer } from "@pervidere/schema";
import { type McpActions, mcpPageMenu, mcpServerMenu } from "../src/components/mcp/mcpMenus.tsx";
import { canAdd, defOf, editChanges, entrySays, fieldsOf, joinCommand, sameEntries, signInCommand, splitCommand, typedOver, waiting } from "../src/lib/mcp.ts";

const def = { type: "http" as const, url: "https://a/x" };
const entry = (assistant: McpEntry["assistant"], x: Partial<McpEntry> = {}): McpEntry => ({ assistant, place: "user", file: `/h/${assistant}`, shown: `~/${assistant}`, def, extra: [], ...x });
const side = (assistant: McpAssistant["assistant"], x: Partial<McpAssistant> = {}): McpAssistant => ({ assistant, installed: true, files: { user: "~/u", project: "p" }, ...x });
const list = (servers: McpServer[], assistants = [side("claude"), side("codex"), side("gemini")]): McpList => ({ assistants, servers });
const labels = (m: ReturnType<typeof mcpServerMenu>) => m.map((e) => ("label" in e ? String(e.label) : "—"));

describe("a command on one line", () => {
  test("split as a shell would, and written back the same", () => {
    expect(splitCommand(`npx -y "@a/b" 'two words' a\\ b "say \\"hi\\"" ""`)).toEqual(["npx", "-y", "@a/b", "two words", "a b", 'say "hi"', ""]);
    expect(splitCommand('npx "open')).toBeUndefined();
    const d = { command: "C:\\bin\\x.exe", args: ["a b", 'q"q', "", "--k=v"] };
    expect(splitCommand(joinCommand(d))).toEqual([d.command, ...d.args]);
  });
});

describe("the form", () => {
  test("its fields and the definition say the same", () => {
    for (const d of [{ ...def, headers: { A: "$B" } }, { type: "command" as const, command: "npx", args: ["-y", "x"], env: { K: MCP_KEPT } }, { type: "sse" as const, url: "https://a/sse" }]) expect(defOf(fieldsOf(d))).toEqual(d);
  });
  test("what's missing is said", () => {
    expect(defOf(fieldsOf())).toBe("Write the server's address");
    expect(defOf({ type: "command", url: "", line: " ", pairs: [] })).toBe("Write the command that starts the server");
    expect(defOf({ ...fieldsOf(def), pairs: [{ k: "", v: "x" }] })).toBe("A header has no name");
    expect(defOf({ ...fieldsOf(def), pairs: [{ k: "A", v: "x" }, { k: "A", v: "y" }] })).toBe("Two headers have the same name");
  });
  test("typing over a held value replaces it whole", () => {
    expect(typedOver(MCP_KEPT)).toBe(MCP_KEPT);
    expect(typedOver(`${MCP_KEPT}x`)).toBe("x");
  });
  test("only the assistants that change are written; a move writes them all", () => {
    const es = [entry("claude"), entry("codex", { def: { ...def, url: "https://b/x" }, differs: ["address"] }), entry("gemini")];
    const groups = sameEntries(es);
    expect(groups.map((g) => g.map((e) => e.assistant))).toEqual([["claude", "gemini"], ["codex"]]);
    const same = groups.map((entries) => ({ entries, def: entries[0]!.def! }));
    expect(editChanges(same, "user", "user")).toEqual([]);
    expect(editChanges([same[0]!, { ...same[1]!, def: { ...def, url: "https://c" } }], "user", "user").map((c) => c.assistant)).toEqual(["codex"]);
    expect(editChanges(same, "user", "project").map((c) => [c.assistant, c.was, c.place])).toEqual([["claude", "user", "project"], ["gemini", "user", "project"], ["codex", "user", "project"]]);
    // one for all: a held value comes from the one picked
    expect(editChanges([{ entries: es, def, from: "claude" }], "user", "user").map((c) => c.from)).toEqual([undefined, "claude", "claude"]);
  });
});

describe("what a row says", () => {
  const says = (e: McpEntry, a?: McpAssistant, state?: string) => entrySays("x", e, a, state ? { results: [{ assistant: e.assistant, name: "x", state: state as never, message: "why" }], errors: [], elsewhere: [] } : undefined).text;
  test("what stops it first, then the last check", () => {
    expect(says(entry("claude"))).toBe("");
    expect(says(entry("claude"), side("claude"), "connected")).toBe("Connected");
    expect(says(entry("claude", { use: "ask" }), side("claude"), "waiting")).toBe("Waiting for your OK");
    // answered here; Claude Code itself still waits for its own trust question
    expect(says(entry("claude", { use: "yes" }), side("claude"), "waiting")).toBe("Not checked");
    expect(says(entry("codex", { differs: ["address"] }), side("codex"), "connected")).toBe("Different address");
    expect(says(entry("codex", { differs: ["address"] }), side("codex"), "sign-in")).toBe("Sign in needed");
    expect(says(entry("codex", { def: { type: "command", command: "x" } }), side("codex"), "failed")).toBe("Didn't start");
    expect(says(entry("gemini"), side("gemini", { installed: false }))).toBe("Isn't installed");
  });
  test("a folder that isn't trusted stops Gemini's servers, and only the project's of Codex", () => {
    expect(says(entry("gemini"), side("gemini", { untrusted: true }), "connected")).toBe("Folder not trusted");
    expect(says(entry("codex"), side("codex", { untrusted: true }), "connected")).toBe("Connected");
    expect(says(entry("codex", { place: "project" }), side("codex", { untrusted: true }))).toBe("Folder not trusted");
  });
  test("where it can be added, and how an assistant signs in", () => {
    const s: McpServer = { name: "x", place: "user", entries: [entry("claude")] };
    expect(canAdd(s, list([s]))).toEqual(["codex", "gemini"]);
    expect(canAdd(s, list([s], [side("claude"), side("codex", { broken: [{ place: "user", file: "", shown: "", message: "" }] }), side("gemini", { installed: false })]))).toEqual([]);
    expect(canAdd({ ...s, place: "local" }, list([s]))).toEqual([]);
    expect(signInCommand("codex", "linear")).toBe("codex mcp login linear");
    expect(signInCommand("gemini", "linear")).toBe('gemini -i "/mcp auth linear"');
    expect(signInCommand("claude", "a; rm -rf ~")).toBeUndefined();
  });
  test("MCP-4 the ones still waiting for an answer are asked about", () => {
    const s: McpServer = { name: "db", place: "project", entries: [entry("claude", { use: "ask" })] };
    expect(waiting(list([s, { ...s, name: "ok", entries: [entry("claude", { use: "yes" })] }])).map((w) => w.name)).toEqual(["db"]);
  });
});

describe("the right-click menus", () => {
  const nothing = () => {};
  const actions: McpActions = { edit: nothing, remove: nothing, add: nothing, use: nothing, check: nothing, checking: false, signIn: ["codex"], sign: nothing, canAdd: ["gemini"] };
  test("a server's: what the row offers, copy, Ask Claude, remove last", () => {
    expect(labels(mcpServerMenu({ name: "x", place: "user", entries: [entry("claude"), entry("codex")] }, actions))).toEqual(["Edit", "Check connections", "Sign in to it in Codex…", "Add to Gemini", "—", "Copy", "Show the file", "—", "Ask Claude about it", "—", "Remove…"]);
  });
  test("one from the repository can be used or not; one from a folder above only looked at", () => {
    expect(labels(mcpServerMenu({ name: "x", place: "project", entries: [entry("claude", { use: "ask" })] }, { ...actions, signIn: [], canAdd: [] })).slice(0, 4)).toEqual(["Edit", "Use it", "Don't use it", "Check connections"]);
    const above = labels(mcpServerMenu({ name: "x", place: "project", entries: [entry("claude", { above: true, use: "yes" })] }, { ...actions, signIn: [], canAdd: [] }));
    expect(above).not.toContain("Edit");
    expect(above).not.toContain("Remove…");
  });
  test("the page's own", () => {
    expect(labels(mcpPageMenu({ add: nothing, check: nothing, reload: nothing, checking: false }))).toEqual(["Add server", "Check connections", "Read again"]);
  });
});
