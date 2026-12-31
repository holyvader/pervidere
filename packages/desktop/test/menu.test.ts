import { describe, expect, test } from "bun:test";
import * as menu from "../menu.cjs";
import type { SanitizedMenuState, TemplateItem } from "../menu.cjs";

/* The desktop menu bar's pure module (spec F0–F6, owner feedback OF1 / OF2): no Electron needed. */

const { buildTemplate, sanitizeState, acceleratorOf, isAppKey, diffTemplates, restoreChecked, applyPatches, shouldTalkTo, sidecarUrlFrom, walk, COMMAND_IDS, canonical, roleKeys } = menu;
const DARWIN = { platform: "darwin", isPackaged: true, appName: "Pervidere" };
const LINUX = { platform: "linux", isPackaged: true, appName: "Pervidere" };
const tops = (t: TemplateItem[]) => t.map((m) => m.label);
const sub = (t: TemplateItem[], label: string) => t.find((m) => m.label === label)!.submenu!;
const byId = (t: TemplateItem[], id: string) => [...walk(t)].find((i) => i.id === id);
const labels = (items: TemplateItem[]) => items.map((i) => (i.type === "separator" ? "|" : (i.label ?? i.role)));

/** A page state (as lib/appMenu.ts sends it), sanitised as main does. */
function state(commands: Record<string, { enabled?: boolean; checked?: boolean; keys?: string; label?: string }>, lists: Record<string, { id: string; label: string; checked?: boolean; keys?: string }[]> = {}, version = 1): SanitizedMenuState {
  const all = Object.fromEntries(COMMAND_IDS.map((id) => [id, { enabled: false }]));
  const s = sanitizeState(JSON.stringify({ v: 1, version, commands: { ...all, ...commands }, lists }));
  if (!s) throw new Error("state refused");
  return s;
}

// both keymaps' hints as lib/keymap.ts writes them on a Mac and elsewhere (KEYS, ⌘1–5, ⌘, …)
const MAC_HINTS = ["F12", "⌘B", "⌥F12", "⌘F12", "⌥⌘B", "⇧⌘B", "⇧F12", "⌥F7", "⌥⇧H", "⌃⌥H", "F2", "⇧F6", "⌥⇧F", "⌥⌘L", "⇧⌘F", "⇧⌘O", "⌃G", "⌘X", "⌘C", "⌘V", "⌘A", "⇧⌘T", "⌘\\", "⌫", "⌘Z", "⇧⌘Z", "⌘J", "⌘9", "⌃⌘I", "⌘.", "⌃Tab", "⌃⇧R", "⌃⇧D", "⌃⇧L", "F7", "⇧F7", "⌥⇧D", "⌃L", "⌘↵", "⇧⌘↵", "⌘1", "⌘2", "⌘3", "⌘4", "⌘5", "⌘,", "⇧⌘E", "⌃⇧G", "⇧⌘P", "⌘P", "⌘T", "⌘O", "⌘["];
const OTHER_HINTS = ["F12", "Ctrl+B", "Alt+F12", "Ctrl+F12", "Ctrl+Alt+B", "Ctrl+Shift+B", "Shift+F12", "Alt+F7", "Alt+Shift+H", "Ctrl+Alt+H", "Shift+F6", "Shift+Alt+F", "Ctrl+Alt+L", "Ctrl+Shift+F", "Ctrl+Shift+O", "Ctrl+Shift+T", "Ctrl+\\", "Delete", "Ctrl+J", "Alt+9", "Ctrl+Alt+I", "Ctrl+.", "Ctrl+Tab", "Ctrl+Shift+F10", "Ctrl+Shift+F9", "Ctrl+Shift+F8", "Ctrl+L", "Ctrl+Enter", "Ctrl+Shift+Enter", "Ctrl+1", "Ctrl+,", "Ctrl+Shift+E", "Ctrl+Shift+G"];
const GRAMMAR = /^((Command|Ctrl|Alt|Shift)\+)*([A-Z0-9]|F([1-9]|1[0-9]|2[0-4])|Enter|Backspace|Delete|Tab|Escape|Space|Plus|[,./\\[\];'=`-])$/;

/** The page's state in three moments and both keymaps, as appMenu.ts would send them. */
function moments(keymap: "vscode" | "jetbrains") {
  const k = (vscode: string, jetbrains: string) => (keymap === "vscode" ? vscode : jetbrains);
  const keys: Record<string, string> = {
    "app.settings": "⌘,", palette: "⇧⌘P", "view.code": "⌘1", "view.tree": "⌘2", "view.calls": "⌘3", "view.diagram": "⌘4", "view.preview": "⌘5",
    "side.toggle": "⌘B", "details.toggle": "⌥⌘B", "panel.toggle": "⌘J", "git.log": "⌘9",
    "coverage.toggle": "⌃⇧L", "code.split": "⌘\\", "file.switchProject": "⌘O", "file.save": "⌘S", "code.reopen": "⇧⌘T", "edit.find": "⌘F", "side.search": "⇧⌘F",
    "edit.format": k("⌥⇧F", "⌥⌘L"), "edit.rename": k("F2", "⇧F6"), "go.back": "⌘[", "go.forward": "⌘]", "go.file": "⌘P", "go.symbolInFile": "⇧⌘O", "go.symbol": "⌘T", "go.line": "⌃G",
    "go.declaration": k("F12", "⌘B"), "go.typeDefinition": "⇧⌘B", "go.implementation": k("⌘F12", "⌥⌘B"), "go.usages": k("⇧F12", "⌥F7"), "go.callHierarchy": k("⌥⇧H", "⌃⌥H"),
    "coverage.next": "F7", "coverage.prev": "⇧F7", "project.next": "⌃Tab", "project.prev": "⌃⇧Tab", "tests.runFile": "⌃⇧R", "tests.debugFile": "⌃⇧D",
  };
  const withKeys = (enabled: (id: string) => boolean) => Object.fromEntries(Object.keys(keys).map((id) => [id, { enabled: enabled(id), keys: keys[id] }]));
  const codeIds = new Set(["file.save", "edit.format", "edit.rename", "go.declaration", "go.typeDefinition", "go.implementation", "go.usages", "go.callHierarchy", "code.split", "code.reopen", "file.closeTab"]);
  return {
    none: state(withKeys((id) => ["app.settings", "file.switchProject"].includes(id))),
    code: state({ ...withKeys(() => true), "file.closeTab": { enabled: true } }),
    diagram: state(withKeys((id) => !codeIds.has(id))),
  };
}

describe("F0 the skeleton", () => {
  test("F0.2 menus in order: darwin, from source, other platforms", () => {
    expect(tops(buildTemplate(null, DARWIN))).toEqual(["Pervidere", "File", "Edit", "View", "Panels", "Go", "Run", "Git", "Window", "Help"]);
    expect(tops(buildTemplate(null, { ...DARWIN, isPackaged: false }))).toEqual(["Pervidere", "File", "Edit", "View", "Panels", "Go", "Run", "Git", "Develop", "Window", "Help"]);
    const linux = buildTemplate(null, LINUX);
    expect(tops(linux)).toEqual(["File", "Edit", "View", "Panels", "Go", "Run", "Git", "Window", "Help"]);
    expect(labels(sub(linux, "File"))).toContain("Settings…");
    expect(labels(sub(linux, "File"))).toContain("Manage Plugins…");
    expect(sub(linux, "Help").some((i) => i.role === "about")).toBe(true);
    expect(sub(buildTemplate(null, DARWIN), "Help").some((i) => i.role === "about")).toBe(false);
  });

  test("F0.3 with no state every app command is disabled and has no shortcut; every role is there", () => {
    for (const platform of [DARWIN, LINUX]) {
      const t = buildTemplate(null, platform);
      const items = [...walk(t)];
      const cmds = items.filter((i) => i.command);
      expect(cmds.length).toBeGreaterThan(60);
      for (const i of cmds) {
        expect(i.enabled).toBe(false);
        expect(i.accelerator).toBeUndefined();
      }
      for (const i of items.filter((x) => x.role && !x.submenu)) expect(i.enabled).toBeUndefined();
      expect(items.filter((i) => i.role).map((i) => i.role)).toEqual(expect.arrayContaining(["undo", "redo", "cut", "copy", "paste", "selectAll", "minimize", "close", "quit"]));
    }
  });

  test("F0.5 PERVIDERE_SIDECAR_URL: loopback http only, never when packaged", () => {
    expect(sidecarUrlFrom("http://127.0.0.1:5288", false)).toBe("http://127.0.0.1:5288/");
    expect(sidecarUrlFrom("http://localhost:5288/x", false)).toBe("http://localhost:5288/");
    expect(sidecarUrlFrom("http://127.0.0.1:5288", true)).toBeNull();
    for (const bad of ["https://127.0.0.1:5288", "http://example.com:80", "http://10.0.0.1:5288", "http://127.0.0.1", "file:///etc/passwd", "http://u:p@127.0.0.1:1", "javascript:1", "", undefined]) expect(sidecarUrlFrom(bad, false)).toBeNull();
  });
});

describe("F1 state and channel", () => {
  test("F1.6 sanitizeState drops or cuts what it can't use, never throws", () => {
    expect(sanitizeState("x".repeat(70 * 1024))).toBeNull();
    expect(sanitizeState("{not json")).toBeNull();
    expect(sanitizeState(JSON.stringify([1, 2]))).toBeNull();
    expect(sanitizeState(JSON.stringify("str"))).toBeNull();
    expect(sanitizeState(42)).toBeNull();
    const s = sanitizeState(
      JSON.stringify({
        version: 3,
        commands: { nope: { enabled: true }, "panel.toggle": { enabled: "yes", checked: "no", keys: "javascript:1", label: "x".repeat(500) }, "file.save": { enabled: true, keys: "⌘S" }, __proto__: { enabled: true } },
        lists: { projects: Array.from({ length: 200 }, (_, i) => ({ id: `/p${i}`, label: `P${i}` })), scripts: [{ id: 3, label: "x" }, { id: "dev", label: "" }, { id: "ok", label: "ok\nbad" }], bogus: [{ id: "a", label: "a" }] },
      }),
    )!;
    expect(s.version).toBe(3);
    expect(Object.keys(s.commands).sort()).toEqual(["file.save", "panel.toggle"]);
    expect(s.commands["panel.toggle"]).toEqual({ enabled: false, label: "x".repeat(80) });
    expect(s.commands["file.save"]).toEqual({ enabled: true, accelerator: "Command+S" });
    expect(s.lists.projects!.length).toBe(12);
    expect(s.lists.scripts).toEqual([{ id: "ok", label: "ok bad" }]);
    expect(s.lists.bogus).toBeUndefined();
    // the template from it is valid
    expect(() => buildTemplate(s, DARWIN)).not.toThrow();
  });

  test("F1.7 every hint of both keymaps converts to a valid accelerator; nonsense converts to nothing", () => {
    for (const h of [...MAC_HINTS, ...OTHER_HINTS]) {
      const a = acceleratorOf(h);
      expect({ h, a: a && GRAMMAR.test(a) }).toEqual({ h, a: true });
    }
    expect(acceleratorOf("⇧⌘P")).toBe("Command+Shift+P");
    expect(acceleratorOf("⌥F12")).toBe("Alt+F12");
    expect(acceleratorOf("⌃Tab")).toBe("Ctrl+Tab");
    expect(acceleratorOf("Ctrl+Shift+F10")).toBe("Ctrl+Shift+F10");
    expect(acceleratorOf("⌘\\")).toBe("Command+\\");
    expect(acceleratorOf("⌘↵")).toBe("Command+Enter");
    for (const bad of ["⌘", "", "click", "javascript:1", "Ctrl+", "⇧⌘", "F25", 5, null]) expect(acceleratorOf(bad)).toBeUndefined();
  });

  test("F1.8 diffTemplates: marks, enabled and labels patch; items and shortcuts rebuild", () => {
    const a = buildTemplate(state({ "panel.toggle": { enabled: true, checked: false, keys: "⌘J" }, "git.branch": { enabled: false, label: "Branch: main" } }), DARWIN);
    const b = buildTemplate(state({ "panel.toggle": { enabled: true, checked: true, keys: "⌘J" }, "git.branch": { enabled: false, label: "Branch: dev" }, "file.save": { enabled: true } }), DARWIN);
    expect(diffTemplates(a, b)).toEqual({ rebuild: false, patches: [{ id: "file.save", enabled: true }, { id: "panel.toggle", checked: true }, { id: "git.branch", label: "Branch: dev" }] });
    expect(diffTemplates(a, a)).toEqual({ rebuild: false, patches: [] });
    // a new list entry, a removed one, a changed shortcut
    const withList = buildTemplate(state({}, { projects: [{ id: "/a", label: "a" }] }), DARWIN);
    const withTwo = buildTemplate(state({}, { projects: [{ id: "/a", label: "a" }, { id: "/b", label: "b" }] }), DARWIN);
    expect(diffTemplates(withList, withTwo)).toEqual({ rebuild: true });
    expect(diffTemplates(withTwo, withList)).toEqual({ rebuild: true });
    const j = buildTemplate(state({ "panel.toggle": { enabled: true, keys: "⌘J" } }), DARWIN);
    const k = buildTemplate(state({ "panel.toggle": { enabled: true, keys: "⌘K" } }), DARWIN);
    expect(diffTemplates(j, k)).toEqual({ rebuild: true });
    expect(diffTemplates(null, j)).toEqual({ rebuild: true });
  });

  test("F1.11 shouldTalkTo: the sidecar's own http origin only", () => {
    const own = "http://127.0.0.1:5288";
    expect(shouldTalkTo("http://127.0.0.1:5288/", own)).toBe(true);
    expect(shouldTalkTo("http://127.0.0.1:5288/?x=1#y", own)).toBe(true);
    expect(shouldTalkTo("file:///Applications/x/loading/index.html", own)).toBe(false);
    expect(shouldTalkTo("http://127.0.0.1:5289/", own)).toBe(false);
    expect(shouldTalkTo("https://127.0.0.1:5288/", own)).toBe(false);
    expect(shouldTalkTo("http://localhost:5288/", own)).toBe(false);
    expect(shouldTalkTo("http://127.0.0.1:5288/", "")).toBe(false);
    expect(shouldTalkTo("http://127.0.0.1:5288/", null)).toBe(false);
    expect(shouldTalkTo("not a url", own)).toBe(false);
  });

  test("F1.12 after a click every mark shows the page's last state again", () => {
    const t = buildTemplate(state({ "panel.toggle": { enabled: true, checked: false }, "view.code": { enabled: true, checked: true }, "view.tree": { enabled: true, checked: false } }), DARWIN);
    // what Electron did on click: the checkbox flipped, the radio mark moved
    const items: Record<string, { checked: boolean }> = { "panel.toggle": { checked: true }, "view.code": { checked: false }, "view.tree": { checked: true } };
    restoreChecked(t, (id) => items[id]);
    // the radio is only set on (Electron's group then unchecks the rest), never off
    expect(items).toEqual({ "panel.toggle": { checked: false }, "view.code": { checked: true }, "view.tree": { checked: true } });
  });

  test("a radio mark moves by setting the new one on, never by turning the old one off", () => {
    // Electron's radio group: setting one on unchecks the others; setting the marked one off moves the mark back to the first
    const group = ["view.code", "view.tree", "view.calls"];
    const live: Record<string, { type: string; enabled: boolean; checked: boolean; label: string }> = {};
    for (const id of group) live[id] = { type: "radio", enabled: true, checked: id === "view.tree", label: id };
    const setChecked = (id: string, v: boolean) => {
      if (v) for (const o of group) live[o]!.checked = o === id;
      else if (live[id]!.checked) { live[id]!.checked = false; live[group[0]!]!.checked = true; }
    };
    const getItem = (id: string) => {
      const it = live[id]!;
      return { get type() { return it.type; }, get enabled() { return it.enabled; }, set enabled(v) { it.enabled = v; }, get checked() { return it.checked; }, set checked(v) { setChecked(id, v); }, get label() { return it.label; }, set label(v) { it.label = v; } };
    };
    applyPatches([{ id: "view.code", checked: true }, { id: "view.tree", checked: false }], getItem);
    expect(group.map((id) => live[id]!.checked)).toEqual([true, false, false]);
    applyPatches([{ id: "view.calls", checked: true }, { id: "view.code", checked: false }, { id: "view.calls", enabled: false, label: "Calls" }], getItem);
    expect(group.map((id) => live[id]!.checked)).toEqual([false, false, true]);
    expect(live["view.calls"]).toMatchObject({ enabled: false, label: "Calls" });
  });

  test("labels, enabled and marks come from the state; a type stays the skeleton's", () => {
    const t = buildTemplate(state({ "view.code": { enabled: true, checked: true }, "git.branch": { enabled: false, label: "Branch: main" } }), DARWIN);
    expect(byId(t, "view.code")).toMatchObject({ type: "radio", checked: true, enabled: true, label: "Code" });
    expect(byId(t, "view.tree")).toMatchObject({ type: "radio", checked: false, enabled: false });
    expect(byId(t, "git.branch")!.label).toBe("Branch: main");
  });
});

describe("F2 keys stay the page's", () => {
  const t = buildTemplate(state({ "go.file": { enabled: true, keys: "⌘P" }, "panel.toggle": { enabled: true, keys: "⌘J" }, "tests.runFile": { enabled: true, keys: "⌃⇧R" } }), DARWIN);
  const key = (code: string, mods: Partial<Record<"meta" | "control" | "alt" | "shift", boolean>> = {}, type = "keyDown") => ({ type, code, key: code.replace(/^Key/, "").toLowerCase(), meta: false, control: false, alt: false, shift: false, ...mods });

  test("F2.1 an app command's key is the page's; roles' keys, key up and other modifiers are not", () => {
    expect(isAppKey(key("KeyP", { meta: true }), t)).toBe(true);
    expect(isAppKey(key("KeyJ", { meta: true }), t)).toBe(true);
    expect(isAppKey(key("KeyR", { control: true, shift: true }), t)).toBe(true);
    expect(isAppKey(key("KeyP", { meta: true, shift: true }), t)).toBe(false);
    expect(isAppKey(key("KeyP", { control: true }), t)).toBe(false);
    expect(isAppKey(key("KeyP", { meta: true }, "keyUp"), t)).toBe(false);
    for (const c of ["KeyC", "KeyV", "KeyQ", "KeyZ", "KeyA"]) expect(isAppKey(key(c, { meta: true }), t)).toBe(false);
    expect(isAppKey(key("KeyP", { meta: true }), null)).toBe(false);
    // Linux: Ctrl is the page's modifier
    const lt = buildTemplate(state({ "go.file": { enabled: true, keys: "Ctrl+P" } }), LINUX);
    expect(isAppKey(key("KeyP", { control: true }), lt, "linux")).toBe(true);
    expect(isAppKey(key("KeyP", { meta: true }), lt, "linux")).toBe(false);
  });

  test("F2.2 no shortcut twice, none on a role's key (but ⌘W's Close Tab), in every moment and keymap", () => {
    for (const keymap of ["vscode", "jetbrains"] as const) {
      for (const [name, s] of Object.entries(moments(keymap))) {
        const tpl = buildTemplate(s, DARWIN);
        const seen = new Map<string, string>();
        const roles = roleKeys("darwin");
        for (const i of walk(tpl)) {
          if (!i.accelerator) continue;
          const k = canonical(i.accelerator, "darwin")!;
          expect({ keymap, name, k, twice: seen.get(k) }).toEqual({ keymap, name, k, twice: undefined });
          seen.set(k, i.id ?? i.role ?? i.label!);
          if (i.command && !i.menuFired) expect({ keymap, name, k, role: roles.has(k) }).toEqual({ keymap, name, k, role: false });
        }
      }
    }
  });

  test("F2.2 a contested key (JetBrains ⌘B) goes to the item that applies, else the first", () => {
    const { code, diagram } = moments("jetbrains");
    // both apply: menu order (the page drops a key the caret's command owns: lib/appMenu.ts)
    expect(byId(buildTemplate(code, DARWIN), "side.toggle")!.accelerator).toBe("Command+B");
    expect(byId(buildTemplate(code, DARWIN), "go.declaration")!.accelerator).toBeUndefined();
    const onlyDecl = state({ "side.toggle": { enabled: false, keys: "⌘B" }, "go.declaration": { enabled: true, keys: "⌘B" } });
    expect(byId(buildTemplate(onlyDecl, DARWIN), "side.toggle")!.accelerator).toBeUndefined();
    expect(byId(buildTemplate(onlyDecl, DARWIN), "go.declaration")!.accelerator).toBe("Command+B");
    expect(byId(buildTemplate(diagram, DARWIN), "side.toggle")!.accelerator).toBe("Command+B");
    expect(byId(buildTemplate(diagram, DARWIN), "go.declaration")!.accelerator).toBeUndefined();
    // the Git menu's Show Git Log has ⌘9
    expect(byId(buildTemplate(diagram, DARWIN), "git.log")!.accelerator).toBe("Command+9");
  });
});

describe("F5 the app, Window and Help", () => {
  test("F5.1 darwin: App, Window and Help in order, with separators", () => {
    const t = buildTemplate(null, DARWIN);
    expect(labels(t[0]!.submenu!)).toEqual(["about", "Check for Updates…", "|", "Settings…", "Manage Plugins…", "|", "services", "|", "hide", "hideOthers", "unhide", "|", "quit"]);
    const w = t.find((m) => m.label === "Window")!;
    expect(w.role).toBe("windowMenu");
    expect(labels(w.submenu!)).toEqual(["minimize", "zoom", "close", "|", "front"]);
    const withProjects = buildTemplate(state({}, { projects: [{ id: "/a", label: "a", checked: true }, { id: "/b", label: "b" }] }), DARWIN);
    expect(labels(sub(withProjects, "Window"))).toEqual(["minimize", "zoom", "close", "|", "a", "b", "|", "front"]);
    expect(byId(withProjects, "projects:/a")).toMatchObject({ type: "radio", checked: true, command: "projects:/a" });
    expect(t.find((m) => m.label === "Help")!.role).toBe("help");
  });

  test("F5.2 no reload, devtools or zoom roles when packaged; from source only Develop has them", () => {
    const banned = ["reload", "forceReload", "toggleDevTools", "zoomIn", "zoomOut", "resetZoom"];
    for (const p of [DARWIN, LINUX]) expect([...walk(buildTemplate(null, p))].filter((i) => banned.includes(i.role!))).toEqual([]);
    const dev = buildTemplate(null, { ...DARWIN, isPackaged: false });
    const develop = dev.find((m) => m.label === "Develop")!;
    expect(develop.submenu!.map((i) => i.role ?? i.action)).toEqual(["devtools", "reload"]);
    expect([...walk(dev)].filter((i) => i.role === "reload").length).toBe(1);
  });

  test("F5.4 Report an Issue… is main's own (no command from the page)", () => {
    const item = [...walk(buildTemplate(state({}), DARWIN))].find((i) => i.label === "Report an Issue…")!;
    expect(item.action).toBe("report");
    expect(item.command).toBeUndefined();
    expect(menu.ISSUES_URL).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/issues$/);
  });
});

describe("F4 lists", () => {
  test("F4.4 empty lists are disabled items, never an empty submenu", () => {
    const t = buildTemplate(state({}), DARWIN);
    for (const id of ["sub:recent", "sub:scripts", "sub:running"]) {
      expect(byId(t, id)!.enabled).toBe(false);
      expect(byId(t, id)!.submenu).toBeUndefined();
    }
    const full = buildTemplate(state({}, { scripts: [{ id: "dev", label: "dev", checked: true }], running: [{ id: "dev", label: "dev" }], recent: [{ id: "/x", label: "x" }] }), DARWIN);
    expect(byId(full, "sub:scripts")!.submenu!.map((i) => [i.id, i.type, i.checked])).toEqual([["scripts:dev", "checkbox", true]]);
    expect(byId(full, "sub:running")!.submenu!.map((i) => i.command)).toEqual(["running:dev"]);
    expect(byId(full, "sub:recent")!.submenu!.map((i) => i.command)).toEqual(["recent:/x"]);
  });
});

describe("the Panels menu", () => {
  const PANELS = { views: [{ id: "project", label: "Explorer", checked: true, keys: "⇧⌘E" }, { id: "details", label: "Details", checked: false }], spaces: [{ id: "overview", label: "Overview", checked: false }] };
  test("IDE-221 the containers, the panels and full views the page lists, the bottom tabs, each with its mark", () => {
    const t = buildTemplate(state({ "side.toggle": { enabled: true, checked: true } }, PANELS), DARWIN);
    expect(labels(sub(t, "Panels"))).toEqual(["Side Panel", "Right Sidebar (Details · Claude)", "Bottom Panel", "|", "Explorer", "Details", "|", "Overview", "|", "Problems", "Usages", "Scripts", "Terminal", "|", "New Terminal"]);
    expect(byId(t, "views:project")).toMatchObject({ type: "checkbox", checked: true, command: "views:project", accelerator: "Command+Shift+E" });
    expect(byId(t, "spaces:overview")).toMatchObject({ type: "checkbox", checked: false, enabled: true });
    // its key stays the page's own
    expect(isAppKey({ type: "keyDown", code: "KeyE", key: "e", meta: true, control: false, alt: false, shift: true }, t)).toBe(true);
    const flows = { spaces: [{ id: "flows", label: "Agents & flows" }] };
    expect([DARWIN, LINUX].map((p) => byId(buildTemplate(state({}, flows), p), "spaces:flows")!.label)).toEqual(["Agents & flows", "Agents && flows"]);
    // before the page said what there is: no empty groups
    expect(labels(sub(buildTemplate(null, DARWIN), "Panels")).filter((x, i, a) => x === "|" && a[i + 1] === "|")).toEqual([]);
  });
  test("IDE-221 showing a panel is a new mark on the live menu, not a new menu", () => {
    const shown = { ...PANELS, views: [{ ...PANELS.views[0]!, checked: false }, { ...PANELS.views[1]!, checked: true }] };
    expect(diffTemplates(buildTemplate(state({}, PANELS), DARWIN), buildTemplate(state({}, shown), DARWIN))).toEqual({ rebuild: false, patches: [{ id: "views:project", checked: false }, { id: "views:details", checked: true }] });
  });
});

describe("F6 / OF1 ⌘W closes the tab", () => {
  test("F6.1 with a tab: Close Tab ⌘W (menu-fired), Close Window ⇧⌘W; without: Close Window ⌘W", () => {
    const on = buildTemplate(state({ "file.closeTab": { enabled: true } }), DARWIN);
    expect(byId(on, "file.closeTab")).toMatchObject({ accelerator: "Command+W", menuFired: true });
    expect([...walk(on)].find((i) => i.role === "close")!.accelerator).toBe("Command+Shift+W");
    const off = buildTemplate(state({ "file.closeTab": { enabled: false } }), DARWIN);
    expect(byId(off, "file.closeTab")!.accelerator).toBeUndefined();
    expect([...walk(off)].find((i) => i.role === "close")!.accelerator).toBe("Command+W");
    for (const t of [on, off]) expect([...walk(t)].filter((i) => i.accelerator && canonical(i.accelerator, "darwin") === "Command+W").length).toBe(1);
    // ⌘W must reach the menu
    expect(isAppKey({ type: "keyDown", code: "KeyW", key: "w", meta: true, control: false, alt: false, shift: false }, on)).toBe(false);
    // the page can't take ⌘W by sending it as a key
    const sneaky = buildTemplate(state({ "file.save": { enabled: true, keys: "⌘W" }, "file.closeTab": { enabled: true } }), DARWIN);
    expect(byId(sneaky, "file.save")!.accelerator).toBeUndefined();
  });
});

describe("OF2 the Git menu", () => {
  test("Git sits between Run and Window, Initialize first after the branch", () => {
    const t = buildTemplate(state({ "git.init": { enabled: true } }), DARWIN);
    expect(labels(sub(t, "Git"))).toEqual(["No Repository", "|", "Initialize Git Repository", "|", "Commit…", "Commit and Push…", "|", "Fetch", "Update Project", "|", "Switch Branch…", "New Branch…", "|", "Show Git Log", "Show Merge Requests", "Show Changes", "Show All Changes", "Compare with Branch or Pull Request…", "Go to Commit…", "|", "Annotate with Git Blame"]);
    expect(byId(t, "git.init")!.enabled).toBe(true);
    expect(byId(t, "git.commit")!.enabled).toBe(false);
  });
  test("flipping from no repository to a repository is a patch (the menu isn't rebuilt)", () => {
    const before = buildTemplate(state({ "git.init": { enabled: true } }), DARWIN);
    const after = buildTemplate(state({ "git.branch": { enabled: false, label: "Branch: main" }, "git.commit": { enabled: true }, "git.log": { enabled: true } }), DARWIN);
    const d = diffTemplates(before, after);
    expect(d.rebuild).toBe(false);
    if (!d.rebuild) expect(d.patches.map((p) => p.id).sort()).toEqual(["git.branch", "git.commit", "git.init", "git.log"]);
  });
});

describe("a snapshot of the darwin bar per moment", () => {
  test("both keymaps", () => {
    const show = (t: TemplateItem[]): unknown => t.map((i) => (i.type === "separator" ? "---" : `${i.label ?? i.role}${i.enabled === false ? " (off)" : ""}${i.checked ? " ✓" : ""}${i.accelerator ? ` [${i.accelerator}]` : ""}`) + (i.submenu ? ` ▸ ${JSON.stringify(show(i.submenu))}` : ""));
    for (const keymap of ["vscode", "jetbrains"] as const) {
      const m = moments(keymap);
      expect({ keymap, none: show(buildTemplate(m.none, DARWIN)), code: show(buildTemplate(m.code, DARWIN)), diagram: show(buildTemplate(m.diagram, DARWIN)) }).toMatchSnapshot();
    }
  });
});

describe("the menu loop (review #1 / #2)", () => {
  const { menuLoopAction, followMenu, retryDelay } = menu;
  test("only a committed main-frame navigation drops the state; one that merely starts changes nothing", () => {
    expect(menuLoopAction("did-start-navigation", { talks: true, live: true })).toBe("none");
    expect(menuLoopAction("did-navigate", { talks: true, live: true })).toBe("drop");
    expect(menuLoopAction("did-finish-load", { talks: true, live: false })).toBe("pump");
    expect(menuLoopAction("did-finish-load", { talks: false })).toBe("drop");
  });
  test("a navigation that never commits (beforeunload \"Stay\", ERR_ABORTED, 204) restarts a loop that isn't running", () => {
    expect(menuLoopAction("did-stop-loading", { talks: true, live: false })).toBe("pump");
    expect(menuLoopAction("did-fail-load", { isMainFrame: true, talks: true, live: false })).toBe("pump");
    // a loop already running, a frame's failure (the live preview) or another page: left alone
    expect(menuLoopAction("did-stop-loading", { talks: true, live: true })).toBe("none");
    expect(menuLoopAction("did-fail-load", { isMainFrame: false, talks: true, live: false })).toBe("none");
    expect(menuLoopAction("did-stop-loading", { talks: false, live: false })).toBe("none");
  });

  const raw = (version: number) => JSON.stringify({ v: 1, version, commands: Object.fromEntries(COMMAND_IDS.map((id) => [id, { enabled: true }])), lists: {} });
  test("no answer for far longer than a minute (and rejected asks): it keeps asking, backing off, and applies the state when it comes", async () => {
    const waits: number[] = [];
    const asked: number[] = [];
    const applied: number[] = [];
    let n = 0;
    await followMenu({
      ask: async (v) => {
        asked.push(v);
        n++;
        if (n % 7 === 0) throw new Error("executeJavaScript rejected");
        if (n === 500) return raw(3);
        return n === 501 ? raw(4) : null;
      },
      alive: () => n < 502,
      apply: (s) => applied.push(s.version),
      sleep: async (ms) => void waits.push(ms),
    });
    expect(applied).toEqual([3, 4]);
    expect(asked.at(-1)).toBe(4); // the version seen goes back to the page
    const misses = waits.slice(0, 499);
    expect(misses.slice(0, 40).every((w) => w === 250)).toBe(true);
    expect(misses.slice(40).every((w) => w === 2000)).toBe(true);
    expect(misses.reduce((a, b) => a + b, 0)).toBeGreaterThan(15 * 60_000);
    expect(retryDelay(1)).toBe(250);
    expect(retryDelay(10_000)).toBe(2000);
  });
  test("it stops once not alive (a newer generation, another page), also mid-ask", async () => {
    let alive = true;
    const applied: number[] = [];
    let asks = 0;
    await followMenu({
      ask: async () => {
        asks++;
        alive = false;
        return raw(1);
      },
      alive: () => alive,
      apply: (s) => applied.push(s.version),
      sleep: async () => {},
    });
    expect(asks).toBe(1);
    expect(applied).toEqual([]);
  });
});
