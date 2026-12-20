import { test, expect } from "@playwright/test";
test.describe("cart", () => {
  test("adds an item", async ({ page }) => {
    await page.goto("/cart");
    await expect(page.getByRole("heading")).toHaveText("Cart");
  });
  test("shows the total (EUR) [fail]", async ({ page }) => {
    await page.goto("/cart");
    await expect(page.getByRole("heading")).toHaveText("Shop");
  });
  test("checkout [flaky]", async ({ page }) => {
    await page.goto("/checkout");
  });
  test("coupon [skip]", async () => {});
});
