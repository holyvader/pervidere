import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// scans in tests keep their cache in a folder of this run, never in the user's own cache folder
const dir = mkdtempSync(join(tmpdir(), "pv-test-cache-"));
process.env.PERVIDERE_CACHE_DIR = dir;
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
