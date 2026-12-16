import { expect, it } from "vitest";
import { a } from "./a";
it("adds one", () => {
  expect(a(1)).toBe(2);
});
