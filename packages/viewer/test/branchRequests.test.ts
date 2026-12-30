import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { HostRequestRow } from "@pervidere/schema";
import { requestNumberMenu } from "../src/components/projects/requestMenu.tsx";
import { requestOf, requestWord } from "../src/lib/branchRequests.ts";

const r = (number: number, headBranch: string, over: Partial<HostRequestRow> = {}): HostRequestRow => ({ number, provider: "gitlab", ref: "", sha: "abc1234def", title: `R${number}`, headBranch, baseBranch: "main", state: "open", url: `https://git.example.test/x/-/merge_requests/${number}`, source: "glab", ...over });
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));

describe("a branch's pull / merge request", () => {
  test("the newest open one of that branch, before any merged one", () => {
    const list = [r(3, "a"), r(9, "a"), r(12, "a", { state: "merged" }), r(20, "b")];
    expect(requestOf(list, "a", "abc1234")?.number).toBe(9);
    expect(requestOf(list, "c", "abc1234")).toBeUndefined();
    expect(requestOf(list, undefined, "abc1234")).toBeUndefined();
    expect(requestOf(undefined, "a", "abc1234")).toBeUndefined();
  });
  test("merged only while the branch is still at the merged commit", () => {
    const list = [r(12, "a", { state: "merged" })];
    expect(requestOf(list, "a", "abc1234")?.number).toBe(12);
    expect(requestOf(list, "a", "fff0000")).toBeUndefined();
    expect(requestOf(list, "a", undefined)).toBeUndefined();
  });
  test("the word beside the number", () => {
    expect([r(1, "a"), r(1, "a", { draft: true }), r(1, "a", { state: "merged" })].map(requestWord)).toEqual(["", "draft", "merged"]);
  });
  test("LOOK-R37 its menu: open, copy, review; a merged one has no place in the app's list", () => {
    expect(labels(requestNumberMenu(r(482, "a"), "/w/web"))).toEqual(["Open !482 in Compare", "Open !482 in the browser", "Show !482 in Merge requests", "|", "Copy", "|", "Ask Claude to review"]);
    expect(labels(requestNumberMenu(r(151, "a", { provider: "github", state: "merged" }), "/w/web"))).toEqual(["Open #151 in the browser", "|", "Copy"]);
  });
});
