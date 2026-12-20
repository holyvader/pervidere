import { test, expect } from "@playwright/test";
test.describe("basket", () => {
  test("adds an item", async ({ page }) => {
    await page.goto("/basket");
    await expect(page.getByRole("heading")).toHaveText("Basket");
  });
  test("shows the total (EUR) [fail]", async ({ page }) => {
    await page.goto("/basket");
    await expect(page.getByRole("heading")).toHaveText("Shop");
  });
  test("checkout [flaky]", async ({ page }) => {
    await page.goto("/checkout");
  });
  test("coupon [skip]", async () => {});
});
