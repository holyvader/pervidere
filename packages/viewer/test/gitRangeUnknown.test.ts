import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GitCommit } from "@pervidere/schema";
import { commitMenu, multiSummaryMenu } from "../src/components/gitlog/gitLogMenus.tsx";
import { useCompareDialog } from "../src/lib/compareDialog.ts";
import { useGitLog } from "../src/lib/gitLog.ts";
import { loadRelation, rangeAction, showRangeChanges } from "../src/lib/gitLogActions.ts";
import { NO_FILTERS } from "../src/lib/gitLogModel.ts";

/*
 * A two-commit range whose relation the loaded log can't tell (a filtered log has gaps, impl review N5):
 * the words don't claim a^..b or "since it split" until the server says which, and the dialog opens on
 * the form the answer implies (the m6 rule: not on one line → the newer's changes since they split).
 */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));
const S = (c: string) => c.repeat(40);
const c = (s: string, parents: string[], subject: string): GitCommit => ({ sha: S(s), parents: parents.map(S), author: "Alice Example", email: "alice@example.com", authorDate: "2026-01-05T10:00:00Z", commitDate: "2026-01-05T10:00:00Z", subject });
// an author-filtered log: x and y are loaded, their parents aren't
const commits = [c("e", ["d"], "Newer"), c("b", ["a"], "Older")];
const realFetch = globalThis.fetch;
let ancestor: boolean | "fail" = false;
let asked: string[] = [];

beforeEach(() => {
  useGitLog.setState({ dir: "/r", phase: "ready", commits, index: new Map(commits.map((x, i) => [x.sha, i])), filters: { ...NO_FILTERS, author: "alice" }, details: {}, selected: [] });
  useCompareDialog.setState({ open: false, comparison: undefined });
  asked = [];
  globalThis.fetch = (async (input: string) => {
    const url = String(input);
    if (url.startsWith("/api/git/ancestor")) {
      asked.push(url);
      return ancestor === "fail" ? new Response("{}", { status: 500 }) : Response.json({ ancestor });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("a range of unknown ancestry (impl review N5)", () => {
  test("before the answer: neutral words, neither a^..b nor since it split", () => {
    ancestor = false;
    const words = labels(commitMenu([S("e"), S("b")]));
    expect(words).toContain(`Show changes from ${"b".repeat(7)} to ${"e".repeat(7)}`);
    expect(words.some((l) => l.includes("^..") || l.includes("since it split"))).toBe(false);
  });
  test("the server says they're not on one line: the split form, in the words and the request", async () => {
    ancestor = false;
    await showRangeChanges([S("e"), S("b")]);
    expect(asked).toEqual([`/api/git/ancestor?path=%2Fr&older=${S("b")}&newer=${S("e")}`]);
    expect(useCompareDialog.getState().comparison).toMatchObject({ dir: "/r", request: { base: S("b"), head: S("e"), against: "merge-base" }, label: `${"e".repeat(7)} since it split from ${"b".repeat(7)}` });
    // the answer is kept: the menu and the summary now say so, without asking again
    expect(rangeAction([S("e"), S("b")]).related).toBe(false);
    expect(labels(multiSummaryMenu([S("e"), S("b")]))[0]).toBe(`Show changes on ${"e".repeat(7)} since it split from ${"b".repeat(7)} in All changes`);
    await loadRelation([S("e"), S("b")]);
    expect(asked.length).toBe(1);
  });
  test("the server says they are on one line: oldest^..newest", async () => {
    ancestor = true;
    useGitLog.setState({ dir: "/r2" }); // another folder: its own answers
    await showRangeChanges([S("e"), S("b")]);
    expect(useCompareDialog.getState().comparison).toMatchObject({ dir: "/r2", request: { base: `${S("b")}~1`, head: S("e"), against: "base" }, label: `From ${"b".repeat(7)} to ${"e".repeat(7)}` });
    expect(rangeAction([S("e"), S("b")]).label).toBe(`Show changes ${"b".repeat(7)}^..${"e".repeat(7)}`);
  });
  test("no answer: the plain diff from the older's parent, labelled as just that", async () => {
    ancestor = "fail";
    useGitLog.setState({ dir: "/r3" });
    await showRangeChanges([S("e"), S("b")]);
    expect(useCompareDialog.getState().comparison).toMatchObject({ request: { base: `${S("b")}~1`, head: S("e"), against: "base" }, label: `From ${"b".repeat(7)} to ${"e".repeat(7)}` });
    expect(rangeAction([S("e"), S("b")]).label).toBe(`Show changes from ${"b".repeat(7)} to ${"e".repeat(7)}`);
  });
});

test("the summary's note when no answer came (impl review N5)", async () => {
  const { unknownRelationNote } = await import("../src/lib/gitCompare.ts");
  const { relationUnknown } = await import("../src/lib/gitLogActions.ts");
  ancestor = "fail";
  useGitLog.setState({ dir: "/r4" });
  expect(relationUnknown([S("e"), S("b")])).toBe(false); // not asked yet
  await loadRelation([S("e"), S("b")]);
  expect(relationUnknown([S("e"), S("b")])).toBe(true);
  expect(unknownRelationNote(S("e"), S("b"))).toContain(`whether ${"b".repeat(7)} is an ancestor of ${"e".repeat(7)}`);
});
