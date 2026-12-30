import type { EditorState, StateEffect, Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { CodePos, GroupSide } from "./codeEditor.ts";

/* The open files' states and the editors on screen. Apart from codeEditorSession.ts, which makes them. */

/*
 * Each open file's editor state (its text, undo history, folds, selection), kept while its tab is
 * open: switching tabs is instant and keeps unsaved changes. `base`: the disk's text it was read
 * with — unsaved while the text differs from it; ⌘S checks the disk still has it.
 */
export interface FileState {
  root: string;
  file: string;
  /** The file's key (`keyOf`), the same in both groups. */
  key: string;
  side: GroupSide;
  state: EditorState;
  scroll?: StateEffect<unknown>;
}

/** The disk's text a file was read with, shared by both groups' states of it. */
export interface FileBase {
  base: string;
  baseDoc: Text;
  saving?: Promise<boolean>;
}

/**
 * The open files' states (by group); their disk texts; the editor of each group and which one is
 * focused (the one ⌘S and ⌘F act on); the code's context menu.
 */
export const session: {
  files: Map<string, FileState>;
  bases: Map<string, FileBase>;
  /** Each group's editor: the state on screen (`stateKey`), its context menu. */
  views: Map<EditorView, { side: GroupSide; skey?: string; menu: (at: { x: number; y: number }, pos: CodePos) => void; /** A change bar pressed (the quick diff): true when it's handled. */ changeBar?: (line: number, at: { x: number; y: number }, menu: boolean) => boolean; /** Laid out again: the change marks beside the scrollbar follow. */ layout?: () => void }>;
  current?: { view: EditorView; key: string };
} = { files: new Map(), bases: new Map(), views: new Map() };
