import { test, expect } from "@playwright/test";
test("logs in", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/x/);
});
