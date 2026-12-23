import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { scanMenuEntries } from "../src/components/menus/scanMenu.tsx";
import { progressOf, scanOutcome, scanSteps, scanTitle } from "../src/lib/scanProgress.ts";
import type { ScanState } from "../src/store.ts";

const scan = (over: Partial<ScanState> = {}): ScanState => ({ path: "/w/shop-web", phase: "structure", stage: "parse", withTypes: true, startedAt: 0, ...over });
const parse = { done: 602, total: 1204 };

describe("the status bar's reading item", () => {
  test("one bar: files fill the first half, types the second; loading types has a clock", () => {
    expect(progressOf(scan(), 0)).toEqual({ value: 0, text: "Finding files…" });
    expect(progressOf(scan({ parse }), 0)).toEqual({ value: 25, text: "Reading files · 602 / 1,204" });
    expect(progressOf(scan({ phase: "types", types: { done: 0, total: 1204, loading: true, since: 1000 } }), 5900)).toEqual({ value: 50, text: "Loading types… 4.9s" });
    expect(progressOf(scan({ phase: "types", types: { done: 602, total: 1204, loading: false, since: 0 } }), 0)).toEqual({ value: 75, text: "Adding types · 602 / 1,204" });
    expect(progressOf(scan({ parse, withTypes: false }), 0).value).toBe(50);
  });
  test("the steps: done, now, next", () => {
    expect(scanSteps(scan({ parse }), 0).map((s) => `${s.name}:${s.state}:${s.value ?? ""}`)).toEqual(["Reading files:now:602 / 1,204", "Building the diagram:next:", "Loading types:next:", "Adding types:next:"]);
    expect(scanSteps(scan({ phase: "types", parse, types: { done: 5, total: 9, loading: false, since: 0 } }), 0).map((s) => s.state)).toEqual(["done", "done", "done", "now"]);
    expect(scanSteps(scan({ withTypes: false }), 0)).toHaveLength(2);
  });
  test("a good end gives the place back; a failure, a stop and missing types are said", () => {
    expect(scanOutcome(undefined)).toBeUndefined();
    expect(scanOutcome(scan({ phase: "typed", typed: true }))).toBeUndefined();
    expect(scanOutcome(scan({ phase: "typed", typed: false }))).toBe("untyped");
    expect(scanOutcome(scan({ phase: "cancelled" }))).toBe("cancelled");
    // a quiet refresh tells only its failure
    expect(scanOutcome(scan({ phase: "cancelled", quiet: true }))).toBeUndefined();
    expect(scanOutcome(scan({ phase: "typed", typed: false, quiet: true }))).toBeUndefined();
    expect(scanOutcome(scan({ phase: "failed", quiet: true }))).toBe("failed");
    expect(scanTitle(scan())).toBe("Opening shop-web");
    expect(scanTitle(scan({ reason: "outdated" }))).toBe("Updating shop-web");
    expect(scanTitle(scan({ phase: "failed" }))).toBe("Couldn't read shop-web");
  });
  test("its menu: Cancel while it runs; Try again, the message and Dismiss after a failure", () => {
    const labels = (es: MenuEntry[]) => es.flatMap((e) => (e.type === "separator" ? [] : [String(e.label)]));
    const a = { show() {}, retry() {}, cancel() {}, dismiss() {} };
    const running = labels(scanMenuEntries(scan({ parse }), a));
    expect(running[0]).toBe("Show the steps");
    expect(running.at(-1)).toBe("Cancel reading");
    expect(running).not.toContain("Try again");
    const failed = labels(scanMenuEntries(scan({ phase: "failed", message: "boom" }), a));
    expect(failed.slice(0, 3)).toEqual(["Show why", "Try again", "Copy the message"]);
    expect(failed).toContain("Ask Claude about this");
    expect(failed.at(-1)).toBe("Dismiss");
  });
});
