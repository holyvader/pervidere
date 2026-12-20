import { describe, expect, test } from "bun:test";
import { panelMenuEntries } from "../src/lib/fileViewMenus.ts";
import { followFileOnDiagram } from "../src/lib/codeEditor.ts";
import { useExplorer } from "../src/store.ts";

// the right dock (design: side panels): a panel's menu, and the Diagram following the editor
describe("a panel's right-click menu (CLAUDE.md: a unit test for each new menu)", () => {
  const labels = (es: ReturnType<typeof panelMenuEntries>) => es.map((e) => (e.type === "item" ? e.label : e.type === "separator" ? "|" : e.label));
  test("hide it, show or hide the other, then reset the width", () => {
    const picked: string[] = [];
    const es = panelMenuEntries({ id: "diagram", panels: { diagram: true, preview: false }, onPanel: (p) => picked.push(p), onResetWidth: () => picked.push("width") });
    expect(labels(es)).toEqual(["Hide Diagram", "Show Live preview", "|", "Reset the Panel Width"]);
    for (const e of es) if (e.type === "item") e.onSelect?.();
    expect(picked).toEqual(["diagram", "preview", "width"]);
    expect(labels(panelMenuEntries({ id: "preview", panels: { diagram: true, preview: true }, onPanel: () => {}, onResetWidth: () => {} }))).toEqual(["Hide Live preview", "Hide Diagram", "|", "Reset the Panel Width"]);
  });
});

describe("the Diagram follows the editor's file", () => {
  const graph = (ids: string[]) => ({ elements: ids.map((id) => ({ id })) }) as unknown as ReturnType<typeof useExplorer.getState>["graph"];
  const snapshot = { rootDir: "/p", nodes: { "a.tsx": { id: "a.tsx", kind: "module", name: "a.tsx", filePath: "a.tsx" }, "b.tsx": { id: "b.tsx", kind: "module", name: "b.tsx", filePath: "b.tsx" } }, edges: [] } as never;
  test("a file drawn there is centred (not selected); one not drawn isn't added; not while the work is in the diagram", () => {
    const was = useExplorer.getState();
    try {
      useExplorer.setState({ snapshot, graph: graph(["a.tsx"]), panels: { diagram: true, preview: false }, area: "editor", selectedId: undefined, focusId: undefined });
      followFileOnDiagram("b.tsx");
      expect(useExplorer.getState().focusId).toBeUndefined();
      expect(useExplorer.getState().visible).not.toContain("b.tsx");
      followFileOnDiagram("a.tsx");
      expect(useExplorer.getState().focusId).toBe("a.tsx");
      expect(useExplorer.getState().selectedId).toBeUndefined();
      useExplorer.setState({ focusId: undefined, area: "diagram" });
      followFileOnDiagram("a.tsx");
      expect(useExplorer.getState().focusId).toBeUndefined();
      useExplorer.setState({ area: "editor", panels: { diagram: false, preview: false } });
      followFileOnDiagram("a.tsx");
      expect(useExplorer.getState().focusId).toBeUndefined();
    } finally {
      useExplorer.setState({ snapshot: was.snapshot, graph: was.graph, panels: was.panels, area: was.area, selectedId: was.selectedId, focusId: was.focusId });
    }
  });
});
