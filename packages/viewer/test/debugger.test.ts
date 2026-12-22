import { beforeEach, describe, expect, test } from "bun:test";
import type { DebugFrame, DebugPaused } from "@pervidere/schema";
import { firstOwnFrame, moveBreakpoints, pausedReason, setBreakpoint, shortSite, toggleBreakpoint, useDebugger } from "../src/lib/debugger.ts";

const frame = (name: string, extra: Partial<DebugFrame> = {}): DebugFrame => ({ id: name, name, url: "http://x/" + name, scopes: [], ...extra });

beforeEach(() => useDebugger.setState({ breakpoints: [] }));

describe("breakpoints", () => {
  test("a click sets one on the line, another clears it", () => {
    toggleBreakpoint("src/A.tsx", 7);
    expect(useDebugger.getState().breakpoints).toMatchObject([{ file: "src/A.tsx", line: 7, enabled: true }]);
    toggleBreakpoint("src/A.tsx", 7);
    expect(useDebugger.getState().breakpoints).toEqual([]);
  });

  test("a condition or a log message is set on the line's breakpoint; empty text clears it", () => {
    setBreakpoint("src/A.tsx", 3, { condition: "x > 1" });
    expect(useDebugger.getState().breakpoints).toMatchObject([{ line: 3, condition: "x > 1" }]);
    setBreakpoint("src/A.tsx", 3, { log: "x", condition: "" });
    const [b] = useDebugger.getState().breakpoints;
    expect(b).toMatchObject({ line: 3, log: "x" });
    expect(b!.condition).toBeUndefined();
    setBreakpoint("src/A.tsx", 3, { log: "  " });
    expect(useDebugger.getState().breakpoints[0]!.log).toBeUndefined();
    expect(useDebugger.getState().breakpoints).toHaveLength(1);
  });

  test("typing moves them with their lines; a removed line takes its breakpoint; other files stay", () => {
    toggleBreakpoint("src/A.tsx", 5);
    toggleBreakpoint("src/A.tsx", 9);
    toggleBreakpoint("src/B.tsx", 5);
    // two lines inserted above line 5, line 9 deleted
    moveBreakpoints("src/A.tsx", (l) => (l === 9 ? undefined : l + 2));
    const list = useDebugger.getState().breakpoints.map((b) => `${b.file}:${b.line}`).sort();
    expect(list).toEqual(["src/A.tsx:7", "src/B.tsx:5"]);
  });

  test("two moved onto one line keep one", () => {
    toggleBreakpoint("src/A.tsx", 5);
    toggleBreakpoint("src/A.tsx", 6);
    moveBreakpoints("src/A.tsx", () => 5);
    expect(useDebugger.getState().breakpoints).toHaveLength(1);
  });
});

describe("a pause", () => {
  test("shows the topmost frame of the project's own code", () => {
    const p: DebugPaused = { reason: "breakpoint", frames: [frame("lib", { library: true, file: "x.js", line: 1 }), frame("noSource"), frame("onClick", { file: "src/A.tsx", line: 7 })] };
    expect(firstOwnFrame(p)).toBe(2);
    expect(firstOwnFrame({ reason: "other", frames: [frame("a")] })).toBe(0);
  });

  test("says why it paused", () => {
    setBreakpoint("src/A.tsx", 3, { condition: "n > 2" });
    const id = useDebugger.getState().breakpoints[0]!.id;
    expect(pausedReason({ reason: "breakpoint", breakpoint: id, frames: [] })).toBe("Paused on a conditional breakpoint (n > 2)");
    expect(pausedReason({ reason: "step", frames: [] })).toBe("Paused after a step");
    expect(pausedReason({ reason: "exception", frames: [] })).toBe("Paused on an exception");
    expect(pausedReason({ reason: "debugCommand", frames: [] })).toBe("Paused");
  });

  test("a site by its file's name", () => {
    expect(shortSite("src/components/A.tsx", 7)).toBe("A.tsx:7");
    expect(shortSite(undefined)).toBe("");
  });
});
