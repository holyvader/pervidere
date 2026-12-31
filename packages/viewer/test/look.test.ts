import { expect, test } from "bun:test";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FILE_TONE } from "../src/lib/changesList.ts";
import { diagramPaletteCss, KIND_HUES, KIND_KEYS } from "../../design-system/src/diagramPalettes.ts";
import { MOTION, motionVarsReduced } from "../../design-system/src/motion.ts";
import { system } from "../../design-system/src/theme.ts";

/*
 * How the app looks and behaves, read from its source: the lines of viewer/src/.contracts and
 * design-system/src/.contracts that no other test proves.
 */

/** Never called: it tells the Contracts view that this file is about all of the app's code, so a change there puts its result out of date. (Not for a .css file: the view follows imports of code only.) */
export const reads = () => import("../src/main.tsx");

const packages = join(import.meta.dir, "../..");
type Counts = Record<string, number>;

const sources = await (async () => {
  const out: { file: string; text: string }[] = [];
  for (const file of [...new Bun.Glob("{viewer,design-system}/src/**/*.{css,ts,tsx}").scanSync(packages)].sort()) {
    if (/\.generated\.ts$/.test(file)) continue;
    // comments blanked out, so an example in one isn't counted (`//` only after a space: not a URL's)
    const text = (await Bun.file(join(packages, file)).text()).replace(/(^|[\s{(,;>}])\/\*[\s\S]*?\*\//g, "$1 ").replace(/(^|\s)\/\/.*$/gm, "$1");
    out.push({ file, text });
  }
  return out;
})();
const viewer = sources.filter((s) => s.file.startsWith("viewer/"));

/** How many times `find` hits in each file; files without one left out. */
function count(files: readonly { file: string; text: string }[], find: (text: string) => number, skip: readonly string[] = []): Counts {
  return Object.fromEntries(files.filter((f) => !skip.includes(f.file)).map((f) => [f.file, find(f.text)] as const).filter(([, n]) => n));
}
const hits = (re: RegExp) => (text: string) => [...text.matchAll(re)].length;

// ── the look ────────────────────────────────────────────────────────────────────────────────────

/** Colours written as values. Not counted: a variable's fallback, a mask's black (also an icon in a `url()`, used as one), a shadow's transparent black. */
function rawColours(text: string): number {
  const t = text
    .replace(/var\(--[\w-]+,\s*(?:#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?|oklch)\([^()]*\))\s*\)/g, "var()")
    .replace(/url\("data:[^"]*"\)/g, "url()")
    .replace(/mask-image:[^;}]*/g, "")
    .replace(/rgba?\(\s*0[\s,]+0[\s,]+0\s*[/,][^)]*\)/g, "");
  return hits(/(?:color|background|border|fill|stroke|bg)["']?\s*[:=]\s*[{"']*(?:white|black)\b|#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b(?![\w-])|\b(?:rgba?|hsla?|oklch)\(\s*[\d.]/g)(t);
}
/** Files where a colour is what the code is about, not how it looks: the editor's sample code, a message that shows one. */
const ABOUT_COLOURS = ["viewer/src/lib/codePreview.ts", "viewer/src/lib/pluginRules.ts"];
/** A web page is white until it says otherwise, in every theme: behind the Live preview's page and its screenshot. */
const PAGE_WHITE: Counts = { "viewer/src/components/views/preview.css": 2 };

test("LOOK-R1 a colour comes from the theme", () => {
  expect(count(viewer, rawColours, ABOUT_COLOURS)).toEqual(PAGE_WHITE);
});

/** A diagram's own fixed sizes, and a document's: its text is in proportion to itself. */
const DOCUMENTS = ["viewer/src/components/canvas.css", "viewer/src/components/loops/loops.css", "viewer/src/components/views/markdownPreview.css", "viewer/src/lib/editorPrefs.ts"];

test("LOOK-R2 text follows the Text size setting, but on the diagrams", () => {
  // px in CSS, a bare number in a style object; `em` follows the text around it
  const px = hits(/font-size:\s*\d+(?:\.\d+)?px|\bfont:\s*(?:\w+\s+)*\d+(?:\.\d+)?px|fontSize["']?\s*[:=]\s*(?:\{?\s*\d+(?:\.\d+)?\b(?!\s*\*)|["']\d+(?:\.\d+)?px)/g);
  // the project's diagram and a flow's; the editor's default size, which Text size scales where it's used
  expect(count(viewer, px, ["viewer/src/components/canvas.css", "viewer/src/components/loops/loops.css", "viewer/src/lib/editorPrefs.ts"])).toEqual({});
});

test("LOOK-R24 the app's text has the design system's four sizes, and a mark", () => {
  // the code, and what is written in it, follows the editor's size
  const code = ["viewer/src/lib/foldMarks.ts", "viewer/src/lib/signatureHelp.ts", "viewer/src/components/views/codeView.css", "viewer/src/components/terminal/terminal.css"];
  const own = hits(/font-size:(?!\s*(?:var\(|inherit|0\b|100%))[^;}]+|\bfont:\s*(?:\w+\s+)*(?:calc|[\d.]+(?:px|r?em))|fontSize["']?\s*[:=]\s*(?:\{?textPx|["'](?!mark|note|body|head|title|x[sl]|2x[sl]|sm|md|lg|inherit|var\())/g);
  expect(count(viewer, own, [...DOCUMENTS, ...code])).toEqual({});
  for (const [name, px] of Object.entries({ title: 18, head: 16, body: 14, note: 13, mark: 11 })) {
    expect(sources.find((s) => s.file.endsWith("textSizes.css"))!.text).toContain(`--pv-text-${name}: calc(${px}px * var(--pv-density-k))`);
    expect(system.token(`fontSizes.${name}`)).toBe(`var(--pv-text-${name})`);
  }
});

test("LOOK-R25 nothing is in capitals only", () => {
  expect(count(sources, hits(/(?<!first-letter": \{ )text-?transform["']?\s*[:=]\s*["']?uppercase/gi))).toEqual({});
});

test("LOOK-R26 a row has at most two lines, and its card stays under the cursor", async () => {
  const { ItemRow } = await import("../../design-system/src/index.ts");
  const html = renderToStaticMarkup(createElement(ItemRow, { title: "Fix login", now: "Claude asks", facts: ["ACME-7", false, undefined, "2 changed"], end: "#482 open" }));
  expect([...html.matchAll(/class="pv-item__l\d"/g)]).toHaveLength(2);
  expect(html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|")).toBe("|Fix login|Claude asks|ACME-7|2 changed|#482 open|");
  expect(sources.find((s) => s.file.endsWith("design-system/src/components/itemRow.css"))!.text).toContain("min-height: var(--pv-row2-h)");
  expect(sources.find((s) => s.file.endsWith("projects/ProjectTip.tsx"))!.text).toContain("stays={!still}");
});

test("LOOK-R41 a right-click menu and its submenus are over tooltips, and a card's links have menus of their own", () => {
  const menu = sources.find((s) => s.file.endsWith("components/ContextMenu.tsx"))!.text;
  expect(menu).toContain('"--menu-z-index": "calc(var(--chakra-z-index-tooltip) + 1)"');
  expect(menu.match(/<Menu\.Content css=\{OVER_ALL\}/g)).toHaveLength(menu.match(/<Menu\.Content /g)!.length);
  const tip = sources.find((s) => s.file.endsWith("projects/ProjectTip.tsx"))!.text;
  for (const link of tip.match(/<button [^\n]*pv-link[^\n]*/g)!) expect(link).toContain("onContextMenu=");
});

test("LOOK-R27 every tree and list of changed files gives the name its change's colour", () => {
  expect(FILE_TONE).toEqual({ modified: "changed", added: "added", untracked: "added", deleted: "removed", renamed: "changed" });
  for (const file of ["picker/ElementTree.tsx", "git/ChangesView.tsx", "git/ChangesModal.tsx", "git/CommitDialog.tsx", "git/ChangesCode.tsx", "overview/OverviewChanges.tsx"])
    expect(sources.find((s) => s.file.endsWith(`components/${file}`))!.text, file).toMatch(/pv-(?:tree__name|allch__file-name)" data-change=\{/);
  const css = sources.find((s) => s.file.endsWith("picker/picker.css"))!.text;
  for (const c of ["added", "changed", "removed"]) expect(css).toContain(`.pv-tree__name[data-change="${c}"] { color: var(--chakra-colors-diff-${c}-fg);`);
});

test("LOOK-R31 good news is an icon alone, the rest has a word", async () => {
  const { StateBadge, StateIcon } = await import("../src/components/contracts/StateBadge.tsx");
  const text = (state: "tested" | "noproof" | "broken") => renderToStaticMarkup(createElement(StateBadge, { state, quiet: true })).replace(/<[^>]+>/g, "").trim();
  expect([text("tested"), text("noproof"), text("broken")]).toEqual(["", "No proof", "Broken"]);
  // told apart by shape too
  const shape = (state: "tested" | "noproof" | "broken") => renderToStaticMarkup(createElement(StateIcon, { state })).replace(/aria-label="[^"]*"|data-tone="[^"]*"/g, "");
  expect(new Set([shape("tested"), shape("noproof"), shape("broken")]).size).toBe(3);
  const src = (f: string) => sources.find((s) => s.file.endsWith(`components/${f}`))!.text;
  expect(src("tests/TestsWorkspace.tsx")).toContain('{status !== "passed" && (');
  expect(src("contracts/ContractsWorkspace.tsx")).toContain("now={!holds(l.state) &&");
  expect(src("flows/RunsColumn.tsx")).toContain('r.state === "passed" ? undefined : STATE_WORDS[r.state]');
});

test("LOOK-R32 what can be done stands over the details", () => {
  const before = (f: string, a: string, b: string) => {
    const s = sources.find((x) => x.file.endsWith(`components/${f}`))!.text;
    expect(s.includes(a) && s.includes(b), `${f}: ${a}, ${b}`).toBe(true);
    expect(s.indexOf(a), f).toBeLessThan(s.indexOf(b));
  };
  before("tests/TestsWorkspace.tsx", "<Actions />", "<ResultPane />");
  before("gitlog/CommitPane.tsx", "pv-gitlog__dactions", "<CommitFiles");
  before("flows/FlowsWorkspace.tsx", "Open flow", "pv-fl__cols");
});

test("LOOK-R33 the status bar shows what is picked, in words", async () => {
  const { STATUS_ITEMS, statusItemShown, toggleStatusItem, problemWords, failedWords, brokenWords, keysFor } = await import("../src/lib/statusItems.ts");
  const { statusBarMenu } = await import("../src/components/statusMenu.tsx");
  expect(STATUS_ITEMS.filter((i) => !i.on).map((i) => i.id)).toEqual(["format"]);
  const shown = () => statusBarMenu().flatMap((e) => (e.type === "item" && e.hint === "shown" ? [e.label] : []));
  expect(shown()).toEqual(["Scripts", "Problems", "Tests", "Contracts", "Assistants", "Notifications", "Line and column", "Language"]);
  toggleStatusItem("tests");
  toggleStatusItem("format");
  expect([statusItemShown("tests"), statusItemShown("format")]).toEqual([false, true]);
  toggleStatusItem("tests");
  toggleStatusItem("format");
  expect([problemWords(2, 1), problemWords(1, 0), failedWords(1), brokenWords(2)]).toEqual(["3 problems", "1 problem", "1 test failed", "2 contracts broken"]);
  // the keys of the part worked in, else the first on screen
  const parts = [{ area: "editor" as const, title: "Code keys", shortcuts: [] }, { area: "diagram" as const, title: "Diagram keys", shortcuts: [] }];
  expect([keysFor(parts, "diagram")?.title, keysFor(parts, undefined)?.title, keysFor([], "editor")]).toEqual(["Diagram keys", "Code keys", undefined]);
});

test("LOOK-R34 scripts: one filter row over the list and the output, one bar for the script on screen", () => {
  const src = (f: string) => sources.find((s) => s.file.endsWith(`components/${f}`))!.text;
  expect(hits(/<FilterRow/g)(src("scripts/ScriptsConsole.tsx"))).toBe(1);
  // the output's: one or the other, while its script runs in a terminal or not
  expect(hits(/<FilterRow/g)(src("output/StructuredLog.tsx"))).toBe(2);
  expect(hits(/className="pv-scripts__bar"/g)(src("scripts/ScriptsConsole.tsx"))).toBe(1);
  expect(src("scripts/ScriptsConsole.tsx")).toContain("portTaken(");
});

test("LOOK-R35 only what you write is in a bubble, and the message box is one frame", () => {
  const src = (f: string) => sources.find((s) => s.file.endsWith(`components/agent/${f}`))!.text;
  const answer = src("Markdown.tsx").match(/export const Answer[\s\S]*?\n}\);\n/)![0];
  expect(answer).toContain('className="pv-ai-answer"');
  expect(src("ConversationParts.tsx")).not.toMatch(/Avatar/);
});

test("LOOK-R36 every dialog has the one frame, and nothing floats over what it shows", () => {
  const modal = sources.find((s) => s.file.endsWith("components/Modal.tsx"))!.text;
  expect(modal.indexOf("<Dialog.Title")).toBeLessThan(modal.indexOf("<Dialog.Description"));
  expect(modal.indexOf("<Dialog.Description")).toBeLessThan(modal.indexOf("{headerActions}"));
  expect(modal).toContain('borderBottomWidth="1px"');
  // the frame is the design system's alone
  expect(count(viewer, hits(/Dialog\.(?:Header|Content)\b/g))).toEqual({});
  const css = sources.find((s) => s.file.endsWith("git/git.css"))!.text;
  expect(css.match(/\.pv-allch__tools \{[^}]*\}/)![0]).not.toMatch(/position/);
  const commit = sources.find((s) => s.file.endsWith("git/CommitDialog.tsx"))!.text;
  expect(commit.indexOf('data-action="commit"')).toBeLessThan(commit.indexOf('data-action="commit-push"'));
});

test("IDE-86 what stands on the code's ground is in the code's font", () => {
  // a CSS rule, and a style object or an element's props on one line, that takes the ground and the app's `mono`
  const rules = (text: string) => [...text.matchAll(/\{([^{}]*)\}/g)].filter((m) => /syntax-bg|--pv-ed-bg/.test(m[1]!) && m[1]!.includes("fonts-mono")).length;
  const props = (text: string) => text.split("\n").filter((l) => /["']syntax\.bg["']/.test(l) && /fontFamily["']?\s*[:=]\s*["']mono["']/.test(l)).length;
  expect(count(viewer, (t) => rules(t) + props(t))).toEqual({});
  expect((system.token("fonts.code") as string).startsWith("var(--pv-code-font,")).toBe(true);
});

test("LOOK-R3 a transition takes one of the four durations", () => {
  // a variable's fallback isn't counted
  const bare = (text: string) => hits(/transition["']?\s*[:=]\s*[^;{}\n]*?(?<![\w.-])\d*\.?\d+m?s\b/g)(text.replace(/var\((--pv-[\w-]+),[^()]*\)/g, "var($1)"));
  expect(count(sources, bare)).toEqual({});
});

test("LOOK-R5 no turning arc beside the design system's Spinner", () => {
  expect(count(sources, hits(/border-?top-?color["']?\s*:\s*["']?transparent[^}]*animation/gi))).toEqual({});
  // Chakra's own is never handed on
  expect(sources.filter((s) => /import[^;]*\bSpinner\b[^;]*from "@chakra-ui/.test(s.text)).map((s) => s.file)).toEqual([]);
});

test("LOOK-R6 a shape with cut corners is never rounded too", () => {
  expect(count(sources, hits(/<[^<>]*\bpv-(?:cut|hex)\b[^<>]*\s(?:rounded|borderRadius)=|<[^<>]*\s(?:rounded|borderRadius)=[^<>]*\bpv-(?:cut|hex)\b/g))).toEqual({});
});

test("LOOK-R7 plain buttons and text fields take the theme's colours", () => {
  // every colour a button's recipe reads from its palette follows a token the themes set
  const value = (name: string) => String(system.tokens.allTokens.find((t) => t.name === `colors.${name}`)?.originalValue);
  for (const [part, from] of Object.entries({ fg: "fg", border: "border.emphasized", subtle: "bg.muted", muted: "bg.emphasized", solid: "fg", contrast: "bg", focusRing: "fg.subtle" })) expect([part, value(`gray.${part}`)]).toEqual([part, `{colors.${from}}`]);
  // without a `border` of its own a palette's outline button gets the grey one's
  for (const p of ["accent", "component"]) expect([p, value(`${p}.border`)]).toEqual([p, `{colors.${p}.emphasized}`]);
  // a text field has no ground of its own
  const fields = Object.entries(system._config.globalCss ?? {}).filter(([selector]) => /^input:not\(.*\), textarea$/.test(selector));
  expect(fields.map(([, css]) => css)).toEqual([{ backgroundColor: "transparent" }]);
});

test("LOOK-R8 a view kept under another is see-through as well as hidden", async () => {
  const app = await Bun.file(join(packages, "viewer/src/App.tsx")).text();
  expect(app).toContain('const OUT_OF_SIGHT = { visibility: "hidden", opacity: 0 } as const;');
  // the main column and the five views drawn over it; none hidden in another way
  expect(app.match(/OUT_OF_SIGHT\b(?! =)/g)).toHaveLength(6);
  expect(app.match(/visibility: "hidden"/g)).toHaveLength(1);
});

test("LOOK-R9 the columns left of the code keep their width while a file scrolls", () => {
  // a column marked on some lines only takes its width from `roomWhile`; the others have a fixed one
  // (measured in the browser by e2e/codeGutter.ts)
  const fixed = { "cm-pvBpGutter": 'width: "14px"', "cm-pvDiffGutter": 'width: "7px"', "cm-pvBlameGutter": 'width: "calc(160px' };
  const found: string[] = [];
  for (const { file, text } of viewer) {
    for (const [, name, rest] of text.matchAll(/\bgutter\(\{\s*class: "([\w-]+)",([\s\S]*?)\n\s*domEventHandlers/g)) {
      found.push(name!);
      const width = fixed[name as keyof typeof fixed];
      expect(`${name}: ${width ? text.includes(width) : rest!.includes("...roomWhile(")}`, file).toBe(`${name}: true`);
    }
  }
  expect(found.sort()).toEqual(["cm-pvBlameGutter", "cm-pvBpGutter", "cm-pvCovGutter", "cm-pvDiffGutter", "cm-pvRiskGutter", "cm-pvTestGutter"]);
  // the fold arrows, open and folded
  const folds = viewer.find((s) => s.file.endsWith("lib/foldMarks.ts"))!.text;
  expect(folds).toMatch(/"\.cm-pvFold": \{[^}]*\bwidth: "1\.4em"/);
});

test("LOOK-R10 the side panel has a title like the left one, and the chats look like a file's views", () => {
  const text = (file: string) => sources.find((s) => s.file === file)!.text;
  // the chats wear the file views' style, the design system's, and nothing of the cut tabs
  const chats = text("viewer/src/components/agent/Threads.tsx");
  expect(text("viewer/src/components/views/FileViewSwitch.tsx")).toContain('look="line"');
  expect(text("design-system/src/components/Toggles.tsx")).toContain('"pv-line"');
  expect(chats).toContain('className="pv-line"');
  expect(chats).not.toContain("pv-ttab");
  // a title over the view, as in the left panel: no tabs (Bart 2026-12-30)
  expect(text("viewer/src/components/SidebarTabs.tsx")).not.toContain('role="tab"');
  expect(text("viewer/src/components/SidebarTabs.tsx")).toContain("data-view-title");
});

test("LOOK-R11 the Call tree's switch looks like the file's views", () => {
  const text = (file: string) => sources.find((s) => s.file === file)!.text;
  expect(text("viewer/src/components/views/CallTreeView.tsx").match(/<SegmentedControl\s[^>]*look="line"/g)).toHaveLength(1);
  expect(text("viewer/src/components/views/CallTreeView.tsx").match(/<SegmentedControl\s/g)).toHaveLength(1);
  // (its height, line and place are measured in the browser by e2e/callTree.ts)
  expect(text("viewer/src/components/views/fileViewSwitch.css")).toMatch(/\.pv-calls__dir \{[^}]*align-self: stretch/);
});

/** The hue of an `oklch(L C H)` value; undefined for a grey or another way of writing. */
function hueOf(value: string): number | undefined {
  const m = /oklch\(\s*[\d.]+%?\s+([\d.]+)\s+([\d.]+)/.exec(value);
  return m && Number(m[1]) > 0.02 ? Number(m[2]) : undefined;
}
const blue = (value: string) => {
  const h = hueOf(value);
  return h !== undefined && h >= 240 && h <= 280;
};

test("DS-R2 no kind of element or relation is blue, in any palette", () => {
  expect(KIND_KEYS.filter((k) => KIND_HUES[k] >= 240 && KIND_HUES[k] <= 280)).toEqual([]);
  // the default palette is the theme's own tokens, light and dark
  const tokens = (group: string) => system.tokens.allTokens.filter((t) => t.name.startsWith(`colors.${group}.`)).map((t) => String(t.value));
  const paper = [...tokens("kind"), ...tokens("relation")];
  const others = Object.values(diagramPaletteCss).flatMap((vars) => Object.entries(vars).filter(([name]) => /-colors-(?:kind|relation)-/.test(name)).map(([, v]) => v));
  expect(paper.filter((v) => hueOf(v) !== undefined).length).toBeGreaterThan(20);
  expect(others.filter((v) => hueOf(v) !== undefined).length).toBeGreaterThan(60);
  expect([...paper, ...others].filter(blue)).toEqual([]);
  // and the check sees blue where it belongs
  expect(tokens("selection").filter(blue).length).toBeGreaterThan(4);
});

test("DS-R4 with reduced motion the four durations are zero", () => {
  expect(motionVarsReduced).toEqual(Object.fromEntries(Object.keys(MOTION).map((k) => [`--pv-dur-${k}`, "0ms"])));
  expect(Object.keys(MOTION)).toHaveLength(4);
  // and the theme sets them
  expect(sources.find((s) => s.file === "design-system/src/theme.ts")!.text).toContain("_motionReduce: motionVarsReduced");
});

// ── how it behaves ──────────────────────────────────────────────────────────────────────────────

test("IDE-2 nothing in the app offers another editor", () => {
  expect(count(viewer, hits(/\bOpen (?:it |this |the file )?in (?:your |an? |the )?(?:external |default )?(?:[Ee]ditor|VS ?Code|Cursor|WebStorm|Zed)\b|\b(?:vscode|cursor|zed):\/\//g))).toEqual({});
});

test("IDE-7 the app never opens the browser's own dialogs", () => {
  const named = hits(/\b(?:window|globalThis)\.(?:alert|confirm|prompt)\(/g);
  // `confirm()` without `window.` is the browser's unless the file has a function of that name
  const bare = (text: string) => ["alert", "confirm", "prompt"].reduce((n, f) => n + (new RegExp(`(?:function|const|let)\\s+${f}\\b|[{,]\\s*${f}\\b\\s*[,}:(]`).test(text) ? 0 : hits(new RegExp(`(?<![\\w.$])${f}\\(`, "g"))(text)), 0);
  expect(count(viewer, (t) => named(t) + bare(t))).toEqual({});
});

test("LOOK-R38 the flow editor's panel: the flow or what is selected, one setting on one line, a small number with − and +", () => {
  const src = (f: string) => sources.find((s) => s.file.endsWith(`loops/${f}`))!.text;
  const panel = src("FlowPanel.tsx");
  // one of them at a time: a role's form, several steps, one step, the flow
  expect(panel).toMatch(/asRole \? \([\s\S]*?\) : many \? \(\s*<Several[\s\S]*?\) : node \? \(\s*<StepForm[\s\S]*?\) : \([\s\S]*?<FlowForm[\s\S]*?<StepList/);
  for (const f of ["FlowPanel.tsx", "GoesTo.tsx", "FilesStep.tsx"]) {
    // a size limit is typed: it goes into the thousands
    expect([f, hits(/type="number"/g)(src(f))]).toEqual([f, f === "FilesStep.tsx" ? 1 : 0]);
    // every select looks like its value, at the line's right
    expect([f, hits(/<Select\b/g)(src(f))]).toEqual([f, hits(/<Select variant="plain" fit/g)(src(f))]);
  }
  expect(panel).toMatch(/<SettingLine label="Rounds per step"[^\n]*\n\s*<Stepper/);
  expect(src("GoesTo.tsx")).toMatch(/<SettingLine label="At most"[^\n]*\n\s*<Stepper/);
});

test("LOOK-R40 the flow editor's toolbar: the kinds of steps by name, then Save and Run; without room only the names go", () => {
  const src = (f: string) => sources.find((s) => s.file.endsWith(`loops/${f}`))!.text;
  const bar = src("FlowToolbar.tsx");
  expect([...bar.matchAll(/<Tool [^\n]*? name="([^"]+)"/g)].map((m) => m[1]!)).toEqual(["Start", "Step", "Group", "Check", "Checkpoint", "Do", "End", "Arrange"]);
  expect(bar.lastIndexOf("<Tool ")).toBeLessThan(bar.indexOf("onClick={onSave}"));
  expect(bar.indexOf("onClick={onSave}")).toBeLessThan(bar.indexOf("<SplitButton"));
  expect(bar).toContain('h="var(--pv-bar-h)"');
  expect(src("loops.css")).toMatch(/@container \(max-width: \d+px\) \{ \.pv-loop-bar__name \{ display: none; \} \}/);
});
