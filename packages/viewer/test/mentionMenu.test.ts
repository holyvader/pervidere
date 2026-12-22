import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { mentionCopies, mentionTitle, youSteps } from "../src/components/plugins/mentionMenu.ts";

/* The @mention menus in a Jira / Linear ticket (Bart 2026-12-16, design D). */
const labels = (es: MenuEntry[]) => es.map((e) => ("label" in e ? e.label : "—"));

describe("mention menus", () => {
  test("no mention of you: no steps; one: Next only; two or more: Next and Previous", () => {
    const jumps: number[] = [];
    expect(youSteps(0, () => {})).toEqual([]);
    expect(labels(youSteps(1, () => {}))).toEqual(["Next mention of you"]);
    const two = youSteps(2, (s) => jumps.push(s));
    expect(labels(two)).toEqual(["Next mention of you", "Previous mention of you"]);
    for (const e of two) if (e.type === "item") e.onSelect?.();
    expect(jumps).toEqual([1, -1]);
  });
  test("a mention: Copy name (without the @) and Copy @mention", () => {
    const copied: [string, string][] = [];
    const es = mentionCopies("@@Dana Kim ", (v, w) => copied.push([v, w]));
    expect(labels(es)).toEqual(["Copy name", "Copy @mention"]);
    for (const e of es) if (e.type === "item") e.onSelect?.();
    expect(copied).toEqual([
      ["Dana Kim", "the name"],
      ["@Dana Kim", "the mention"],
    ]);
  });
  test("the title says when it is you", () => {
    expect(mentionTitle("@Dana Kim", false)).toBe("@Dana Kim");
    expect(mentionTitle("@Bart Kowalski", true)).toBe("@Bart Kowalski (you)");
  });
});
