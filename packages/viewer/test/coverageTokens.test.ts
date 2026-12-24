import { describe, expect, test } from "bun:test";
import * as color from "../../design-system/src/color.ts";
import * as themes from "../../design-system/src/appThemes.ts";
import { PALETTE_SURFACES, diagramPaletteCss } from "../../design-system/src/diagramPalettes.ts";
import { COVERAGE_DELTA_TONES, COVERAGE_TONES, DIFF_TONES } from "../../design-system/src/statusTones.ts";

// Coverage colours (design D1, review A39): the hue rule, colour-vision distance, WCAG on every
// built-in theme's panels and on the four diagram palettes.

type Rgb = [number, number, number];
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linear = (hex: string): Rgb => (color.parseHex(hex)!.map((v) => lin(v / 255)) as Rgb);
const mul = (m: number[][], v: Rgb): Rgb => m.map((r) => Math.min(1, Math.max(0, r[0]! * v[0] + r[1]! * v[1] + r[2]! * v[2]))) as Rgb;
function oklab([r, g, b]: Rgb): Rgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
// Machado, Oliveira & Fernandes 2009, severity 1.0
const VISION: Record<string, number[][] | null> = {
  normal: null,
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
const distance = (a: string, b: string, m: number[][] | null) => {
  const [x, y] = [a, b].map((h) => oklab(m ? mul(m, linear(h)) : linear(h)));
  return Math.hypot(x![0] - y![0], x![1] - y![1], x![2] - y![2]);
};
const hex = ([l, c, h]: readonly [number, number, number]) => color.oklch(l, c, h);
const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

describe("coverage colours (D1, A39)", () => {
  test("hues stay away from the diff's green, amber and red (±15°) and out of the selection blues", () => {
    const diffHues = [DIFF_TONES.added.fg[0][2], 85, DIFF_TONES.removed.fg[0][2]];
    for (const tones of Object.values(COVERAGE_TONES))
      for (const st of ["covered", "missed"] as const) {
        const h = tones[st].solid[2];
        for (const d of diffHues) expect(hueGap(h, d)).toBeGreaterThan(15);
        expect(h >= 240 && h <= 280).toBe(false);
      }
  });

  test("DS-R3 covered and not covered stay apart in every colour vision (OKLab ≥ 0.08), in every built-in theme", () => {
    for (const t of themes.BUILT_IN_THEMES) {
      const d = themes.coverageDefaults(t);
      for (const [v, m] of Object.entries(VISION)) {
        const at = `${t.id} ${v}`;
        expect([at, distance(d.coverageCovered, d.coverageMissed, m) >= 0.08]).toEqual([at, true]);
      }
    }
  });

  test("DS-R1 marks ≥ 3 : 1 on bg, card.bg and canvas.bg; text ≥ 4.5 : 1 on its tint and on the panel", () => {
    for (const t of themes.BUILT_IN_THEMES) {
      const tok = themes.themeTokens(t);
      const tones = themes.coverageTones(t);
      for (const st of ["covered", "missed"] as const) {
        const solid = hex(tones[st].solid);
        for (const ground of ["bg", "card.bg", "canvas.bg"]) {
          const at = `${t.id} ${st} on ${ground}`;
          expect([at, color.contrast(solid, tok[ground]!) >= 3]).toEqual([at, true]);
        }
        const at = `${t.id} ${st}.fg`;
        expect([at, color.contrast(hex(tones[st].fg), hex(tones[st].subtle)) >= 4.5]).toEqual([at, true]);
        expect([at, color.contrast(t.colors.text, hex(tones[st].subtle)) >= 4.5]).toEqual([at, true]);
      }
      // not measured: the import grey ≥ 3 : 1 isn't asked (it is the quiet one), but it must show
      expect(color.contrast(themes.coverageDefaults(t).coverageNone, tok.bg!)).toBeGreaterThan(1.5);
    }
  });

  test("the diagram palettes: marks ≥ 3 : 1 on their canvas and cards in both modes (Graphite's light cards take the dark marks)", () => {
    for (const [id, p] of Object.entries(PALETTE_SURFACES))
      for (const side of [0, 1] as const) {
        const mode = side ? COVERAGE_TONES.dark : COVERAGE_TONES.light;
        const onCard = side === 0 && p.darkCardsInLight ? COVERAGE_TONES.dark : mode;
        for (const st of ["covered", "missed"] as const) {
          const at = `${id} ${side ? "dark" : "light"} ${st}`;
          expect([at, "canvas", color.contrast(hex(mode[st].solid), p.canvas[side]) >= 3]).toEqual([at, "canvas", true]);
          const solid = st === "missed" && p.cardMissed ? p.cardMissed : onCard[st].solid;
          expect([at, "card", color.contrast(hex(solid), p.card[side]) >= 3]).toEqual([at, "card", true]);
          expect([at, "apart", distance(hex(onCard.covered.solid), hex(st === "missed" ? solid : onCard.missed.solid), VISION.deutan!) >= 0.08]).toEqual([at, "apart", true]);
          expect([at, "fg", color.contrast(hex(onCard[st].fg), hex(onCard[st].subtle)) >= 4.5]).toEqual([at, "fg", true]);
        }
      }
  });

  test("the editor's defaults are D1's values; high contrast has its own; built-ins other than those write nothing", () => {
    const paper = themes.BUILT_IN_THEMES.find((x) => x.id === "paper")!;
    const graphite = themes.BUILT_IN_THEMES.find((x) => x.id === "graphite")!;
    const ink = themes.BUILT_IN_THEMES.find((x) => x.id === "ink")!;
    expect(themes.coverageDefaults(paper)).toEqual({ coverageCovered: color.oklch(0.56, 0.1, 185), coverageMissed: color.oklch(0.44, 0.19, 340), coveragePartial: color.oklch(0.44, 0.19, 340), coverageNone: "#8a877f" });
    expect(themes.coverageDefaults(graphite).coverageCovered).toBe(color.oklch(0.82, 0.11, 185));
    expect(themes.coverageDefaults(ink).coverageMissed).toBe(color.oklch(0.36, 0.18, 340));
    expect(themes.coverageTokens(paper)).toEqual({});
    expect(themes.coverageTokens(graphite)).toEqual({});
    expect(themes.coverageTokens(ink)["coverage.covered.solid"]).toBe(color.oklch(0.5, 0.1, 185));
    expect(themes.optionalDefaults(paper).coverageNone).toBe("#8a877f");
  });

  test("a seed: solid as picked, a tint, fg that reads on the tint; partly follows not covered until it has its own", () => {
    const base = themes.BUILT_IN_THEMES.find((x) => x.id === "paper")!;
    const t = { ...base, id: "custom", colors: { ...base.colors, coverageMissed: "#ffaacc" } };
    const tok = themes.coverageTokens(t);
    expect(tok["coverage.missed.solid"]).toBe("#ffaacc");
    expect(color.contrast(tok["coverage.missed.fg"]!, tok["coverage.missed.subtle"]!)).toBeGreaterThanOrEqual(4.5);
    expect(tok["coverage.partial.solid"]).toBe("#ffaacc");
    const own = themes.coverageTokens({ ...t, colors: { ...t.colors, coveragePartial: "#aa8800", coverageNone: "#777777" } });
    expect(own["coverage.partial.solid"]).toBe("#aa8800");
    expect(own["coverage.none.solid"]).toBe("#777777");
    expect(own["coverage.covered.solid"]).toBeUndefined();
  });
});

describe("palette overrides reach the lens (code review S5)", () => {
  test("N3: palettes declare their variables again in every nested Chakra token scope (React Flow's root is .dark / .light)", async () => {
    const { diagramPaletteStyle } = await import("../../design-system/src/diagramPalettes.ts");
    const text = diagramPaletteStyle();
    expect(text).toContain('html[data-palette="graphite"], html[data-palette="graphite"] :is(.light, .dark, .chakra-theme) {');
    expect(text).toContain('html.dark[data-palette="tinted"], html.dark[data-palette="tinted"] :is(.light, .dark, .chakra-theme) {');
    // the card rules stay on the cards
    expect(text).toContain('html[data-palette="graphite"] .pv-card {');
  });
  test("every element a palette sets coverage colours on re-declares the --cov-* aliases (a var() alias resolves where it is declared)", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { diagramPaletteCss } = await import("../../design-system/src/diagramPalettes.ts");
    const css = readFileSync(join(import.meta.dir, "../src/components/coverage/coverage.css"), "utf8");
    const head = /([^{}]+)\{[^}]*--cov-missed:/.exec(css)![1]!.replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = head.split(",").map((x) => x.trim());
    const scoped = Object.entries(diagramPaletteCss)
      .filter(([sel, vars]) => sel.includes(" ") && Object.keys(vars).some((k) => k.includes("coverage")))
      .map(([sel]) => sel.split(" ").pop()!);
    expect(scoped).toContain(".pv-card");
    for (const sel of scoped) expect(selectors).toContain(sel);
  });

  test("R1: Graphite's cards honour a custom theme's coverage seeds (the palette's tones only when the theme sets none)", () => {
    const v = (k: string) => `--chakra-colors-${k.replace(/\./g, "-")}`;
    for (const sel of ['html[data-palette="graphite"] .pv-card', 'html.dark[data-palette="graphite"] .pv-card']) {
      const card = diagramPaletteCss[sel]!;
      for (const st of ["covered", "missed", "partial"]) {
        const solid = card[v(`coverage.${st}.solid`)];
        // the card's tone reads the theme's card-scoped variable first, the palette's tone as the fallback
        if (solid !== undefined) expect([sel, st, solid.startsWith(`var(${v(`card-coverage.${st}.solid`)},`)]).toEqual([sel, st, true]);
      }
      expect(card[v("coverage.missed.solid")]).toBeDefined();
    }
    for (const mode of ["light", "dark"] as const) {
      const base = themes.BUILT_IN_THEMES.find((x) => x.mode === mode && !x.exact)!;
      const t = { ...base, id: "custom", colors: { ...base.colors, coverageCovered: "#ff8800", coverageMissed: "#3311aa" } };
      const tok = themes.coverageTokens(t);
      const bg = mode === "light" ? "#323943" : "#3A414C";
      // a seed that already reads on the slate card stays as picked; a dark one is lightened to 3 : 1
      expect(tok["card-coverage.covered.solid"]).toBe("#ff8800");
      expect(color.contrast(tok["card-coverage.missed.solid"]!, bg)).toBeGreaterThanOrEqual(3);
      expect(color.contrast(tok["card-coverage.missed.fg"]!, tok["card-coverage.missed.subtle"]!)).toBeGreaterThanOrEqual(4.5);
      expect(tok["card-coverage.partial.solid"]).toBe(tok["card-coverage.missed.solid"]);
      // no seed: nothing card-scoped, so the palette's own tone shows
      expect(Object.keys(themes.coverageTokens(base)).filter((k) => k.startsWith("card-"))).toEqual([]);
    }
  });
});

describe("gained / lost colours (F18)", () => {
  test("hues: away from the diff (±15°), the selection blues and the lens's teal and magenta", () => {
    const taken = [DIFF_TONES.added.fg[0][2], 85, DIFF_TONES.removed.fg[0][2], COVERAGE_TONES.light.covered.solid[2], COVERAGE_TONES.light.missed.solid[2]];
    for (const tones of Object.values(COVERAGE_DELTA_TONES))
      for (const st of ["gained", "lost"] as const)
        for (const part of ["solid", "subtle", "fg"] as const) {
          const h = tones[st][part][2];
          for (const d of taken) expect([st, part, d, hueGap(h, d) > 15]).toEqual([st, part, d, true]);
          expect(h >= 240 && h <= 280).toBe(false);
        }
  });
  test("DS-R3 gained and lost stay apart in every colour vision (OKLab ≥ 0.08), in every built-in theme", () => {
    for (const t of themes.BUILT_IN_THEMES) {
      const d = themes.deltaDefaults(t);
      for (const [v, m] of Object.entries(VISION)) expect([t.id, v, distance(d.coverageGained, d.coverageLost, m) >= 0.08]).toEqual([t.id, v, true]);
    }
  });
  test("marks ≥ 3 : 1 on bg, card.bg and canvas.bg of every built-in theme; arrows (fg) ≥ 4.5 : 1 on their tint and on the panel; text reads on the tint", () => {
    for (const t of themes.BUILT_IN_THEMES) {
      const tok = themes.themeTokens(t);
      const tones = COVERAGE_DELTA_TONES[t.mode];
      for (const st of ["gained", "lost"] as const) {
        for (const ground of ["bg", "card.bg", "canvas.bg"]) expect([t.id, st, ground, color.contrast(hex(tones[st].solid), tok[ground]!) >= 3]).toEqual([t.id, st, ground, true]);
        expect([t.id, st, "fg/subtle", color.contrast(hex(tones[st].fg), hex(tones[st].subtle)) >= 4.5]).toEqual([t.id, st, "fg/subtle", true]);
        expect([t.id, st, "fg/bg", color.contrast(hex(tones[st].fg), tok.bg!) >= 4.5]).toEqual([t.id, st, "fg/bg", true]);
        expect([t.id, st, "text/subtle", color.contrast(t.colors.text, hex(tones[st].subtle)) >= 4.5]).toEqual([t.id, st, "text/subtle", true]);
      }
    }
  });
  test("the editor's defaults are the tones as hex; a seed writes solid as picked, a tint, and fg that reads on both", () => {
    const paper = themes.BUILT_IN_THEMES.find((x) => x.id === "paper")!;
    const graphite = themes.BUILT_IN_THEMES.find((x) => x.id === "graphite")!;
    expect(themes.deltaDefaults(paper)).toEqual({ coverageGained: color.oklch(0.52, 0.13, 225), coverageLost: color.oklch(0.58, 0.15, 50) });
    expect(themes.deltaDefaults(graphite).coverageGained).toBe(color.oklch(0.76, 0.12, 225));
    expect(themes.optionalDefaults(paper).coverageLost).toBe(color.oklch(0.58, 0.15, 50));
    expect(themes.deltaTokens(paper)).toEqual({});
    const t = { ...paper, id: "custom", exact: false, builtIn: false, colors: { ...paper.colors, coverageGained: "#99ddff", coverageLost: "#552200" } };
    const tok = themes.deltaTokens(t);
    expect(tok["coverage.gained.solid"]).toBe("#99ddff");
    expect(tok["coverage.lost.solid"]).toBe("#552200");
    for (const st of ["gained", "lost"]) {
      expect(color.contrast(tok[`coverage.${st}.fg`]!, tok[`coverage.${st}.subtle`]!)).toBeGreaterThanOrEqual(4.5);
      expect(color.contrast(tok[`coverage.${st}.fg`]!, paper.colors.background)).toBeGreaterThanOrEqual(4.5);
    }
    // the variables reach the page through the theme's CSS
    expect(themes.themeVariables(t)["--chakra-colors-coverage-gained-solid"]).toBe("#99ddff");
  });
});
