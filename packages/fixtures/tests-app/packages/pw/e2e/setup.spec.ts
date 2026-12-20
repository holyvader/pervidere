import { test } from "@playwright/test";
test("browsers present [nobrowser]", async ({ page }) => {
  await page.goto("/");
});
