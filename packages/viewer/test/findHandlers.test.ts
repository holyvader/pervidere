import { describe, expect, test } from "bun:test";
import { pushFindHandler, runFindHandler } from "../src/lib/findText.ts";

describe("⌘F from the desktop menu (AC6): a dialog's own find answers first", () => {
  test("the latest mounted find takes it; one that passes lets the next try; none: the views' find", () => {
    expect(runFindHandler()).toBe(false);
    const calls: string[] = [];
    const popA = pushFindHandler(() => (calls.push("code dialog"), true));
    const popB = pushFindHandler(() => (calls.push("passes"), false));
    expect(runFindHandler()).toBe(true);
    expect(calls).toEqual(["passes", "code dialog"]);
    popB();
    popA();
    expect(runFindHandler()).toBe(false);
  });
});
