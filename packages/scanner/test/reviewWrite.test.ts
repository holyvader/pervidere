import { appSent } from "@pervidere/schema/say";
import { describe, expect, test } from "bun:test";
import { ghComment, glPosition, inRepo, parseReviewWrite } from "../src/reviewWrite.ts";

const sha = "a".repeat(40);
const base = { path: "/repo", provider: "github", number: 7 };
const line = { file: "src/a.ts", line: 4, side: "new", body: "Nit" };

describe("review writes", () => {
  test("a line comment, a reply, resolve, a general comment and a review are accepted", () => {
    expect(parseReviewWrite("comment", { ...base, comment: line, commit: sha })).toEqual({ target: { path: "/repo", provider: "github", number: 7 }, write: { action: "comment", comment: line as never, commit: sha } });
    expect(parseReviewWrite("reply", { ...base, thread: "PRRT_kwDO1", body: "ok" })).toMatchObject({ write: { action: "reply", thread: "PRRT_kwDO1" } });
    expect(parseReviewWrite("resolve", { ...base, thread: "abc123", resolved: false })).toMatchObject({ write: { action: "resolve", resolved: false } });
    expect(parseReviewWrite("general", { ...base, body: "LGTM" })).toMatchObject({ write: { action: "general", body: "LGTM" } });
    expect(parseReviewWrite("submit", { ...base, event: "approve", commit: sha })).toMatchObject({ write: { action: "submit", event: "approve", comments: [] } });
  });
  test("bad input is refused before any CLI runs", () => {
    expect(parseReviewWrite("delete", base)).toBe("Unknown action");
    expect(parseReviewWrite("general", { ...base, provider: "bitbucket", body: "x" })).toBe(appSent("provider", "github or gitlab"));
    expect(parseReviewWrite("comment", { ...base, comment: { ...line, file: "src/../../etc/passwd" }, commit: sha })).toBe("Invalid file");
    expect(parseReviewWrite("comment", { ...base, comment: { ...line, file: "../" }, commit: sha })).toBe("Invalid file");
    expect(parseReviewWrite("comment", { ...base, comment: { ...line, file: "/etc/passwd" }, commit: sha })).toBe("Invalid file");
    expect(parseReviewWrite("comment", { ...base, comment: line, commit: "HEAD" })).toBe(appSent("commit", "the head's sha"));
    expect(parseReviewWrite("comment", { ...base, comment: { ...line, startLine: 9 }, commit: sha })).toBe("Invalid startLine");
    expect(parseReviewWrite("reply", { ...base, thread: "--jq .", body: "x" })).toBe("Invalid thread");
    expect(parseReviewWrite("reply", { ...base, thread: "t1", body: "   " })).toBe("A reply needs text");
    expect(parseReviewWrite("submit", { ...base, event: "comment", commit: sha })).toBe("A review needs text or comments");
    expect(parseReviewWrite("submit", { ...base, event: "comment", commit: sha, comments: Array(101).fill(line) })).toBe("At most 100 comments in one review");
  });
  test("GitHub and GitLab places: repo-relative paths, sides and ranges", () => {
    expect(ghComment({ file: "a.ts", line: 5, startLine: 3, side: "old", body: "b" }, "web")).toEqual({ path: "web/a.ts", line: 5, side: "LEFT", start_line: 3, start_side: "LEFT", body: "b" });
    const refs = { base_sha: "b", start_sha: "s", head_sha: "h" };
    expect(glPosition({ file: "new.ts", from: "old.ts", line: 2, side: "new", body: "x" }, "", refs)).toEqual({ position_type: "text", ...refs, new_path: "new.ts", old_path: "old.ts", new_line: 2 });
    expect(glPosition({ file: "a.ts", line: 2, side: "old", body: "x" }, "", refs)).toMatchObject({ old_line: 2 });
  });
});

test("GIT-8 a comment on a file elsewhere in the repository is written there, never above the repository", () => {
  const comment = { file: "../api/server.ts", line: 1, side: "new" as const, body: "b" };
  expect(parseReviewWrite("comment", { path: "/repo/web", provider: "gitlab", number: 1, comment, commit: "a".repeat(40) })).toMatchObject({ write: { comment } });
  expect(ghComment(comment, "web").path).toBe("api/server.ts");
  const at = (prefix: string, file: string, from?: string) => inRepo(prefix, { action: "comment", commit: "a", comment: { ...comment, file, ...(from ? { from } : {}) } });
  expect([at("web", "../api/server.ts"), at("web", "a.ts"), at("", "a.ts")]).toEqual([true, true, true]);
  expect([at("web", "../../x.ts"), at("", "../x.ts"), at("web", "a.ts", "../../x.ts")]).toEqual([false, false, false]);
});
