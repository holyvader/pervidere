import { expect, test } from "bun:test";
import { diskVersion, filesWritten, useDiskFiles } from "../src/lib/diskFiles.ts";

const at = (file: string, sha = "worktree", root = "/p") => diskVersion(useDiskFiles.getState(), root, file, sha);

test("a written file's version moves, another file's, project's or commit's doesn't", () => {
  const before = [at("a.md"), at("b.md"), at("a.md", "abc123"), at("a.md", "worktree", "/q")];
  filesWritten("/p", ["a.md"]);
  expect([at("a.md"), at("b.md"), at("a.md", "abc123"), at("a.md", "worktree", "/q")]).toEqual([before[0]! + 1, before[1]!, before[2]!, before[3]!]);
});

test("`*` moves every working-tree file", () => {
  const before = at("never-seen.css");
  filesWritten("/p", ["*"]);
  expect(at("never-seen.css")).toBe(before + 1);
  expect(at("never-seen.css", "abc123")).toBe(0);
});
