import { describe, expect, test } from "bun:test";
import type { Snapshot } from "@pervidere/schema";
import { normalizeSnapshot } from "../src/lib/snapshotLoad.ts";

const base = { createdAt: "2026-01-01T00:00:00.000Z", rootDir: "/p", entry: "", framework: "next-app", stats: { files: 0, durationMs: 0, phases: {}, cacheHits: 0, types: false }, edges: [] };

describe("normalizeSnapshot", () => {
  test("v2: nextRole becomes role; v3: Next.js details move under next", () => {
    const s = normalizeSnapshot({
      ...base,
      schemaVersion: 2,
      nodes: {
        "app/page.tsx": { id: "app/page.tsx", kind: "module", name: "page.tsx", filePath: "app/page.tsx", nextRole: "page", dynamicApis: ["cookies()"], cache: { variant: "default", scope: "file" } },
        "proxy.ts": { id: "proxy.ts", kind: "module", name: "proxy.ts", filePath: "proxy.ts", middleware: { matchers: [] } },
        "route:/": { id: "route:/", kind: "route", name: "/", filePath: "app", route: { url: "/", segment: "", segmentKind: "root", params: [], kind: "page", files: {}, rendering: { mode: "dynamic", reasons: ["x"] }, middleware: { id: "proxy.ts" } } },
      },
    } as unknown as Snapshot);
    const page = s.nodes["app/page.tsx"]!;
    expect(page.role).toBe("page");
    expect(page.next).toEqual({ dynamicApis: ["cookies()"], cache: { variant: "default", scope: "file" } });
    expect("dynamicApis" in page || "cache" in page || "nextRole" in page).toBe(false);
    expect(s.nodes["proxy.ts"]!.next?.middleware).toEqual({ matchers: [] });
    const r = s.nodes["route:/"]!.route!;
    expect(r.next).toEqual({ rendering: { mode: "dynamic", reasons: ["x"] }, middleware: { id: "proxy.ts" } });
    expect("rendering" in r || "middleware" in r).toBe(false);
  });

  test("v4 snapshots are left as they are", () => {
    const node = { id: "a", kind: "module", name: "a", filePath: "a", next: { dynamicApis: ["headers()"] } };
    const s = normalizeSnapshot({ ...base, schemaVersion: 4, nodes: { a: { ...node } } } as unknown as Snapshot);
    expect(s.nodes.a).toEqual(node as never);
  });
});
