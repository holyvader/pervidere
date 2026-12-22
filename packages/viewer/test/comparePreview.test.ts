import { describe, expect, test } from "bun:test";
import type { Snapshot } from "@pervidere/schema";
import { beforeChanges, ownDevServer, staticPageOf } from "../src/lib/comparePreview.ts";
import type { RunView } from "../src/lib/scripts.ts";

const run = (script: string, status: string, urls: string[]): RunView => ({ summary: { id: script, script, status, urls }, log: "", next: 0 }) as unknown as RunView;

describe("Live preview of a comparison", () => {
  test("your app's dev server: a running script's address, never the branch's own", () => {
    const runs = { api: run("api", "exited", ["http://localhost:4000/"]), dev: run("dev", "running", ["http://localhost:5173/", "http://localhost:5174/"]) };
    expect(ownDevServer("/nowhere", runs)).toBe("http://localhost:5173/");
    expect(ownDevServer("/nowhere", runs, "http://localhost:5173/")).toBe("http://localhost:5174/");
    expect(ownDevServer("/nowhere", {})).toBeUndefined();
  });
  test("a file's page: only a page route with no parameters", () => {
    const s = {
      nodes: {
        "m:home": { id: "m:home", kind: "module", filePath: "app/page.tsx" },
        "m:post": { id: "m:post", kind: "module", filePath: "app/blog/[slug]/page.tsx" },
        "r:/": { id: "r:/", kind: "route", filePath: "app", route: { kind: "page", url: "/", params: [], files: { page: "m:home" } } },
        "r:post": { id: "r:post", kind: "route", filePath: "app/blog/[slug]", route: { kind: "page", url: "/blog/[slug]", params: ["slug"], files: { page: "m:post" } } },
      },
    } as unknown as Snapshot;
    expect(staticPageOf(s, "app/page.tsx")).toBe("/");
    expect(staticPageOf(s, "app/blog/[slug]/page.tsx")).toBeUndefined();
    expect(staticPageOf(s, "components/Header.tsx")).toBeUndefined();
  });
  test("Before marks what the branch changed or removed that your app has (added ones aren't there)", () => {
    const head = { nodes: {}, diff: { nodes: { a: "changed", b: "added", c: "removed", d: "changed" } } } as unknown as Snapshot;
    const own = { nodes: { a: {}, b: {}, c: {} } } as unknown as Snapshot;
    expect([...beforeChanges(head, own)]).toEqual([
      ["a", "changed"],
      ["c", "changed"],
    ]);
  });
});
