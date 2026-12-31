import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { alikeCodeColors, readChecks, THEME_COLOR_FIELDS } from "../../design-system/src/appThemes.ts";
import { type AppTheme, BUILT_IN_THEMES, changeTheme, contrast, getThemeState, isHex, readThemeAnswer, themeColourList, themePatch, themeWarnings, undoPatch } from "@pervidere/design-system";
import { fakeTheme } from "../../scanner/src/themeDraft.ts";
import { changeThemeAs, makeTheme, undoThemeChange, useAiTheme } from "../src/lib/aiTheme.ts";
import { dropThemeDraft, editTheme, saveThemeDraft, themeOnScreen, useThemeDraft } from "../src/lib/themeDraft.ts";

const midnight = BUILT_IN_THEMES.find((t) => t.id === "midnight")! as AppTheme;
const good = fakeTheme("Library", false) as { label: string; colors: Record<string, string> };

describe("an assistant's answer", () => {
  test("IDE-210 only a name, a shape and the theme's own colours are read from it", () => {
    const { theme, problems } = readThemeAnswer({ ...good, label: "Old\n  library", shape: "round", id: "midnight", builtIn: true, script: "x()", colors: { ...good.colors, evil: "#ffffff", testFailed: "#f0f" } });
    expect(problems).toEqual([]);
    expect(Object.keys(theme!).sort()).toEqual(["colors", "id", "label", "mode", "shape"]);
    expect(theme).toMatchObject({ label: "Old library", shape: "round", mode: "dark", colors: { testFailed: "#ff00ff" } });
    expect(theme!.id).toStartWith("custom-");
    const keys = THEME_COLOR_FIELDS.map((f) => f.key as string);
    for (const [k, v] of Object.entries(theme!.colors)) expect([keys.includes(k), isHex(v!)]).toEqual([true, true]);
  });

  test("IDE-210 what isn't a theme is told, and never one", () => {
    for (const v of [undefined, null, "x", [], {}, { colors: [] }, { label: "A" }]) expect(readThemeAnswer(v).theme).toBeUndefined();
    const { text: _t, ...less } = good.colors;
    expect(readThemeAnswer({ colors: less }).problems.join()).toContain("missing: text");
    const bad = readThemeAnswer({ colors: { ...good.colors, accent: "url(https://evil.example)" } });
    expect(bad.problems.join()).toContain('"accent"');
    expect(bad.theme!.colors.accent).toBeUndefined();
  });

  test("IDE-210 what can't be read is told and moved until it can, and only that", () => {
    const { theme, problems, moved } = readThemeAnswer({ colors: { ...good.colors, text: "#3a322c", string: "#2c241e", comment: "#241c17" } });
    expect(problems.length).toBeGreaterThanOrEqual(3);
    expect(moved.sort()).toEqual(["Comments", "Strings", "Text"]);
    for (const c of readChecks(theme!.colors)) expect(contrast(theme!.colors[c.fg]!, theme!.colors[c.bg]!)).toBeGreaterThanOrEqual(c.min);
    expect(theme!.colors.keyword).toBe(good.colors.keyword!);
    // light and dark ones alike, whatever comes
    for (const ground of ["#ffffff", "#000000", "#808080", "#ffee00"]) {
      const t = readThemeAnswer({ colors: { ...good.colors, background: ground, sidebar: ground, code: ground } }).theme!;
      expect(themeWarnings(t.colors).filter((w) => w.includes(": 1"))).toEqual([]);
    }
  });

  test("IDE-210 code colours that look the same are told, and listed in the editor", () => {
    const { theme, problems } = readThemeAnswer({ colors: { ...good.colors, type: good.colors.keyword! } });
    expect(problems.join()).toContain('"keyword" and "type"');
    expect(themeWarnings(theme!.colors).join()).toContain("look the same in code");
    for (const t of BUILT_IN_THEMES) expect([t.id, alikeCodeColors(t.colors)]).toEqual([t.id, []]);
  });

  test("IDE-209 a change touches only what it names, however the rest reads", () => {
    const from: AppTheme = { ...midnight, id: "custom-a", colors: { ...midnight.colors, comment: midnight.colors.code, testFailed: "#ff0000" } };
    const { theme, problems, moved } = readThemeAnswer({ colors: { accent: "#7fb069", testFailed: null, background: null } }, from);
    expect(moved).toEqual([]);
    expect(problems).toEqual(['"background" should be a colour written as #rrggbb']);
    expect(themePatch(from, theme!)).toEqual({ colors: { accent: "#7fb069", testFailed: undefined } });
    expect(theme!.label).toBe(from.label);
  });

  test("IDE-209 undo takes the change back and leaves what was picked since", () => {
    const after = changeTheme(midnight, { colors: { accent: "#7fb069", background: "#1b2420" }, shape: "round" });
    const now = changeTheme(after, { colors: { background: "#000000" } });
    const back = changeTheme(now, undoPatch(now, midnight, after));
    expect(back.colors).toEqual({ ...midnight.colors, background: "#000000" });
    expect(back.shape ?? "cut").toBe("cut");
  });

  test("every colour is told, with its group", () => {
    expect(themeColourList().length).toBe(THEME_COLOR_FIELDS.length);
    expect(themeColourList()[0]).toBe("background: Panels (Interface, required)");
  });
});

describe("asking for one", () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { fetch: g.fetch, document: g.document, localStorage: g.localStorage };
  let sent: Record<string, unknown>[] = [];
  const answers = (...texts: string[]) => {
    sent = [];
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(init.body as string));
      return Response.json({ text: texts.shift() ?? "" });
    }) as unknown as typeof fetch;
  };
  // what showing a theme touches (bun has no DOM)
  beforeEach(() => {
    const kept = new Map<string, string>();
    g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
    g.document = {
      documentElement: { style: {}, classList: { toggle() {}, contains: () => false }, setAttribute() {}, removeAttribute() {}, getAttribute: () => null },
      getElementById: () => null,
      createElement: () => ({ id: "", textContent: "", before() {} }),
      head: { appendChild() {} },
    };
  });
  beforeEach(() => useAiTheme.setState({ dialog: undefined, making: undefined, failed: undefined, last: undefined }));
  afterEach(() => {
    dropThemeDraft();
    Object.assign(g, saved);
  });

  test("IDE-209 a new theme is shown and not stored; Don't save leaves nothing, Save keeps it and uses it", async () => {
    const before = getThemeState().custom.length;
    answers(JSON.stringify(good));
    const id = (await makeTheme("Library", "codex"))!;
    expect([themeOnScreen(id)?.label, useThemeDraft.getState().fresh, getThemeState().custom.length]).toEqual(["Library", true, before]);
    editTheme({ ...themeOnScreen(id)!, label: "By hand" });
    expect(getThemeState().custom.length).toBe(before);
    dropThemeDraft();
    expect([themeOnScreen(id), getThemeState().custom.length]).toEqual([undefined, before]);
    answers(JSON.stringify(good));
    const kept = (await makeTheme("Library", "claude"))!;
    saveThemeDraft();
    expect([getThemeState().active.id, getThemeState().custom.length]).toEqual([kept, before + 1]);
  });

  test("IDE-210 an answer with something wrong goes back once, with what; the wish and the theme are all that is sent", async () => {
    answers("I can't.", JSON.stringify(good));
    expect(await makeTheme("Library", "gemini", midnight)).toBeDefined();
    expect(sent.map((b) => Object.keys(b).sort())).toEqual([["ask", "colours", "engine", "theme"], ["again", "ask", "colours", "engine", "theme"]]);
    expect(sent[1]!.again).toMatchObject({ text: "I can't." });
    answers("no", "no", "never asked");
    expect(await makeTheme("Library", "gemini")).toBeUndefined();
    expect([sent.length, useAiTheme.getState().failed]).toEqual([2, "Gemini's answer can't be used as a theme. Ask again in other words."]);
  });

  test("IDE-209 a change shows unsaved, says what it did, keeps what was picked by hand meanwhile, and is undone", async () => {
    answers(JSON.stringify(good));
    const id = (await makeTheme("Library", "claude"))!;
    globalThis.fetch = (async () => {
      const t = themeOnScreen(id)!;
      editTheme({ ...t, colors: { ...t.colors, border: "#555555" } });
      return Response.json({ text: '{"colors":{"accent":"#7fb069"}}' });
    }) as unknown as typeof fetch;
    expect(await changeThemeAs(id, "a green accent", "codex")).toBe(true);
    expect(themeOnScreen(id)!.colors).toMatchObject({ accent: "#7fb069", border: "#555555" });
    expect(useAiTheme.getState().last?.says).toBe("Codex changed 1 colour.");
    undoThemeChange();
    expect(themeOnScreen(id)!.colors).toMatchObject({ accent: good.colors.accent!, border: "#555555" });
  });
});
