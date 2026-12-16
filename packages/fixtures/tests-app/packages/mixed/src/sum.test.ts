import { describe, expect, it } from "vitest";
import { sum } from "./sum";
it("adds", () => {
  expect(sum(1, 2)).toBe(3);
});
describe.each([1, 2])("case %i [dynamic:2]", (n) => {
  it("works", () => {
    expect(sum(n, 0)).toBe(n);
  });
  it("fails [fail]", () => {
    expect(sum(n, 0)).toBe(1);
  });
});
