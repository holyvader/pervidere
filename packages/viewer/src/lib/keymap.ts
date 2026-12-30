import { readSetting, usePersistentState, writeSetting } from "./settings.ts";

/**
 * Which IDE's keys the menus name, and the editor's editing keys where the two differ (⌥↑ extends the
 * selection in JetBrains, moves the line in VS Code: lib/ideKeys.ts). Navigation keys are bound for
 * both at once (F12 and ⌘B both go to a declaration); a menu shows the picked one's.
 */
export type Keymap = "vscode" | "jetbrains";
export const KEYMAP_KEY = "pervidere.keymap";
export const KEYMAPS: { value: Keymap; label: string }[] = [
  { value: "vscode", label: "VS Code" },
  { value: "jetbrains", label: "JetBrains" },
];

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? "⌘" : "Ctrl+";
const ALT = isMac ? "⌥" : "Alt+";
const SHIFT = isMac ? "⇧" : "Shift+";
const CTRL = isMac ? "⌃" : "Ctrl+";
const DEL = isMac ? "⌫" : "Delete";

/**
 * One action's keys per keymap; a single string when both IDEs agree (or only one is bound here).
 * Only keys the app really handles: a hint for a key that does nothing would mislead.
 */
const KEYS = {
  declaration: { vscode: "F12", jetbrains: `${MOD}B` },
  peek: `${ALT}F12`,
  implementation: { vscode: `${MOD}F12`, jetbrains: `${MOD}${ALT}B` },
  typeDefinition: `${MOD}${SHIFT}B`,
  usages: { vscode: `${SHIFT}F12`, jetbrains: `${ALT}F7` },
  callHierarchy: { vscode: `${ALT}${SHIFT}H`, jetbrains: `${CTRL}${ALT}H` },
  rename: { vscode: "F2", jetbrains: `${SHIFT}F6` },
  format: { vscode: `${SHIFT}${ALT}F`, jetbrains: `${MOD}${ALT}L` },
  findInFiles: `${MOD}${SHIFT}F`,
  symbolInFile: `${MOD}${SHIFT}O`,
  line: `${CTRL}G`,
  back: `${MOD}[`,
  forward: `${MOD}]`,
  cut: `${MOD}X`,
  copy: `${MOD}C`,
  paste: `${MOD}V`,
  selectAll: `${MOD}A`,
  reopenTab: `${MOD}${SHIFT}T`,
  split: `${MOD}\\`,
  remove: DEL,
  undo: `${MOD}Z`,
  redo: `${MOD}${SHIFT}Z`,
  panel: `${MOD}J`,
  /** The Git panel (JetBrains' Git tool window key; App.tsx matches the Digit9 code). */
  gitLog: isMac ? "⌘9" : "Alt+9",
  claude: isMac ? "⌃⌘I" : "Ctrl+Alt+I",
  /** The secondary sidebar (Details or Claude) folded to its strip and back (App.tsx). */
  detailsToggle: isMac ? "⌥⌘B" : "Ctrl+Alt+B",
  /** The left side panel folded away and back (App.tsx). */
  /** (JetBrains: ⌘B goes to the declaration while the code has the keys; ⇧⌘E shows and folds the Explorer) */
  sidebarToggle: { vscode: `${MOD}B`, jetbrains: `${MOD}${SHIFT}E` },
  /** The files shown lately (QuickOpen.tsx). */
  recentFiles: `${MOD}E`,
  prevTab: isMac ? "⇧⌘[" : "Ctrl+Page Up",
  nextTab: isMac ? "⇧⌘]" : "Ctrl+Page Down",
  save: `${MOD}S`,
  find: `${MOD}F`,
  replace: isMac ? "⌥⌘F" : "Ctrl+H",
  /** The Claude composer: Ask → Plan → Edit (VS Code chat's key). */
  modeCycle: `${MOD}.`,
  /** The open projects, most recently used first (App.tsx; the desktop app: a browser keeps Ctrl+Tab). */
  switchProject: isMac ? "⌃Tab" : "Ctrl+Tab",
  /** Tests (design §3): the file in Code / the picked row, run or debugged (App.tsx). */
  testRun: isMac ? "⌃⇧R" : "Ctrl+Shift+F10",
  testDebug: isMac ? "⌃⇧D" : "Ctrl+Shift+F9",
  /** The coverage lens: off ⇄ the last mode (App.tsx; F10). */
  coverageLens: isMac ? "⌃⇧L" : "Ctrl+Shift+F8",
  /** Next / previous uncovered while the lens is on (Code, Render tree, Call tree; A43, D7). */
  nextUncovered: "F7",
  prevUncovered: `${SHIFT}F7`,
  /** Compare the element shown with master, in the view you're in (lib/baseCompare.ts; ⌥⌘D hides the Dock on macOS). */
  compareBase: `${ALT}${SHIFT}D`,
  /** Clears a run's output (Scripts / Tests output, focus in it; a shell's clear-screen key). */
  clearOutput: `${CTRL}L`,
  /** The Terminal: shown with the keyboard in it, hidden again from there (App.tsx); a new one. */
  terminal: `${CTRL}\``,
  newTerminal: isMac ? "⌃⇧`" : "Ctrl+Shift+`",
  /** Clears the terminal it's typed in. */
  terminalClear: isMac ? "⌘K" : "",
  terminalCopy: isMac ? "⌘C" : "Ctrl+Shift+C",
  terminalPaste: isMac ? "⌘V" : "Ctrl+Shift+V",
  /** The Commit dialog (components/git/CommitDialog.tsx): Commit, and Commit and push. */
  commit: isMac ? "⌘↵" : "Ctrl+Enter",
  commitPush: isMac ? "⇧⌘↵" : "Ctrl+Shift+Enter",
  /** An assistant's edit from the terminal, as it is now (components/agent/ProposedEditView.tsx). */
  acceptEdit: isMac ? "⌘↵" : "Ctrl+Enter",
} as const;
export type KeyAction = keyof typeof KEYS;

/** A shortcut's keys in macOS's order (⌃⌥⇧⌘, then the key), however they were put together; elsewhere as they are. */
export const inMacOrder = (keys: string): string => keys.replace(/[⌃⌥⇧⌘]{2,}/g, (run) => [...run].sort((a, b) => "⌃⌥⇧⌘".indexOf(a) - "⌃⌥⇧⌘".indexOf(b)).join(""));

/** (JetBrains unless VS Code was picked: the owner's IDE is IntelliJ) */
export const DEFAULT_KEYMAP: Keymap = "jetbrains";
let current: Keymap = readSetting<Keymap>(KEYMAP_KEY, DEFAULT_KEYMAP);

/** The keymap picked now (the editor's keys ask on each press: a change applies at once). */
export function currentKeymap(): Keymap {
  return current;
}

/** The key a menu shows for an action, in the keymap picked in Settings. */
export function keyHint(action: KeyAction): string {
  const k = KEYS[action];
  return inMacOrder(typeof k === "string" ? k : k[current]);
}

/** Called after the keymap changes (the menu bar's shortcuts follow it: lib/appMenu.ts). */
export const keymapWatchers = new Set<() => void>();

export function useKeymap(): [Keymap, (k: Keymap) => void] {
  const [k, set] = usePersistentState<Keymap>(KEYMAP_KEY, DEFAULT_KEYMAP);
  return [
    k,
    (next) => {
      current = next;
      writeSetting(KEYMAP_KEY, next);
      set(next);
      for (const w of keymapWatchers) w();
    },
  ];
}
