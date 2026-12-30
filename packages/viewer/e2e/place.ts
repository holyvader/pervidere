import type { Page } from "playwright-core";

/** Agents & flows (the left bar) for the browser tests: its side panel, the page open in the middle, and reading the lists again. */
export function placeOf(page: Page) {
  const side = page.getByRole("region", { name: "Agents and flows" });
  const main = page.locator(".pv-fl").last();
  // (the kinds are tabs in the panel's bar, over the region)
  const show = (tab: "Flows" | "Agents" | "Skills") => page.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: new RegExp(`^${tab}`) }).click();
  return {
    side,
    main,
    /** Shows a kind's list; picking it reads the files again. */
    open: async (tab: "Flows" | "Agents" | "Skills") => {
      if (!(await side.isVisible().catch(() => false))) await page.getByRole("tab", { name: /^Agents & flows/ }).click();
      await side.waitFor();
      await show(tab === "Skills" ? "Agents" : "Skills");
      await show(tab);
    },
    /** Back to the view before it. */
    leave: async () => {
      if (await side.isVisible().catch(() => false)) await page.getByRole("tab", { name: /^Agents & flows/ }).click();
    },
    list: (name: "Flows" | "Agents" | "Skills") => side.getByRole("list", { name, exact: true }),
    /** The panel's + on the kind shown: a new one's page. */
    make: (kind: "flow" | "agent" | "skill") => page.getByRole("button", { name: `New ${kind}`, exact: true }).first().click(),
    /** Opens a flow in its editor, from its row (one press lists its runs). */
    openFlow: (name: string) => side.getByRole("listitem", { name, exact: true }).first().locator(".pv-fl-row__main").dblclick(),
    /** An entry of a row's right-click menu. */
    menu: async (row: string, item: string) => {
      await side.getByRole("listitem", { name: row, exact: true }).first().click({ button: "right" });
      await page.getByRole("menuitem", { name: item }).click();
    },
  };
}
