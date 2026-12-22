import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * Settings → Editor: how the code reads (font, wrapping, tab width, the pinned header lines), when it
 * saves, and how files open (preview tabs, the tree following the open file). One setting,
 * `pervidere.editorPrefs`, holding only what differs from the defaults, so a later default reaches everyone
 * who never changed it.
 */

export type AutoSave = "off" | "delay" | "focus";

export interface EditorPrefs {
  /** The code's font size in px, before Text size scales it. */
  fontSize: number;
  /** A font installed on this computer, tried before the app's own; "" = the app's. */
  fontFamily: string;
  /** Long lines wrap at the editor's edge. */
  wrap: boolean;
  /** Spaces a tab takes; 0 = as the project's formatter says. */
  tabSize: number;
  /** Unsaved changes written by themselves: after a pause in typing, or when the editor loses the focus. */
  autoSave: AutoSave;
  /** The enclosing declaration's first line pinned on top while scrolling. */
  stickyScroll: boolean;
  /** A click in a list opens the file in one tab reused by the next click. */
  previewTabs: boolean;
  /** The tree and the details show the file in the editor, however it was opened. */
  followFile: boolean;
}

export const DEFAULT_EDITOR_PREFS: EditorPrefs = { fontSize: 12.5, fontFamily: "", wrap: false, tabSize: 0, autoSave: "off", stickyScroll: true, previewTabs: true, followFile: true };
export const FONT_SIZE = { min: 9, max: 24 };
export const TAB_SIZES = [0, 2, 4, 8];
const KEY = "pervidere.editorPrefs";

/** The saved settings with every field in range (written by hand, by another version). */
export function cleanPrefs(saved: unknown): EditorPrefs {
  const s = (saved && typeof saved === "object" ? saved : {}) as Record<string, unknown>;
  const d = DEFAULT_EDITOR_PREFS;
  const bool = (k: "wrap" | "stickyScroll" | "previewTabs" | "followFile") => (typeof s[k] === "boolean" ? (s[k] as boolean) : d[k]);
  return {
    fontSize: typeof s.fontSize === "number" && s.fontSize >= FONT_SIZE.min && s.fontSize <= FONT_SIZE.max ? s.fontSize : d.fontSize,
    fontFamily: typeof s.fontFamily === "string" ? cleanFont(s.fontFamily) : d.fontFamily,
    wrap: bool("wrap"),
    tabSize: TAB_SIZES.includes(s.tabSize as number) ? (s.tabSize as number) : d.tabSize,
    autoSave: s.autoSave === "delay" || s.autoSave === "focus" ? s.autoSave : "off",
    stickyScroll: bool("stickyScroll"),
    previewTabs: bool("previewTabs"),
    followFile: bool("followFile"),
  };
}

/** A font family as typed, without what would end the CSS value it's put in. */
export const cleanFont = (name: string) => name.replace(/[;{}<>\\"'()]/g, "").slice(0, 80);

export const useEditorPrefs = create<EditorPrefs>(() => cleanPrefs(readSetting<unknown>(KEY, null)));
export const editorPrefs = useEditorPrefs.getState;

export function setEditorPrefs(change: Partial<EditorPrefs>) {
  const next = cleanPrefs({ ...editorPrefs(), ...change });
  useEditorPrefs.setState(next);
  const own = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== DEFAULT_EDITOR_PREFS[k as keyof EditorPrefs]));
  writeSetting(KEY, Object.keys(own).length ? own : undefined);
}

/** The code's font size and family as CSS variables, read by the editor's theme (codeMirror.ts). */
function paint(p: EditorPrefs) {
  if (typeof document === "undefined") return;
  const root = document.documentElement.style;
  root.setProperty("--pv-code-size", `${p.fontSize}px`);
  const family = p.fontFamily.trim();
  if (family) root.setProperty("--pv-code-font", `${family.split(",").map((f) => `"${f.trim()}"`).join(", ")}, var(--chakra-fonts-mono)`);
  else root.removeProperty("--pv-code-font");
}
paint(editorPrefs());
useEditorPrefs.subscribe(paint);
