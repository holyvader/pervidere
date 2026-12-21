import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@rae/design-system";
import type { GitStatusFile, Snapshot } from "@rae/schema";
import { needsReveal } from "../src/lib/treeReveal.ts";
import { CHANGE_GROUPS, fileExpandable, filesWithDeclarations } from "../src/lib/changesList.ts";
import { limitTone, limitsText, usedPercent, usedText } from "../src/lib/planLimits.ts";
import { topAndRest } from "../src/lib/coverageView.ts";
import { notMeasuredMenu } from "../src/components/coverage/coverageMenus.tsx";
import { panelMenuEntries, previewBarEntries } from "../src/lib/fileViewMenus.ts";
import { clampWidth, sashKeyWidth, treeSashMenu } from "../src/lib/sash.ts";
import { sidebarTabsMenu } from "../src/components/menus/sidebarTabsMenu.tsx";
import { currentFileGroup } from "../src/components/menus/diffTabMenu.tsx";

/* Bart's feedback of 2026-12-21, PR 1 (quick fixes): the rules behind each fix, and the new menus. */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const item = (es: MenuEntry[], value: string) => es.find((x) => x.type === "item" && x.value === value) as Extract<MenuEntry, { type: "item" }> | undefined;

describe("G3 / CM1: the tree scrolls to its selected row once per reveal", () => {
  test("a new selection or reveal scrolls; the same one again (a folder opened: new rows) doesn't", () => {
    expect(needsReveal("a\u00000", undefined)).toBe(true);
    expect(needsReveal("a\u00000", "a\u00000")).toBe(false);
    expect(needsReveal("b\u00000", "a\u00000")).toBe(true);
    // "Select opened file" bumps the nonce: the same row again
    expect(needsReveal("a\u00001", "a\u00000")).toBe(true);
    expect(needsReveal(undefined, "a\u00000")).toBe(false);
    expect(needsReveal("", undefined)).toBe(false);
  });
});

const f = (path: string, status: GitStatusFile["status"]): GitStatusFile => ({ path, status, additions: 1, deletions: 0 }) as GitStatusFile;

describe("AC1 / AC4: the Changes view's groups and chevrons", () => {
  test("two groups: tracked (M / A / D / R) and untracked", () => {
    expect(CHANGE_GROUPS.map((g) => g.title)).toEqual(["Changes", "Untracked"]);
    const files = [f("a.ts", "modified"), f("b.ts", "added"), f("c.ts", "deleted"), f("d.ts", "renamed"), f("e.ts", "untracked")];
    expect(files.filter(CHANGE_GROUPS[0]!.of).map((x) => x.path)).toEqual(["a.ts", "b.ts", "c.ts", "d.ts"]);
    expect(files.filter(CHANGE_GROUPS[1]!.of).map((x) => x.path)).toEqual(["e.ts"]);
  });
  test("files with declarations: not json, not a module alone", () => {
    const snap = {
      nodes: {
        "src/A.tsx": { id: "src/A.tsx", kind: "module", filePath: "src/A.tsx" },
        "src/A.tsx#A": { id: "src/A.tsx#A", kind: "component", filePath: "src/A.tsx", loc: { line: 1, col: 0 }, endLine: 3 },
        "package.json": { id: "package.json", kind: "module", filePath: "package.json" },
      },
    } as unknown as Snapshot;
    expect([...filesWithDeclarations(snap)]).toEqual(["src/A.tsx"]);
  });
  test("a chevron only when there can be something under the file", () => {
    expect(fileExpandable({ gone: false, declares: true })).toBe(true);
    expect(fileExpandable({ gone: false, declares: true, elements: [{}] })).toBe(true);
    // read, and none of its declarations changed (a spec's tests outside any declaration…)
    expect(fileExpandable({ gone: false, declares: true, elements: [] })).toBe(false);
    // json, styles: nothing declared
    expect(fileExpandable({ gone: false, declares: false })).toBe(false);
    expect(fileExpandable({ gone: true, declares: true })).toBe(false);
  });
});

describe("AC3: a diff tab leads back to the file", () => {
  test("Open current file, first, only on a diff tab", () => {
    expect(labels(currentFileGroup("src/a.ts", true))).toEqual(["Open current file"]);
    expect(item(currentFileGroup("src/a.ts", true), "current")?.hint).toBe("Esc");
    expect(currentFileGroup("src/a.ts", false)).toEqual([]);
  });
});

describe("AI4: the plan limits say what's used", () => {
  test("% used, the ring's number and the dropdown's words", () => {
    expect(usedPercent({ percent: 38 })).toBe(38);
    expect(usedPercent({ percent: 38.6 })).toBe(39);
    expect(usedPercent({ percent: 140 })).toBe(100);
    expect(usedText({ percent: 38 })).toBe("38% used");
    expect(limitsText([{ kind: "session", group: "session", label: "Session", percent: 38 } as never])).toBe("Session: 38% used");
  });
  test("the tone grows with what's used (75% amber, 90% red), or the server's grading", () => {
    expect(limitTone({ percent: 10 })).toBe("fg.muted");
    expect(limitTone({ percent: 75 })).toBe("diff.changed.fg");
    expect(limitTone({ percent: 90 })).toBe("diff.removed.fg");
    expect(limitTone({ percent: 10, severity: "warning" })).toBe("diff.changed.fg");
    expect(limitTone({ percent: 10, severity: "critical" })).toBe("diff.removed.fg");
  });
});

describe("T3: Not measured in this run", () => {
  test("the first five, the rest apart", () => {
    const names = ["a", "b", "c", "d", "e", "f", "g"];
    expect(topAndRest(names)).toEqual({ top: ["a", "b", "c", "d", "e"], rest: ["f", "g"] });
    expect(topAndRest(["a", "b"])).toEqual({ top: ["a", "b"], rest: [] });
  });
  test("its menu: Copy list · Copy paths", () => {
    expect(labels(notMeasuredMenu(["src/a/A.ts", "src/B.tsx"]))).toEqual(["Copy list", "Copy paths"]);
  });
});

describe("L2: the Live preview's address bar row holds the panel's menu", () => {
  test("the page's moves, then the panel's own entries", () => {
    const panel = panelMenuEntries({ id: "preview", panels: { diagram: false, preview: true }, onPanel: () => {}, onResetWidth: () => {} });
    const es = previewBarEntries({ connected: true, go: () => {}, reload: () => {}, panel });
    expect(labels(es)).toEqual(["Back", "Forward", "Reload", "|", "Hide Live preview", "Show Diagram", "|", "Reset the Panel Width"]);
    const off = previewBarEntries({ connected: false, go: () => {}, reload: () => {}, panel: [] });
    expect(labels(off)).toEqual(["Back", "Forward", "Reload"]);
    expect(item(off, "reload")?.disabled).toBe(true);
  });
});

describe("CM2: the Code dialog's tree sash", () => {
  test("widths stay within the limits; keys step 16 (⇧ 64), Home / End jump", () => {
    expect(clampWidth(100, 180, 600)).toBe(180);
    expect(clampWidth(900, 180, 600)).toBe(600);
    expect(clampWidth(300.4, 180, 600)).toBe(300);
    expect(sashKeyWidth("ArrowRight", false, 280, 180, 600)).toBe(296);
    expect(sashKeyWidth("ArrowLeft", true, 280, 180, 600)).toBe(216);
    expect(sashKeyWidth("Home", false, 280, 180, 600)).toBe(180);
    expect(sashKeyWidth("End", false, 280, 180, 600)).toBe(600);
    expect(sashKeyWidth("a", false, 280, 180, 600)).toBeUndefined();
  });
  test("its menu: Reset width (off at the default) · Hide the project tree", () => {
    let reset = 0;
    const es = treeSashMenu(400, 280, { reset: () => reset++, hide: () => {} });
    expect(labels(es)).toEqual(["Reset width", "|", "Hide the project tree"]);
    item(es, "reset")?.onSelect?.();
    expect(reset).toBe(1);
    expect(item(treeSashMenu(280, 280, { reset: () => {}, hide: () => {} }), "reset")?.disabled).toBe(true);
  });
});

describe("R4: the sidebar's tabs fold it whichever is shown", () => {
  test("Details shown", () => {
    expect(labels(sidebarTabsMenu(false, { pick: () => {}, minimize: () => {} }))).toEqual(["Details ✓", "Claude", "|", "Minimize the sidebar"]);
  });
  test("Claude shown: the same fold, and Close Claude", () => {
    const picked: boolean[] = [];
    let folded = 0;
    const es = sidebarTabsMenu(true, { pick: (c) => picked.push(c), minimize: () => folded++ });
    expect(labels(es)).toEqual(["Details", "Claude ✓", "|", "Minimize the sidebar", "Close Claude"]);
    item(es, "minimize")?.onSelect?.();
    item(es, "close")?.onSelect?.();
    expect(folded).toBe(1);
    expect(picked).toEqual([false]);
  });
});
