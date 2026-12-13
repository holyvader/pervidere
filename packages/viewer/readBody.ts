import type { IncomingMessage } from "node:http";

/*
 * The dev server's request body reader (vite-plugin-snapshots.ts), on its own so it can be tested
 * without the plugin (test/readBody.test.ts).
 */

export const TOO_LARGE = "Request body too large";

/** A request's body as text; with `max`, capped while it is read (A23): rejects with `TOO_LARGE`. */
export function readBody(req: Pick<IncomingMessage, "headers" | "on" | "removeAllListeners" | "resume">, max = Infinity): Promise<string> {
  return new Promise((ok, fail) => {
    if (Number(req.headers["content-length"] ?? 0) > max) return fail(new Error(TOO_LARGE));
    // bytes until the end, decoded once: a character split across two chunks stays whole (S6)
    const chunks: Buffer[] = [];
    let n = 0;
    req.on("data", (c: Buffer) => {
      n += c.length;
      if (n > max) {
        req.removeAllListeners("data");
        req.resume();
        return fail(new Error(TOO_LARGE));
      }
      chunks.push(c);
    });
    req.on("end", () => ok(Buffer.concat(chunks).toString("utf8")));
    req.on("error", fail);
  });
}
