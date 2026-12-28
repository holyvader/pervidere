import type { EditorState } from "@codemirror/state";
import type { MenuEntry } from "@pervidere/design-system";
import type { GitBlameCommit } from "@pervidere/schema";
import type { LineView } from "./contractsView.ts";
import type { MissingBranch } from "@pervidere/schema/coverage";
import type { TestFile, TestNode, TestResult } from "@pervidere/schema/tests";

/*
 * What the components draw inside the editor: its gutters' menus and the paused value's card. The
 * gutters are logic and don't import components (.contracts/rules.md, LIB-R1), so
 * components/menus/codeUi.ts (imported by App) fills this in. Until then a menu has no entries, so none opens.
 */

export interface StripInfo {
  text: string;
  hits?: number;
  sentence?: string;
  branch?: MissingBranch;
  risk?: boolean;
}
export interface StripActions {
  missing: () => void;
  next: () => void;
  prev: () => void;
}
/** Folding on a line: `toggle` folds or unfolds what starts there. */
export interface FoldActions {
  folded: boolean;
  toggle?: () => void;
  foldAll: () => void;
  unfoldAll: () => void;
}
interface Point {
  x: number;
  y: number;
}

export interface CodeUi {
  /** The coverage strip's menu (coverageGutter.ts). */
  coverageStrip: (file: string, line: number, info: StripInfo, act: StripActions) => MenuEntry[];
  /** A test marker's menu and a failure's under its line (testGutter.ts). */
  testMarker: (file: TestFile, node: TestNode) => MenuEntry[];
  testFailure: (file: TestFile, result: TestResult) => MenuEntry[];
  /** A broken import rule under its import (contractMarks.ts). */
  contractBreak: (rule: LineView) => MenuEntry[];
  /** The blame gutter's and the line numbers' menus (blameGutter.ts; the fold chevron's too, with `fold`); their builders load on first use. */
  blameBlock: (p: { file: string; line: number; commit: GitBlameCommit | undefined; at: Point }) => Promise<MenuEntry[]>;
  lineNumber: (p: { file: string; line: number; writable: boolean; at: Point; fold?: FoldActions }) => Promise<MenuEntry[]>;
  /** Paused in this file: the hovered expression's value card. */
  debugHover: (file: string, state: EditorState, pos: number) => { from: number; to: number; dom: Promise<HTMLElement | undefined> } | undefined;
}

export const codeUi: CodeUi = {
  coverageStrip: () => [],
  testMarker: () => [],
  testFailure: () => [],
  contractBreak: () => [],
  blameBlock: () => Promise.resolve([]),
  lineNumber: () => Promise.resolve([]),
  debugHover: () => undefined,
};
