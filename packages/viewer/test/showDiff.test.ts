import { afterEach, describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { changeFrom, diffAgainst } from "../src/lib/codeMirror.ts";
import { setTabDiff, showDiffHere, useCodeEditor } from "../src/lib/codeEditor.ts";
import type { Snapshot } from "@pervidere/schema";
import { fileChangeOf, openDiff, refreshGitStatus, useGitStatus } from "../src/lib/gitStatus.ts";
import { openAllChanges, openChangesOf, useCompareDialog } from "../src/lib/compareDialog.ts";
import { useExplorer } from "../src/store.ts";

const lines = (n: number, change: Record<number, string> = {}) => Array.from({ length: n }, (_, i) => change[i + 1] ?? `line ${i + 1}`).join("\n");
const code = useCodeEditor.getState();
const explorer = useExplorer.getState();
afterEach(() => {
  useCodeEditor.setState(code, true);
  useExplorer.setState(explorer, true);
  useCompareDialog.setState({ open: false, startAt: undefined });
});

describe("a file's diff", () => {
  test("IDE-132 it goes to the first change from the line asked for, else the last one", () => {
    const state = EditorState.create({ doc: lines(100, { 40: "x", 80: "y" }), extensions: diffAgainst(lines(100)) });
    const at = (line: number) => state.doc.lineAt(changeFrom(state, line)!).number;
    expect([at(1), at(3), at(40), at(41), at(80), at(95)]).toEqual([40, 40, 40, 80, 80, 80]);
    expect(changeFrom(EditorState.create({ doc: "a", extensions: diffAgainst("a") }), 1)).toBeUndefined();
    // a new file: all of it; an emptied one
    expect(changeFrom(EditorState.create({ doc: "a\nb", extensions: diffAgainst("") }), 1)).toBe(0);
    expect(changeFrom(EditorState.create({ doc: "", extensions: diffAgainst("a\nb") }), 1)).toBe(0);
  });

  test("IDE-132 from Changes, and in Code, it is shown in Code", () => {
    const fromChanges = () => openDiff("a.ts");
    for (const open of [() => showDiffHere("a.ts", "left"), fromChanges]) {
      setTabDiff("a.ts", false);
      useExplorer.getState().setFileView(open === fromChanges ? "calls" : "code", "left");
      open();
      expect(useExplorer.getState().groupViews.left).toBe("code");
      expect(useCodeEditor.getState().diff["a.ts"]).toBe(true);
      expect(useCodeEditor.getState().diffGo?.file).toBe("a.ts");
    }
    setTabDiff("a.ts", false);
    expect(useCodeEditor.getState().diffGo).toBeUndefined();
  });

  test("IDE-132 a deleted file's opens in All changes; All changes itself opens on everything", () => {
    openChangesOf("gone.ts");
    expect(useCompareDialog.getState()).toMatchObject({ open: true, source: "worktree", startAt: "gone.ts" });
    openAllChanges();
    expect(useCompareDialog.getState().startAt).toBeUndefined();
  });
});

describe("which files have a diff", () => {
  const head = { ref: "HEAD", sha: "h1" };
  const row = (path: string, status = "modified") => ({ path, status, additions: 1, deletions: 1 }) as never;
  const plain = { rootDir: "/p", nodes: {} } as unknown as Snapshot;
  const session = { ...plain, diff: { session: { at: "x" }, compared: "c0", files: [row("m.ts")], nodes: {} } } as unknown as Snapshot;

  test("IDE-135 one answer for the tab's letter and the button", () => {
    expect(fileChangeOf(plain, head, undefined, "m.ts")).toBeUndefined();
    expect(fileChangeOf(plain, head, row("m.ts"), "m.ts")).toMatchObject({ change: "changed", diff: { sha: "h1", ref: "HEAD", from: "m.ts" } });
    // the assistant's, committed since: against the chat's start; not committed yet: against HEAD
    expect(fileChangeOf(session, head, undefined, "m.ts")).toMatchObject({ change: "changed", diff: { sha: "c0", ref: "chat start" } });
    expect(fileChangeOf(session, head, row("m.ts"), "m.ts")?.diff?.ref).toBe("HEAD");
    expect(fileChangeOf(session, head, undefined, "other.ts")).toBeUndefined();
    // outside a git repository: a letter, no diff; a comparison has its own
    expect(fileChangeOf({ ...session, diff: { ...session.diff!, compared: "" } }, undefined, undefined, "m.ts")).toEqual({ change: "changed" });
    expect(fileChangeOf({ ...session, diff: { ...session.diff!, session: undefined } }, head, row("m.ts"), "m.ts")).toBeUndefined();
  });

  const fetched = globalThis.fetch;
  const git = useGitStatus.getState();
  afterEach(() => {
    globalThis.fetch = fetched;
    useGitStatus.setState(git, true);
  });
  const answers = (body: unknown) => (globalThis.fetch = (async () => Response.json(body)) as unknown as typeof fetch);

  test("IDE-135 a diff ends when its file has no changes any more, not with unsaved edits or while git can't say", async () => {
    useExplorer.setState({ snapshot: session });
    useCodeEditor.setState({ diff: { "a.ts": true, "m.ts": true, "typed.ts": true, "still.ts": true }, dirty: { "typed.ts": true } });
    answers({ repo: null, against: "head", files: [], error: "git is busy" });
    await refreshGitStatus();
    expect(Object.keys(useCodeEditor.getState().diff)).toHaveLength(4);
    answers({ repo: null, against: "head", compared: head, files: [row("still.ts"), row("m.ts")] });
    await refreshGitStatus();
    expect(Object.keys(useCodeEditor.getState().diff).sort()).toEqual(["m.ts", "still.ts", "typed.ts"]);
    // m.ts committed: its diff against HEAD ends; asked for again, it is against the chat's start and stays
    answers({ repo: null, against: "head", compared: { ref: "HEAD", sha: "h2" }, files: [row("still.ts")] });
    await refreshGitStatus();
    expect(Object.keys(useCodeEditor.getState().diff).sort()).toEqual(["still.ts", "typed.ts"]);
    setTabDiff("m.ts", true);
    await refreshGitStatus();
    expect(useCodeEditor.getState().diff["m.ts"]).toBe(true);
  });
});

test("IDE-133 the path row has no declaration, and Show diff ends it before the view switch", async () => {
  const src = await Bun.file(new URL("../src/components/views/CodeView.tsx", import.meta.url)).text();
  const crumbs = src.slice(src.indexOf("function PathCrumbs"), src.indexOf("function folderEntries"));
  expect(crumbs).not.toContain("caret");
  expect(src).toMatch(/<DiffTools [^\n]+\n\s+\{mdMode \? <DocViewSwitch/);
  const css = await Bun.file(new URL("../src/components/views/codeView.css", import.meta.url)).text();
  expect(css).toMatch(/\.pv-codev__diff \{[^}]*margin-left: auto/);
});
