import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";

const store = new Map<string, string>();
const was = (globalThis as Record<string, unknown>).localStorage;
afterAll(() => Object.assign(globalThis, { localStorage: was }));
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } });
beforeEach(() => store.clear());

const { dialogSizeMenu, readDialogSize, resizeDialog, storeDialogSize } = await import("../../design-system/src/components/modalSize.tsx");
const src = join(import.meta.dir, "../src");
const files = await Promise.all([...new Bun.Glob("**/*.tsx").scanSync(src)].map(async (f) => ({ f, text: await Bun.file(join(src, f)).text() })));
const modal = await Bun.file(join(import.meta.dir, "../../design-system/src/components/Modal.tsx")).text();

describe("LOOK-R46 a dialog's size", () => {
  const from = { w: 900, h: 600 };
  const max = { w: 1400, h: 780 };
  test("LOOK-R46 an edge stays under the pointer, a corner changes both, and it ends at the window", () => {
    expect(resizeDialog({}, from, "right", 50, 99, max)).toEqual({ w: 1000 });
    expect(resizeDialog({ h: 500 }, from, "left", -50, 0, max)).toEqual({ w: 1000, h: 500 });
    expect(resizeDialog({ w: 800 }, from, "bottom", 50, 40, max)).toEqual({ w: 800, h: 640 });
    expect(resizeDialog({}, from, "bottom-left", 50, -40, max)).toEqual({ w: 800, h: 560 });
    expect(resizeDialog({}, from, "bottom-right", 5000, 5000, max)).toEqual(max);
    expect(resizeDialog({}, from, "bottom-right", -5000, -5000, max)).toEqual({ w: 420, h: 240 });
  });
  test("LOOK-R46 it is kept for each dialog, and forgotten once reset", () => {
    storeDialogSize("settings", { w: 1000 });
    storeDialogSize("clone", { w: 700, h: 500 });
    expect(readDialogSize("settings")).toEqual({ w: 1000, h: undefined });
    storeDialogSize("clone", {});
    expect(JSON.parse(store.get("pervidere.dialogSizes")!)).toEqual({ settings: { w: 1000 } });
    store.set("pervidere.dialogSizes", '{"settings":{"w":"wide","h":3}}');
    expect(readDialogSize("settings")).toEqual({ w: undefined, h: 240 });
    store.set("pervidere.dialogSizes", "junk");
    expect(readDialogSize("settings")).toEqual({ w: undefined, h: undefined });
  });
  test("LOOK-R46 an edge's menu resets the one or the other", () => {
    let set: object | undefined;
    const menu = dialogSizeMenu({ w: 1000, h: 500 }, (s) => (set = s));
    expect(menu.map((m) => [m.label, m.disabled])).toEqual([["Reset the width", false], ["Reset the height", false]]);
    menu[0]!.onSelect();
    expect(set).toEqual({ h: 500 });
    expect(dialogSizeMenu({}, () => {}).every((m) => m.disabled)).toBe(true);
  });
  test("LOOK-R46 every dialog but a small question can be resized, each under its own name", () => {
    const names: string[] = [];
    const without: string[] = [];
    for (const { f, text } of files)
      for (const m of text.matchAll(/<Modal\b[\s\S]*?\bsize="(\w+)"\s*(?:height="[^"]*" flush )?(?:resizeId="([\w-]+)")?/g)) {
        if (m[2]) names.push(m[2]);
        else if (m[1] === "lg" || m[1] === "xl" || m[1] === "cover") without.push(f);
      }
    expect(without).toEqual([]);
    expect(names.length).toBeGreaterThan(20);
    expect(new Set(names).size).toBe(names.length);
  });
});

test("LOOK-R45 what a dialog shows scrolls inside it, so its buttons are always in view", () => {
  expect(modal).toContain('scrollBehavior="inside"');
  expect(modal).toMatch(/<Dialog\.Footer flexShrink=\{0\}/);
  expect(modal.match(/export function ModalActions[\s\S]*/)![0]).toContain('position="sticky" bottom="-6"');
  // the theme editor's bar is beside what scrolls, not in it
  const editor = files.find((x) => x.f.endsWith("settings/ThemeSettings.tsx"))!.text.match(/export function ThemeEditor[\s\S]*?\n}\n/)![0];
  expect(editor).toMatch(/\n {6}<\/Box>\n {6}<Flex data-dialog-actions=""/);
  // a form in a dialog's body: the button that closes the dialog is in the bar held at the bottom
  for (const f of ["BackendsDialog", "ConnectorDialog", "ConnectDialog"]) {
    const text = files.find((x) => x.f.endsWith(`backends/${f}.tsx`))!.text;
    for (const m of text.matchAll(/<Button[^\n]*onClick=\{close(?:Backends|Connector|Connect)\}/g)) expect(text.slice(0, m.index).lastIndexOf("<ModalActions>")).toBeGreaterThan(text.slice(0, m.index).lastIndexOf("</ModalActions>"));
  }
});
