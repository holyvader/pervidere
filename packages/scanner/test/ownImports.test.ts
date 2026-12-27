import { expect, test } from "bun:test";
import { join } from "node:path";
import { cyclesIn } from "../src/architecture.ts";
import { projectFiles } from "../src/codeNav.ts";
import { edgesOf, readImports } from "../src/contracts.ts";

/* The repository's own code, held to what a flow's "Import cycle" event looks for. */

test("PV-1 no import circle between the app's files", async () => {
  const root = join(import.meta.dir, "../../..");
  const files = (await projectFiles(root)).filter((f) => f.startsWith("packages/") && !f.startsWith("packages/fixtures/"));
  const edges = await edgesOf(root, (await readImports(root, files, false)).imports);
  // it has to have read something, or it proves nothing
  expect(edges.filter((e) => e.to !== undefined).length).toBeGreaterThan(1000);
  expect(cyclesIn(edges, false).map((c) => c.join(" -> "))).toEqual([]);
}, 60_000);
