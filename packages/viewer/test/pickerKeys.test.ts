import { describe, expect, test } from "bun:test";
import { pickerOf } from "../src/lib/pickerKeys.ts";

const key = (key: string, m: Partial<Record<"metaKey" | "ctrlKey" | "shiftKey" | "altKey", boolean>> = {}) => ({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...m });
const cmd = { metaKey: true };
const ctrl = { ctrlKey: true };
const shift = { shiftKey: true };

describe("IDE-27 the pickers' keys", () => {
  test("IDE-27 in the message box: the platform's own key opens them", () => {
    for (const [mac, mod] of [[true, cmd], [false, ctrl]] as const) {
      const at = { mac, inBox: true };
      expect(pickerOf(key("p", mod), at)).toBe("files");
      expect(pickerOf(key("P", { ...mod, ...shift }), at)).toBe("commands");
      expect(pickerOf(key("e", mod), at)).toBe("recent");
      expect(pickerOf(key("t", mod), at)).toBe("project");
      expect(pickerOf(key("O", { ...mod, ...shift }), at)).toBe("symbols");
    }
  });
  test("IDE-27 in the message box: the text's keys stay the text's", () => {
    for (const k of ["p", "e", "t", "g"]) expect(pickerOf(key(k, ctrl), { mac: true, inBox: true })).toBeUndefined();
    for (const mac of [true, false]) for (const k of ["p", "P", "e", "t", "o", "g"]) for (const m of [{}, shift, { altKey: true, ...ctrl }]) expect(pickerOf(key(k, m), { mac, inBox: true })).toBeUndefined();
  });
  test("elsewhere: as before, ⌃P on a Mac and ⌃G for a line too", () => {
    expect(pickerOf(key("p", ctrl), { mac: true, inBox: false })).toBe("files");
    expect(pickerOf(key("g", ctrl), { mac: true, inBox: false })).toBe("line");
    expect(pickerOf(key("g", ctrl), { mac: false, inBox: false })).toBe("line");
    expect(pickerOf(key("e", ctrl), { mac: true, inBox: false })).toBeUndefined();
    expect(pickerOf(key("f", cmd), { mac: true, inBox: false })).toBeUndefined();
  });
});
