import { beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { warningEntries, warningsAreaEntries } from "../src/components/menus/warningsMenu.tsx";
import { MAX_WARNINGS, clearWarnings, dropWarnings, formatKey, formatWarnings, markWarningsSeen, useWarnings, warn, warningText } from "../src/lib/warnings.ts";

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));
const sub = (es: MenuEntry[], value: string) => {
  const e = es.find((x) => "value" in x && x.value === value);
  return e?.type === "submenu" ? e.entries : [];
};

// Bart's case (2026-12-18): pnpm's shell launcher read as JS by the formatter
const PRETTIER_ERR = `2 | basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")\n^ error: Expected ")" but found ""$(echo ""`;

beforeEach(clearWarnings);

describe("status bar warnings", () => {
  test("a format failure is a warning (title + the tool's message), not a notice", () => {
    formatWarnings("/p", "apps/web/payments.json", { error: PRETTIER_ERR, name: "Prettier" }, true);
    const [w] = useWarnings.getState().list;
    expect(w).toMatchObject({ key: formatKey("/p", "apps/web/payments.json"), title: "Prettier couldn't format payments.json", detail: PRETTIER_ERR, file: "apps/web/payments.json", source: "Prettier", count: 1 });
    expect(useWarnings.getState().unseen).toBe(1);
  });

  test("the same file again counts up and moves to the top; formatted fine, it goes", () => {
    formatWarnings("/p", "a.ts", { error: "bad", name: "Biome" }, true);
    formatWarnings("/p", "b.ts", { error: "bad", name: "Biome" }, true);
    formatWarnings("/p", "a.ts", { error: "worse", name: "Biome" }, true);
    expect(useWarnings.getState().list.map((w) => [w.file, w.count, w.detail])).toEqual([["a.ts", 2, "worse"], ["b.ts", 1, "bad"]]);
    formatWarnings("/p", "a.ts", { text: "ok", name: "Biome" }, true);
    expect(useWarnings.getState().list.map((w) => w.file)).toEqual(["b.ts"]);
  });

  test("lint failures get their own warning; no formatter only when asked, not on save", () => {
    formatWarnings("/p", "a.ts", { text: "x", lintError: "ESLint: Oops! Something went wrong", name: "Prettier" }, true);
    expect(useWarnings.getState().list.map((w) => [w.title, w.detail])).toEqual([["ESLint couldn't fix a.ts", "Oops! Something went wrong"]]);
    clearWarnings();
    formatWarnings("/p", "a.ts", { error: "No formatter is configured for this file" }, true);
    expect(useWarnings.getState().list).toHaveLength(0);
    formatWarnings("/p", "a.ts", { error: "No formatter is configured for this file" }, false);
    expect(useWarnings.getState().list[0]?.title).toBe("No formatter for a.ts");
    formatWarnings("/p", "a.ts", { error: "Prettier is configured (.prettierrc) but not installed in this repository", name: "Prettier" }, true);
    expect(useWarnings.getState().list[0]?.title).toBe("Prettier isn't installed");
  });

  test("seen, dropped, capped", () => {
    for (let i = 0; i < MAX_WARNINGS + 5; i++) warn({ key: `k${i}`, title: `w${i}`, source: "t" });
    expect(useWarnings.getState().list).toHaveLength(MAX_WARNINGS);
    expect(useWarnings.getState().list[0]?.title).toBe(`w${MAX_WARNINGS + 4}`);
    markWarningsSeen();
    expect(useWarnings.getState().unseen).toBe(0);
    dropWarnings(`k${MAX_WARNINGS + 4}`);
    expect(useWarnings.getState().list[0]?.title).toBe(`w${MAX_WARNINGS + 3}`);
    expect(warningText({ key: "k", title: "T", detail: "D", source: "s", at: 0, count: 1 })).toBe("T\nD");
  });
});

describe("warnings menus", () => {
  test("a warning row: open · settings · copy · Ask Claude · dismiss last", () => {
    const w = { key: "k", title: "Prettier couldn't format payments.json", detail: "boom", file: "apps/web/payments.json", source: "Prettier", at: 0, count: 1 };
    const es = warningEntries(w);
    expect(labels(es)).toEqual(["Open payments.json", "Formatter settings…", "|", "Copy", "|", "Ask Claude about this warning", "|", "Dismiss"]);
    expect(labels(sub(es, "copy"))).toEqual(["Message and details", "Details only", "|", "Name", "Relative path", "Absolute path"]);
    // no file, no details: nothing to open or copy alone
    expect(labels(warningEntries({ ...w, file: undefined, detail: undefined }))[0]).toBe("Formatter settings…");
    expect(labels(sub(warningEntries({ ...w, file: undefined, detail: undefined }), "copy"))).toEqual(["Message and details"]);
  });

  test("the chip and the list's empty area: show · settings · copy all · Ask Claude · clear last", () => {
    warn({ key: "k", title: "T", source: "s" });
    const list = useWarnings.getState().list;
    expect(labels(warningsAreaEntries(list, () => {}))).toEqual(["Show warnings", "|", "Formatter settings…", "|", "Copy all warnings", "|", "Ask Claude about these warnings", "|", "Clear all warnings"]);
    expect(labels(warningsAreaEntries(list))[0]).toBe("Formatter settings…");
    const clear = warningsAreaEntries(list).find((e) => e.type === "item" && e.value === "clear");
    if (clear?.type === "item") clear.onSelect();
    expect(useWarnings.getState().list).toHaveLength(0);
  });
});
