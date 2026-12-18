/**
 * Warnings: what went wrong in the background that the user didn't ask to see at once (the project's
 * formatter or linter failing on a file: "Prettier couldn't format payments.json"). They don't
 * interrupt as a notice over the canvas: the status bar's ⚠ chip counts them and its dropdown lists
 * them with their details (Bart, 2026-12-18). The same warning again (its `key`) replaces the old
 * one and counts up; a file formatted fine takes its warnings away.
 */
import { create } from "zustand";

export interface AppWarning {
  /** The same key again replaces this warning (counted up), e.g. `format:<root>:<file>`. */
  key: string;
  /** One line: what happened ("Prettier couldn't format payments.json"). */
  title: string;
  /** The tool's own message (stderr's first lines), shown under the title. */
  detail?: string;
  /** The project file it's about (relative to the project): Open opens it in Code. */
  file?: string;
  /** What raised it: a formatter, ESLint… (the row's tag). */
  source: string;
  /** When it last happened (ms). */
  at: number;
  /** How many times in a row. */
  count: number;
}

/** Kept at most: the oldest go first. */
export const MAX_WARNINGS = 50;

interface WarningsState {
  list: AppWarning[];
  /** Warnings that came since the dropdown was last opened (the chip stands out while there are). */
  unseen: number;
}

export const useWarnings = create<WarningsState>(() => ({ list: [], unseen: 0 }));

/** A warning in the status bar (newest first; the same key again moves up and counts). */
export function warn(w: Omit<AppWarning, "at" | "count"> & { at?: number }) {
  useWarnings.setState((s) => {
    const old = s.list.find((x) => x.key === w.key);
    const next: AppWarning = { ...w, at: w.at ?? Date.now(), count: (old?.count ?? 0) + 1 };
    return { list: [next, ...s.list.filter((x) => x.key !== w.key)].slice(0, MAX_WARNINGS), unseen: s.unseen + 1 };
  });
}

/** Warnings gone by key (a file formatted fine: its format and lint warnings). */
export function dropWarnings(...keys: string[]) {
  useWarnings.setState((s) => {
    const list = s.list.filter((x) => !keys.includes(x.key));
    return list.length === s.list.length ? s : { list, unseen: Math.min(s.unseen, list.length) };
  });
}

export const clearWarnings = () => useWarnings.setState({ list: [], unseen: 0 });
export const markWarningsSeen = () => useWarnings.setState((s) => (s.unseen ? { unseen: 0 } : s));

/** A warning as plain text (Copy, Ask Claude). */
export const warningText = (w: AppWarning) => (w.detail ? `${w.title}\n${w.detail}` : w.title);

/** The keys a project file's formatting warnings go under. */
export const formatKey = (root: string, file: string) => `format:${root}:${file}`;
export const lintKey = (root: string, file: string) => `lint:${root}:${file}`;

/**
 * What formatting left to say goes to the status bar's warnings, never a notice over the code (Bart,
 * 2026-12-18): the formatter failing ("Prettier couldn't format payments.json" + its message), the
 * linter's fixes failing, no formatter (only when asked by ⌥⌘L, not on save). A file formatted fine
 * takes its warnings away.
 */
export function formatWarnings(root: string, file: string, r: { text?: string; error?: string; lintError?: string; name?: string }, onSave: boolean) {
  const base = file.split("/").pop() ?? file;
  if (r.lintError) warn({ key: lintKey(root, file), title: `ESLint couldn't fix ${base}`, detail: r.lintError.replace(/^ESLint: /, ""), file, source: "ESLint" });
  else dropWarnings(lintKey(root, file));
  if (r.text !== undefined) return dropWarnings(formatKey(root, file));
  if (!r.name && onSave) return;
  const notInstalled = !!r.error && / is configured .* but not installed/.test(r.error);
  const title = !r.name ? `No formatter for ${base}` : notInstalled ? `${r.name} isn't installed` : `${r.name} couldn't format ${base}`;
  warn({ key: formatKey(root, file), title, detail: r.error, file, source: r.name ?? "Formatter" });
}
