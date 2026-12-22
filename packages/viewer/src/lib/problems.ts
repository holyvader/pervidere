import { type CodeProblem, fetchProblems } from "./api.ts";
import { checkerAnswers, type CodeResults, flushBuffers, isOpen, setProblems, useCodeEditor } from "./codeEditor.ts";
import { isScriptFile } from "./codeFiles.ts";
import { showPanel, usePanel } from "./panel.ts";
import { create } from "zustand";
import { useExplorer } from "../store.ts";

/*
 * The bottom panel's Problems (JetBrains' "Project errors", VS Code's Problems): TypeScript's errors
 * and warnings in every open file, grouped by file and live (they change as the code does), with "This
 * file" to see only the one shown. The editor asks for the file it shows (codeEditorSession
 * `problems`); the other open tabs are asked here, one at a time, while the panel shows them.
 */

export const useProblems = create<{ onlyFile: boolean }>(() => ({ onlyFile: false }));

type Problems = Record<string, CodeProblem[]>;

/** The problems of the files open in a tab, by file, the shown one first (a closed file's are left out). */
export function openProblems(s: { problems: Problems; tabs: string[]; active?: string; other?: { tabs: string[]; active?: string } }, onlyFile = false): [string, CodeProblem[]][] {
  const files = onlyFile ? (s.active ? [s.active] : []) : [...new Set([...(s.active ? [s.active] : []), ...s.tabs, ...(s.other?.tabs ?? [])])];
  return files.flatMap((f) => (s.problems[f]?.length ? [[f, s.problems[f]!] as [string, CodeProblem[]]] : []));
}

export function countProblems(list: [string, CodeProblem[]][]): { errors: number; warnings: number } {
  const all = list.flatMap(([, ps]) => ps);
  const errors = all.filter((p) => p.severity === "error").length;
  return { errors, warnings: all.length - errors };
}

/** The list as the results panel draws it: errors before warnings, then by line. */
export function problemResults(list: [string, CodeProblem[]][], name: string): CodeResults {
  const rank = (p: CodeProblem) => (p.severity === "error" ? 0 : 1);
  return {
    kind: "problems",
    name,
    from: { file: "", line: 1 },
    locations: list.flatMap(([file, ps]) => [...ps].sort((a, b) => rank(a) - rank(b) || a.line - b.line).map((p) => ({ file, line: p.line, col: 0, endCol: 0, text: p.message.split("\n")[0]!, severity: p.severity }))),
  };
}

/** Opens the panel's Problems: `onlyFile`: the shown file's alone. */
export function showProblems(onlyFile = false) {
  useProblems.setState({ onlyFile });
  showPanel("problems");
}

let checking: { stop: boolean } | undefined;
/** The open tabs not on screen, checked again one by one (the shown ones' editors ask for themselves). */
export async function checkOpenFiles() {
  if (checking) checking.stop = true;
  const run = (checking = { stop: false });
  const st = useExplorer.getState();
  const s = useCodeEditor.getState();
  if (!st.snapshot || !checkerAnswers(st.snapshot)) return;
  const shown = new Set([s.active, s.other?.active]);
  const files = [...new Set([...s.tabs, ...(s.other?.tabs ?? [])])].filter((f) => !shown.has(f) && isScriptFile(f));
  await flushBuffers();
  for (const f of files) {
    if (run.stop) return;
    const r = await fetchProblems(st.snapshot.rootDir, f, st.snapshotName).catch(() => undefined);
    if (run.stop || useExplorer.getState().snapshot?.rootDir !== st.snapshot.rootDir) return;
    if (r && isOpen(useCodeEditor.getState(), f)) setProblems(f, r.problems);
  }
}

const showing = () => {
  const p = usePanel.getState();
  return p.open && p.tab === "problems";
};
let timer: ReturnType<typeof setTimeout> | undefined;
const checkSoon = (ms: number) => {
  clearTimeout(timer);
  timer = setTimeout(() => showing() && void checkOpenFiles(), ms);
};
usePanel.subscribe((p, prev) => {
  if (showing() && !(prev.open && prev.tab === "problems")) checkSoon(0);
});
useCodeEditor.subscribe((s, prev) => {
  if ((s.tabs !== prev.tabs || s.other?.tabs !== prev.other?.tabs) && showing()) checkSoon(300);
});
// the project was read again (a save, a change elsewhere): an edit in one file can break another
useExplorer.subscribe((s, prev) => {
  if (s.snapshot !== prev.snapshot && showing()) checkSoon(300);
});
