import { expect, it } from "vitest";
import { checkout } from "./checkout";
it("adds the fee", () => {
  expect(checkout(20)).toBe(25);
});
