import { expect, it } from "vitest";
import { price } from "./b";
it("doubles", () => {
  expect(price(2)).toBe(20);
});
