import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { MenuEntry } from "@pervidere/design-system";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as themes from "../../design-system/src/appThemes.ts";
import { contrast, mix, oklch } from "../../design-system/src/color.ts";
import { DesignSystemProvider, NoticeCard, type NoticeCardProps, type NoticeKind } from "../../design-system/src/index.ts";
import { NOTICE_TONES } from "../../design-system/src/statusTones.ts";
import { copyText } from "../src/components/menus/menuParts.ts";
import { noticeEntries } from "../src/components/menus/noticeMenu.tsx";
import { useExplorer } from "../src/store.ts";

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const src = (p: string) => Bun.file(join(import.meta.dir, "../..", p)).text();
const KINDS: NoticeKind[] = ["done", "info", "warning", "failed"];

describe("the app's messages", () => {
  const card = (kind: NoticeKind) => renderToStaticMarkup(createElement(DesignSystemProvider, null, createElement(NoticeCard, { kind, action: { label: "Undo", onClick: () => {} }, onClose: () => {} } as NoticeCardProps, "Attached it")));

  test("LOOK-R45 each kind has its own icon, and only a failure interrupts a screen reader", () => {
    const html = KINDS.map(card);
    expect(new Set(html.map((h) => h.match(/<svg[\s\S]*?<\/svg>/)![0])).size).toBe(4);
    expect(html.map((h) => h.match(/role="(alert|status)"/)![1])).toEqual(["status", "status", "status", "alert"]);
    for (const h of html) expect(h).toMatch(/pv-cut[\s\S]*Attached it[\s\S]*Undo[\s\S]*aria-label="Close"/);
  });

  test("LOOK-R45 only a failure's card is tinted, with a line on top", async () => {
    const css = await src("design-system/src/components/noticeCard.css");
    for (const k of KINDS) expect(css).toContain(`notice-${k}-solid`);
    expect(css.match(/\[data-kind="(\w+)"\][^{]*\{[^}]*(?:background|border-color):/g)!.every((m) => m.includes("failed"))).toBe(true);
    expect(css).toMatch(/\[data-kind="failed"\]::before/);
    expect(css).toMatch(/\.dark \.pv-notice\[data-kind="failed"\] \.pv-notice__action \{ color: var\(--kind\)/);
  });

  test("LOOK-R45 one place for every view", async () => {
    expect((await src("viewer/src/App.tsx")).match(/<Notice \/>/g)).toHaveLength(1);
  });

  test("LOOK-R45 the colours are the theme's to set, and show in every built-in theme", () => {
    expect(themes.THEME_COLOR_FIELDS.filter((f) => f.group === "Notifications").map((f) => f.key)).toEqual([...themes.NOTICE_COLOR_KEYS]);
    for (const base of themes.BUILT_IN_THEMES) {
      const d = themes.noticeDefaults(base);
      const { background, text } = base.colors;
      for (const k of themes.NOTICE_COLOR_KEYS) expect([base.id, k, contrast(d[k], background) >= 3]).toEqual([base.id, k, true]);
const dark = base.mode === "dark";
      const card = dark ? mix(background, mix("#000000", d.noticeFailed, 0.35), 0.75) : mix(background, d.noticeFailed, 0.2);
      // its words, and its action, which is red too
      expect([base.id, contrast(text, card) >= 4.5]).toEqual([base.id, true]);
      expect([base.id, contrast(dark ? d.noticeFailed : mix(text, d.noticeFailed, 0.65), card) >= 4.5]).toEqual([base.id, true]);
      expect(themes.noticeTokens(base)).toEqual({});
    }
    expect(themes.noticeDefaults(themes.BUILT_IN_THEMES.find((t) => t.mode === "dark")!).noticeDone).toBe(oklch(...NOTICE_TONES.dark.done));
    const base = themes.BUILT_IN_THEMES[0]!;
    expect(themes.noticeTokens({ colors: { ...base.colors, noticeDone: "#888888" } })).toEqual({ "notice.done.solid": "#888888" });
  });

  test("a message's right-click menu: what it offers, its words, Close", () => {
    expect(labels(noticeEntries("Saved", () => {}, { label: "Undo", run: () => {} }))).toEqual(["Undo", "|", "Copy message", "|", "Close"]);
    expect(labels(noticeEntries("Saved", () => {}))).toEqual(["Copy message", "|", "Close"]);
  });
});

describe("copying", () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "window");
  const clipboard = (writeText: (t: string) => Promise<void>) => Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: { navigator: { clipboard: { writeText } } } });
  afterEach(() => {
    if (had) Object.defineProperty(globalThis, "window", had);
    else delete (globalThis as { window?: unknown }).window;
    useExplorer.getState().notify(undefined);
  });

  test("LOOK-R46 a copy that worked says nothing, one that didn't says so", async () => {
    // (another test file's message may still be up)
    useExplorer.getState().notify(undefined);
    let got = "";
    clipboard(async (t) => void (got = t));
    copyText("app/page.tsx", "the path");
    await Bun.sleep(5);
    expect([got, useExplorer.getState().notice]).toEqual(["app/page.tsx", undefined]);
    clipboard(() => Promise.reject(new Error("no")));
    copyText("app/page.tsx", "the path");
    await Bun.sleep(5);
    expect(useExplorer.getState().notice).toContain("the path");
    expect(useExplorer.getState().noticeKind).toBe("failed");
  });
});
