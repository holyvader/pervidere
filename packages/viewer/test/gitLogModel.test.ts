import { describe, expect, test } from "bun:test";
import type { GitCommit } from "@pervidere/schema";
import {
  anchoredScroll,
  baseWords,
  CALM,
  commitLink,
  dateError,
  dateRange,
  filterChips,
  filtersToParams,
  hasFilters,
  hidesGraph,
  inLogOrder,
  looksLikeSha,
  newOnTop,
  NO_FILTERS,
  pillRef,
  rangeBetween,
  refPills,
  refShort,
  shortDate,
  throttleWait,
  upstreamWords,
} from "../src/lib/gitLogModel.ts";

const sha = (c: string) => c.repeat(40);
const commit = (s: string): GitCommit => ({ sha: s, parents: [], author: "A", email: "a@x", authorDate: "2026-01-01T10:00:00Z", commitDate: "2026-01-01T10:00:00Z", subject: s });

describe("calm budget (D8)", () => {
  test("constants as designed", () => {
    expect(CALM.throttleMs).toBe(2000);
    expect(CALM.focusDebounceMs).toBe(500);
    expect(CALM.userBusyMs).toBe(3000);
    expect(CALM.requestsEveryMs).toBe(300_000);
    expect(CALM.detailsSettleMs).toBe(120);
  });
  test("throttle: now when the window passed, else the rest of it (trailing)", () => {
    expect(throttleWait(10_000, 0)).toBe(0);
    expect(throttleWait(10_500, 10_000)).toBe(1500);
    expect(throttleWait(12_000, 10_000)).toBe(0);
  });
  test("scroll anchoring keeps the anchor row's pixel offset", () => {
    expect(anchoredScroll(240, 24, 10, 13)).toBe(312);
    expect(anchoredScroll(240, 24, 10, 10)).toBe(240);
  });
  test("new commits on top: how many came above the old first row", () => {
    const a = [commit(sha("a")), commit(sha("b"))];
    expect(newOnTop(a, [commit(sha("c")), commit(sha("d")), ...a])).toBe(2);
    expect(newOnTop(a, a)).toBe(0);
    expect(newOnTop([], a)).toBe(0);
    expect(newOnTop(a, [commit(sha("e"))])).toBe(0);
  });
});

describe("filters", () => {
  test("to the API's parameters", () => {
    expect(filtersToParams(NO_FILTERS)).toEqual({ ref: undefined, author: undefined, grep: undefined, since: undefined, until: undefined, file: undefined, follow: undefined });
    const p = filtersToParams({ refs: ["refs/heads/main"], author: " Bob ", grep: "login", file: "src/a.ts", follow: true, datePreset: "custom", since: "2026-01-02", until: "2026-01-05" });
    expect(p).toEqual({ ref: ["refs/heads/main"], author: "Bob", grep: "login", since: "2026-01-02", until: "2026-01-05", file: "src/a.ts", follow: "1" });
    expect(filtersToParams({ refs: [], follow: true }).follow).toBeUndefined();
  });
  test("date presets from now", () => {
    const now = Date.parse("2026-01-10T12:00:00Z");
    expect(dateRange({ datePreset: "7d" }, now)).toEqual({ since: "2026-01-03" });
    expect(dateRange({ datePreset: "24h" }, now)).toEqual({ since: "2026-01-09T12:00:00Z" });
    expect(dateRange({}, now)).toEqual({});
    expect(dateError("2026-01-05", "2026-01-02")).toBe("The start is after the end");
    expect(dateError("2026-1-5")).toBe("Use a date like 2026-01-31");
    expect(dateError("2026-01-02", "2026-01-05")).toBeUndefined();
  });
  test("which filters hide the graph; chips in order", () => {
    expect(hidesGraph({ refs: ["refs/heads/x"] })).toBe(false);
    expect(hasFilters({ refs: ["refs/heads/x"] })).toBe(true);
    expect(hidesGraph({ refs: [], grep: "x" })).toBe(true);
    expect(hasFilters(NO_FILTERS)).toBe(false);
    expect(filterChips({ refs: ["refs/heads/main", sha("a")], author: "Bob", file: "src/a.ts", follow: true }).map((c) => c.label)).toEqual(["main", `from ${"a".repeat(7)}`, "Author: Bob", "History of src/a.ts"]);
  });
  test("what a typed text could be", () => {
    expect(looksLikeSha("1a2b")).toBe(true);
    expect(looksLikeSha(" 1A2B3C ")).toBe(true);
    expect(looksLikeSha("abc")).toBe(false);
    expect(looksLikeSha("main")).toBe(false);
  });
});

describe("ref pills", () => {
  test("checked-out first, a local + remote pair merged, then remotes, then tags", () => {
    const pills = refPills([
      { kind: "tag", name: "v1" },
      { kind: "remote", name: "origin/feat" },
      { kind: "remote", name: "origin/main" },
      { kind: "local", name: "feat" },
      { kind: "head", name: "main" },
      { kind: "remote", name: "origin/other" },
    ]);
    expect(pills).toEqual([
      { kind: "head", name: "main", remote: "origin" },
      { kind: "local", name: "feat", remote: "origin" },
      { kind: "remote", name: "origin/other" },
      { kind: "tag", name: "v1" },
    ]);
    expect(refPills([{ kind: "head", name: "HEAD" }])).toEqual([{ kind: "head", name: "HEAD", detached: true }]);
    expect(pillRef({ kind: "remote", name: "origin/x" })).toBe("refs/remotes/origin/x");
    expect(pillRef({ kind: "tag", name: "v1" })).toBe("refs/tags/v1");
    expect(pillRef({ kind: "head", name: "HEAD", detached: true })).toBe("HEAD");
    expect(refShort("refs/remotes/origin/x")).toBe("origin/x");
  });
});

describe("dates, links, selection, counters", () => {
  test("short dates", () => {
    const now = Date.parse("2026-03-10T12:00:00Z");
    expect(shortDate("2026-03-10T11:30:00Z", now)).toBe("30 min");
    expect(shortDate("2026-03-10T07:00:00Z", now)).toBe("5 h");
    expect(shortDate("2026-03-08T12:00:00Z", now)).toBe("2 d");
    expect(shortDate("2026-01-03T12:00:00Z", now)).toBe("3 Jan");
    expect(shortDate("2025-12-30T12:00:00Z", now)).toBe("30 Dec 2025");
  });
  test("commit links for GitHub and GitLab, none without a host", () => {
    expect(commitLink("git@github.com:acme/demo.git", "github", "abc")).toBe("https://github.com/acme/demo/commit/abc");
    expect(commitLink("https://gitlab.com/acme/sub/demo.git", "gitlab", "abc")).toBe("https://gitlab.com/acme/sub/demo/-/commit/abc");
    expect(commitLink("https://example.com/x.git", undefined, "abc")).toBeUndefined();
  });
  test("range and log order", () => {
    expect(rangeBetween(["a", "b", "c", "d"], "c", "a")).toEqual(["a", "b", "c"]);
    expect(rangeBetween(["a", "b"], "x", "b")).toEqual(["b"]);
    expect(inLogOrder(new Map([["a", 0], ["b", 1], ["c", 2]]), ["c", "a", "z"])).toEqual(["a", "c"]);
  });
  test("counter words (design §3)", () => {
    expect(upstreamWords({ upstream: "origin/feat/search", ahead: 1 })).toEqual(["1 commit not pushed to origin/feat/search"]);
    expect(upstreamWords({ upstream: "origin/main", behind: 2 })).toEqual(["2 commits on origin/main not pulled"]);
    expect(upstreamWords({ upstream: "origin/exp/x", gone: true })).toEqual(["Its upstream origin/exp/x was deleted"]);
    expect(baseWords({ base: { ahead: 0, behind: 3 } }, "main")).toBe("Merged into main");
    expect(baseWords({ base: { ahead: 1, behind: 3 } }, "main")).toBe("1 commit not in main, 3 commits in main not here");
  });
});
