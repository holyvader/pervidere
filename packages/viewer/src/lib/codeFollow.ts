import { create } from "zustand";
import { codeShown as codeOnScreen, useExplorer } from "../store.ts";
import { useAgent } from "./agent.ts";
import { closeTab, openCode, useCodeEditor } from "./codeEditor.ts";
import { isJsonFile, isScriptFile, isStyleFile } from "./codeFiles.ts";
import { CODE_DWELL_MS, INPUT_PAUSE_MS, lastUserInput, userBusy } from "./followClaude.ts";

/*
 * Follow Claude in the Code view (design D2): it follows the file Claude is editing (`activeFile`),
 * not every file event, so a codegen's fifty files don't mean fifty tab switches. It waits on a file
 * CODE_DWELL_MS, never moves while the shown buffer has unsaved edits or the user just touched the
 * view, and keeps one follow tab that replaces itself while untouched. After the file's refresh the
 * editor scrolls to its first change (`scrollTo`, taken by CodeEditor).
 */

export const useCodeFollow = create<{ scrollTo?: string }>(() => ({}));

/** The tab the follow opened (not open before), replaced by the next while it's untouched. */
let followTab: string | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

const codeShown = () => codeOnScreen(useExplorer.getState());

function go(file: string) {
  timer = undefined;
  const a = useAgent.getState();
  if (!a.follow || !codeShown()) return;
  // the user has the wheel: try again once their pause is over (unless Claude moved on)
  if (userBusy()) {
    timer = setTimeout(() => go(file), Math.max(50, lastUserInput() + INPUT_PAUSE_MS - Date.now()));
    return;
  }
  const code = useCodeEditor.getState();
  if (code.active === file) return void useCodeFollow.setState({ scrollTo: file });
  if (code.active && code.dirty[code.active]) return;
  const wasOpen = code.tabs.includes(file);
  const previous = followTab;
  openCode({ file, line: 1 }, false);
  followTab = wasOpen ? undefined : file;
  if (previous && previous !== file && !useCodeEditor.getState().dirty[previous]) closeTab(previous);
  useCodeFollow.setState({ scrollTo: file });
}

useAgent.subscribe((s, prev) => {
  if (s.activeFile === prev.activeFile) return;
  // the turn ended (or a non-edit tool): a file waited on is still followed
  if (!s.activeFile) return;
  clearTimeout(timer);
  const file = s.activeFile;
  // a file the Code view doesn't open (a .txt, an image): nothing to follow there
  if (!isScriptFile(file) && !isJsonFile(file) && !isStyleFile(file)) return;
  timer = setTimeout(() => go(file), CODE_DWELL_MS);
});

// a tab the user switched to, or edited, is theirs now: never closed by the follow
useCodeEditor.subscribe((s, prev) => {
  if (followTab && ((s.active !== prev.active && prev.active === followTab) || s.dirty[followTab])) followTab = undefined;
});
