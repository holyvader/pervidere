import type { SelectOption } from "@pervidere/design-system";
import { create } from "zustand";
import { cleanFont } from "./editorPrefs.ts";

/*
 * The fonts Settings › Editor › Code font offers (contract IDE-86): every family installed on this computer, from the
 * browser's Local Font Access. The desktop app grants it (`local-fonts` in main.cjs); a browser asks first, and
 * only when the user wants the whole list. Without it, the code fonts people usually have are looked for by measuring.
 */

export interface CodeFonts {
  /** Every letter as wide as the next: made for code. */
  mono: string[];
  other: string[];
  /** Whether `mono` and `other` are all there is: `ask` = the browser wants the user's yes first. */
  access: "all" | "ask" | "none";
}

/** Looked for one by one when the computer's list can't be read. */
export const KNOWN_CODE_FONTS = [
  "Andale Mono", "Cascadia Code", "Cascadia Mono", "Consolas", "Courier New", "DejaVu Sans Mono", "Fira Code", "Fira Mono", "Geist Mono", "Hack", "IBM Plex Mono", "Inconsolata", "Iosevka",
  "JetBrains Mono", "Liberation Mono", "Menlo", "Monaco", "Monaspace Neon", "MonoLisa", "Noto Sans Mono", "PT Mono", "Roboto Mono", "SF Mono", "Source Code Pro", "Space Mono", "Ubuntu Mono", "Victor Mono",
];

/** The select's last entry in a browser that asks first. */
export const ASK_FOR_ALL = "\0all";

type Measure = (family: string, text: string) => number;

/** Whether narrow and wide letters take the same room. A missing font is drawn in the fallback, which isn't fixed-width. */
export function isFixedWidth(family: string, measure: Measure): boolean {
  const w = measure(family, "iiii");
  return w > 0 && ["MMMM", "0000", "...."].every((t) => Math.abs(measure(family, t) - w) < 0.1);
}

/** Families as the select lists them: each once, by name, without the system's hidden ones and names the setting can't hold. */
export const fontFamilies = (names: string[]) =>
  [...new Set(names)].filter((n) => n && !n.startsWith(".") && !n.includes(",") && cleanFont(n) === n).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

/** The select's options: the app's font, the code fonts, the others. A font set earlier that isn't listed stays, so it isn't lost by looking. */
export function codeFontOptions(value: string, fonts: CodeFonts | null): SelectOption[] {
  const listed = !value || !!fonts && (fonts.mono.includes(value) || fonts.other.includes(value));
  const missing = fonts?.access === "all" && !value.includes(",");
  return [
    { value: "", label: "The app's (JetBrains Mono)" },
    ...(listed ? [] : [{ value, label: missing ? `${value} (not installed)` : value }]),
    ...(fonts?.mono ?? []).map((f) => ({ value: f, label: f, group: "Code fonts" })),
    ...(fonts?.other ?? []).map((f) => ({ value: f, label: f, group: "Other fonts" })),
    ...(fonts?.access === "ask" ? [{ value: ASK_FOR_ALL, label: "Show every installed font…", group: "More" }] : []),
  ];
}

export const useCodeFonts = create<{ fonts: CodeFonts | null }>(() => ({ fonts: null }));

const fixedWidth = new Map<string, boolean>();
let canvas: CanvasRenderingContext2D | null = null;
const measure: Measure = (family, text) => {
  canvas ??= document.createElement("canvas").getContext("2d");
  if (!canvas) return 0;
  canvas.font = `100px "${family}", serif`;
  return canvas.measureText(text).width;
};

/** Which of them are fixed-width, a few at a time: measuring loads each font, and a computer has hundreds. */
async function fixedOf(families: string[]): Promise<string[]> {
  let start = performance.now();
  for (const f of families) {
    if (fixedWidth.has(f)) continue;
    if (performance.now() - start > 12) {
      await new Promise((r) => setTimeout(r));
      start = performance.now();
    }
    fixedWidth.set(f, isFixedWidth(f, measure));
  }
  return families.filter((f) => fixedWidth.get(f));
}

type LocalFonts = { queryLocalFonts?: () => Promise<{ family: string }[]> };

async function access(): Promise<PermissionState> {
  if (!(window as LocalFonts).queryLocalFonts) return "denied";
  return navigator.permissions.query({ name: "local-fonts" as PermissionName }).then((p) => p.state, () => "denied" as const);
}

/** Reads the fonts again (one may have been installed since). `ask`: the user wants them all, so the browser may put its question. */
export async function readCodeFonts(ask = false): Promise<void> {
  const state = await access();
  if (state === "granted" || (ask && state === "prompt")) {
    const all = fontFamilies(await (window as LocalFonts).queryLocalFonts!().then((l) => l.map((f) => f.family), () => []));
    // refused: an empty list, not an error
    if (all.length) {
      const mono = await fixedOf(all);
      const is = new Set(mono);
      return useCodeFonts.setState({ fonts: { mono, other: all.filter((f) => !is.has(f)), access: "all" } });
    }
  }
  const left = ask ? await access() : state;
  // not remembered as missing: a known font can be installed later
  const mono = KNOWN_CODE_FONTS.filter((f) => isFixedWidth(f, measure));
  useCodeFonts.setState({ fonts: { mono, other: [], access: left === "prompt" ? "ask" : "none" } });
}
