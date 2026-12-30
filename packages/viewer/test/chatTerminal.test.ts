import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { ProposedEdit, TerminalInfo } from "@pervidere/schema";
import { chatTerminalMenu, editMenu, modeEntries } from "../src/components/agent/chatTerminalMenus.tsx";
import { atRef, chatTerminalHooks, EMPTY_CONVERSATION, threadHooks, useAgent } from "../src/lib/agent.ts";
import { codeRef } from "../src/lib/agentRefs.ts";
import { awayNote, backToChat, leaveTerminal, leaveTerminalsOff, leftText, openInTerminal, placeOf, useEditShown, waitingEdits } from "../src/lib/chatTerminal.ts";
import { chatHooks, onTerminalEvent, terminalsOf, useTerminals } from "../src/lib/terminal.ts";
import { closeThread, useThreads } from "../src/lib/threads.ts";
import { useExplorer } from "../src/store.ts";

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const S = "0b8f3a52-5a0f-4a53-9c55-0f7d1c1d2e3f";
const term = (over: Partial<TerminalInfo> = {}): TerminalInfo => ({ id: "t1", project: "/p", cwd: "/p", shell: "claude", startedAt: 1, assistant: { engine: "claude", root: "/p", thread: "main", session: S, linked: true }, ...over });
const edit = (id: string, file = "a.ts"): ProposedEdit => ({ id, file, before: "1\n", after: "2\n" });

const real = { fetch: globalThis.fetch, key: threadHooks.key, get: threadHooks.get, update: threadHooks.update, paste: chatHooks.paste, notify: useExplorer.getState().notify };
let asked: { op: string; body: Record<string, any> }[] = [];
let kept = true;
let conv: Record<string, any> = {};
let pasted: string[] = [];
let notices: string[] = [];
beforeEach(() => {
  asked = [];
  pasted = [];
  notices = [];
  kept = true;
  conv = { ...EMPTY_CONVERSATION, items: [{ kind: "user", text: "hi" }], sessionId: S, engine: "claude" };
  globalThis.fetch = (async (url: string, o?: { body?: string }) => {
    const op = /\/api\/terminal\/(\w+)/.exec(String(url))?.[1];
    if (!op) return new Response("{}", { status: 404 });
    if (op === "events") return new Promise(() => {});
    asked.push({ op, body: JSON.parse(o!.body!) });
    return Response.json(op === "close" ? { ok: true, kept } : op === "open" ? term() : { ok: true });
  }) as unknown as typeof fetch;
  threadHooks.key = () => ({ root: "/p", thread: "main" });
  threadHooks.get = (() => conv) as unknown as typeof threadHooks.get;
  threadHooks.update = ((_r: string, _t: string, f: (s: any) => object) => void (conv = { ...conv, ...f(conv) })) as unknown as typeof threadHooks.update;
  chatHooks.paste = (_id, text) => void pasted.push(text);
  useExplorer.setState({ snapshot: { rootDir: "/p", nodes: {}, edges: [] } as never, notify: ((m: string) => void notices.push(m)) as never });
  useTerminals.setState({ terminals: [], edits: {}, closing: undefined });
  useEditShown.setState({ id: undefined });
});
afterEach(() => {
  globalThis.fetch = real.fetch;
  Object.assign(threadHooks, { key: real.key, get: real.get, update: real.update });
  chatHooks.paste = real.paste;
  useExplorer.setState({ snapshot: undefined, notify: real.notify });
  useTerminals.setState({ terminals: [], edits: {}, closing: undefined });
});

describe("a chat in its assistant's own program", () => {
  test("IDE-160 the terminal goes on with the chat's conversation, and the chat with what was said there", async () => {
    await openInTerminal("/p", "main");
    expect(asked.at(-1)).toMatchObject({ op: "open", body: { assistant: { engine: "claude", root: "/p", thread: "main", resume: S } } });
    expect(chatTerminalHooks.holds("/p", "main")).toBe(true);
    // not one of the bottom panel's shells
    expect(terminalsOf(useTerminals.getState().terminals, "/p")).toEqual([]);
    chatHooks.said("t1");
    chatHooks.said("t1");
    expect(conv.items.filter((i: any) => i.kind === "note")).toEqual([{ kind: "note", text: awayNote("claude", S) }]);
    await leaveTerminal("/p", "main");
    expect(chatTerminalHooks.holds("/p", "main")).toBe(false);
    expect(conv.sessionId).toBe(S);
  });
  test("IDE-160 a conversation begun there is the chat's at once, and not when the tool kept nothing of it", async () => {
    conv = { ...EMPTY_CONVERSATION, items: [] };
    useTerminals.setState({ terminals: [term()] });
    chatHooks.said("t1");
    expect(conv).toMatchObject({ sessionId: S, engine: "claude", items: [{ kind: "note" }] });
    kept = false;
    await leaveTerminal("/p", "main");
    expect(conv.sessionId).toBeUndefined();
    expect(conv.items).toEqual([]);
    // Codex names its own: the chat says that it doesn't know it
    useTerminals.setState({ terminals: [term({ assistant: { engine: "codex", root: "/p", thread: "main" } })] });
    chatHooks.said("t1");
    expect(conv.sessionId).toBeUndefined();
    expect(conv.items.at(-1).text).toContain("Codex was used in the terminal here, in a conversation of its own");
  });
  test("IDE-160 going back asks first while an edit waits; the program's own exit goes back by itself", async () => {
    useTerminals.setState({ terminals: [term()], edits: { t1: [edit("e")] } });
    backToChat("/p", "main");
    expect(asked).toEqual([]);
    expect(useTerminals.getState().closing).toEqual({ id: "t1", program: "Claude" });
    useTerminals.setState({ closing: undefined, edits: {} });
    onTerminalEvent({ type: "exit", terminal: term({ exitCode: 0 }) });
    await Bun.sleep(20);
    expect(asked.map((a) => a.op)).toEqual(["close"]);
    expect(chatTerminalHooks.holds("/p", "main")).toBe(false);
  });

  test("IDE-161 what's asked from elsewhere is written there and never sent; a flow's or another place's message is refused", async () => {
    useTerminals.setState({ terminals: [term()] });
    useAgent.setState({ open: true });
    useAgent.getState().insertText("> a line\n\n");
    useAgent.getState().attachLines("lib/a.ts", 3, 9);
    expect(pasted).toEqual(["> a line\n\n", "@lib/a.ts#L3-9 "]);
    expect(pasted.join("")).not.toContain("\r");
    const out = await useAgent.getState().send("run it", { agent: "tester" });
    expect(out).toMatchObject({ ok: false });
    expect(notices[0]).toContain("open in the terminal");
    expect(pasted).toHaveLength(2);
    // it waits for a yes or no: nothing typed then
    useTerminals.setState({ edits: { t1: [edit("e")] } });
    useAgent.getState().insertText("x");
    expect(pasted).toHaveLength(2);
    expect(notices.at(-1)).toBe("Answer the edit in a.ts first");
    expect(asked.some((a) => a.op === "input")).toBe(false);
  });
  test("a file named in a message is written the way these programs read it", () => {
    expect(atRef(codeRef("lib/a.ts", 3, 9))).toBe("@lib/a.ts#L3-9 ");
    expect(atRef({ id: "x", kind: "file", label: "a", path: "a.ts" })).toBe("@a.ts ");
  });

  test("IDE-162 an edit opens over the editor by itself, the next one after it; put off, it stays off and the chat needs you", () => {
    useTerminals.setState({ terminals: [term()] });
    onTerminalEvent({ type: "edit", id: "t1", edit: edit("one") });
    expect(useEditShown.getState().id).toBe("one");
    onTerminalEvent({ type: "edit", id: "t1", edit: edit("two", "b.ts") });
    expect(useEditShown.getState().id).toBe("one");
    onTerminalEvent({ type: "edit-gone", id: "t1", edit: "one" });
    expect(useEditShown.getState().id).toBe("two");
    useEditShown.setState({ id: undefined });
    expect(chatTerminalHooks.waits("/p", "main")).toBe(true);
    onTerminalEvent({ type: "edit", id: "t1", edit: edit("three", "c.ts") });
    onTerminalEvent({ type: "edit-gone", id: "t1", edit: "three" });
    expect(waitingEdits(useTerminals.getState(), "/p").map((w) => w.edit.id)).toEqual(["two"]);
    // another project's isn't shown over this one
    expect(waitingEdits(useTerminals.getState(), "/q")).toEqual([]);
  });
  test("IDE-162 accepted untouched it is what was proposed, changed it keeps the file's line ends", () => {
    expect(leftText("a\r\nb\n", "a\nb\n", "a\nb\n")).toBe("a\r\nb\n");
    expect(leftText("a\r\nb\r\n", "a\nb\n", "a\nc\n")).toBe("a\r\nc\r\n");
    expect(leftText("a\n", "a\n", "c\n")).toBe("c\n");
  });

  test("IDE-163 the program is told of a place only while it's included", async () => {
    expect(placeOf([{ id: "dir:lib", kind: "folder", label: "lib", path: "lib" }, codeRef("a.ts", 1, 2)])).toMatchObject({ path: "a.ts", lines: [1, 2] });
    useAgent.setState({ includePointed: false });
    useExplorer.setState({ snapshot: { rootDir: "/p", nodes: { a: { id: "a", kind: "component", name: "A", filePath: "a.tsx", loc: { line: 1, column: 0 }, endLine: 4 } }, edges: [] } as never });
    useExplorer.setState({ inspectedId: "a" });
    useTerminals.setState({ terminals: [term()] });
    await Bun.sleep(120);
    expect(asked).toEqual([]);
    useAgent.setState({ includePointed: true });
    await Bun.sleep(120);
    expect(asked.map((a) => a.body.at?.file)).toEqual(["a.tsx"]);
    useAgent.setState({ includePointed: false });
    await Bun.sleep(120);
    expect(asked.at(-1)!.body.at).toBeNull();
    useExplorer.setState({ inspectedId: undefined });
  });

  test("IDE-164 turning its assistant off or closing the chat ends its program", async () => {
    useTerminals.setState({ terminals: [term()] });
    leaveTerminalsOff(["claude"]);
    expect(asked).toEqual([]);
    leaveTerminalsOff(["codex"]);
    await Bun.sleep(20);
    expect(asked.map((a) => a.op)).toEqual(["close"]);
    useTerminals.setState({ terminals: [term({ id: "t2", assistant: { engine: "claude", root: "/p", thread: "x1", session: S } })] });
    const { byProject } = useThreads.getState();
    useThreads.setState({ byProject: { "/p": { list: [{ id: "x1", rootDir: "/p", title: "X", createdAt: "", isolated: false }], active: "main", unseen: {} } as never } });
    await closeThread("/p", "x1");
    useThreads.setState({ byProject });
    expect(asked.map((a) => a.body.id)).toEqual(["t1", "t2"]);
  });
});

describe("its menus", () => {
  test("a chat's way there and back", () => {
    expect(labels(modeEntries("/p", "main", false))).toEqual(["Open in the terminal"]);
    expect(modeEntries("/p", "main", true)[0]).toMatchObject({ disabled: true });
    useTerminals.setState({ terminals: [term()] });
    expect(labels(modeEntries("/p", "main", false))).toEqual(["Back to Chat"]);
  });
  test("the program's screen, and an edit over the editor", () => {
    useTerminals.setState({ terminals: [term()] });
    const a = { openLink: () => {}, copy: () => {}, paste: () => {}, selectAll: () => {} };
    expect(labels(chatTerminalMenu(term(), { selection: "" }, { ...a, review: () => {} }))).toEqual(["Review the edit", "Back to Chat", "|", "Copy", "Paste", "Select all", "Copy folder path", "Copy conversation ID"]);
    const e = { open: () => {}, accept: () => {}, later: () => {}, reject: () => {} };
    expect(labels(editMenu(edit("e"), "x", e))).toEqual(["Open the file", "|", "Accept", "Answer later", "|", "Copy", "Copy path", "|", "Reject"]);
    expect(labels(editMenu({ ...edit("e"), isNew: true }, "", e))).toEqual(["Accept", "Answer later", "|", "Copy path", "|", "Reject"]);
  });
});
