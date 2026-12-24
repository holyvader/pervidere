import { expect, test } from "bun:test";
import { join } from "node:path";
import { diagramPaletteCss, KIND_HUES, KIND_KEYS } from "../../design-system/src/diagramPalettes.ts";
import { MOTION, motionVarsReduced } from "../../design-system/src/motion.ts";
import { system } from "../../design-system/src/theme.ts";

/*
 * How the app looks and behaves, read from its source: the lines of viewer/src/.contracts and
 * design-system/src/.contracts that no other test proves. Where the code had exceptions when a rule was
 * written, they're counted per file (KNOWN). A new one fails the test, and so does a count that's too
 * high after a cleanup: lower it.
 */

/** Never called: it tells the Contracts view that this file is about all of the app's code, so a change there puts its result out of date. (Not for a .css file: the view follows imports of code only.) */
export const reads = () => import("../src/main.tsx");

const packages = join(import.meta.dir, "../..");
type Known = Record<string, number>;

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
function count(files: readonly { file: string; text: string }[], find: (text: string) => number, skip: readonly string[] = []): Known {
  return Object.fromEntries(files.filter((f) => !skip.includes(f.file)).map((f) => [f.file, find(f.text)] as const).filter(([, n]) => n));
}
const hits = (re: RegExp) => (text: string) => [...text.matchAll(re)].length;

// ── the look ────────────────────────────────────────────────────────────────────────────────────

/** Colours written as values. Not counted: a variable's fallback, a mask's black, a shadow's transparent black. */
function rawColours(text: string): number {
  const t = text
    .replace(/var\(--[\w-]+,\s*(?:#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?|oklch)\([^()]*\))\s*\)/g, "var()")
    .replace(/mask-image:[^;}]*/g, "")
    .replace(/rgba?\(\s*0[\s,]+0[\s,]+0\s*[/,][^)]*\)/g, "");
  return hits(/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b(?![\w-])|\b(?:rgba?|hsla?|oklch)\(\s*[\d.]/g)(t);
}
/** Files where a colour is what the code is about, not how it looks. */
const ABOUT_COLOURS = ["viewer/src/lib/codePreview.ts"];

test("LOOK-R1 a colour comes from the theme, but for the known ones", () => {
  expect(count(viewer, rawColours, ABOUT_COLOURS)).toEqual(KNOWN_COLOURS);
});

test("LOOK-R2 text follows the Text size setting, but for the diagram and the known ones", () => {
  const px = hits(/(?:font-size:\s*|fontSize["']?\s*[:=]\s*\{?["']?)\d+(?:\.\d+)?(?:px)?\b(?!\s*\*)|\bfont:\s*(?:\w+\s+)*\d+(?:\.\d+)?px/g);
  expect(count(viewer, px, ["viewer/src/components/canvas.css"])).toEqual(KNOWN_SIZES);
});

test("LOOK-R3 a transition takes one of the four durations, but for the known ones", () => {
  // a variable's fallback isn't counted
  const bare = (text: string) => hits(/transition["']?\s*[:=]\s*[^;{}\n]*?(?<![\w.-])\d*\.?\d+m?s\b/g)(text.replace(/var\((--pv-[\w-]+),[^()]*\)/g, "var($1)"));
  expect(count(sources, bare)).toEqual(KNOWN_DURATIONS);
});

test("LOOK-R5 no turning arc beside the design system's Spinner, but for the known ones", () => {
  expect(count(sources, hits(/border-?top-?color["']?\s*:\s*["']?transparent[^}]*animation/gi))).toEqual(KNOWN_ARCS);
  // Chakra's own is never handed on
  expect(sources.filter((s) => /import[^;]*\bSpinner\b[^;]*from "@chakra-ui/.test(s.text)).map((s) => s.file)).toEqual([]);
});

test("LOOK-R6 a shape with cut corners is never rounded too", () => {
  expect(count(sources, hits(/<[^<>]*\bpv-(?:cut|hex)\b[^<>]*\s(?:rounded|borderRadius)=|<[^<>]*\s(?:rounded|borderRadius)=[^<>]*\bpv-(?:cut|hex)\b/g))).toEqual({});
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

// ── exceptions from before the rules: only ever lower or remove a count ─────────────────────────

const KNOWN_COLOURS: Known = {
  "viewer/src/components/debug/debug.css": 11,
  "viewer/src/components/findBar.css": 3,
  "viewer/src/components/picker/picker.css": 1,
  "viewer/src/components/plugins/pluginView.css": 1,
  "viewer/src/components/views/preview.css": 2,
  "viewer/src/components/views/views.css": 2,
  "viewer/src/lib/breakpointGutter.ts": 12,
  "viewer/src/lib/editorThemes.ts": 2,
  "viewer/src/lib/pluginRules.ts": 1,
};
const KNOWN_SIZES: Known = {
  "viewer/src/components/agent/Markdown.tsx": 1,
  "viewer/src/components/agent/attachments.css": 1,
  "viewer/src/components/clone/clone.css": 2,
  "viewer/src/components/compare/baseCompare.css": 2,
  "viewer/src/components/coverage/coverage.css": 35,
  "viewer/src/components/errors/errorScreen.css": 4,
  "viewer/src/components/findBar.css": 2,
  "viewer/src/components/loops/loops.css": 9,
  "viewer/src/components/menus/ElementMenuTitle.tsx": 3,
  "viewer/src/components/output/output.css": 1,
  "viewer/src/components/picker/picker.css": 1,
  "viewer/src/components/plugins/pluginView.css": 5,
  "viewer/src/components/projects/projects.css": 1,
  "viewer/src/components/review/review.css": 3,
  "viewer/src/components/scripts/ScriptsConsole.tsx": 2,
  "viewer/src/components/settings/settings.css": 2,
  "viewer/src/components/tests/tests.css": 32,
  "viewer/src/components/views/codeView.css": 1,
  "viewer/src/components/views/markdownPreview.css": 6,
  "viewer/src/components/views/views.css": 3,
  "viewer/src/lib/codeMirror.ts": 3,
  "viewer/src/lib/contextActions.ts": 2,
  "viewer/src/lib/coverageGutter.ts": 2,
  "viewer/src/lib/editorPrefs.ts": 1,
  "viewer/src/lib/findPanel.css": 1,
  "viewer/src/lib/signatureHelp.ts": 1,
  "viewer/src/lib/testGutter.ts": 2,
};
const KNOWN_DURATIONS: Known = {
  "design-system/src/components/ProgressBar.tsx": 1,
  "viewer/src/components/agent/claudeLite.css": 3,
  "viewer/src/components/statusBar.css": 2,
  "viewer/src/components/views/endpoints.css": 1,
  "viewer/src/lib/codeMirror.ts": 1,
};
const KNOWN_ARCS: Known = {
  "viewer/src/components/tests/tests.css": 1,
  "viewer/src/lib/testGutter.ts": 1,
};
