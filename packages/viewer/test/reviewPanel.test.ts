import { afterEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { reviewPanelEntries } from "../src/components/git/changesMenu.tsx";
import { type Comparison, setReviewOpen, useCompareDialog } from "../src/lib/compareDialog.ts";

/* The comparison's "Comments and review" panel: folded until opened, and its header's menu. */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const comparison: Comparison = { dir: "/p", request: { base: "main", request: "refs/pull/12/head" } as Comparison["request"], label: "#12" };

afterEach(() => useCompareDialog.setState({ comparison: undefined }));

describe("review panel", () => {
  test("its header's menu: open or fold, then the request's page", () => {
    const o = { title: "Comments and review", toggle: () => {} };
    expect(labels(reviewPanelEntries({ ...o, open: false, url: "https://github.com/a/b/pull/12" }))).toEqual(["Open Comments and review", "|", "Open in browser", "Copy link"]);
    // a branch has no page
    expect(labels(reviewPanelEntries({ ...o, open: true }))).toEqual(["Fold Comments and review"]);
  });

  test("opening it is kept on the comparison, and does nothing without one", () => {
    setReviewOpen(true);
    expect(useCompareDialog.getState().comparison).toBeUndefined();
    useCompareDialog.setState({ comparison });
    setReviewOpen(true);
    expect(useCompareDialog.getState().comparison).toEqual({ ...comparison, reviewOpen: true });
  });
});
