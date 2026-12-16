import { describe, expect, test } from "bun:test";
import { requestRefs, requestUrl } from "../src/lib/gitRequestLinks.ts";

describe("requests named in commit messages (F9.3, F9.7)", () => {
  test("GitHub merge commits and squash subjects", () => {
    expect(requestRefs("Merge pull request #7 from acme/feat/login", "", "github")).toEqual([7]);
    expect(requestRefs("Fix typo (#9)", "", "github")).toEqual([9]);
    expect(requestRefs("Fix typo (#9) later", "", "github")).toEqual([]);
    expect(requestRefs("fix #123456789012345678901234567890", "", "github")).toEqual([]);
  });
  test("GitLab's See merge request", () => {
    expect(requestRefs("Merge branch 'feat/login' into 'main'", "Add login\n\nSee merge request acme/demo!7", "gitlab")).toEqual([7]);
    expect(requestRefs("see !0", "", "gitlab")).toEqual([]);
  });
  test("links only for GitHub / GitLab remotes, https, the host's request path", () => {
    expect(requestUrl("git@github.com:acme/demo.git", "github", 12)).toBe("https://github.com/acme/demo/pull/12");
    expect(requestUrl("https://gitlab.com/acme/sub/demo.git", "gitlab", 7)).toBe("https://gitlab.com/acme/sub/demo/-/merge_requests/7");
    expect(requestUrl("https://github.com/acme/demo", undefined, 12)).toBeUndefined();
    expect(requestUrl("https://github.com/acme/demo", "github", 0)).toBeUndefined();
    expect(requestUrl("file:///tmp/x", "github", 3)).toBeUndefined();
  });
});
