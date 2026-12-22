import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { manageRowEntries, projectCopySubmenu, projectMenuEntries, tabMenuEntries, tabsToClose } from "../src/components/menus/projectMenu.tsx";
import { ensureProjectLabels, isRootPackageJson, labelOf, notePackage, packageLabel, refreshProjectLabel, useProjectLabels } from "../src/lib/projectLabels.ts";

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const sub = (es: MenuEntry[], value: string) => {
  const e = es.find((x) => "value" in x && x.value === value);
  return e?.type === "submenu" ? e.entries : [];
};

beforeEach(() => useProjectLabels.setState({ pkgs: {} }));

describe("project labels (package.json name + version)", () => {
  test("name and version, the version left out when 0.0.0, the folder when there's no name", () => {
    expect(packageLabel("/w/web", { name: "my-app", version: "1.2.0" })).toBe("my-app 1.2.0");
    expect(packageLabel("/w/web", { name: "my-app", version: "0.0.0" })).toBe("my-app");
    expect(packageLabel("/w/web", { name: "my-app" })).toBe("my-app");
    expect(packageLabel("/w/web", { name: "@acme/ui", version: "2.0.0-beta.1" })).toBe("@acme/ui 2.0.0-beta.1");
    expect(packageLabel("/w/web", { name: "  ", version: "1.0.0" })).toBe("web");
    expect(packageLabel("/w/web", null)).toBe("web");
    expect(packageLabel("/w/web/", undefined)).toBe("web");
  });

  test("what /api/scripts answers is kept per folder; a 404 means the folder name", () => {
    notePackage("/w/a", { name: "alpha", version: "3.1.4", manager: "bun" } as never);
    notePackage("/w/b", { error: "No package.json in /w/b" });
    notePackage("/w/c", { name: 42, version: "1.0.0" });
    expect(labelOf("/w/a")).toBe("alpha 3.1.4");
    expect(labelOf("/w/b")).toBe("b");
    expect(labelOf("/w/c")).toBe("c");
    expect(useProjectLabels.getState().pkgs["/w/b"]).toBeNull();
    // the same answer again changes nothing (no re-render, no write)
    const before = useProjectLabels.getState().pkgs;
    notePackage("/w/a", { name: "alpha", version: "3.1.4" });
    expect(useProjectLabels.getState().pkgs).toBe(before);
    // a bumped version shows at once
    notePackage("/w/a", { name: "alpha", version: "3.2.0" });
    expect(labelOf("/w/a")).toBe("alpha 3.2.0");
  });

  test("kept in pervidere.projectLabels over a reload", () => {
    const store = new Map<string, string>();
    const g = globalThis as { localStorage?: unknown };
    const had = g.localStorage;
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    try {
      notePackage("/w/a", { name: "alpha", version: "1.0.0" });
      expect(JSON.parse(store.get("pervidere.projectLabels")!)).toMatchObject({ "/w/a": { name: "alpha", version: "1.0.0" } });
    } finally {
      g.localStorage = had;
    }
  });

  test("only the project's own package.json counts as a change", () => {
    expect(isRootPackageJson("package.json")).toBe(true);
    expect(isRootPackageJson("./package.json")).toBe(true);
    expect(isRootPackageJson("packages/ui/package.json")).toBe(false);
  });
});

describe("reading package.json through /api/scripts", () => {
  const realFetch = globalThis.fetch;
  let asked: string[] = [];
  beforeEach(() => {
    asked = [];
    globalThis.fetch = (async (url: string) => {
      asked.push(decodeURIComponent(String(url).split("path=")[1]!));
      const root = decodeURIComponent(String(url).split("path=")[1]!);
      if (root === "/w/none") return new Response(JSON.stringify({ error: "No package.json" }), { status: 404 });
      if (root === "/w/down") throw new Error("offline");
      return new Response(JSON.stringify({ dir: root, name: "pkg-" + root.split("/").pop(), version: "1.0.0", manager: "npm", scripts: {} }));
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("a read fills the label; a missing package.json falls back; offline keeps what was known", async () => {
    await refreshProjectLabel("/w/x");
    expect(labelOf("/w/x")).toBe("pkg-x 1.0.0");
    await refreshProjectLabel("/w/none");
    expect(labelOf("/w/none")).toBe("none");
    notePackage("/w/down", { name: "known", version: "2.0.0" });
    await refreshProjectLabel("/w/down");
    expect(labelOf("/w/down")).toBe("known 2.0.0");
  });

  test("ensureProjectLabels reads each folder once per session", async () => {
    ensureProjectLabels(["/w/e1", "/w/e2"]);
    ensureProjectLabels(["/w/e1"]);
    await new Promise((ok) => setTimeout(ok, 10));
    expect(asked.filter((a) => a.startsWith("/w/e"))).toEqual(["/w/e1", "/w/e2"]);
  });
});

describe("project menus", () => {
  const noop = () => {};
  test("a project tab: Switch to it · Close… · Open package.json · Copy ▸ (Name, Package name, Folder name, path)", () => {
    notePackage("/w/web", { name: "my-app", version: "1.2.0" });
    const es = tabMenuEntries("/w/web", { selected: false, last: false, count: 3, switchTo: noop, close: noop, closeMany: noop });
    expect(labels(es).filter((l) => !l.startsWith("Reveal"))).toEqual(["Switch to it", "|", "Close", "Close others", "Close to the right", "Close all", "|", "Open package.json", "|", "Copy"]);
    expect(labels(sub(es, "copy"))).toEqual(["Name", "Package name", "Folder name", "Absolute path"]);
    // the tab on screen has no Switch to it; the last one can't close to its right
    const on = tabMenuEntries("/w/web", { selected: true, last: true, count: 3, switchTo: noop, close: noop, closeMany: noop });
    expect(labels(on)[0]).toBe("Close");
    expect(on.find((e) => e.type === "item" && e.value === "close-right")).toMatchObject({ disabled: true });
  });

  test("a folder with no package.json: no Open package.json, Copy ▸ Name is the folder", () => {
    notePackage("/w/plain", { error: "none" });
    const es = projectMenuEntries("/w/plain");
    expect(labels(es)).not.toContain("Open package.json");
    expect(labels(sub(es, "copy"))).toEqual(["Name", "Absolute path"]);
    expect(labels(projectCopySubmenu("/w/plain").type === "submenu" ? (projectCopySubmenu("/w/plain") as Extract<MenuEntry, { type: "submenu" }>).entries : [])).toEqual(["Name", "Absolute path"]);
  });

  test("Close others / to the right / all pick the right tabs", () => {
    const order = ["/a", "/b", "/c", "/d"];
    expect(tabsToClose(order, "/b", "others")).toEqual(["/a", "/c", "/d"]);
    expect(tabsToClose(order, "/b", "right")).toEqual(["/c", "/d"]);
    expect(tabsToClose(order, "/b", "all")).toEqual(order);
  });

  test("a Manage projects row: Select · Open package.json · Copy ▸ · Remove… last", () => {
    let toggled: boolean | undefined;
    let removed = false;
    const es = manageRowEntries("/w/web", { selected: false, toggle: (on) => (toggled = on), remove: () => (removed = true) });
    const ls = labels(es).filter((l) => !l.startsWith("Reveal"));
    expect(ls).toEqual(["Select", "|", "Open package.json", "|", "Copy", "|", "Remove…"]);
    for (const e of es) if (e.type === "item" && (e.value === "select" || e.value === "remove")) e.onSelect?.();
    expect(toggled).toBe(true);
    expect(removed).toBe(true);
    expect(labels(manageRowEntries("/w/web", { selected: true, toggle: noop, remove: noop }))[0]).toBe("Deselect");
  });
});
