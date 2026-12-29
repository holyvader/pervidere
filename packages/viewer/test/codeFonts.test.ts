import { describe, expect, test } from "bun:test";
import { updatesSettingEntries } from "../src/components/updates/updatesMenus.tsx";
import { ASK_FOR_ALL, codeFontOptions, type CodeFonts, fontFamilies, isFixedWidth } from "../src/lib/codeFonts.ts";

const fonts: CodeFonts = { mono: ["Fira Code", "Menlo"], other: ["Arial"], access: "all" };
const listed = (value: string, f: CodeFonts | null) => codeFontOptions(value, f).map((o) => (o.group ? `${o.group}: ${o.label}` : o.label));

describe("Settings › Editor › Code font", () => {
  test("IDE-85 the app's font, then the fixed-width ones, then the others", () => {
    expect(listed("", fonts)).toEqual(["The app's (JetBrains Mono)", "Code fonts: Fira Code", "Code fonts: Menlo", "Other fonts: Arial"]);
    expect(listed("Menlo", fonts)).toEqual(listed("", fonts));
  });

  test("IDE-85 a font set earlier that isn't installed stays, and says so once that is known", () => {
    expect(listed("Hack", fonts)[1]).toBe("Hack (not installed)");
    expect(listed("Hack", null)).toEqual(["The app's (JetBrains Mono)", "Hack"]);
    expect(listed("Hack", { ...fonts, access: "none" })[1]).toBe("Hack");
    expect(listed("Fira Code, Menlo", fonts)[1]).toBe("Fira Code, Menlo");
  });

  test("a browser that asks first has an entry for the whole list", () => {
    expect(codeFontOptions("", { ...fonts, other: [], access: "ask" }).at(-1)!.value).toBe(ASK_FOR_ALL);
    expect(codeFontOptions("", fonts).some((o) => o.value === ASK_FOR_ALL)).toBe(false);
  });

  test("families once each, by name, without hidden ones and names the setting can't hold", () => {
    expect(fontFamilies(["Menlo", "arial", "Menlo", ".SF NS", "A, B", "Odd (x)", "", "Fira Code"])).toEqual(["arial", "Fira Code", "Menlo"]);
  });

  test("IDE-85 fixed-width by measuring", () => {
    expect(isFixedWidth("a", (_f, t) => t.length * 60)).toBe(true);
    expect(isFixedWidth("a", (_f, t) => (t[0] === "i" ? 100 : 300))).toBe(false);
    expect(isFixedWidth("a", () => 0)).toBe(false);
  });

  test("the row's menu goes back to the app's font", () => {
    const entries = (reset?: () => void) => updatesSettingEntries("Code font", { reset }, "Editor");
    const labels = (es: ReturnType<typeof entries>) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
    expect(labels(entries(() => {}))).toEqual(["Reset to default", "|", "Copy setting name"]);
    expect((entries()[0] as { disabled?: boolean }).disabled).toBe(true);
  });
});
