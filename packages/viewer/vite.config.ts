import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { snapshotsPlugin } from "./vite-plugin-snapshots.ts";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

/** The app's version: the desktop package's (bumped in every PR). */
const appVersion = (JSON.parse(readFileSync(new URL("../desktop/package.json", import.meta.url), "utf8")) as { version: string }).version;

/**
 * What's new's fallback when CHANGELOG.md has no entry for a version: the commits that changed the
 * app's version (each PR bumps it), newest first, with the version they set. Read from git at build
 * time; an empty list without git (a source archive).
 */
function releaseCommits(): { version: string; sha: string; subject: string; body: string }[] {
  const run = (args: string[]) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024 });
  try {
    const out = run(["log", "--no-color", "--first-parent", "--max-count=30", "--format=%x1e%H%x00%s%x00%b", "--", "packages/desktop/package.json"]);
    const list: { version: string; sha: string; subject: string; body: string }[] = [];
    for (const rec of out.split("\x1e")) {
      const [sha = "", subject = "", body = ""] = rec.split("\0");
      if (!/^[0-9a-f]{40,64}$/.test(sha.trim())) continue;
      try {
        const version = (JSON.parse(run(["show", `${sha.trim()}:packages/desktop/package.json`])) as { version?: string }).version;
        if (version && !list.some((x) => x.version === version)) list.push({ version, sha: sha.trim(), subject, body: body.trim().slice(0, 2000) });
      } catch {
        /* no package.json at that commit */
      }
    }
    return list;
  } catch {
    return [];
  }
}

export default defineConfig({
  plugins: [react(), snapshotsPlugin(repoRoot)],
  define: {
    __PERVIDERE_APP_VERSION__: JSON.stringify(appVersion),
    __PERVIDERE_RELEASE_COMMITS__: JSON.stringify(releaseCommits()),
  },
});
