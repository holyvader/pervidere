/** Run with Node after building the sidecar. No real project, browser profile or credential store. */
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");

const triple = (process.arch === "arm64" ? "aarch64" : "x86_64") + (process.platform === "darwin" ? "-apple-darwin" : "-unknown-linux-gnu");
const binary = join(__dirname, "..", "binaries", "pervidere-server-" + triple);
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-session-")));
const root = join(tmp, "fixture");
const snapshots = join(tmp, "snapshots");
const marker = join(root, "starts");

async function session(previous = "") {
  const child = spawn(binary, ["--port", "0", "--snapshots", snapshots], {
    env: { ...process.env, HOME: tmp, PERVIDERE_CDP_PIPE: "3,4" },
    stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"],
  });
  let out = "", log = "";
  child.stdout.on("data", chunk => { out += chunk; });
  child.stderr.on("data", chunk => { log += chunk; });
  try {
    for (let i = 0; i < 400 && !out.includes("PERVIDERE_SERVER_URL="); i++) await delay(50);
    const base = /PERVIDERE_SERVER_URL=(\S+)/.exec(out)?.[1];
    const token = /PERVIDERE_SESSION=(\S+)/.exec(out)?.[1];
    assert.ok(base && token && !base.includes(token));
    const api = (route, data, key = token) => fetch(base + "/api/" + route, {
      method: data ? "POST" : "GET",
      headers: { "X-Pervidere-Session": key, "Content-Type": "application/json" },
      body: data && JSON.stringify(data),
    });
    assert.equal((await api("snapshots", null, previous)).status, 403);
    assert.equal((await api("snapshots")).status, 200);
    const args = { path: root, file: "check.ts", text: "export const test = true;" };
    if (previous) {
      // trusted before the restart: it still is, until it's restricted by hand (contract SEC-4)
      assert.equal((await api("code/format", args)).status, 200);
      assert.equal((await api("workspace/trust", { path: root, trust: false })).status, 200);
      assert.equal((await api("code/format", args)).status, 403);
      return;
    }
    assert.equal((await api("code/format", args)).status, 403);
    assert.equal((await api("code/save", args)).status, 200);
    assert.equal(readFileSync(join(root, args.file), "utf8"), args.text);
    assert.ok(!existsSync(marker));
    const search = await (await api("code/search?" + new URLSearchParams({ path: root, q: "export" }))).json();
    assert.ok(search.locations.some(m => m.file === args.file));
    const { digest } = await (await api("workspace/trust?path=" + encodeURIComponent(root))).json();
    assert.equal((await api("workspace/trust", { path: root, digest, trust: true })).status, 200);
    assert.equal((await api("code/format", args)).status, 200);
    assert.equal((await api("workspace/trust", { path: root, trust: false })).status, 200);
    assert.equal((await api("code/format", args)).status, 403);
    assert.equal(readFileSync(marker, "utf8"), "started\n");
    assert.equal((await api("workspace/trust", { path: root, digest, trust: true })).status, 200);
    assert.ok(!log.includes(token));
    return token;
  } finally {
    child.kill();
  }
}

async function main() {
  try {
    mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
    mkdirSync(snapshots);
    writeFileSync(join(snapshots, "index.json"), JSON.stringify([{ kind: "full", rootDir: root, file: "x.json", project: "fixture" }]));
    writeFileSync(join(root, ".prettierrc"), "{}");
    writeFileSync(join(root, "node_modules/.bin/prettier"), "#!/bin/sh\necho started >> starts\ncat\n", { mode: 0o700 });
    await session(await session());
    console.log("Session isolation, restricted save, trust kept across a restart, compiled search and formatter approval passed.");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
void main();
