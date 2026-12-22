import { describe, expect, test } from "bun:test";
import { PLUGIN_API_VERSION } from "@pervidere/schema/plugins";
import { validateManifest } from "../src/plugins.ts";

/* Manifest v3 (Bart 2026-12-21, R1): a view names the container it starts in; v2 plugins keep working. */

const view = { id: "issues", title: "Issues", icon: "issues" };
const m = (apiVersion: number, v: object) => validateManifest({ id: "x", name: "X", version: "1.0.0", apiVersion, main: "main.js", contributes: { views: [{ ...view, ...v }] } }, "x");

describe("validateManifest v3: views[].container", () => {
  test("the API is v3; a v2 plugin with views is still compatible", () => {
    expect(PLUGIN_API_VERSION).toBe(3);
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
    expect(m(3, { container: "top" }).errors.join(" ")).toContain('container must be "left", "right" or "bottom"');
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
