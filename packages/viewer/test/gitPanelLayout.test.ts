import { describe, expect, test } from "bun:test";
import type { GitCommitFile } from "@pervidere/schema";
import { BRANCHES_MIN_W, COMMIT_MIN_W, fitPanes, LOG_MIN_W, logColumns, SUBJECT_MIN_TEXT } from "../src/components/gitlog/gitLogView.ts";
import { fileRows, historyFile, nextFileRow } from "../src/lib/gitCommitFiles.ts";

/* Round 2 (Bart, 2026-12-16: "ui is broken when docked at the bottom"): widths that add up whatever
   the font, and the Commit changes dialog's keys. */

describe("fitPanes: the panes give way so the log keeps its room", () => {
  test("Bart's docked panel: two widened panes no longer overflow the body", () => {
    // 1432 px body, Branches 450, Commit 760 (each under its own 40 % / 50 % cap): 450 + 760 + 380 > 1432 before
    const f = fitPanes(1432, { open: true, width: 450 }, { open: true, width: 760, beside: true });
    expect(f.branches + f.commit + LOG_MIN_W).toBeLessThanOrEqual(1432);
    expect(f.branches).toBe(450); // the Commit pane gives way first
    expect(f.commit).toBe(1432 - LOG_MIN_W - 450);
    expect(f.commitMax).toBe(f.commit);
    expect(f.branchesMax).toBe(1432 - LOG_MIN_W - f.commit);
  });
  test("room enough: each keeps its own width; the share caps still hold", () => {
    expect(fitPanes(1840, { open: true, width: 240 }, { open: true, width: 380, beside: true })).toMatchObject({ branches: 240, commit: 380 });
    const big = fitPanes(1840, { open: true, width: 2000 }, { open: true, width: 2000, beside: true });
    expect(big.branches).toBeLessThanOrEqual(Math.round(1840 * 0.4));
    expect(big.branches + big.commit + LOG_MIN_W).toBeLessThanOrEqual(1840);
  });
  test("a folded pane counts its strip; the stacked Commit pane takes no width", () => {
    const strip = fitPanes(1000, { open: false, width: 400 }, { open: true, width: 700, beside: true }, 40);
    expect(strip.commit).toBe(Math.min(500, 1000 - LOG_MIN_W - 40));
    // both open: the Commit pane gives way to its least, then the Branches pane takes what is left
    expect(fitPanes(1000, { open: true, width: 400 }, { open: true, width: 700, beside: true }, 40)).toMatchObject({ commit: COMMIT_MIN_W, branches: 1000 - LOG_MIN_W - COMMIT_MIN_W });
    const stacked = fitPanes(800, { open: true, width: 300 }, { open: true, width: 700, beside: false });
    expect(stacked.branches).toBe(300);
  });
  test("never under each pane's least, even in a body too small for all three", () => {
    const f = fitPanes(700, { open: true, width: 400 }, { open: true, width: 400, beside: true });
    expect(f.branches).toBe(BRANCHES_MIN_W);
    expect(f.commit).toBe(COMMIT_MIN_W);
  });
});

describe("logColumns: header and rows from one answer", () => {
  const cols = { author: 132, date: 92 };
  test("wide: every column at its width, the subject takes the rest", () => {
    const c = logColumns(900, 60, cols, 72);
    expect(c).toEqual({ author: 132, date: 92, hash: 72, subject: 900 - 132 - 92 - 72 });
  });
  test("narrower: the author narrows first, then author, hash and date leave; the subject keeps its least", () => {
    const need = 60 + SUBJECT_MIN_TEXT + 8;
    const narrowed = logColumns(need + 92 + 72 + 100, 60, cols, 72);
    expect(narrowed.author).toBe(100);
    const noAuthor = logColumns(need + 92 + 72 + 20, 60, cols, 72);
    expect(noAuthor.author).toBeUndefined();
    expect(noAuthor.hash).toBe(72);
    const dateOnly = logColumns(need + 92 + 10, 60, cols, 72);
    expect(dateOnly).toEqual({ date: 92, subject: need + 10 });
    expect(logColumns(need - 5, 60, cols, 72)).toEqual({ subject: need - 5 });
    for (const w of [300, 420, 440, 520, 640, 760, 1200]) {
      const c = logColumns(w, 60, cols, 72);
      expect((c.author ?? 0) + (c.date ?? 0) + (c.hash ?? 0) + c.subject).toBe(w);
      if (c.date !== undefined) expect(c.subject).toBeGreaterThanOrEqual(need);
    }
  });
  test("IDE-171 a hidden column gives its room to the subject", () => {
    expect(logColumns(900, 60, cols, 72, ["author", "hash"])).toEqual({ date: 92, subject: 900 - 92 });
  });
  test("a wider graph (more lanes) takes columns away sooner", () => {
    expect(logColumns(500, 60, cols, 72).hash).toBe(72);
    expect(logColumns(500, 200, cols, 72).hash).toBeUndefined();
  });
});

describe("the Commit changes dialog's list", () => {
  const f = (path: string): GitCommitFile => ({ path, status: "modified", additions: 1, deletions: 0 });
  const files = [f("src/a/x.ts"), f("src/a/y.ts"), f("src/b/z.ts"), f("README.md")];
  test("↑ ↓ pass folders over and land on files; the ends stay put", () => {
    const rows = fileRows(files);
    const kinds = rows.map((r) => r.kind);
    const firstFile = kinds.indexOf("file");
    expect(rows[nextFileRow(rows, 0, 1)]!.kind).toBe("file");
    const second = nextFileRow(rows, firstFile, 1);
    expect(rows[second]!.kind).toBe("file");
    expect(second).toBeGreaterThan(firstFile);
    expect(nextFileRow(rows, second, -1)).toBe(firstFile);
    expect(nextFileRow(rows, firstFile, -1)).toBe(firstFile);
    const last = rows.length - 1;
    expect(nextFileRow(rows, last, 1)).toBe(last);
    // every file is reached going down
    const seen: string[] = [];
    for (let i = nextFileRow(rows, -1, 1), prev = -1; i !== prev; prev = i, i = nextFileRow(rows, i, 1)) {
      const r = rows[i]!;
      if (r.kind === "file") seen.push(r.file.path);
    }
    expect(seen.sort()).toEqual(files.map((x) => x.path).sort());
  });
  test("a file history opens at its file (renamed, a folder's first file)", () => {
    expect(historyFile(files, "src/b/z.ts")).toBe("src/b/z.ts");
    expect(historyFile(files, "src/a")).toBe("src/a/x.ts");
    expect(historyFile([{ ...f("new.ts"), status: "renamed", from: "old.ts" }], "old.ts")).toBe("new.ts");
    expect(historyFile(files, "lib/q.ts", "README.md")).toBe("README.md");
    expect(historyFile(files, undefined)).toBeUndefined();
  });
});
