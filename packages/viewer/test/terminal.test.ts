import { beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { TerminalInfo } from "@pervidere/schema";
import { scriptScreenMenu, terminalAreaMenu, type TerminalActions, terminalMenu, terminalTabMenu } from "../src/components/terminal/terminalMenus.tsx";
import { activeOf, onOutput, onTerminalEvent, terminalNames, useTerminals } from "../src/lib/terminal.ts";
import { linksIn, terminalKey, terminalTheme } from "../src/lib/terminalView.ts";

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const term = (id: string, over: Partial<TerminalInfo> = {}): TerminalInfo => ({ id, project: "/w/web", cwd: "/w/web", shell: "zsh", startedAt: 1, ...over });
const did: string[] = [];
const actions: TerminalActions = { openLink: () => did.push("link"), copy: () => did.push("copy"), paste: () => did.push("paste"), selectAll: () => did.push("all"), clear: () => did.push("clear"), open: () => did.push("open"), close: (ids) => did.push(`close ${ids}`) };

describe("the terminal's menus", () => {
  test("the screen: copy only with a selection, close last", () => {
    const es = terminalMenu(term("a"), { selection: "" }, actions);
    expect(labels(es)).toEqual(["Copy", "Paste", "Select all", "Copy folder path", "|", "New terminal", "|", "Clear", "Close terminal"]);
    expect(es[0]).toMatchObject({ disabled: true });
    expect(labels(terminalMenu(term("a"), { selection: "npm ERR!" }, actions))).toContain("Ask Claude about the selection");
  });
  test("a link under the pointer comes first: a file opens at its line, an address in the browser", () => {
    expect(labels(terminalMenu(term("a"), { selection: "", link: { start: 0, text: "src/a.ts:3", file: "src/a.ts", line: 3 } }, actions)).slice(0, 3)).toEqual(["Open at line", "Copy path:line", "|"]);
    expect(labels(terminalMenu(term("a"), { selection: "", link: { start: 0, text: "http://x.y", url: "http://x.y" } }, actions)).slice(0, 3)).toEqual(["Open link", "Copy link", "|"]);
  });
  test("a script's screen: its log, no shell of its own to open or close, no paste once it ended", () => {
    const es = scriptScreenMenu(false, { selection: "" }, { ...actions, events: () => did.push("events") });
    expect(labels(es)).toEqual(["Show as a log", "|", "Copy", "Paste", "Select all", "|", "Clear"]);
    expect(scriptScreenMenu(true, { selection: "" }, { ...actions, events: () => {} }).find((e) => "value" in e && e.value === "paste")).toMatchObject({ disabled: true });
  });
  test("an ended shell takes no paste", () => {
    expect(terminalMenu(term("a", { exitCode: 1 }), { selection: "" }, actions).find((e) => "value" in e && e.value === "paste")).toMatchObject({ disabled: true });
  });
  test("a tab: the others can be closed when there are some", () => {
    const own = [term("a"), term("b"), term("c")];
    const es = terminalTabMenu(own[1]!, own, actions);
    expect(labels(es)).toEqual(["New terminal", "|", "Copy folder path", "|", "Close terminal", "Close other terminals"]);
    did.length = 0;
    const others = es.at(-1)!;
    if (others.type === "item") others.onSelect();
    expect(did).toEqual(["close a,c"]);
    expect(terminalTabMenu(own[0]!, [own[0]!], actions).at(-1)).toMatchObject({ disabled: true });
  });
  test("the empty area", () => expect(labels(terminalAreaMenu(actions, () => {}))).toEqual(["New terminal", "|", "Minimize the panel"]));
});

describe("whose a key is in the terminal", () => {
  const key = (code: string, mods = "", k = code.replace(/^Key/, "").toLowerCase()) => ({ code, key: k, ctrlKey: mods.includes("c"), metaKey: mods.includes("m"), altKey: mods.includes("a"), shiftKey: mods.includes("s") });
  test("the Mac: ⌃ is the shell's, ⌘ the app's", () => {
    for (const c of ["KeyC", "KeyR", "KeyL", "KeyJ"]) expect(terminalKey(key(c, "c"), true)).toBe("shell");
    expect(terminalKey(key("KeyR", "cs"), true)).toBe("shell");
    for (const c of ["KeyP", "KeyJ", "KeyB"]) expect(terminalKey(key(c, "m"), true)).toBe("app");
    expect([terminalKey(key("KeyC", "m"), true), terminalKey(key("KeyV", "m"), true), terminalKey(key("KeyK", "m"), true)]).toEqual(["copy", "paste", "clear"]);
    expect(terminalKey(key("ArrowLeft", "m", "ArrowLeft"), true)).toEqual({ send: "\x01" });
    // Polish letters are typed with ⌥
    expect(terminalKey(key("KeyA", "a", "ą"), true)).toBe("shell");
  });
  test("elsewhere: Ctrl and a letter is the shell's, Ctrl+Shift the app's", () => {
    expect(terminalKey(key("KeyC", "c"), false)).toBe("shell");
    expect(terminalKey(key("KeyC", "cs"), false)).toBe("copy");
    expect(terminalKey(key("KeyF", "cs"), false)).toBe("app");
    expect(terminalKey(key("Digit4", "c", "4"), false)).toBe("app");
  });
  test("⌃` leaves, ⌃⇧` opens another, ⇧F10 is the menu's", () => {
    for (const mac of [true, false]) {
      expect(terminalKey(key("Backquote", "c", "`"), mac)).toBe("app");
      expect(terminalKey(key("Backquote", "cs", "~"), mac)).toBe("new");
      expect(terminalKey(key("F10", "s", "F10"), mac)).toBe("app");
    }
  });
});

describe("links in the output", () => {
  const texts = (s: string) => linksIn(s).map((l) => ("url" in l ? l.url : `${l.file}#${l.line}`));
  test("files with a line, and web addresses", () => {
    expect(texts("at App (src/app/page.tsx:12:3)")).toEqual(["src/app/page.tsx#12"]);
    expect(texts("Local: http://localhost:3000/, see https://a.b/c_(d).")).toEqual(["http://localhost:3000/", "https://a.b/c_(d)"]);
    expect(texts("(see https://a.b/c)")).toEqual(["https://a.b/c"]);
  });
  test("an address isn't a file too, and each says where it starts", () => {
    expect(linksIn("x http://localhost/a.js:3 src/b.ts:4").map((l) => l.start)).toEqual([2, 26]);
  });
});

test("every colour is one of the theme's", () => {
  const asked: string[] = [];
  const theme = terminalTheme((t) => (asked.push(t), `<${t}>`), true);
  expect(Object.values(theme).every((c) => typeof c === "string" && c.startsWith("<"))).toBe(true);
  expect(asked).toContain("editor.selection");
});

describe("the terminals of a project", () => {
  beforeEach(() => useTerminals.setState({ terminals: [], active: {}, known: false, closing: undefined }));
  test("names: the folder it was opened in, a number for a second one", () => {
    expect([...terminalNames([term("a"), term("b"), term("c", { cwd: "/w/web/packages/ui" })]).values()]).toEqual(["zsh", "zsh 2", "zsh · ui"]);
  });
  test("what's printed before a screen is there waits for it, once", () => {
    onTerminalEvent({ type: "hello", terminals: [{ ...term("a"), output: "old " }] });
    onTerminalEvent({ type: "out", id: "a", text: "new" });
    const got: [string, boolean][] = [];
    onOutput("a", (t, replay) => got.push([t, replay]));
    onTerminalEvent({ type: "out", id: "a", text: "!" });
    expect(got).toEqual([["old new", true], ["!", false]]);
    // the server back after a gap: the screen starts over with what it kept
    onTerminalEvent({ type: "hello", terminals: [{ ...term("a"), output: "all" }] });
    expect(got.at(-1)).toEqual(["all", true]);
  });
  test("a closed one gives its place to the one beside it", () => {
    onTerminalEvent({ type: "hello", terminals: ["a", "b", "c"].map((id) => ({ ...term(id), output: "" })) });
    useTerminals.setState({ active: { "/w/web": "b" } });
    onTerminalEvent({ type: "gone", id: "b" });
    expect(activeOf(useTerminals.getState(), "/w/web")?.id).toBe("c");
    onTerminalEvent({ type: "gone", id: "c" });
    expect(activeOf(useTerminals.getState(), "/w/web")?.id).toBe("a");
    expect(activeOf(useTerminals.getState(), "/w/other")).toBeUndefined();
  });
  test("a shell that failed stays, with how it ended", () => {
    onTerminalEvent({ type: "hello", terminals: [{ ...term("z"), output: "" }] });
    const got: string[] = [];
    onOutput("z", (t) => got.push(t));
    onTerminalEvent({ type: "exit", terminal: term("z", { exitCode: 2 }) });
    expect(useTerminals.getState().terminals[0]?.exitCode).toBe(2);
    expect(got.join("")).toContain("The shell ended with 2. Press Enter for a new shell.");
  });
});

describe("a script's terminal", () => {
  test("it isn't a tab of the Terminal, and stays when the script ends", () => {
    useTerminals.setState({ terminals: [], active: {}, known: true });
    const run = term("run-1", { script: "init" });
    onTerminalEvent({ type: "open", terminal: run });
    expect(activeOf(useTerminals.getState(), "/w/web")).toBeUndefined();
    onTerminalEvent({ type: "exit", terminal: { ...run, exitCode: 0 } });
    expect(useTerminals.getState().terminals).toEqual([{ ...run, exitCode: 0 }]);
    onTerminalEvent({ type: "gone", id: "run-1" });
    expect(useTerminals.getState().terminals).toEqual([]);
  });
});
