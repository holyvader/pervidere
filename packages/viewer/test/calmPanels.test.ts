import { expect, test } from "bun:test";
import { join } from "node:path";
import type { JsxNode } from "@pervidere/schema";
import { commitEntries, outlineMenu, pathFileMenu, revertWords, zoomMenu } from "../src/components/menus/panelMenus.tsx";
import { elementNames } from "../src/lib/renderTree.ts";

/* Changes, the trees, the Diagram, the Live preview and Details with less in sight. In the browser: e2e/calmPanels.ts, e2e/commit.ts. */

const src = join(import.meta.dir, "../src");
const read = (file: string) => Bun.file(join(src, file)).text();
const labels = (es: { type: string; label?: unknown }[]) => es.map((e) => (e.type === "separator" ? "|" : e.label));

test("LOOK-R19 a button with the cut shape keeps it when its own class resets everything", async () => {
  const shapes = await Bun.file(join(src, "../../design-system/src/shapes.css")).text();
  // stronger than one class, so `.x { all: unset }` doesn't win over it
  expect(shapes).toMatch(/button\.pv-cut:not\(\.pv-cut--mirror\) \{[^}]*corner-shape: round bevel round bevel/);
  expect(await read("components/git/ChangesView.tsx")).toMatch(/pv-scm__commit pv-cut pv-cut--sm[\s\S]*pv-scm__showall pv-cut pv-cut--sm/);
  const base = await read("components/compare/BaseCompare.tsx");
  expect(base).toContain('className="pv-base-btn pv-cut pv-cut--sm"');
  expect(base).not.toMatch(/className="pv-base-btn(?! pv-cut pv-cut--sm")/);
});

test("LOOK-R20 Changes: the buttons first, then the one Revert, then the files", async () => {
  const view = await read("components/git/ChangesView.tsx");
  const at = ['className="pv-scm__against"', "<ChangeActions", "<RevertBar", 'aria-label="Changed files"'].map((s) => view.indexOf(s));
  expect(at.every((i, n) => i > (at[n - 1] ?? 0))).toBe(true);
  const done: boolean[] = [];
  const entries = commitEntries("Commit 2 files", (push) => done.push(!!push));
  expect(labels(entries)).toEqual(["Commit 2 files…", "Commit 2 files and push…"]);
  for (const e of entries) if (e.type === "item") e.onSelect?.();
  // (once the menu has closed: its focus going back would close the dialog)
  expect(done).toEqual([]);
  await Bun.sleep(5);
  expect(done).toEqual([false, true]);
  expect([revertWords(0, 7), revertWords(2, 7), revertWords(1, 7), revertWords(7, 7)].map((w) => w.label)).toEqual(["Revert all", "Revert 2 files", "Revert 1 file", "Revert all"]);
});

test("LOOK-R21 both trees draw the same tools", async () => {
  for (const file of ["RenderTreeView", "CallTreeView"]) {
    const view = await read(`components/views/${file}.tsx`);
    expect(view.match(/<TreeTools /g), file).toHaveLength(1);
    expect(view, file).not.toMatch(/name="Expand all"|label="Expand all"/);
  }
  const tools = await read("components/views/TreeTools.tsx");
  expect(tools.indexOf("Filter (")).toBeLessThan(tools.indexOf('name="Expand all"'));
  expect(tools.indexOf('name="Expand all"')).toBeLessThan(tools.indexOf('name="Collapse all"'));
});

test("LOOK-R22 zoom has a box of its own with a menu, Outline a menu with the choice ticked", () => {
  const done: unknown[] = [];
  const zoom = zoomMenu({ zoom: (by) => done.push(by), reset: () => done.push("100"), fit: () => done.push("fit"), minimap: true, setMinimap: (on) => done.push(on) });
  expect(labels(zoom)).toEqual(["Zoom in", "Zoom out", "Zoom to 100%", "Fit everything", "|", "Hide the minimap"]);
  for (const e of zoom) if (e.type === "item") e.onSelect?.();
  expect(done).toEqual([1, -1, "100", "fit", false]);
  expect(labels(outlineMenu("all", () => {}))).toEqual(["Changed components", "All components ✓", "None"]);
});

test("LOOK-R23 the long lists of Details start closed, each with a line of what is in it", async () => {
  const view = await read("components/DetailsPanel.tsx");
  for (const title of ["Hooks", "Context", "Render tree", "Uses"]) expect(view, title).toMatch(new RegExp(`<Section title="${title}" defaultOpen=\\{false\\} summary=`));
  for (const title of ["Props", "Used by"]) expect(view, title).toMatch(new RegExp(`<Section title="${title}" count=`));
  const el = (tag: string, children: JsxNode[] = []) => ({ tag, children }) as unknown as JsxNode;
  expect(elementNames([el("article", [el("h3"), el("Price"), el("p", [el("Price")])])])).toEqual(["article", "h3", "Price", "p"]);
  // the path's file: its details first, where the details are of something in it
  expect(labels(pathFileMenu("src/a.ts", 3, () => {}))[0]).toBe("Show the file's details");
  expect(labels(pathFileMenu("src/a.ts"))[0]).not.toBe("Show the file's details");
});
