import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// what it does in the running app: e2e/connections.ts
test("DESK-5 Chromium's limit of six connections is off for the sidecar's address, set before the app is ready", () => {
  const main = readFileSync(join(import.meta.dir, "../main.cjs"), "utf8");
  const at = main.indexOf('app.commandLine.appendSwitch("ignore-connections-limit", "127.0.0.1")');
  expect(at).toBeGreaterThan(-1);
  expect(at).toBeLessThan(main.indexOf("app.whenReady()"));
});
