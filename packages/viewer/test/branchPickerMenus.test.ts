import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { localTwin, pickerAreaMenu, pickerChipMenu, pickerRowMenu } from "../src/components/git/branchPickerMenus.tsx";

/* The top bar's branch picker: a pick checks out (Bart, 2026-12-17); viewing read only is in the menu. */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const get = (es: MenuEntry[], value: string) => es.find((e) => "value" in e && e.value === value) as Extract<MenuEntry, { type: "item" }> | undefined;
const noop = () => {};
const row = (over: Partial<Parameters<typeof pickerRowMenu>[0]> = {}) => pickerRowMenu({ name: "feat/x", remote: false, current: "main", checkout: noop, view: noop, history: noop, worktree: noop, ...over });

describe("branch picker menus", () => {
  test("a local branch row: Check out · View read-only · Show history │ Copy │ Ask Claude", () => {
    expect(labels(row({ subject: "Add x" }))).toEqual(["Check out", "View read-only (newest commit)", "Show history in the Git log", "|", "Copy", "|", "Ask Claude about this branch"]);
    const copy = row({ subject: "Add x" }).find((e) => e.type === "submenu") as Extract<MenuEntry, { type: "submenu" }>;
    expect(labels(copy.entries)).toEqual(["Branch name", "Last commit message"]);
  });
  test("a remote branch says which local branch it lands on, and copies both names", () => {
    const m = row({ name: "origin/release/1.0", remote: true });
    expect(labels(m)[0]).toBe("Check out (as release/1.0)");
    expect(labels((m.find((e) => e.type === "submenu") as Extract<MenuEntry, { type: "submenu" }>).entries)).toEqual(["Branch name", "Local name"]);
    expect(localTwin("origin/feat/x", true)).toBe("feat/x");
    expect(localTwin("feat/x", false)).toBe("feat/x");
  });
  test("the checked-out branch (also as origin/main): Show the working tree instead of Check out", () => {
    expect(labels(row({ name: "origin/main", remote: true }))[0]).toBe("Show the working tree");
    expect(labels(row({ name: "main" }))[0]).toBe("Show the working tree");
  });
  test("the branch being viewed: View read-only is disabled; a pervidere/ branch can't be checked out", () => {
    expect(get(row({ viewing: true }), "view")?.disabled).toBe(true);
    expect(get(row({ name: "pervidere/t-1" }), "checkout")?.disabled).toBe(true);
  });
  test("each entry runs its action", () => {
    const ran: string[] = [];
    const m = row({ checkout: () => ran.push("checkout"), view: () => ran.push("view"), history: () => ran.push("history") });
    for (const v of ["checkout", "view", "history"]) get(m, v)!.onSelect!();
    expect(ran).toEqual(["checkout", "view", "history"]);
  });
  test("the chip: Branches… · (viewing) Check out · Back │ Fetch · Update project │ Copy · Show in", () => {
    const base = { name: "main", viewing: false, canFetch: true, canPull: false, open: noop, worktree: noop, checkoutViewed: noop, fetch: noop, pull: noop, history: noop };
    expect(labels(pickerChipMenu(base))).toEqual(["Branches…", "|", "Fetch", "Update project", "|", "Copy", "Show in"]);
    expect(get(pickerChipMenu(base), "pull")?.disabled).toBe(true);
    expect(labels(pickerChipMenu({ ...base, name: "origin/master", viewing: true })).slice(0, 3)).toEqual(["Branches…", "Check out origin/master", "Back to the working tree"]);
  });
  test("the list's empty area: Show the working tree │ Fetch · Update project", () => {
    expect(labels(pickerAreaMenu({ canFetch: true, canPull: true, fetch: noop, pull: noop, worktree: noop }))).toEqual(["Show the working tree", "|", "Fetch", "Update project"]);
  });
});
