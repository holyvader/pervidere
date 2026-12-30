import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MenuEntry } from "@pervidere/design-system";
import { PANEL_SWITCHES, PANEL_SWITCHES_HELD, panelFormat, parsePanel } from "@pervidere/schema/panels";
import { switchMenu } from "../src/components/panels/panelMenus.tsx";
import { liveSwitch, liveSwitches, SWITCH_BINDINGS } from "../src/lib/panelSwitches.ts";
import { useUpdatesSettings } from "../src/lib/updatesSettings.ts";
import { useExplorer } from "../src/store.ts";

const settings = readFileSync(join(import.meta.dir, "../src/components/settings/SettingsModal.tsx"), "utf8");
/** A setting row of the Settings dialog, by its id: the text from `id: "x"` to the row's end. */
const row = (id: string) => {
  const at = settings.indexOf(`id: "${id}"`);
  return at < 0 ? "" : settings.slice(at, settings.indexOf("\n    }", at));
};
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const recipe = (items: unknown) => parsePanel({ name: "p", title: "P", blocks: [{ type: "switches", items }] });

describe("switches of the app's settings in a panel", () => {
  test("IDE-170 every switch a panel may show is a switch of Settings, with the same name and section, bound to its store", () => {
    expect(Object.keys(SWITCH_BINDINGS).sort()).toEqual(PANEL_SWITCHES.map((s) => s.id).sort());
    expect(liveSwitches().length).toBe(PANEL_SWITCHES.length);
    for (const s of PANEL_SWITCHES) {
      const r = row(s.id);
      expect(r).toContain(`section: "${s.section}"`);
      expect(r).toContain(`label: ${JSON.stringify(s.label)}`);
      expect(r).toContain("switch: {");
    }
  });

  test("IDE-170 the switch in a panel is the setting itself: it writes the store Settings reads", () => {
    const news = liveSwitch("what-changed")!;
    const before = useUpdatesSettings.getState().whatChanged;
    news.set(!before);
    expect(useUpdatesSettings.getState().whatChanged).toBe(!before);
    news.set(before);
    const animate = liveSwitch("animate")!;
    const was = useExplorer.getState().animateEdges;
    animate.set(!was);
    expect(useExplorer.getState().animateEdges).toBe(!was);
    animate.set(was);
  });

  test("IDE-170 a panel's file names a switch and nothing else: no label, no value, no key of its own", () => {
    expect(recipe(["code-wrap", "animate"])).toMatchObject({ blocks: [{ type: "switches", items: ["code-wrap", "animate"] }] });
    for (const items of [[{ id: "code-wrap", label: "Free pizza" }], [{ id: "code-wrap", on: true }], ["code-wrap", "code-wrap"], ["nope"], [], "code-wrap"]) expect(Array.isArray(recipe(items))).toBe(true);
    expect(Array.isArray(parsePanel({ name: "p", title: "P", blocks: [{ type: "switches", items: ["code-wrap"], on: true }] }))).toBe(true);
    expect(Array.isArray(parsePanel({ name: "p", title: "P", blocks: [{ type: "switches", items: ["code-wrap"], label: "x" }] }))).toBe(true);
  });

  test("IDE-171 a held-back setting is refused with why, is bound to nothing, and the assistant isn't told of it", () => {
    for (const [id, why] of Object.entries(PANEL_SWITCHES_HELD)) {
      const got = recipe([id]);
      expect(Array.isArray(got) && got[0]).toContain(why);
      expect(liveSwitch(id)).toBeUndefined();
      expect(PANEL_SWITCHES.some((s) => s.id === id)).toBe(false);
      expect(panelFormat()).not.toContain(`- ${id}:`);
      // each is a real switch of Settings: the list names what exists
      expect(row(id)).toContain("switch: {");
    }
    for (const id of ["__proto__", "constructor", "toString"]) expect(liveSwitch(id)).toBeUndefined();
  });

  test("IDE-171 every switch of Settings is either offered to panels or held back: a new one is a decision", () => {
    // each `switch: {` of the dialog with the `id:` just above it; the Welcome tab's are made in a loop (`welcome-…`) and aren't offered
    const ids = settings
      .split("switch: {")
      .slice(0, -1)
      .map((before) => /id: (?:"([a-z-]+)"|`welcome-)[^\n]*\n(?![\s\S]*\bid: )/.exec(before.slice(-1500))?.[1])
      .filter((id): id is string => !!id);
    expect(ids.length).toBeGreaterThan(15);
    const known = new Set([...PANEL_SWITCHES.map((s) => s.id), ...Object.keys(PANEL_SWITCHES_HELD)]);
    expect(ids.filter((id) => !known.has(id))).toEqual([]);
  });

  test("the assistant is told the switches by the app's names", () => {
    const told = panelFormat();
    for (const s of PANEL_SWITCHES) expect(told).toContain(`- ${s.id}: "${s.label}" in Settings › ${s.section}`);
  });

  test("a switch's menu: Show in Settings, turn it, copy, change the panel", () => {
    const s = liveSwitch("code-wrap")!;
    expect(labels(switchMenu("project/p" as never, s, true))).toEqual(["Show in Settings", "|", "Turn off", "|", "Copy", "|", "Change with an assistant…"]);
    expect(labels(switchMenu("project/p" as never, s, false))[2]).toBe("Turn on");
  });
});
