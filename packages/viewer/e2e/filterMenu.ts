import type { Locator, Page } from "playwright-core";

/**
 * The Filter button's menu (design-system FilterRow), the same in every panel. `within`: the panel or
 * the row it's in. Open already: it stays.
 */
export async function openFilter(page: Page, within: Page | Locator = page): Promise<Locator> {
  const menu = page.getByRole("dialog", { name: "Filter", exact: true });
  const button = within.locator("[data-filter-button]").first();
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  await menu.waitFor({ timeout: 5000 });
  return menu;
}

/** Shuts it (Escape), the keys back on the button. */
export async function closeFilter(page: Page) {
  const menu = page.getByRole("dialog", { name: "Filter", exact: true });
  if (!(await menu.count())) return;
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 5000 });
}
