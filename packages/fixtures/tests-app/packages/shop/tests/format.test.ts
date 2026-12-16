import { expect, it } from "vitest";
import { format } from "../src/format";
it("formats a price", () => {
  expect(format(2)).toBe("$2.00");
});
