import { describe, expect, test } from "bun:test";
import type { GitRefs } from "@pervidere/schema";
import { branchFilterOptions, checkPath } from "../src/components/gitlog/gitLogView.ts";
import { filtersToParams, looksLikeSha } from "../src/lib/gitLogModel.ts";

describe("the Path field (F5.12, Q3)", () => {
  test("project-relative paths; outside the repository refused", () => {
    expect(checkPath("src/App.tsx", "/r/app", "/r")).toEqual({ path: "src/App.tsx" });
    expect(checkPath("./src//x/../App.tsx", "/r/app", "/r")).toEqual({ path: "src/App.tsx" });
    expect(checkPath("../lib/a.ts", "/r/app", "/r")).toEqual({ path: "../lib/a.ts" });
    expect(checkPath("../../etc/passwd", "/r/app", "/r")).toEqual({ error: "Outside the repository" });
    expect(checkPath("/etc/passwd", "/r/app", "/r")).toEqual({ error: "Outside the repository" });
    expect(checkPath("/r/app/src", "/r/app", "/r")).toEqual({ path: "src" });
    expect(checkPath("  ", "/r/app", "/r")).toEqual({});
    expect(checkPath("a\u0001b", "/r/app", "/r")).toEqual({ error: "Not a valid path" });
  });
});

describe("the Branch filter's options (F5)", () => {
  const refs = {
    repo: { root: "/r", head: "1" },
    head: { sha: "1", branch: "main" },
    local: [{ name: "main", ref: "refs/heads/main", sha: "1" }, { name: "feat/login", ref: "refs/heads/feat/login", sha: "2" }],
    remote: [{ name: "origin/main", ref: "refs/remotes/origin/main", sha: "1", remote: true }],
    tags: [{ name: "v1.0", sha: "3", annotated: true }],
  } as unknown as GitRefs;
  test("All, HEAD, favourites first, branches by prefix, remote, tags; values are full refs", () => {
    const o = branchFilterOptions(refs, ["refs/heads/feat/login"]);
    expect(o.map((x) => [x.value, x.group ?? ""])).toEqual([
      ["", ""],
      ["HEAD", ""],
      ["fav:refs/heads/feat/login", "Favourites"],
      ["refs/heads/main", "Branches"],
      ["refs/heads/feat/login", "feat"],
      ["refs/remotes/origin/main", "Remote branches"],
      ["refs/tags/v1.0", "Tags"],
    ]);
    expect(o[1]!.label).toBe("HEAD (main)");
  });
});

describe("what a typed string could be (F5.2, F5.7)", () => {
  test("hex with spaces and upper case; garbage is not a sha", () => {
    expect(looksLikeSha(" 1A2B3C4 ")).toBe(true);
    expect(looksLikeSha("; rm -rf /")).toBe(false);
    expect(looksLikeSha("--all")).toBe(false);
    expect(looksLikeSha("a".repeat(300))).toBe(false);
  });
  test("several branches are several ref parameters", () => {
    expect(filtersToParams({ refs: ["refs/heads/feat/login", "refs/heads/fix/typo"] }).ref).toEqual(["refs/heads/feat/login", "refs/heads/fix/typo"]);
  });
});
