import { alikeCodeColors, type AppTheme, ensureContrast, isOptionalColorKey, isShape, newThemeId, readChecks, solidHex, THEME_COLOR_FIELDS, THEME_COLOR_KEYS, type ThemeColors, type ThemeShape } from "./appThemes.ts";
import { contrast, isDark, mix } from "./color.ts";

/*
 * A theme from an assistant's answer (IDE-209, IDE-210): the answer is data, and only a name, a shape and
 * plain hex colours the theme format has are ever read from it. What can't be read is told, so it can be asked again
 * once; what still can't is moved until it reads. The words sent to the assistant are the scanner's
 * (themeDraft.ts); the colours' names and what they are for come from here.
 */

/** Every colour of a theme as an assistant is told it. */
export const themeColourList = (): string[] =>
  THEME_COLOR_FIELDS.map((f) => `${f.key}: ${f.label} (${f.group}${(THEME_COLOR_KEYS as readonly string[]).includes(f.key) ? ", required" : ""})`);

/** What makes one theme another: `undefined` for a colour that goes back to its default. */
export interface ThemePatch {
  label?: string;
  shape?: ThemeShape;
  colors: Partial<Record<keyof ThemeColors, string | undefined>>;
}

export interface ThemeAnswer {
  /** The theme, readable as far as it can be made so; none: the answer can't be used. */
  theme?: AppTheme;
  /** What is wrong, in words for the assistant. */
  problems: string[];
  /** The labels of the colours that were moved to be read. */
  moved: string[];
}

const labelOf = (key: string) => THEME_COLOR_FIELDS.find((f) => f.key === key)?.label ?? key;

/**
 * `answer` (parsed JSON) as a theme: a new one, or `from` with what the answer changes. Colours `from` had
 * and the answer leaves alone are never touched, nor told about, however they read.
 */
export function readThemeAnswer(answer: unknown, from?: AppTheme): ThemeAnswer {
  const problems: string[] = [];
  const given = answer && typeof answer === "object" && !Array.isArray(answer) ? (answer as Record<string, unknown>) : undefined;
  const list = given?.colors && typeof given.colors === "object" && !Array.isArray(given.colors) ? (given.colors as Record<string, unknown>) : undefined;
  if (!given || (!list && !(from && (given.label !== undefined || given.shape !== undefined)))) return { problems: ['The answer should be one JSON object with "colors", and nothing else'], moved: [] };
  const colors: Partial<ThemeColors> = { ...from?.colors };
  for (const { key } of THEME_COLOR_FIELDS) {
    const v = list && Object.hasOwn(list, key) ? list[key] : undefined;
    if (v === undefined) continue;
    const hex = solidHex(v);
    if (hex) colors[key] = hex;
    else if (v === null && isOptionalColorKey(key)) delete colors[key];
    else problems.push(`"${key}" should be a colour written as #rrggbb`);
  }
  const missing = THEME_COLOR_KEYS.filter((k) => !colors[k]);
  if (missing.length) return { problems: [...problems, `These colours are required and missing: ${missing.join(", ")}`], moved: [] };
  const made = colors as ThemeColors;
  const touched = (...keys: (keyof ThemeColors)[]) => !from || keys.some((k) => made[k] !== from.colors[k]);
  for (const c of readChecks(made)) {
    const r = contrast(made[c.fg]!, made[c.bg]!);
    if (r < c.min && touched(c.fg, c.bg)) problems.push(`"${c.fg}" can't be read on "${c.bg}": the contrast is ${r.toFixed(1)} : 1 and has to be at least ${c.min} : 1`);
  }
  for (const [a, b] of alikeCodeColors(made)) if (touched(a, b)) problems.push(`"${a}" and "${b}" look the same: make them easy to tell apart`);

  const moved = makeReadable(made, touched);
  const words = typeof given.label === "string" ? given.label.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, 40).trim() : "";
  const shape = isShape(given.shape) ? given.shape : from?.shape;
  return {
    theme: { id: from?.id ?? newThemeId(), label: words || from?.label || "My theme", mode: isDark(made.background) ? "dark" : "light", colors: made, ...(shape ? { shape } : {}) },
    problems,
    moved: moved.map(labelOf),
  };
}

/** Moves the colours that can't be read, as little as it takes; gives which. */
function makeReadable(colors: ThemeColors, touched: (...keys: (keyof ThemeColors)[]) => boolean): (keyof ThemeColors)[] {
  const moved = new Set<keyof ThemeColors>();
  const put = (key: keyof ThemeColors, hex: string) => {
    if (hex === colors[key]) return;
    colors[key] = hex;
    moved.add(key);
  };
  // the text first: it reads on the panels and on the toolbar, and the rest is moved towards it
  const grounds = [colors.background, colors.sidebar];
  const reads = (hex: string) => grounds.every((g) => contrast(hex, g) >= 4.5);
  if (!reads(colors.text) && touched("text", "background", "sidebar")) {
    const ends = isDark(colors.background) ? ["#ffffff", "#000000"] : ["#000000", "#ffffff"];
    const steps = ends.flatMap((end) => Array.from({ length: 20 }, (_, i) => mix(colors.text, end, (i + 1) / 20)));
    const found = steps.find(reads);
    if (found) put("text", found);
  }
  for (const c of readChecks(colors)) {
    if (c.fg === "text" || !touched(c.fg, c.bg)) continue;
    const ground = colors[c.bg]!;
    const towards = contrast(colors.text, ground) >= c.min ? colors.text : contrast("#ffffff", ground) > contrast("#000000", ground) ? "#ffffff" : "#000000";
    put(c.fg, ensureContrast(colors[c.fg]!, ground, c.min, towards));
  }
  if (colors.issueHeader && touched("issueHeader", "text") && contrast(colors.text, colors.background) >= 4.5) put("issueHeader", ensureContrast(colors.issueHeader, colors.text, 4.5, colors.background));
  return [...moved];
}

/** What `to` has that `from` hasn't. */
export function themePatch(from: AppTheme, to: AppTheme): ThemePatch {
  const colors: ThemePatch["colors"] = {};
  for (const { key } of THEME_COLOR_FIELDS) if (from.colors[key] !== to.colors[key]) colors[key] = to.colors[key];
  return { colors, ...(from.label !== to.label ? { label: to.label } : {}), ...(to.shape && from.shape !== to.shape ? { shape: to.shape } : {}) };
}

/** A theme with a patch on top. */
export function changeTheme(theme: AppTheme, p: ThemePatch): AppTheme {
  const colors: Partial<ThemeColors> = { ...theme.colors };
  for (const [k, v] of Object.entries(p.colors) as [keyof ThemeColors, string | undefined][]) {
    if (v === undefined) delete colors[k];
    else colors[k] = v;
  }
  return { ...theme, ...(p.label !== undefined ? { label: p.label } : {}), ...(p.shape ? { shape: p.shape } : {}), colors: colors as ThemeColors };
}

/** Takes back what turned `before` into `after`; what was changed again since stays. */
export function undoPatch(now: AppTheme, before: AppTheme, after: AppTheme): ThemePatch {
  const p = themePatch(after, before);
  for (const k of Object.keys(p.colors) as (keyof ThemeColors)[]) if (now.colors[k] !== after.colors[k]) delete p.colors[k];
  if (now.label !== after.label) delete p.label;
  // no shape said is the default one
  if ((now.shape ?? "cut") !== (after.shape ?? "cut")) delete p.shape;
  else if ((before.shape ?? "cut") !== (after.shape ?? "cut")) p.shape = before.shape ?? "cut";
  return p;
}
