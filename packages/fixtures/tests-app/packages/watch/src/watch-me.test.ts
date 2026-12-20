import { expect, it } from "vitest";
import { watched } from "./watch-me";
it("watch slow [slow:1500]", () => {
  expect(watched(2)).toBe(4);
});
