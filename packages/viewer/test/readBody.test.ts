import { describe, expect, test } from "bun:test";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { readBody, TOO_LARGE } from "../readBody.ts";

/** A request whose body arrives in these chunks. */
const req = (chunks: Buffer[], headers: Record<string, string> = {}) => Object.assign(Readable.from(chunks, { objectMode: false }), { headers }) as unknown as IncomingMessage;

describe("the dev server's body reader (S6)", () => {
  test("a multibyte character split across two chunks comes back whole", async () => {
    const bytes = Buffer.from(`{"instructions":"zażółć ą"}`, "utf8");
    const at = bytes.indexOf(Buffer.from("ż")) + 1; // inside the two bytes of ż
    expect(await readBody(req([bytes.subarray(0, at), bytes.subarray(at)]))).toBe(`{"instructions":"zażółć ą"}`);
  });
  test("over the cap: rejected while read, and by Content-Length", async () => {
    await expect(readBody(req([Buffer.alloc(10), Buffer.alloc(10)]), 15)).rejects.toThrow(TOO_LARGE);
    await expect(readBody(req([], { "content-length": "99" }), 15)).rejects.toThrow(TOO_LARGE);
    expect(await readBody(req([Buffer.from("ok")]), 15)).toBe("ok");
  });
});
