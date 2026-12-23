import { expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { AppUpdateState } from "@pervidere/schema";
import { appUpdateEntries } from "../src/components/updates/updatesMenus.tsx";
import { checkDue, updateChipLabel, updateItems } from "../src/lib/appUpdate.ts";

/* The desktop app's update: the chip's words, the changes listed, when it checks, its menu. */

const release = { version: "0.9.0", page: "https://github.com/x", size: 200, changelog: "## 0.9.0\n- New: A\n  More.\n\n## 0.8.1\n- Fixed: B\n\n## 0.8.0\n- New: Old\n" };
const s = (p: Partial<AppUpdateState> = {}): AppUpdateState => ({ supported: true, phase: "available", version: "0.8.0", release, ...p });
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));

test("the chip", () => {
  expect(updateChipLabel(s(), undefined)).toBe("Update to 0.9.0");
  expect(updateChipLabel(s(), "0.9.0")).toBeUndefined(); // skipped
  expect(updateChipLabel(s(), "0.8.5")).toBe("Update to 0.9.0");
  expect(updateChipLabel(s({ phase: "downloading", received: 50 }), undefined)).toBe("Updating 25%");
  expect(updateChipLabel(s({ phase: "ready" }), undefined)).toBe("Restart to update");
  expect(updateChipLabel(s({ phase: "idle", release: undefined }), undefined)).toBeUndefined();
  expect(updateChipLabel({ supported: false, phase: "idle" }, undefined)).toBeUndefined();
});

test("the changes since the running version", () => {
  expect(updateItems(s()).map((x) => `${x.version} ${x.title}`)).toEqual(["0.9.0 A", "0.8.1 B"]);
  expect(updateItems(s({ release: { ...release, changelog: undefined } }))).toEqual([]);
});

test("checked at start and once a day, only when on, supported and nothing runs", () => {
  const now = 10 * 86_400_000;
  expect(checkDue(s({ phase: "idle" }), true, now)).toBe(true);
  expect(checkDue(s({ checkedAt: now - 3_600_000 }), true, now)).toBe(false);
  expect(checkDue(s({ checkedAt: now - 86_400_000 }), true, now)).toBe(true);
  expect(checkDue(s(), false, now)).toBe(false);
  expect(checkDue(s({ supported: false }), true, now)).toBe(false);
  for (const phase of ["checking", "downloading", "verifying", "ready"] as const) expect(checkDue(s({ phase }), true, now)).toBe(false);
});

test("the menu", () => {
  const noop = () => {};
  const a = { check: noop, page: noop, settings: noop, skip: noop };
  expect(labels(appUpdateEntries(s(), updateItems(s()), { ...a, show: noop }))).toEqual(["Show the update", "Check again", "Open release page", "Update settings…", "|", "Copy", "|", "Ask Claude about these changes", "|", "Skip this version"]);
  expect(labels(appUpdateEntries(s({ phase: "idle", release: undefined }), [], a))).toEqual(["Check again", "Update settings…", "|", "Copy", "|", "Ask Claude about these changes"]);
});
