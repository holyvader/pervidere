import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GitStatusFile } from "@pervidere/schema";
import { type CommitMenuActions, commitFileMenu, commitFolderMenu, commitWindowMenu } from "../src/components/git/commitMenus.tsx";
import { blocker, doneText, phaseText, refOf, subjectOf, tickedFiles } from "../src/lib/commitDialog.ts";

/* The Changes panel's Commit dialog: its pure helpers and its right-click menus (CLAUDE.md's standing rule). */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));
const item = (es: MenuEntry[], value: string) => es.find((x) => x.type === "item" && x.value === value) as Extract<MenuEntry, { type: "item" }> | undefined;
const f = (path: string, status: GitStatusFile["status"] = "modified", extra: Partial<GitStatusFile> = {}): GitStatusFile => ({ path, status, additions: 1, deletions: 0, ...extra });

describe("helpers", () => {
  test("ticked files keep the list's order", () => {
    const files = [f("a.ts"), f("b.ts"), f("c.ts")];
    expect(tickedFiles(files, new Set(["b.ts"])).map((x) => x.path)).toEqual(["a.ts", "c.ts"]);
  });
  test("a rename sends its old path too", () => {
    expect(refOf(f("n.ts", "renamed", { from: "o.ts" }))).toEqual({ file: "n.ts", from: "o.ts" });
    expect(refOf(f("n.ts", "untracked"))).toEqual({ file: "n.ts" });
  });
  test("subject: the first line, cut at 60", () => {
    expect(subjectOf("  Fix the thing\n\nbody")).toBe("Fix the thing");
    expect(subjectOf("x".repeat(80))).toBe(`${"x".repeat(59)}…`);
  });
  test("the short status line", () => {
    expect(phaseText("committing", { count: 3 })).toBe("Committing 3 files…");
    expect(phaseText("committing", { count: 1 })).toBe("Committing 1 file…");
    expect(phaseText("pushing", { count: 1, branch: "feat/x" })).toBe("Pushing feat/x…");
    expect(phaseText("generating", { count: 2 })).toBe("Claude is writing a message for 2 files…");
    expect(phaseText("idle", { count: 2 })).toBe("");
  });
  test("why the buttons are off", () => {
    expect(blocker({ ticked: 0, message: "x", phase: "idle", dirty: [] })).toBe("Tick the files to commit");
    expect(blocker({ ticked: 2, message: " \n", phase: "idle", dirty: [] })).toBe("Write a commit message");
    expect(blocker({ ticked: 2, message: "x", phase: "idle", dirty: ["a.ts"] })).toBe("a.ts has unsaved changes in the editor: save first");
    expect(blocker({ ticked: 2, message: "x", phase: "idle", dirty: [] })).toBeUndefined();
  });
  test("the done notice", () => {
    expect(doneText({ sha: "abcdef1234", subject: "Fix it", count: 2 })).toBe("Committed abcdef1 “Fix it” (2 files)");
    expect(doneText({ sha: "abcdef1234", subject: "Fix it", count: 1, pushed: { upstream: "origin/main", created: false } })).toBe("Committed abcdef1 “Fix it” (1 file) and pushed to origin/main");
    expect(doneText({ sha: "abcdef1234", subject: "x", count: 1, pushed: { upstream: "origin/feat", created: true } })).toContain("(new on the remote)");
  });
});

describe("menus", () => {
  const calls: string[] = [];
  const a = (over: Partial<CommitMenuActions> = {}): CommitMenuActions => ({
    ticked: 2,
    total: 3,
    busy: false,
    hooks: true,
    commit: () => calls.push("commit"),
    commitPush: () => calls.push("push"),
    generate: () => calls.push("generate"),
    tickAll: (on, paths) => calls.push(`tick:${on}:${paths?.join(",") ?? "all"}`),
    setHooks: (on) => calls.push(`hooks:${on}`),
    refresh: () => calls.push("refresh"),
    allChanges: () => calls.push("all"),
    close: () => calls.push("close"),
    ...over,
  });

  test("the window's menu: navigate · own · Claude · close", () => {
    const m = commitWindowMenu(a());
    expect(labels(m)).toEqual(["Show in All changes", "|", "Commit 2 files", "Commit and push", "Tick every file", "Untick every file", "Don't run git hooks", "Refresh the changes", "|", "Write the message with Claude", "|", "Close"]);
    expect(item(m, "commit")!.hint).toBeTruthy();
    item(m, "hooks")!.onSelect();
    item(m, "commit-push")!.onSelect();
    expect(calls.slice(-2)).toEqual(["hooks:false", "push"]);
  });
  test("nothing ticked or busy: commit and Claude are off", () => {
    const m = commitWindowMenu(a({ ticked: 0 }));
    expect(item(m, "commit")!.disabled).toBe(true);
    expect(item(m, "generate")!.disabled).toBe(true);
    expect(item(m, "untick-all")!.disabled).toBe(true);
    expect(item(commitWindowMenu(a({ busy: true })), "refresh")!.disabled).toBe(true);
  });
  test("a file row", () => {
    const seen: string[] = [];
    const m = commitFileMenu(f("src/a.ts", "renamed", { from: "src/old.ts" }), { ticked: true, showDiff: () => seen.push("diff"), toggle: () => seen.push("toggle"), only: () => seen.push("only"), openInCode: () => seen.push("code") });
    expect(labels(m).slice(0, 6)).toEqual(["Show diff", "Open in Code", "|", "Untick", "Tick only this file", "|"]);
    expect(labels(m)).toContain("Copy the old path");
    item(m, "only")!.onSelect();
    expect(seen).toEqual(["only"]);
    // a deleted file: no Open in Code
    expect(labels(commitFileMenu(f("gone.ts", "deleted"), { ticked: false, showDiff() {}, toggle() {}, only() {}, openInCode() {} }))).not.toContain("Open in Code");
  });
  test("a folder heading", () => {
    const m = commitFolderMenu("src", ["src/a.ts", "src/b.ts"], { tickAll: (on, paths) => calls.push(`tick:${on}:${paths?.join(",")}`) });
    expect(labels(m)).toEqual(["Tick these 2", "Untick these", "|", "Copy paths", "Copy folder path"]);
    item(m, "untick-these")!.onSelect();
    expect(calls.at(-1)).toBe("tick:false:src/a.ts,src/b.ts");
    // the list as a tree or flat, folded or not
    const noop = () => {};
    const listed = (flat: boolean) => labels(commitFolderMenu("src", ["src/a.ts"], { tickAll: noop, listing: { flat, setFlat: noop, expandAll: noop, collapseAll: noop } }));
    expect(listed(false)).toEqual(["Tick these 1", "Untick these", "|", "Show as tree", "Show as flat list", "|", "Expand all", "Collapse all", "|", "Copy paths", "Copy folder path"]);
    expect(listed(true)).not.toContain("Collapse all");
  });
});
