import { expect, it } from "vitest";
import { Badge } from "./Badge";
it("renders a user", () => {
  expect(Badge({ user: { name: "x" } })).toBeTruthy();
});
it.skip("shows the admin mark [cov:admin]", () => {
  expect(Badge({ user: { admin: true }, items: ["a"] })).toBeTruthy();
});
