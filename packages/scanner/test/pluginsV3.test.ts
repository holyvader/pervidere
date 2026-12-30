import { describe, expect, test } from "bun:test";
import { PLUGIN_API_VERSION } from "@pervidere/schema/plugins";
import { validateManifest } from "../src/plugins.ts";

/* Manifest v3 (Bart 2026-12-21, R1): a view names the container it starts in; v2 plugins keep working. */

const view = { id: "issues", title: "Issues", icon: "issues" };
const m = (apiVersion: number, v: object) => validateManifest({ id: "x", name: "X", version: "1.0.0", apiVersion, main: "main.js", contributes: { views: [{ ...view, ...v }] } }, "x");

describe("validateManifest v4: views[].search", () => {
  test("the placeholder is kept on apiVersion 4, dropped with a warning before it", () => {
    expect(m(4, { search: "Search by number or text" }).manifest?.contributes?.views?.[0]?.search).toBe("Search by number or text");
    const r = m(3, { search: "Search" });
    expect(r.errors).toEqual([]);
    expect(r.warnings.join(" ")).toContain("needs apiVersion 4");
    expect(r.manifest?.contributes?.views?.[0]?.search).toBeUndefined();
  });
  test.each([true, "", "a\nb", "x".repeat(61)])("%p isn't a placeholder", (search) => {
    expect(m(4, { search }).errors.join(" ")).toContain("search should be");
  });
});

describe("validateManifest v3: views[].container", () => {
  test("a v2 plugin with views is still compatible", () => {
    expect(PLUGIN_API_VERSION).toBe(5);
    const r = m(2, {});
    expect(r.errors).toEqual([]);
    expect(r.incompatible).toBeUndefined();
  });
  test.each(["left", "right", "bottom"])("container %s is kept", (c) => {
    const r = m(3, { container: c });
    expect(r.errors).toEqual([]);
    expect(r.manifest?.contributes?.views?.[0]?.container).toBe(c as "left");
  });
  test("an unknown container is an error", () => {
    expect(m(3, { container: "top" }).errors.join(" ")).toContain('container should be "left", "right" or "bottom"');
  });
  test("on apiVersion 2 the container is dropped with a warning (it starts in the left sidebar)", () => {
    const r = m(2, { container: "right" });
    expect(r.errors).toEqual([]);
    expect(r.warnings.join(" ")).toContain("needs apiVersion 3");
    expect(r.manifest?.contributes?.views?.[0]?.container).toBeUndefined();
  });
  test("a workspace view (tabs) stays in the activity bar: container ignored", () => {
    const r = m(3, { container: "bottom", tabs: true });
    expect(r.warnings.join(" ")).toContain("stays in the activity bar");
    expect(r.manifest?.contributes?.views?.[0]?.container).toBeUndefined();
  });
});
