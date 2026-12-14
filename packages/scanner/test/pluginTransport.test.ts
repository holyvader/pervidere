import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { probeTransport } from "./tlsProbe.ts";

/* F2.12 / A12: the real HTTPS transport, under Bun and under Node (the dev server's runtime). */
const hasOpenssl = (() => {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const want = { okStatus: 200, okBody: '{"ok":true}', hostHeader: "example.test", altname: "ERR_TLS_CERT_ALTNAME_INVALID", redirectStatus: 302, followed: false, bigStopped: true };

describe.skipIf(!hasOpenssl)("the real transport (F2.12)", () => {
  test("Bun: pinned address, cert checked for the name, Host = name, no redirect, stops at the cap, ignores HTTPS_PROXY", async () => {
    expect(await probeTransport()).toEqual(want);
  }, 20000);
  test("Node: the same", () => {
    const r = spawnSync("node", [join(import.meta.dir, "tlsProbe.ts")], { encoding: "utf8", timeout: 30000 });
    expect(r.stderr.split("\n").filter((l) => l && !/ExperimentalWarning|Type Stripping|--trace-warnings/.test(l))).toEqual([]);
    expect(JSON.parse(r.stdout.trim().split("\n").at(-1)!)).toEqual(want);
  }, 30000);
});
