import { describe, expect, it, test } from "vitest";
import { price } from "./price";
describe("price", () => {
  it("multiplies", () => {
    expect(price(2)).toBe(20);
  });
  describe("vip (nested)", () => {
    it("fails on purpose [fail]", () => {
      expect({ a: price(3, true) }).toEqual({ a: 99 });
    });
    it.skip("skipped", () => {});
    it.todo("todo one");
  });
  test.each([[1, 10], [2, 20]])("each %i -> %i [dynamic:2]", (q, p) => {
    expect(price(q)).toBe(p);
  });
});
test("top level $weird (chars) [x]", async () => {
  expect((await import("./tax")).tax(price(1))).toBe(12);
});
