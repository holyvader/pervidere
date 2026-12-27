import { afterEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { PluginInfo } from "@pervidere/schema/plugins";
import { type AgentItem, EMPTY_CONVERSATION, engineOf, fromRecord, modeFor, modesOffered, sessionOf, toRecord, useAgent } from "../src/lib/agent.ts";
import { aiCommands } from "../src/lib/commands.ts";
import { menuFor } from "../src/lib/assistantMenus.ts";
import { assistantsOn, chooseAssistant, sayAs, setAssistants, toolStatus, useAssistants } from "../src/lib/assistants.ts";
import { pluginState } from "../src/lib/pluginRules.ts";
import { allViews, rightContent } from "../src/lib/viewContainers.ts";
import { itemEntries } from "../src/components/agent/conversationMenu.tsx";
import { liteMenu } from "../src/components/agent/liteMenu.tsx";

afterEach(() => {
  setAssistants(["claude"]);
  chooseAssistant("claude");
  useAgent.setState({ ...EMPTY_CONVERSATION, open: false, mode: "edit" });
});

describe("which assistants are on", () => {
  test("Claude until it's turned off, the others once turned on; none with every plugin off", () => {
    expect(assistantsOn({}, false)).toEqual(["claude"]);
    expect(assistantsOn({ gemini: { on: true }, codex: { on: true } }, false)).toEqual(["claude", "codex", "gemini"]);
    expect(assistantsOn({ claude: { on: false }, codex: { on: true } }, false)).toEqual(["codex"]);
    expect(assistantsOn({ codex: { on: true } }, true)).toEqual([]);
  });
  test("the plugin's row says the same", () => {
    const info = (id: "claude" | "codex"): PluginInfo => ({ id, errors: [], warnings: [], hasCode: false, integrity: "a", files: [], builtin: true, manifest: { id, name: id, version: "1.0.0", apiVersion: 1, contributes: { assistant: { engine: id } } } });
    const off = { on: false, integrity: "a", permissions: [] };
    expect([pluginState(info("claude"), undefined).state, pluginState(info("codex"), undefined).state]).toEqual(["on", "off"]);
    expect([pluginState(info("claude"), off).state, pluginState(info("codex"), { ...off, on: true }).state]).toEqual(["off", "on"]);
  });
});

describe("the assistant a conversation goes on with", () => {
  const s = (on: ("claude" | "codex" | "gemini")[], choice: "claude" | "codex" | "gemini" = "claude") => ({ on, choice });
  test("the one picked for it, else its session's, else the last picked", () => {
    expect(engineOf({ engine: "codex", sessionId: "x", pick: "gemini" }, s(["claude", "codex", "gemini"]))).toBe("gemini");
    expect(engineOf({ engine: "codex", sessionId: "x" }, s(["claude", "codex"]))).toBe("codex");
    // a conversation kept from before there were others is Claude's
    expect(engineOf({ sessionId: "x" }, s(["claude", "codex"], "codex"))).toBe("claude");
    expect(engineOf({}, s(["claude", "codex"], "codex"))).toBe("codex");
  });
  test("one that's off gives way to one that's on; none on, none", () => {
    expect(engineOf({ engine: "codex" }, s(["claude"], "codex"))).toBe("claude");
    expect(engineOf({ engine: "claude" }, s(["codex", "gemini"], "gemini"))).toBe("gemini");
    expect(engineOf({ engine: "claude" }, s([]))).toBeUndefined();
  });
  test("is kept with the conversation, and a flow never goes on in another assistant's session", () => {
    const c = { ...EMPTY_CONVERSATION, conversationId: "c", items: [], sessionId: "s", engine: "codex" as const };
    expect(fromRecord(toRecord(c)).engine).toBe("codex");
    expect(sessionOf(c, "claude")).toBeUndefined();
    expect(sessionOf({ sessionId: "s" }, "claude")).toBe("s");
    expect(sessionOf({ sessionId: "s" }, "codex")).toBeUndefined();
  });
  test("Auto isn't offered for Gemini, which has nothing like it", () => {
    expect(modesOffered(false, "auto", "gemini")).not.toContain("auto");
    expect(modesOffered(false, "auto", "codex")).toContain("auto");
    expect([modeFor("auto", "gemini"), modeFor("auto", "codex"), modeFor("plan", "gemini")]).toEqual(["edit", "auto", "plan"]);
  });
});

describe("what the app says", () => {
  const item = (label: string): MenuEntry => ({ type: "item", value: label, label, onSelect: () => {} });
  const line: MenuEntry = { type: "separator" };
  const labels = (es: MenuEntry[]): unknown[] => es.map((e) => (e.type === "separator" ? "-" : e.type === "submenu" ? [e.label, labels(e.entries)] : e.label));
  const menu = [item("Open"), line, item("Ask Claude about this"), line, item("Copy"), { type: "submenu", value: "more", label: "More", entries: [item("Ask Claude to fix")] } satisfies MenuEntry, line, item("Write the message with Claude")];

  test("IDE-6 menus name the assistant in use, and don't mention one with every assistant off", () => {
    expect(menuFor(menu, "claude")).toBe(menu);
    expect(labels(menuFor(menu, "codex"))).toEqual(["Open", "-", "Ask Codex about this", "-", "Copy", ["More", ["Ask Codex to fix"]], "-", "Write the message with Codex"]);
    expect(labels(menuFor(menu, undefined))).toEqual(["Open", "-", "Copy"]);
  });
  test("the lite box's menu picks the assistant once there are two", () => {
    const at = () => liteMenu({ busy: false, looping: false }).find((e) => e.type === "submenu" && e.value === "assistant");
    expect(at()).toBeUndefined();
    setAssistants(["claude", "codex"]);
    const sub = at();
    expect(sub?.type === "submenu" && labels(sub.entries)).toEqual(["Claude ✓", "Codex"]);
    if (sub?.type === "submenu" && sub.entries[1]!.type === "item") sub.entries[1]!.onSelect();
    expect([engineOf(useAgent.getState()), useAssistants.getState().choice]).toEqual(["codex", "codex"]);
  });
  test("the view and the commands follow: its name, then nothing", () => {
    const ids = () => aiCommands().map((c) => c.label);
    expect(ids()).toContain("Claude: Open Chat");
    setAssistants(["codex"]);
    expect(allViews().find((v) => v.id === "claude")!.title).toBe("Codex");
    expect(ids()).toContain("Codex: Open Chat");
    setAssistants([]);
    expect(allViews().some((v) => v.id === "claude")).toBe(false);
    expect(ids()).toEqual([]);
    useAgent.getState().setOpen(true);
    expect(useAgent.getState().open).toBe(false);
    expect(rightContent()).toEqual({ view: "details" });
  });
  test("a text about Claude, about another one", () => {
    expect(sayAs("Claude Code ran; ask Claude", "gemini")).toBe("Gemini CLI ran; ask Gemini");
    expect(sayAs("Ask Claude", "claude")).toBe("Ask Claude");
  });
  test("the tool each one needs", () => {
    const st = { claude: null, error: "none", running: [], limit: 4, engines: { codex: { path: "/bin/codex" } } };
    expect([toolStatus(st, "claude"), toolStatus(st, "codex"), toolStatus(st, "gemini"), toolStatus(undefined, "claude")]).toEqual([{ path: null, error: "none" }, { path: "/bin/codex" }, undefined, undefined]);
  });
});

test("Codex questions have answer actions, never blind tool approval", () => {
  const item: AgentItem = {
    kind: "permission", state: "waiting", tool: "AskUserQuestion", id: "q", summary: "Which?", input: "Which?",
    questions: [{ id: "q", header: "Language", question: "Which?", isOther: true, isSecret: false, options: [] }],
  };
  const entries = (readOnly: boolean) => itemEntries(item, readOnly).flatMap((e) => e.type === "item" ? [e.value] : []);
  expect(entries(false)).toEqual(["send-answers", "skip", "copy-item"]);
  expect(entries(true)).toEqual(["copy-item"]);
});
