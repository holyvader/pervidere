import { describe, expect, test } from "bun:test";
import { elementDelta, elementRange, hunkAnchor, hunksOf, importedNames, revertEdit } from "../src/lib/baseDelta.ts";
import { diffLines } from "../src/lib/lineDiff.ts";

const MASTER = `"use client";

import type { Todo } from "@/lib/data";
import { formatTitle } from "@/lib/format";
import { useToggle } from "@/hooks/useToggle";

export function TodoItem({ todo }: { todo: Todo }) {
  const { on: done, toggle } = useToggle(todo.done);
  return (
    <li>
      <input type="checkbox" checked={done} onChange={toggle} />
      <span>{formatTitle(todo.title)}</span>
      <small className="meta">#{todo.id}</small>
    </li>
  );
}
`;
const BRANCH = `"use client";

import { useState } from "react";
import type { Todo } from "@/lib/data";
import { formatTitle } from "@/lib/format";
import { DueBadge } from "@/components/DueBadge";

export function TodoItem({ todo, compact }: { todo: Todo; compact?: boolean }) {
  const [done, setDone] = useState(todo.done);
  const toggle = (next: boolean): void => setDone(next);
  return (
    <li className={compact ? "todo todo--compact" : "todo"}>
      <input type="checkbox" checked={done} onChange={(e) => toggle(e.target.checked)} />
      <span>{formatTitle(todo.title, { max: 48 })}</span>
      {todo.due && <DueBadge due={todo.due} />}
    </li>
  );
}
`;

describe("base delta", () => {
  test("finds a declaration's lines", () => {
    expect(elementRange(MASTER, "TodoItem")).toEqual({ from: 7, to: 16 });
    expect(elementRange(BRANCH, "TodoItem")).toEqual({ from: 8, to: 18 });
    expect(elementRange("export const a = (x: number) =>\n  x + 1;\nconst b = 2;\n", "a")).toEqual({ from: 1, to: 2 });
    expect(elementRange(MASTER, "Nope")).toBeUndefined();
  });

  test("reads imports", () => {
    expect([...importedNames(BRANCH)].sort()).toEqual(["DueBadge", "formatTitle", "useState"]);
    expect([...importedNames(`import React, { a as b } from "x";\nimport * as ns from "y";`)].sort()).toEqual(["React", "b", "ns"]);
  });

  test("says what changed in a component, by kind", () => {
    const d = elementDelta("TodoItem", BRANCH, 8, 18, MASTER);
    expect(d.change).toBe("changed");
    expect(d.wasAt).toBe(7);
    const rows = d.rows.map((r) => `${r.group} ${r.sign} ${r.text}${r.was ? ` (was ${r.was})` : ""}`);
    expect(rows).toEqual([
      "Props + compact?: boolean",
      "Hooks - useToggle(todo.done)",
      "Hooks + useState(todo.done)",
      "Renders + <DueBadge>",
      "Renders - <small>",
      "Calls ~ formatTitle(todo.title, { max: 48 }) (was formatTitle(todo.title))",
    ]);
    expect(d.added).toBeGreaterThan(0);
    expect(d.removed).toBeGreaterThan(0);
  });

  test("a new element is added, every row a +", () => {
    const d = elementDelta("TodoItem", BRANCH, 8, 18, undefined);
    expect(d.change).toBe("added");
    expect(d.rows.every((r) => r.sign === "+")).toBe(true);
    expect(d.removed).toBe(0);
  });

  test("hunks keep context around changed runs", () => {
    const d = elementDelta("TodoItem", BRANCH, 8, 18, MASTER);
    const hs = hunksOf(d.lines, 1);
    expect(hs.length).toBeGreaterThan(0);
    for (const h of hs) expect(h.some((l) => l.type !== "same")).toBe(true);
  });
});

describe("Code peek: where it hangs, and Revert to master", () => {
  const lines = (s: string) => s.split("\n");
  test("a changed run hangs under its last added line; removed-only under the line before it", () => {
    const changed = diffLines(lines("a\nb\nc"), lines("a\nB\nc"));
    expect(hunkAnchor(hunksOf(changed)[0]!, 99)).toBe(2);
    const removed = diffLines(lines("a\nb\nc"), lines("a\nc"));
    expect(hunkAnchor(hunksOf(removed)[0]!, 99)).toBe(1);
  });
  test("revert puts the base's lines back over the added ones", () => {
    const now = lines("a\nB\nX\nc");
    const h = hunksOf(diffLines(lines("a\nb\nc"), now))[0]!;
    expect(revertEdit(h, now)).toEqual({ from: 2, to: 3, lines: ["b"] });
  });
  test("removed lines come back after the line before them (an insert)", () => {
    const now = lines("a\nc");
    const h = hunksOf(diffLines(lines("a\nb\nc"), now))[0]!;
    expect(revertEdit(h, now)).toEqual({ from: 2, to: 1, lines: ["b"] });
  });
  test("added lines only: they go", () => {
    const now = lines("a\nn\nc");
    const h = hunksOf(diffLines(lines("a\nc"), now))[0]!;
    expect(revertEdit(h, now)).toEqual({ from: 2, to: 2, lines: [] });
  });
  test("nothing when the text changed since (the lines don't match any more)", () => {
    const h = hunksOf(diffLines(lines("a\nb\nc"), lines("a\nB\nc")))[0]!;
    expect(revertEdit(h, lines("a\nedited\nc"))).toBeUndefined();
  });
});
