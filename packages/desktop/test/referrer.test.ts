import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/*
 * Who the app's page says it is. The shell opens the live preview's window only for the app itself, which it
 * knows by the referrer (previewWindow.cjs): without one the window never opened (0.8.98 to 0.8.143). Other
 * sites are never told.
 */
async function policies(desktop: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "pv-referrer-"));
  for (const f of ["index.html", "preview-window.html"]) writeFileSync(join(dir, f), "<!doctype html><script>1</script>");
  const env: Record<string, string | undefined> = { ...process.env, HOME: dir, PERVIDERE_CDP_PIPE: desktop ? "3,4" : undefined };
  const server = Bun.spawn(["bun", join(import.meta.dir, "../../server/src/server.ts"), "--port", "0", "--static", dir, "--snapshots", join(dir, "snapshots")], { env, stdin: "pipe", stdout: "pipe", stderr: Bun.file(join(dir, "log")) });
  try {
    let out = "";
    const lines = server.stdout.getReader();
    while (!/PERVIDERE_SERVER_URL=\S+\n/.test(out)) {
      const { value, done } = await lines.read();
      if (done) throw new Error(`the server ended: ${out}${await Bun.file(join(dir, "log")).text()}`);
      out += new TextDecoder().decode(value);
    }
    const base = /PERVIDERE_SERVER_URL=(\S+)/.exec(out)![1]!;
    // from a terminal it has a login of its own
    const password = /password (\S+)/.exec(await Bun.file(join(dir, "log")).text())?.[1];
    const headers: Record<string, string> = password ? { authorization: `Basic ${btoa(`pervidere:${password}`)}` } : {};
    return await Promise.all(["/", "/preview-window.html"].map(async (p) => (await fetch(base + p, { headers })).headers.get("referrer-policy")));
  } finally {
    server.kill();
    await server.exited;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("DESK-3 in the desktop app its page says who it is to its own server only, so the preview's window opens for it alone", async () => {
  expect(await policies(true)).toEqual(["same-origin", "no-referrer"]);
}, 20000);
test("without the desktop shell nobody is told", async () => {
  expect(await policies(false)).toEqual(["no-referrer", "no-referrer"]);
}, 20000);
