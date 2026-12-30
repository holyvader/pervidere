import { afterEach, expect, test } from "bun:test";
import { focusUnlessMenu } from "../src/lib/focusReturn.ts";

/* The focus and menus (lib/focusReturn.ts). `document` is a stand-in: only whether a menu is open is asked. */
const before = globalThis.document;
let open = false;
const stub = () => void ((globalThis as { document: unknown }).document = { querySelector: () => (open ? {} : null) });
afterEach(() => void ((globalThis as { document: unknown }).document = before));
const later = () => new Promise((r) => setTimeout(r, 90));

test("IDE-131 with a menu open the focus isn't taken; without one it is, at once", async () => {
  stub();
  let took = 0;
  open = false;
  focusUnlessMenu(() => took++);
  expect(took).toBe(1);
  open = true;
  focusUnlessMenu(() => took++);
  await later();
  expect(took).toBe(1);
});

test("the entry picked in a menu gets its focus once the menu has closed", async () => {
  stub();
  let took = 0;
  open = true;
  focusUnlessMenu(() => took++);
  expect(took).toBe(0);
  open = false;
  await later();
  expect(took).toBe(1);
});
