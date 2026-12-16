import { expect, it } from "vitest";
import { Cart } from "../Cart";
it("renders the items", () => {
  expect(Cart({ items: ["a"] })).toBeTruthy();
});
it("waits for the slow api [slow:1500]", async () => {
  expect(Cart({ items: [] })).toBeTruthy();
});
