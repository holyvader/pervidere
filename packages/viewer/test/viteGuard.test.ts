import { describe, expect, test } from "bun:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { guarded } from "../vite-plugin-snapshots.ts";

/* Code review S9: the dev server's async routes answer 500 on an exception, as the desktop server does. */

function fakeRes() {
  const r = { statusCode: 200, headers: {} as Record<string, string>, body: "", headersSent: false, writableEnded: false, setHeader: (k: string, v: string) => void (r.headers[k.toLowerCase()] = v), end: (b: string) => ((r.body = b), (r.writableEnded = true)) };
  return r;
}

describe("guarded (code review S9)", () => {
  test("a rejected handler answers 500 with the message; no unhandled rejection", async () => {
    const res = fakeRes();
    guarded(async () => {
      throw new Error("EACCES: permission denied, open 'plugin-secrets.json'");
    })({} as IncomingMessage, res as unknown as ServerResponse, () => {});
    await new Promise((r) => setTimeout(r, 5));
    expect(res.statusCode).toBe(500);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(res.body)).toEqual({ error: "EACCES: permission denied, open 'plugin-secrets.json'" });
  });
  test("an answer already sent is left alone", async () => {
    const res = fakeRes();
    guarded(async (_q, s: ServerResponse) => {
      s.end("ok");
      throw new Error("late");
    })({} as IncomingMessage, res as unknown as ServerResponse, () => {});
    await new Promise((r) => setTimeout(r, 5));
    expect([res.statusCode, res.body]).toEqual([200, "ok"]);
  });
  test("both new async routes go through it", async () => {
    const src = await Bun.file(new URL("../vite-plugin-snapshots.ts", import.meta.url)).text();
    expect(src).toMatch(/"\/api\/plugins",\s*guarded\(/);
    expect(src).toMatch(/r = await gitBranchRequest\([^]*?catch \(e\) \{\s*r = \{ status: 500/);
  });
});
