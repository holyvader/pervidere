import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleOf, parseInstall, startSwap } from "../update.cjs";

/* Replacing the app with an update once it has quit: the real script, on plain folders. */

const tmp = mkdtempSync(join(tmpdir(), "pv-swap-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function setup(name: string) {
  const dir = join(tmp, name);
  const app = join(dir, "My Apps", "Pervidere.app");
  const updateDir = join(dir, "update");
  const staged = join(updateDir, "staged", "Pervidere.app");
  for (const [d, v] of [[app, "old"], [staged, "new"]] as const) {
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "v"), v);
  }
  const opener = join(dir, "open.sh");
  writeFileSync(opener, `#!/bin/sh\ncat "$1/v" > "${dir}/opened"\n`);
  chmodSync(opener, 0o755);
  return { dir, app, updateDir, staged, opener, version: "0.9.0" };
}
const ended = (c: { once: (e: "exit", f: () => void) => unknown }) => new Promise<void>((ok) => c.once("exit", ok));
const last = (d: string) => JSON.parse(readFileSync(join(d, "last.json"), "utf8")) as unknown;

test("UPD-1 waits for the app to end, swaps it and opens the new one", async () => {
  const s = setup("ok");
  const running = Bun.spawn(["sleep", "30"]);
  const swap = startSwap({ ...s, pid: running.pid });
  const done = ended(swap);
  await Bun.sleep(400);
  expect(readFileSync(join(s.app, "v"), "utf8")).toBe("old");
  running.kill();
  await running.exited;
  await done;
  expect(readFileSync(join(s.app, "v"), "utf8")).toBe("new");
  expect(readFileSync(join(s.dir, "opened"), "utf8")).toBe("new");
  expect(readdirSync(join(s.dir, "My Apps"))).toEqual(["Pervidere.app"]);
  expect(last(s.updateDir)).toEqual({ version: "0.9.0", error: "" });
});

test("UPD-2 a missing update leaves the app as it was, opened, with the reason", async () => {
  const s = setup("missing");
  rmSync(s.staged, { recursive: true });
  const gone = Bun.spawn(["true"]);
  await gone.exited;
  await ended(startSwap({ ...s, pid: gone.pid }));
  expect(readFileSync(join(s.dir, "opened"), "utf8")).toBe("old");
  expect(readdirSync(join(s.dir, "My Apps"))).toEqual(["Pervidere.app"]);
  expect(last(s.updateDir)).toMatchObject({ version: "0.9.0", error: expect.stringContaining("macOS") });
});

test("UPD-3 only the bundle the updater unpacked is taken", () => {
  const line = (o: unknown) => `PERVIDERE_INSTALL_UPDATE=${JSON.stringify(o)}`;
  const staged = "/data/update/staged/Pervidere.app";
  expect(parseInstall(line({ staged, version: "0.9.0" }), "/data/update")).toEqual({ staged, version: "0.9.0" });
  for (const bad of [line({ staged: "/tmp/Pervidere.app", version: "0.9.0" }), line({ staged, version: '1";' }), line(null), "PERVIDERE_INSTALL_UPDATE={", "PERVIDERE_SERVER_URL=http://127.0.0.1:1"]) expect(parseInstall(bad, "/data/update")).toBeNull();
  expect(bundleOf("/Applications/Pervidere.app/Contents/Resources")).toBe("/Applications/Pervidere.app");
  expect(bundleOf("/usr/lib/electron/resources")).toBeNull();
});
