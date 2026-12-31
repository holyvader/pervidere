import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { DEBUG_TONES, FIND_COLORS, FIND_CONTRAST } from "../../design-system/src/statusTones.ts";

// a minimal localStorage and DOM (bun has neither): what the theme modules touch
const store = new Map<string, string>();
const classes = new Set<string>();
const attrs = new Map<string, string>();
const byId = new Map<string, { id: string; textContent: string; before: (el: unknown) => void }>();
const g = globalThis as Record<string, unknown>;
// put back after: other files' modules (CodeMirror) look for a real DOM, or none
const saved = { localStorage: g.localStorage, document: g.document, matchMedia: g.matchMedia };
afterAll(() => Object.assign(g, saved));
g.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};
g.document = {
  documentElement: {
    // (CodeMirror reads it as it loads: editorThemes.ts reaches it through the plugin languages)
    style: {},
    classList: { toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)), contains: (c: string) => classes.has(c) },
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    removeAttribute: (k: string) => void attrs.delete(k),
    getAttribute: (k: string) => attrs.get(k) ?? null,
  },
  getElementById: (id: string) => byId.get(id) ?? null,
  createElement: () => {
    const el = { id: "", textContent: "", before: () => {} };
    return el;
  },
  head: { appendChild: (el: { id: string; textContent: string; before: () => void }) => void byId.set(el.id, el) },
};
let systemDark = false;
g.matchMedia = () => ({ matches: systemDark, addEventListener: () => {} });

const color = await import("../../design-system/src/color.ts");
const themes = await import("../../design-system/src/appThemes.ts");
const editor = await import("../src/lib/editorThemes.ts");
const draft = await import("../src/lib/themeDraft.ts");

const css = () => byId.get("pv-app-theme")?.textContent ?? "";

describe("colour arithmetic", () => {
  test("hex round-trips, short hex expands, junk is rejected", () => {
    expect(color.normalizeHex("#ABC")).toBe("#aabbcc");
    expect(color.toHex(color.parseHex("#18191d")!)).toBe("#18191d");
    expect(color.isHex("#12345")).toBe(false);
    expect(color.isHex("red")).toBe(false);
  });
  test("mix ends where it should; contrast matches WCAG", () => {
    expect(color.mix("#000000", "#ffffff", 0)).toBe("#000000");
    expect(color.mix("#000000", "#ffffff", 1)).toBe("#ffffff");
    expect(color.contrast("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(color.contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
  });
});

describe("built-in themes", () => {
  test("DS-R1 every one reads: text, code colours and comments clear their thresholds", () => {
    for (const t of themes.BUILT_IN_THEMES) expect([t.id, themes.themeWarnings(t.colors)]).toEqual([t.id, []]);
  });
  test("DS-R1 derived quiet text still reads on panels (muted 7 : 1, subtle 4.5 : 1)", () => {
    for (const t of themes.BUILT_IN_THEMES) {
      const tok = themes.themeTokens(t);
      expect(color.contrast(tok["fg.muted"]!, tok.bg!)).toBeGreaterThanOrEqual(7);
      expect(color.contrast(tok["fg.subtle"]!, tok.bg!)).toBeGreaterThanOrEqual(4.5);
      expect(color.contrast(tok["card.border"]!, tok["canvas.bg"]!)).toBeGreaterThanOrEqual(3);
    }
  });
  test("each mode's default is exact (the theme tokens) and its seeds are what the tokens hold", () => {
    expect(themes.BUILT_IN_THEMES.find((t) => t.id === "graphite")!.exact).toBe(true);
    expect(themes.BUILT_IN_THEMES.find((t) => t.id === "paper")!.exact).toBe(true);
  });
});

describe("the accent (Interface)", () => {
  const theme = (id: string) => themes.BUILT_IN_THEMES.find((t) => t.id === id)!;
  test("without one a theme keeps the selection blue: no accent token of its own", () => {
    for (const t of themes.BUILT_IN_THEMES.filter((x) => !x.colors.accent)) expect([t.id, themes.accentTokens(t)]).toEqual([t.id, {}]);
    expect(themes.optionalDefaults(theme("graphite")).accent).toMatch(/^#[0-9a-f]{6}$/);
  });
  test("Pervidere, dark and light, uses the logo's greens and reads", () => {
    for (const [id, accent] of [["pervidere", "#00c9a7"], ["pervidere-light", "#006b50"]] as const) {
      const t = theme(id);
      const tok = themes.accentTokens(t);
      expect(tok["accent.solid"]).toBe(accent);
      expect(color.contrast(tok["accent.contrast"]!, tok["accent.solid"]!)).toBeGreaterThanOrEqual(4.5);
      expect(color.contrast(tok["accent.fg"]!, tok["accent.subtle"]!)).toBeGreaterThanOrEqual(4.5);
      expect(color.contrast(tok["accent.fg"]!, t.colors.background)).toBeGreaterThanOrEqual(4.5);
      expect(color.contrast(tok["selection.solid"]!, t.colors.background)).toBeGreaterThanOrEqual(3);
      // text on a selected row, code on the editor's selection
      const rows = themes.themeTokens(t);
      expect(color.contrast(t.colors.text, rows["selection.treeRow"]!)).toBeGreaterThanOrEqual(4.5);
      for (const k of ["text", "keyword", "type", "string"] as const) expect([id, k, color.contrast(t.colors[k], rows["editor.selection"]!) >= 3]).toEqual([id, k, true]);
    }
  });
  test("the shapes' colours: the logo's in Pervidere, the accent elsewhere", () => {
    expect(themes.THEME_COLOR_FIELDS.filter((f) => f.group === "Interface").map((f) => f.key)).toEqual(expect.arrayContaining([...themes.SHAPE_COLOR_KEYS]));
    expect(themes.shapeTokens(theme("pervidere"))).toEqual({ "edge.top": "#86efac", "edge.cut": "#00c9a7", "filled.solid": "#006b50", "filled.contrast": "#ffffff" });
    for (const t of themes.BUILT_IN_THEMES.filter((x) => !x.colors.filled)) {
      expect([t.id, themes.shapeTokens(t)]).toEqual([t.id, {}]);
      expect(themes.optionalDefaults(t).filled).toBe(themes.optionalDefaults(t).accent);
    }
    // any fill gets a text colour that reads on it, and the edges are taken as given
    for (const filled of ["#006b50", "#86efac", "#ffffff", "#000000", "#777777", "#3b82f6"]) {
      const tok = themes.shapeTokens({ colors: { ...theme("graphite").colors, filled } });
      expect([filled, color.contrast(tok["filled.contrast"]!, filled) >= 4.5]).toEqual([filled, true]);
    }
  });
  test("any accent is moved until its lines and text read", () => {
    const paper = theme("paper");
    const tok = themes.accentTokens({ mode: "light", colors: { ...paper.colors, accent: "#fff3a0" } });
    expect(color.contrast(tok["accent.solid"]!, paper.colors.background)).toBeGreaterThanOrEqual(3);
    expect(color.contrast(tok["accent.fg"]!, paper.colors.background)).toBeGreaterThanOrEqual(4.5);
  });
  test("the diagram keeps its palette's blue selection, whichever palette", () => {
    const [shell, ...canvas] = themes.accentRules(theme("pervidere"));
    expect(shell).toContain("--chakra-colors-selection-solid: #00c9a7");
    expect(canvas.map((r) => /data-palette="(\w+)"/.exec(r)?.[1])).toEqual([undefined, "tinted", "ink", "graphite"]);
    for (const r of canvas) {
      expect(r).toContain(":is(.pv-canvas, .react-flow)");
      expect(r).not.toContain("#00c9a7");
    }
    expect(themes.accentRules(theme("midnight"))).toEqual([]);
  });
});

describe("the accent with a diagram palette", () => {
  test("LOOK-R42 the theme's accent, not the diagram's blue, is on the selected tab with any diagram colours", async () => {
    const { diagramPaletteCss } = await import("../../design-system/src/diagramPalettes.ts");
    const { inTokenScopes } = await import("../../design-system/src/tokens.ts");
    // classes, attributes and :is(.a, .b) weigh the same; the palettes' style comes later, so a tie is lost
    const weight = (selector: string) => (selector.replace(/:is\([^)]*\)/g, ".x").match(/\[|\./g) ?? []).length;
    const parts = (rule: string) => rule.slice(0, rule.indexOf(" {")).split(/, (?=html)/);
    for (const id of ["pervidere", "pervidere-light"]) {
      const [shell, ...canvas] = themes.accentRules(themes.BUILT_IN_THEMES.find((t) => t.id === id)!);
      const [root, nested] = parts(shell!).map(weight);
      for (const palette of Object.keys(diagramPaletteCss).filter((s) => !s.includes(" "))) {
        const [pRoot, pNested] = inTokenScopes(palette).split(/, (?=html)/).map(weight);
        expect([palette, root! > pRoot!, nested! > pNested!]).toEqual([palette, true, true]);
      }
      // on the diagram the palette's own blue still wins over the accent
      for (const r of canvas) expect(weight(parts(r)[0]!)).toBeGreaterThanOrEqual(nested!);
    }
  });
});

describe("the theme's shape", () => {
  const custom = (shape?: "simple" | "round" | "cut") => ({ ...themes.duplicateTheme(themes.BUILT_IN_THEMES.find((t) => t.id === "midnight")!, "Shaped"), shape });
  test("it is kept with the theme: stored, copied, in its file; anything else is dropped", () => {
    store.clear();
    themes.applyStoredAppTheme();
    const t = custom("round");
    themes.saveCustomTheme(t);
    themes.setAppTheme(t.id);
    expect(attrs.get("data-shape")).toBe("round");
    themes.applyStoredAppTheme();
    expect(themes.getAppTheme().shape).toBe("round");
    expect(themes.duplicateTheme(t).shape).toBe("round");
    const file = themes.parseThemeFile(themes.themeFile(t));
    expect("theme" in file && file.theme.shape).toBe("round");
    const odd = themes.parseThemeFile(themes.themeFile(t).replace('"round"', '"blob"'));
    expect("theme" in odd && odd.theme.shape).toBeUndefined();
    // Cut is the default, and the built-in themes'
    themes.setAppTheme("graphite");
    expect(attrs.has("data-shape")).toBe(false);
  });
  test("LOOK-R43 tabs, cut corners and radius tokens follow the shape; the diagram's don't", async () => {
    const shapes = await Bun.file(`${import.meta.dir}/../../design-system/src/shapes.css`).text();
    const tabs = await Bun.file(`${import.meta.dir}/../src/components/tabs.css`).text();
    expect(shapes).toContain("html[data-shape] .pv-cut { border-radius: var(--round); corner-shape: round; }");
    expect(shapes).toContain('html[data-shape="simple"] .pv-cut { border-radius: 0; }');
    for (const r of ["l1", "l2", "l3", "panel"]) expect(shapes).toMatch(new RegExp(`html\\[data-shape="simple"\\] \\{[^}]*--chakra-radii-${r}: 0px`));
    expect(shapes).toMatch(/html\[data-shape="simple"\] :is\(\.pv-canvas, \.react-flow\) \{ --chakra-radii-l1: 4px/);
    const round = tabs.split("\n").filter((l) => l.startsWith('html[data-shape="round"]'));
    expect(round).toHaveLength(2);
    for (const l of round) expect(l).toContain("border-radius: 6px 6px 0 0;");
  });
  test("LOOK-R44 every boxed tab starts 3px under the top of its bar, whatever the shape", async () => {
    const tabs = await Bun.file(`${import.meta.dir}/../src/components/tabs.css`).text();
    expect(tabs).toMatch(/^:is\(\.pv-ttab, \.pv-bpanel__tab, \.pv-sidetabs__tab, \.pv-rtree__tab\):not\(\.pv-sidetabs__title\) \{ margin-top: 3px; \}$/m);
    expect(tabs.match(/margin-top/g)).toHaveLength(1);
  });
});

describe("theme files", () => {
  test("a pasted theme becomes a new custom one; missing colours are named", () => {
    const midnight = themes.BUILT_IN_THEMES.find((t) => t.id === "midnight")!;
    const r = themes.parseThemeFile(themes.themeFile({ ...midnight, label: "Mine" }));
    expect("theme" in r && r.theme.label).toBe("Mine");
    expect("theme" in r && r.theme.id.startsWith("custom-")).toBe(true);
    expect("theme" in r && r.theme.mode).toBe("dark");
    expect(themes.parseThemeFile("{")).toEqual({ error: "Not a theme file: it isn't JSON" });
    expect("error" in themes.parseThemeFile(JSON.stringify({ colors: { keyword: "purple" } }))).toBe(true);
  });

  test("a partial file: missing (or unreadable) colours come from its mode's default, and are named", () => {
    const r = themes.parseThemeFile(JSON.stringify({ label: "Half", colors: { background: "#fdfdfd", text: "#111", keyword: "purple" } }));
    if (!("theme" in r)) throw new Error(r.error);
    expect(r.theme.mode).toBe("light");
    expect(r.theme.colors.text).toBe("#111111");
    expect(r.theme.colors.keyword).toBe(themes.BUILT_IN_THEMES.find((t) => t.id === "paper")!.colors.keyword);
    expect(r.filled).toContain("keyword");
    expect(r.filled).not.toContain("text");
  });

  test("a VS Code colour theme (comments, trailing commas, #rrggbbaa) maps onto the seeds", () => {
    const vscode = `{
      // my theme
      "name": "Night Owlish",
      "type": "dark",
      "colors": {
        "editor.background": "#011627",
        "editor.foreground": "#d6deeb",
        "sideBar.background": "#011627ff",
        "activityBar.background": "#010e1a",
        "panel.border": "#5f7e97", /* a border */
      },
      "tokenColors": [
        { "scope": ["comment", "punctuation.definition.comment"], "settings": { "foreground": "#637777", "fontStyle": "italic" } },
        { "scope": "keyword.control, storage.type", "settings": { "foreground": "#c792ea" } },
        { "scope": "string.quoted", "settings": { "foreground": "#ecc48d" } },
        { "scope": "entity.name.type.class", "settings": { "foreground": "#ffcb8b" } },
        { "scope": "entity.name.function", "settings": { "foreground": "#82aaff" } },
        { "scope": "variable.parameter", "settings": { "foreground": "#d7dbe0" } },
      ],
    }`;
    const r = themes.parseThemeFile(vscode);
    if (!("theme" in r)) throw new Error(r.error);
    expect(r.theme.label).toBe("Night Owlish");
    expect(r.theme.mode).toBe("dark");
    expect(r.theme.colors).toMatchObject({ code: "#011627", background: "#011627", sidebar: "#010e1a", text: "#d6deeb", border: "#5f7e97", comment: "#637777", keyword: "#c792ea", string: "#ecc48d", type: "#ffcb8b", function: "#82aaff", parameter: "#d7dbe0" });
    // the finer colours it doesn't have stay unset (derived)
    expect(r.theme.colors.number).toBeUndefined();
  });

  test("JSON with comments: only comments outside strings go", () => {
    expect(JSON.parse(themes.stripJsonc('{ "a": "http://x", // b\n "c": [1,], }'))).toEqual({ a: "http://x", c: [1] });
  });
});

describe("the chosen theme", () => {
  beforeEach(() => {
    store.clear();
    classes.clear();
    attrs.clear();
    byId.clear();
    systemDark = false;
  });

  test("a light / dark switch from before themes carries over", () => {
    store.set("pervidere.colorMode", "light");
    themes.applyStoredAppTheme();
    expect(themes.getAppTheme().id).toBe("paper");
    expect(classes.has("light")).toBe(true);
    expect(attrs.has("data-theme")).toBe(false);
  });

  test("a derived theme sets its variables under its id; the default sets none", () => {
    themes.applyStoredAppTheme();
    themes.setAppTheme("midnight");
    expect(attrs.get("data-theme")).toBe("midnight");
    expect(css()).toContain('html[data-theme="midnight"]');
    expect(css()).toContain("--chakra-colors-bg: #151b27;");
    expect(css()).toContain("--chakra-colors-syntax-keyword:");
    // N3: declared again on every element that re-opens Chakra's token scope (React Flow's root
    // carries .dark / .light), or the built-in values come back inside the diagram
    expect(css()).toContain('html[data-theme="midnight"] :is(.light, .dark, .chakra-theme)');
    themes.setAppTheme("graphite");
    expect(attrs.has("data-theme")).toBe(false);
    expect(css()).toBe("");
    expect(JSON.parse(store.get("pervidere.theme")!)).toBe("graphite");
  });

  test("custom themes: saved, applied while in use, light or dark by their panels, deleted back to the default", () => {
    themes.applyStoredAppTheme();
    const t = themes.duplicateTheme(themes.BUILT_IN_THEMES.find((x) => x.id === "snow")!, "Mine");
    themes.saveCustomTheme(t);
    themes.setAppTheme(t.id);
    expect(classes.has("light")).toBe(true);
    themes.saveCustomTheme({ ...t, colors: { ...t.colors, background: "#101010" } });
    expect(themes.getAppTheme().mode).toBe("dark");
    expect(css()).toContain("--chakra-colors-bg: #101010;");
    // survives a reload
    themes.applyStoredAppTheme();
    expect(themes.getAppTheme().id).toBe(t.id);
    themes.deleteCustomTheme(t.id);
    expect(themes.getAppTheme().id).toBe("graphite");
  });

  test("previewing a custom theme applies it without storing it", () => {
    themes.applyStoredAppTheme();
    const t = themes.duplicateTheme(themes.BUILT_IN_THEMES.find((x) => x.id === "midnight")!, "Mine");
    themes.saveCustomTheme(t);
    themes.setAppTheme(t.id);
    const stored = store.get("pervidere.customThemes");
    themes.previewCustomTheme({ ...t, colors: { ...t.colors, background: "#202020" } });
    expect(css()).toContain("--chakra-colors-bg: #202020;");
    expect(store.get("pervidere.customThemes")).toBe(stored);
  });

  test("IDE-208 an edit shows at once, is stored by Save alone, and Don't save puts the theme back", () => {
    themes.applyStoredAppTheme();
    const t = themes.duplicateTheme(themes.BUILT_IN_THEMES.find((x) => x.id === "midnight")!, "Mine");
    themes.saveCustomTheme(t);
    themes.setAppTheme(t.id);
    const stored = store.get("pervidere.customThemes");
    const edited = (background: string) => ({ ...t, colors: { ...t.colors, background } });
    draft.editTheme(edited("#101010"));
    expect(css()).toContain("--chakra-colors-bg: #101010;");
    expect(store.get("pervidere.customThemes")).toBe(stored);
    draft.dropThemeDraft();
    expect(css()).toContain(`--chakra-colors-bg: ${t.colors.background};`);
    draft.editTheme(edited("#404040"));
    draft.saveThemeDraft();
    themes.applyStoredAppTheme(); // a reload
    expect(themes.getAppTheme().colors.background).toBe("#404040");
    // the first paint's hint follows the theme in use
    expect(JSON.parse(store.get("pervidere.themeBoot")!)).toEqual({ mode: "dark", bg: t.colors.sidebar });
  });

  test("IDE-208 leaving with changes asks and goes on after the answer; without any it goes at once", () => {
    themes.applyStoredAppTheme();
    const t = themes.duplicateTheme(themes.BUILT_IN_THEMES.find((x) => x.id === "snow")!, "Mine");
    themes.saveCustomTheme(t);
    themes.setAppTheme(t.id);
    let left = 0;
    const leave = () => draft.leaveTheme(() => left++);
    const label = () => themes.getThemeState().custom[0]!.label;
    leave();
    expect(left).toBe(1);
    draft.editTheme({ ...t, label: "Other" });
    leave();
    expect([left, !!draft.useThemeDraft.getState().leaving]).toEqual([1, true]);
    draft.answerLeaving("stay");
    expect([left, draft.useThemeDraft.getState().draft?.label]).toEqual([1, "Other"]);
    leave();
    draft.answerLeaving("drop");
    expect([left, label()]).toEqual([2, "Mine"]);
    draft.editTheme({ ...t, label: "Other" });
    leave();
    draft.answerLeaving("save");
    expect([left, label()]).toEqual([3, "Other"]);
    // changed back to how it's stored: nothing to ask about
    draft.editTheme({ ...t, label: "Third" });
    draft.editTheme({ ...t, label: "Other" });
    leave();
    expect(left).toBe(4);
  });

  test("an edit of a theme deleted meanwhile is dropped", () => {
    themes.applyStoredAppTheme();
    const t = themes.duplicateTheme(themes.BUILT_IN_THEMES.find((x) => x.id === "snow")!, "Gone");
    themes.saveCustomTheme(t);
    draft.editTheme({ ...t, label: "Renamed" });
    themes.deleteCustomTheme(t.id);
    draft.saveThemeDraft();
    expect(themes.getThemeState().custom).toEqual([]);
  });

  test("following the system, each mode's theme can be picked on its own", () => {
    themes.applyStoredAppTheme();
    systemDark = true;
    themes.setThemeSync(true);
    themes.setModeTheme("dark", "midnight");
    expect(themes.getAppTheme().id).toBe("midnight");
    themes.setModeTheme("dark", "snow"); // not a dark theme: ignored
    expect(themes.getAppTheme().id).toBe("midnight");
    themes.setModeTheme("light", "sepia");
    systemDark = false;
    themes.applyStoredAppTheme();
    expect(themes.getAppTheme().id).toBe("sepia");
    // the first paint's hint carries both modes' grounds, for index.html to pick by the OS
    expect(JSON.parse(store.get("pervidere.themeBoot")!)).toMatchObject({ mode: "light", light: "#f1e8d7", dark: "#10151f" });
  });

  test("following the system: each mode its theme; the one in use is kept when turned on", () => {
    themes.applyStoredAppTheme();
    themes.setAppTheme("cocoa");
    systemDark = true;
    themes.setThemeSync(true);
    expect(themes.getAppTheme().id).toBe("cocoa");
    themes.setAppTheme("sepia"); // a light pick: the light slot, the dark one still shows
    expect(themes.getAppTheme().id).toBe("cocoa");
    systemDark = false;
    themes.applyStoredAppTheme();
    expect(themes.getAppTheme().id).toBe("sepia");
  });
});

describe("issue tracker colours (Jira, Linear and other plugin views)", () => {
  beforeEach(() => {
    store.clear();
    attrs.clear();
    byId.clear();
  });

  test("a theme without them writes no issue variables (the views keep their default look)", () => {
    themes.applyStoredAppTheme();
    themes.setAppTheme("midnight");
    expect(css()).not.toContain("--chakra-colors-issue-");
    expect(themes.issueTokens(themes.BUILT_IN_THEMES[1]!)).toEqual({});
  });

  test("a custom theme's issue colours: pills get readable text, a fill and an outline; band and status as picked", () => {
    themes.applyStoredAppTheme();
    const base = themes.duplicateTheme(themes.BUILT_IN_THEMES.find((x) => x.id === "paper")!, "Issues");
    // a pale yellow link would not read on white: its text is moved toward the theme's text
    const t = { ...base, colors: { ...base.colors, issueLink: "#ffee88", issueHeader: "#eef4ff", issueStatus: "#2266cc", issueDone: "#118844" } };
    themes.saveCustomTheme(t);
    themes.setAppTheme(t.id);
    expect(css()).toContain("--chakra-colors-issue-header: #eef4ff;");
    expect(css()).toContain("--chakra-colors-issue-status: #2266cc;");
    for (const v of ["link-fg", "link-subtle", "link-muted", "done-fg", "done-subtle", "done-muted"]) expect(css()).toContain(`--chakra-colors-issue-${v}:`);
    expect(css()).not.toContain("--chakra-colors-issue-urgent");
    const tokens = themes.issueTokens(t);
    expect(color.contrast(tokens["issue.link.fg"]!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(tokens["issue.done.fg"]).toBe("#118844");
    // stored and read back, and in the exported file
    themes.applyStoredAppTheme();
    expect(themes.getAppTheme().colors.issueLink).toBe("#ffee88");
    const r = themes.parseThemeFile(themes.themeFile(themes.getAppTheme()));
    expect("theme" in r && r.theme.colors.issueHeader).toBe("#eef4ff");
    expect("theme" in r && r.filled).toEqual([]);
  });

  test("mention colours (Bart 2026-12-16): Mentions and Mentions of you in the Issue trackers group, as the variables the ticket CSS reads", () => {
    const fields = themes.THEME_COLOR_FIELDS.filter((f) => f.group === "Issue trackers").map((f) => f.label);
    expect(fields.slice(-2)).toEqual(["Mentions", "Mentions of you"]);
    const base = themes.duplicateTheme(themes.BUILT_IN_THEMES.find((x) => x.id === "graphite")!, "Mentions");
    const tokens = themes.issueTokens({ ...base, colors: { ...base.colors, issueMention: "#3355ff", issueMentionYou: "#ffcc00" } });
    for (const k of ["issue.mention.fg", "issue.mention.subtle", "issue.mention.muted", "issue.you.fg", "issue.you.subtle", "issue.you.muted"]) expect(color.isHex(tokens[k]!)).toBe(true);
    expect(color.contrast(tokens["issue.mention.fg"]!, base.colors.background)).toBeGreaterThanOrEqual(4.5);
    const dark = themes.issueDefaults(base);
    expect([dark.issueMention, dark.issueMentionYou]).toEqual(["#a3cfff", "#fde047"]);
  });

  test("Git log lane colours (Bart's rule: every colour is a theme key): 8 optional Lane fields, defaults, kept readable", () => {
    const fields = themes.THEME_COLOR_FIELDS.filter((f) => f.group === "Git log").map((f) => f.label);
    expect(fields).toEqual(["Lane 1", "Lane 2", "Lane 3", "Lane 4", "Lane 5", "Lane 6", "Lane 7", "Lane 8", "Blame: newest", "Blame: middle", "Blame: oldest"]);
    const base = themes.duplicateTheme(themes.BUILT_IN_THEMES.find((x) => x.id === "graphite")!, "Lanes");
    expect(themes.optionalDefaults(base).graphLane1).toBe(themes.GRAPH_LANES.dark[0]);
    expect(themes.issueTokens(base)["graph.1"]).toBeUndefined();
    // a lane too dark for a dark background is lifted to 3 : 1, and wins over the default
    const tokens = themes.issueTokens({ ...base, colors: { ...base.colors, graphLane3: "#202020" } });
    expect(color.isHex(tokens["graph.3"]!)).toBe(true);
    expect(color.contrast(tokens["graph.3"]!, base.colors.background)).toBeGreaterThanOrEqual(3);
    const vars = themes.themeVariables({ ...base, colors: { ...base.colors, graphLane3: "#ff00ff" } });
    expect(vars["--chakra-colors-graph-3"]).toBe(themes.ensureContrast("#ff00ff", base.colors.background, 3, base.colors.text));
    const r = themes.parseThemeFile(themes.themeFile({ ...base, colors: { ...base.colors, graphLane8: "#123456" } }));
    expect("theme" in r && r.theme.colors.graphLane8).toBe("#123456");
  });

  test("git blame's age colours (GT2): 3 optional seeds in Git log, defaults per mode, the newest kept a 3 : 1 mark", () => {
    const base = themes.duplicateTheme(themes.BUILT_IN_THEMES.find((x) => x.id === "graphite")!, "Blame");
    expect(themes.optionalDefaults(base).blameAgeNew).toBe(themes.BLAME_AGES.dark.blameAgeNew);
    expect(themes.issueTokens(base)["blame.new"]).toBeUndefined();
    const tokens = themes.issueTokens({ ...base, colors: { ...base.colors, blameAgeNew: "#202020", blameAgeOld: "#333333" } });
    expect(color.contrast(tokens["blame.new"]!, base.colors.background)).toBeGreaterThanOrEqual(3);
    expect(tokens["blame.old"]).toBe("#333333");
    const vars = themes.themeVariables({ ...base, colors: { ...base.colors, blameAgeMid: "#ff00ff" } });
    expect(vars["--chakra-colors-blame-mid"]).toBe("#ff00ff");
    // the defaults: the newest reads as a mark on both built-in backgrounds
    for (const t of themes.BUILT_IN_THEMES.filter((x) => x.id === "graphite" || x.id === "paper")) expect(color.contrast(themes.BLAME_AGES[t.mode].blameAgeNew, t.colors.background)).toBeGreaterThanOrEqual(3);
  });

  test("defaults for the editor's swatches follow the mode; bad issue colours in a file are dropped", () => {
    const dark = themes.issueDefaults(themes.BUILT_IN_THEMES.find((x) => x.id === "graphite")!);
    const light = themes.issueDefaults(themes.BUILT_IN_THEMES.find((x) => x.id === "paper")!);
    expect(dark.issueLink).not.toBe(light.issueLink);
    for (const k of themes.ISSUE_COLOR_KEYS) expect(color.isHex(dark[k])).toBe(true);
    const r = themes.parseThemeFile(JSON.stringify({ colors: { background: "#ffffff", issueLink: "pink", issueDone: "#0a0" } }));
    if (!("theme" in r)) throw new Error(r.error);
    expect(r.theme.colors.issueLink).toBeUndefined();
    expect(r.theme.colors.issueDone).toBe("#00aa00");
    // optional: never listed as filled from the default
    expect(r.filled).not.toContain("issueLink");
  });

  test("a ticket header too close to the text is flagged", () => {
    const paper = themes.BUILT_IN_THEMES.find((x) => x.id === "paper")!;
    expect(themes.themeWarnings({ ...paper.colors, issueHeader: "#222222" }).some((w) => w.startsWith("Text on the ticket header"))).toBe(true);
    expect(themes.themeWarnings(paper.colors)).toEqual([]);
  });
});

describe("editor colours per language", () => {
  beforeEach(() => {
    store.clear();
    byId.clear();
    themes.applyStoredAppTheme();
  });

  test("files map to the editor's languages", () => {
    expect(editor.editorLanguage("a/b.tsx")).toBe("script");
    expect(editor.editorLanguage("x.mjs")).toBe("script");
    expect(editor.editorLanguage("tsconfig.json")).toBe("json");
    expect(editor.editorLanguage("a.sass")).toBe("scss");
    expect(editor.editorLanguage("a.less")).toBe("less");
    expect(editor.editorLanguage("README.md")).toBeUndefined();
  });

  test("a language follows the editor default, which follows the app theme, unless it picks", () => {
    const all = themes.allThemes([]);
    const app = themes.getAppTheme();
    const none = { default: editor.FOLLOW_APP, languages: {} };
    expect(editor.editorThemeFor("css", none, all, app)).toBeUndefined();
    expect(editor.editorThemeCss(none, all, app)).toBe("");
    const c = { default: "midnight", languages: { css: "sepia", json: editor.FOLLOW_APP } };
    expect(editor.editorThemeFor("script", c, all, app)?.id).toBe("midnight");
    expect(editor.editorThemeFor("css", c, all, app)?.id).toBe("sepia");
    expect(editor.editorThemeFor("json", c, all, app)).toBeUndefined();
    const out = editor.editorThemeCss(c, all, app);
    expect(out).toContain('[data-pv-lang="css"]');
    expect(out).toContain("--pv-ed-bg: #f8f1e4;");
    expect(out).toContain("color-scheme: light;");
    expect(out).toContain("--pv-ed-match:");
    expect(out).not.toContain('[data-pv-lang="json"]');
  });

  test("a deleted theme, or the app theme itself, adds nothing", () => {
    const all = themes.allThemes([]);
    const app = themes.getAppTheme();
    expect(editor.editorThemeFor("css", { default: "custom-gone", languages: {} }, all, app)).toBeUndefined();
    expect(editor.editorThemeFor("css", { default: app.id, languages: {} }, all, app)).toBeUndefined();
  });

  test("a language's own token looks: merged per token, cleared one by one, written as variables", () => {
    editor.applyStoredEditorThemes();
    editor.resetEditorThemes();
    editor.setEditorToken("json", "property", { color: "#ABC" });
    editor.setEditorToken("json", "property", { bold: true });
    editor.setEditorToken("json", "comment", { italic: false });
    const sheet = () => byId.get("pv-editor-themes")!.textContent;
    expect(sheet()).toContain('[data-pv-lang="json"]');
    expect(sheet()).toContain("--pv-ed-property: #aabbcc;");
    expect(sheet()).toContain("--pv-ed-property-weight: 700;");
    expect(sheet()).toContain("--pv-ed-comment-style: normal;");
    // no theme picked for JSON: only the token variables, no ground
    expect(sheet()).not.toContain("--pv-ed-bg");
    expect(JSON.parse(store.get("pervidere.editorThemes")!).tokens).toEqual({ json: { property: { color: "#aabbcc", bold: true }, comment: { italic: false } } });
    editor.setEditorToken("json", "property", undefined);
    editor.resetEditorTokens("json");
    expect(sheet()).toBe("");
    expect(JSON.parse(store.get("pervidere.editorThemes")!).tokens).toBeUndefined();
  });

  test("a token's colour before any pick comes from the theme: its own seed, else derived (functions, numbers… no longer the text's or strings')", () => {
    const midnight = themes.BUILT_IN_THEMES.find((t) => t.id === "midnight")!;
    const d = themes.codeDefaults(midnight);
    expect(editor.tokenColor(midnight, "function")).toBe(d.function);
    expect(editor.tokenColor(midnight, "number")).toBe(d.number);
    expect(editor.tokenColor(midnight, "parameter")).toBe(d.parameter);
    expect(editor.tokenColor(midnight, "variable")).toBe(midnight.colors.text);
    expect(editor.tokenColor({ ...midnight, colors: { ...midnight.colors, function: "#123456" } }, "function")).toBe("#123456");
    expect(editor.tokenFace("parameter").italic).toBe(true);
    // another theme picked for a language lends its finer colours too
    expect(editor.editorVariables(midnight)).toMatchObject({ "--pv-ed-function": d.function, "--pv-ed-operator": d.operator, "--pv-ed-global": d.global });
  });

  test("the finer code colours: every theme has them, readable on its code background, told apart from keywords, types and strings", () => {
    for (const t of themes.BUILT_IN_THEMES) {
      const d = themes.codeColors(t);
      for (const k of themes.CODE_COLOR_KEYS) expect(color.contrast(d[k], t.colors.code)).toBeGreaterThanOrEqual(4.5);
      const hues = (["function", "property", "number", "operator", "global"] as const).map((k) => color.toOklch(d[k])![2]);
      const used = [t.colors.keyword, t.colors.type, t.colors.string].map((x) => color.toOklch(x)!).filter((x) => x[1] > 0.03).map((x) => x[2]);
      const gap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
      for (const h of hues) for (const u of used) expect(gap(h, u)).toBeGreaterThanOrEqual(20);
      // no two the same, but constants share the numbers'
      expect(new Set(hues.map((h) => Math.round(h))).size).toBe(hues.length);
      expect(d.constant).toBe(d.number);
    }
    // a custom theme's own seed wins; its warnings check it
    const graphite = themes.BUILT_IN_THEMES[0]!;
    expect(themes.codeColors({ colors: { ...graphite.colors, number: "#ff0000" } }).number).toBe("#ff0000");
    expect(themes.themeWarnings({ ...graphite.colors, function: "#202020" }).some((w) => w.startsWith("Functions on code"))).toBe(true);
    expect(themes.themeTokens(graphite)["syntax.function"]).toBe(themes.codeDefaults(graphite).function);
  });

  test("the editor's selection (CV1): a Code seed in every theme, brighter in dark ones, the code readable on it", async () => {
    expect(themes.THEME_COLOR_FIELDS.filter((f) => f.group === "Code").map((f) => f.key)).toEqual(expect.arrayContaining(["editorSelection", "editorSelectionInactive"]));
    for (const k of themes.EDITOR_COLOR_KEYS) expect(themes.isOptionalColorKey(k)).toBe(true);
    for (const t of themes.BUILT_IN_THEMES) {
      const tokens = themes.themeTokens(t);
      const sel = tokens["editor.selection"]!;
      const quiet = tokens["editor.selectionInactive"]!;
      expect(sel, t.id).toBe(themes.editorColors(t).editorSelection);
      expect(quiet, t.id).toBeTruthy();
      expect(themes.optionalDefaults(t).editorSelection).toBe(themes.editorDefaults(t).editorSelection);
      // the code's text reads on it, and it stands out from the code's ground
      expect(color.contrast(t.colors.text, sel)).toBeGreaterThanOrEqual(4.5);
      expect(color.contrast(sel, t.colors.code)).toBeGreaterThanOrEqual(t.mode === "dark" ? 1.6 : 1.3);
      // a language's editor theme carries them too
      expect(editor.editorVariables(t)["--pv-ed-selection"]).toBe(sel);
      expect(editor.editorVariables(t)["--pv-ed-selection-inactive"]).toBe(quiet);
    }
    // in Graphite clearly brighter than the old 28 % tint of the selection blue
    const graphite = themes.BUILT_IN_THEMES.find((t) => t.id === "graphite")!;
    const old = color.mix(graphite.colors.code, color.oklch(0.72, 0.16, 262), 0.28);
    expect(color.contrast(themes.editorDefaults(graphite).editorSelection, graphite.colors.code)).toBeGreaterThan(color.contrast(old, graphite.colors.code) + 0.4);
    // a theme's own seed wins
    expect(themes.themeTokens({ ...graphite, colors: { ...graphite.colors, editorSelection: "#ff00ff" } })["editor.selection"]).toBe("#ff00ff");
    // theme.ts's static ones (Graphite and Paper set no variables) are their derived ones
    const src = await Bun.file(new URL("../../design-system/src/theme.ts", import.meta.url)).text();
    const paper = themes.BUILT_IN_THEMES.find((t) => t.id === "paper")!;
    for (const [k, seed] of [["selection", "editorSelection"], ["selectionInactive", "editorSelectionInactive"]] as const) {
      const m = new RegExp(`\\b${k}: v\\("(#[0-9a-f]{6})", "(#[0-9a-f]{6})"\\)`).exec(src);
      expect(m, k).not.toBeNull();
      expect([m![1], m![2]]).toEqual([themes.editorDefaults(paper)[seed], themes.editorDefaults(graphite)[seed]]);
    }
  });

  test("a VS Code theme's selection comes along (a see-through one laid on its editor background)", () => {
    const r = themes.parseThemeFile(JSON.stringify({ type: "dark", colors: { "editor.background": "#000000", "editor.foreground": "#ffffff", "editor.selectionBackground": "#ffffff80", "editor.inactiveSelectionBackground": "#334455" } }));
    expect("theme" in r).toBe(true);
    if (!("theme" in r)) return;
    expect(r.theme.colors.editorSelection).toBe(color.mix("#000000", "#ffffff", 128 / 255));
    expect(r.theme.colors.editorSelectionInactive).toBe("#334455");
  });

  test("Graphite's and Paper's finer code colours in theme.ts are their derived ones", async () => {
    const src = await Bun.file(new URL("../../design-system/src/theme.ts", import.meta.url)).text();
    const paper = themes.BUILT_IN_THEMES.find((t) => t.id === "paper")!;
    const graphite = themes.BUILT_IN_THEMES.find((t) => t.id === "graphite")!;
    for (const k of themes.CODE_COLOR_KEYS) {
      const m = new RegExp(`\\b${k}: v\\("(#[0-9a-f]{6})", "(#[0-9a-f]{6})"\\)`).exec(src);
      expect(m, k).not.toBeNull();
      expect([m![1], m![2]]).toEqual([themes.codeDefaults(paper)[k], themes.codeDefaults(graphite)[k]]);
    }
  });

  test("choices are stored and written to the editor stylesheet", () => {
    editor.applyStoredEditorThemes();
    editor.setEditorLanguageTheme("less", "cocoa");
    expect(byId.get("pv-editor-themes")!.textContent).toContain('[data-pv-lang="less"]');
    expect(JSON.parse(store.get("pervidere.editorThemes")!)).toEqual({ default: "app", languages: { less: "cocoa" } });
    editor.setEditorLanguageTheme("less", editor.SAME_AS_DEFAULT);
    expect(byId.get("pv-editor-themes")!.textContent).toBe("");
    editor.setEditorDefaultTheme("snow");
    editor.resetEditorThemes();
    expect(JSON.parse(store.get("pervidere.editorThemes")!)).toEqual({ default: "app", languages: {} });
  });
});

describe("plugin themes (F4, A9)", () => {
  beforeEach(() => {
    store.clear();
    classes.clear();
    attrs.clear();
    byId.clear();
    themes.applyStoredAppTheme();
  });
  const midnight = () => themes.BUILT_IN_THEMES.find((t) => t.id === "midnight")!;
  const aurora = () => ({ ...midnight(), id: "plugin-aurora-themes.aurora-dark", label: "Aurora Dark", builtIn: undefined, exact: undefined, hint: undefined, plugin: { id: "aurora-themes", name: "Aurora Themes" } });

  test("allThemes: built-in, then the plugins', then custom", () => {
    const mine = themes.duplicateTheme(midnight(), "Mine");
    themes.saveCustomTheme(mine);
    themes.setContributedThemes([aurora()]);
    const ids = themes.allThemes(themes.getThemeState().custom).map((t) => t.id);
    expect(ids.indexOf("plugin-aurora-themes.aurora-dark")).toBe(themes.BUILT_IN_THEMES.length);
    expect(ids.at(-1)).toBe(mine.id);
  });

  test("picked, then its plugin off: the default shows and the pick is kept; on again: back, with no click", () => {
    themes.setContributedThemes([aurora()]);
    themes.setAppTheme("plugin-aurora-themes.aurora-dark");
    expect(attrs.get("data-theme")).toBe("plugin-aurora-themes.aurora-dark");
    themes.setContributedThemes([]);
    expect(themes.getAppTheme().id).toBe("graphite");
    expect(JSON.parse(store.get("pervidere.theme")!)).toBe("plugin-aurora-themes.aurora-dark");
    themes.setContributedThemes([aurora()]);
    expect(themes.getAppTheme().id).toBe("plugin-aurora-themes.aurora-dark");
  });

  test("the cache is exactly the applied list and is read at start (no flash); bad entries are dropped", () => {
    themes.setContributedThemes([aurora()]);
    themes.setAppTheme("plugin-aurora-themes.aurora-dark");
    expect(JSON.parse(store.get("pervidere.pluginThemes")!).map((t: { id: string }) => t.id)).toEqual(["plugin-aurora-themes.aurora-dark"]);
    // a reload: the stored theme applies before any plugin list
    themes.applyStoredAppTheme();
    expect(themes.getAppTheme().id).toBe("plugin-aurora-themes.aurora-dark");
    expect(themes.getAppTheme().plugin?.name).toBe("Aurora Themes");
    store.set("pervidere.pluginThemes", JSON.stringify([{ ...aurora(), id: 'plugin-x.y"]{}' }, { ...aurora(), id: "custom-abc" }, { ...aurora(), colors: { ...aurora().colors, background: "red; } body { display:none" } }]));
    themes.applyStoredAppTheme();
    expect(themes.getThemeState().contributed).toEqual([]);
    themes.setContributedThemes([]);
    expect(JSON.parse(store.get("pervidere.pluginThemes")!)).toEqual([]);
  });

  test("a plugin theme id never puts a quote into the selector", () => {
    themes.setContributedThemes([{ ...aurora(), id: 'plugin-a.b"x' }]);
    expect(themes.getThemeState().contributed).toEqual([]);
    expect(themes.PLUGIN_THEME_ID.test("plugin-aurora-themes.aurora-dark")).toBe(true);
    expect(themes.PLUGIN_THEME_ID.test("plugin-a-b-c")).toBe(false);
  });

  test("editor colours: plugin language ids are kept for later only when they're ids (A13)", () => {
    store.set("pervidere.editorThemes", JSON.stringify({ default: "app", languages: { graphql: "midnight", 'x"]{}': "midnight" }, tokens: { graphql: { keyword: { color: "#ff0000" } } } }));
    editor.applyStoredEditorThemes();
    editor.setEditorDefaultTheme("app");
    const saved = JSON.parse(store.get("pervidere.editorThemes")!);
    expect(Object.keys(saved.languages)).toEqual(["graphql"]);
    expect(saved.tokens.graphql.keyword.color).toBe("#ff0000");
  });
});

describe("test colours (Tests & coverage)", () => {
  beforeEach(() => {
    store.clear();
    attrs.clear();
    byId.clear();
  });

  test("the group: Passed, Failed, Skipped & todo, Running, after Changes and Issue trackers, all optional", () => {
    expect(themes.THEME_COLOR_GROUPS).toEqual(["Interface", "Code", "Changes", "Git log", "Issue trackers", "Tests & coverage", "Live preview", "Projects", "API calls", "Contracts", "Debugger", "Notifications"]);
    expect(themes.OPTIONAL_COLOR_KEYS).toEqual([...themes.ACCENT_COLOR_KEYS, ...themes.SHAPE_COLOR_KEYS, ...themes.CODE_COLOR_KEYS, ...themes.EDITOR_COLOR_KEYS, ...themes.ISSUE_COLOR_KEYS, "diffBase", ...themes.GRAPH_LANE_KEYS, ...themes.BLAME_AGE_KEYS, ...themes.TEST_COLOR_KEYS, ...themes.COVERAGE_COLOR_KEYS, ...themes.COVERAGE_DELTA_KEYS, ...themes.PREVIEW_COLOR_KEYS, ...themes.PROJECT_COLOR_KEYS, ...themes.HTTP_COLOR_KEYS, ...themes.CONTRACT_COLOR_KEYS, ...themes.DEBUG_COLOR_KEYS, ...themes.NOTICE_COLOR_KEYS, ...themes.FIND_COLOR_KEYS]);
    expect(themes.isOptionalColorKey("diffBase")).toBe(true);
    expect(Object.keys(themes.optionalDefaults(themes.BUILT_IN_THEMES[0]!)).sort()).toEqual([...themes.OPTIONAL_COLOR_KEYS].sort());
    const fields = themes.THEME_COLOR_FIELDS.filter((f) => f.group === "Tests & coverage");
    expect(fields.map((f) => [f.key, f.label])).toEqual([
      ["testPassed", "Passed"],
      ["testFailed", "Failed"],
      ["testSkipped", "Skipped & todo"],
      ["testRunning", "Running"],
      ["coverageCovered", "Covered"],
      ["coverageMissed", "Not covered"],
      ["coveragePartial", "Partly covered (stripe)"],
      ["coverageNone", "Not measured"],
      ["coverageGained", "Coverage gained ▲"],
      ["coverageLost", "Coverage lost ▼"],
    ]);
    for (const k of themes.TEST_COLOR_KEYS) expect(themes.isOptionalColorKey(k)).toBe(true);
    expect(themes.isOptionalColorKey("background")).toBe(false);
  });

  test("defaults are what tests show without a seed: the diff text colours, the theme's quiet text", () => {
    const graphite = themes.BUILT_IN_THEMES.find((x) => x.id === "graphite")!;
    const paper = themes.BUILT_IN_THEMES.find((x) => x.id === "paper")!;
    // diff.added.fg / diff.removed.fg in theme.ts (statusTones.ts DIFF_TONES), as hex
    expect(themes.testDefaults(paper).testPassed).toBe(color.oklch(0.45, 0.13, 150));
    expect(themes.testDefaults(graphite).testPassed).toBe(color.oklch(0.84, 0.13, 150));
    expect(themes.testDefaults(paper).testFailed).toBe(color.oklch(0.5, 0.17, 25));
    expect(themes.testDefaults(graphite).testFailed).toBe(color.oklch(0.82, 0.12, 25));
    for (const t of themes.BUILT_IN_THEMES) {
      const d = themes.testDefaults(t);
      expect(d.testSkipped).toBe(themes.themeTokens(t)["fg.subtle"]!);
      expect(d.testRunning).toBe(d.testSkipped);
      expect(themes.optionalDefaults(t).testFailed).toBe(d.testFailed);
    }
  });

  test("built-in themes write no test variables (theme.ts's tests.* keep the look they had)", () => {
    themes.applyStoredAppTheme();
    for (const t of themes.BUILT_IN_THEMES) {
      expect(themes.testTokens(t)).toEqual({});
      themes.setAppTheme(t.id);
      expect(css()).not.toContain("--chakra-colors-tests-");
    }
  });

  test("DS-R1 WCAG in every built-in theme: icons ≥ 3 : 1 on the panel and on their tint, text ≥ 4.5 : 1 on the tint", async () => {
    const { DIFF_TONES } = await import("../../design-system/src/statusTones.ts");
    const hex = ([l, c, h]: readonly [number, number, number]) => color.oklch(l, c, h);
    for (const t of themes.BUILT_IN_THEMES) {
      const side = t.mode === "dark" ? 1 : 0;
      const d = themes.testDefaults(t);
      const tok = themes.themeTokens(t);
      // the tints tests use by default: diff.*.subtle for passed / failed, bg.muted otherwise
      const tint = { testPassed: hex(DIFF_TONES.added.subtle[side]), testFailed: hex(DIFF_TONES.removed.subtle[side]), testSkipped: tok["bg.muted"]!, testRunning: tok["bg.muted"]! };
      for (const k of themes.TEST_COLOR_KEYS) {
        const at = `${t.id} ${k}`;
        expect([at, color.contrast(d[k], t.colors.background) >= 3]).toEqual([at, true]);
        expect([at, color.contrast(d[k], tint[k]) >= 3]).toEqual([at, true]);
        expect([at, color.contrast(t.colors.text, tint[k]) >= 4.5]).toEqual([at, true]);
      }
    }
  });

  test("a custom theme's seeds: solid as picked, fg moved until it reads, a tint; stored, exported and read back", () => {
    themes.applyStoredAppTheme();
    const base = themes.duplicateTheme(themes.BUILT_IN_THEMES.find((x) => x.id === "paper")!, "Tests");
    // a pale yellow "failed" would not read on white: its fg is moved toward the text
    const t = { ...base, colors: { ...base.colors, testFailed: "#ffee88", testPassed: "#118844" } };
    themes.saveCustomTheme(t);
    themes.setAppTheme(t.id);
    for (const v of ["failed-solid", "failed-fg", "failed-subtle", "passed-solid", "passed-fg", "passed-subtle"]) expect(css()).toContain(`--chakra-colors-tests-${v}:`);
    expect(css()).not.toContain("--chakra-colors-tests-skipped");
    const tokens = themes.testTokens(t);
    expect(tokens["tests.failed.solid"]).toBe("#ffee88");
    expect(color.contrast(tokens["tests.failed.fg"]!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(tokens["tests.passed.fg"]).toBe("#118844");
    expect(color.contrast(base.colors.text, tokens["tests.failed.subtle"]!)).toBeGreaterThanOrEqual(4.5);
    themes.applyStoredAppTheme();
    expect(themes.getAppTheme().colors.testFailed).toBe("#ffee88");
    const r = themes.parseThemeFile(themes.themeFile(themes.getAppTheme()));
    expect("theme" in r && r.theme.colors.testPassed).toBe("#118844");
    expect("theme" in r && r.filled).toEqual([]);
    // junk is dropped, never filled from a default
    const bad = themes.parseThemeFile(JSON.stringify({ colors: { background: "#ffffff", testFailed: "red", testSkipped: "#999" } }));
    if (!("theme" in bad)) throw new Error(bad.error);
    expect(bad.theme.colors.testFailed).toBeUndefined();
    expect(bad.theme.colors.testSkipped).toBe("#999999");
    expect(bad.filled).not.toContain("testFailed");
  });
});

describe("Live preview colours (address bar)", () => {
  test("the group: the connection dot and four address tags, all optional, defaults from PREVIEW_TONES", () => {
    expect(themes.THEME_COLOR_FIELDS.filter((f) => f.group === "Live preview").map((f) => f.key)).toEqual([...themes.PREVIEW_COLOR_KEYS]);
    const dark = themes.BUILT_IN_THEMES.find((t) => t.mode === "dark")!;
    const d = themes.previewDefaults(dark);
    expect(Object.keys(d)).toEqual([...themes.PREVIEW_COLOR_KEYS]);
    expect(Object.values(d).every((x) => /^#[0-9a-f]{6}$/i.test(x))).toBe(true);
    expect(themes.previewTokens(dark)).toEqual({});
  });

  test("a seed writes solid, subtle and fg; fg reads on the chip's tint and the panel (≥ 4.5 : 1)", () => {
    for (const base of themes.BUILT_IN_THEMES) {
      const tok = themes.previewTokens({ ...base, colors: { ...base.colors, previewTag2: "#777777", previewConnected: "#00ff00" } });
      expect(tok["preview.tag2.solid"]).toBe("#777777");
      expect(color.contrast(tok["preview.tag2.fg"]!, tok["preview.tag2.subtle"]!)).toBeGreaterThanOrEqual(4.5);
      expect(color.contrast(tok["preview.tag2.fg"]!, base.colors.background)).toBeGreaterThanOrEqual(4.5);
      expect(tok["preview.connected.solid"]).toBe("#00ff00");
      expect(tok["preview.tag1.solid"]).toBeUndefined();
    }
  });
});

describe("API calls colours (endpoints per route)", () => {
  test("the group: GET, writes and DELETE, all optional, defaults from HTTP_TONES", () => {
    expect(themes.THEME_COLOR_FIELDS.filter((f) => f.group === "API calls").map((f) => f.key)).toEqual([...themes.HTTP_COLOR_KEYS]);
    for (const base of themes.BUILT_IN_THEMES) {
      const d = themes.httpDefaults(base);
      expect(Object.keys(d)).toEqual([...themes.HTTP_COLOR_KEYS]);
      expect(Object.values(d).every((x) => /^#[0-9a-f]{6}$/i.test(x))).toBe(true);
      expect(themes.httpTokens(base)).toEqual({});
    }
  });

  test("a seed writes solid, subtle and fg; fg reads on the chip's tint and the panel (≥ 4.5 : 1)", () => {
    for (const base of themes.BUILT_IN_THEMES) {
      const tok = themes.httpTokens({ ...base, colors: { ...base.colors, httpWrite: "#888888" } });
      expect(tok["http.write.solid"]).toBe("#888888");
      expect(color.contrast(tok["http.write.fg"]!, tok["http.write.subtle"]!)).toBeGreaterThanOrEqual(4.5);
      expect(color.contrast(tok["http.write.fg"]!, base.colors.background)).toBeGreaterThanOrEqual(4.5);
      expect(tok["http.read.solid"]).toBeUndefined();
    }
  });
});

describe("Contracts colours", () => {
  test("the group: held, broken, open and trusted, all optional, defaults on every built-in theme", () => {
    expect(themes.THEME_COLOR_FIELDS.filter((f) => f.group === "Contracts").map((f) => f.key)).toEqual([...themes.CONTRACT_COLOR_KEYS]);
    for (const base of themes.BUILT_IN_THEMES) {
      const d = themes.contractDefaults(base);
      expect(Object.keys(d)).toEqual([...themes.CONTRACT_COLOR_KEYS]);
      expect(Object.values(d).every((x) => /^#[0-9a-f]{6}$/i.test(x))).toBe(true);
      expect(themes.contractTokens(base)).toEqual({});
    }
  });

  test("a seed writes solid, subtle and fg; fg reads on the badge's tint and the panel (≥ 4.5 : 1)", () => {
    for (const base of themes.BUILT_IN_THEMES) {
      const tok = themes.contractTokens({ ...base, colors: { ...base.colors, contractOpen: "#888888" } });
      expect(tok["contract.open.solid"]).toBe("#888888");
      expect(color.contrast(tok["contract.open.fg"]!, tok["contract.open.subtle"]!)).toBeGreaterThanOrEqual(4.5);
      expect(color.contrast(tok["contract.open.fg"]!, base.colors.background)).toBeGreaterThanOrEqual(4.5);
      expect(tok["contract.held.solid"]).toBeUndefined();
    }
  });
});

describe("Debugger and Find colours", () => {
  test("optional seeds with a default in every built-in theme, which writes none", () => {
    expect(themes.THEME_COLOR_FIELDS.filter((f) => f.group === "Debugger").map((f) => f.key)).toEqual([...themes.DEBUG_COLOR_KEYS]);
    expect(themes.THEME_COLOR_FIELDS.filter((f) => f.group === "Interface").map((f) => f.key)).toEqual(expect.arrayContaining([...themes.FIND_COLOR_KEYS]));
    for (const base of themes.BUILT_IN_THEMES) {
      const d = themes.optionalDefaults(base);
      for (const k of [...themes.DEBUG_COLOR_KEYS, ...themes.FIND_COLOR_KEYS]) expect(d[k]).toMatch(/^#[0-9a-f]{6}$/i);
      expect({ ...themes.debugTokens(base), ...themes.findTokens(base) }).toEqual({});
    }
  });

  test("DS-R1 the debugger's marks show (≥ 3 : 1) and its words read (≥ 4.5 : 1) in every built-in theme; so does the current match", () => {
    for (const base of themes.BUILT_IN_THEMES) {
      const t = DEBUG_TONES[base.mode];
      for (const tone of Object.values(t)) {
        expect([base.id, color.contrast(color.oklch(...tone.solid), base.colors.background) >= 3]).toEqual([base.id, true]);
        expect([base.id, color.contrast(color.oklch(...tone.fg), color.oklch(...tone.subtle)) >= 4.5]).toEqual([base.id, true]);
      }
    }
    expect(color.contrast(FIND_CONTRAST, FIND_COLORS.findCurrent)).toBeGreaterThanOrEqual(4.5);
  });

  test("a seed writes its tokens; the current match's text is whichever reads", () => {
    const base = themes.BUILT_IN_THEMES[0]!;
    const tok = themes.debugTokens({ ...base, colors: { ...base.colors, debugPaused: "#888888" } });
    expect(tok["debug.paused.solid"]).toBe("#888888");
    expect(color.contrast(tok["debug.paused.fg"]!, tok["debug.paused.subtle"]!)).toBeGreaterThanOrEqual(4.5);
    expect(tok["debug.breakpoint.solid"]).toBeUndefined();
    const find = (findCurrent: string) => themes.findTokens({ colors: { ...base.colors, findCurrent } })["find.current.contrast"];
    expect([find("#ffee00"), find("#5b1a8c")]).toEqual(["#0e1015", "#ffffff"]);
  });
});

test("the Projects panel's Running label reads on its green, whatever colour a theme gives it", () => {
  for (const theme of themes.BUILT_IN_THEMES) {
    const seeds = [themes.projectDefaults(theme).projectRunning, "#0b3d1e", "#c8f7d4"];
    for (const [i, projectRunning] of seeds.entries()) {
      const t = themes.projectTokens({ ...theme, colors: { ...theme.colors, projectRunning } });
      const text = i ? t["project.running.contrast"]! : theme.colors.background;
      expect({ theme: theme.id, projectRunning, reads: color.contrast(text, projectRunning) >= 4.5 }).toMatchObject({ reads: true });
    }
  }
});
