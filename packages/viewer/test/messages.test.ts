import { expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * MSG-1: an error message says in plain words what is wrong and what to do about it. A message in the old short
 * shape (`work: the ways to a sender…`, `engine must be one of…`) names a field of a request instead: it tells a
 * user nothing. The code is searched for that shape, and none is left: a new message in that shape, anywhere,
 * fails this test. Write it with the words of @pervidere/schema/say (appSent, youGave, inFile, inFlow, …).
 */
const SHORT = /(fail|bad|error)\((4[0-9][0-9], )?["`][a-zA-Z]+: |return ["`][a-z][a-zA-Z]*: |["`][^"`]{0,60} must be [^"`]*["`]/;
/** Not the app's own words: what another tool answers, as the app's stand-ins for those tools say it. */
const STILL_SHORT: Record<string, number> = {
  "packages/scanner/src/fakeHost.ts": 1,
  "packages/scanner/src/fakeJira.ts": 1,
  "packages/scanner/src/fakeNet.ts": 1,
};

test("MSG-1 an error message says in plain words what is wrong and what to do: none is left in the short shape that only names a field", () => {
  const repo = join(import.meta.dir, "../../..");
  const found: Record<string, number> = {};
  for (const dir of ["packages/scanner/src", "packages/server/src", "packages/viewer/src", "packages/viewer", "packages/desktop"]) {
    // (packages/viewer: its dev server's own file; a package's tests and e2e scripts say nothing to a user)
    for (const f of new Glob(dir === "packages/viewer" ? "*.ts" : "**/*.{ts,tsx,cjs}").scanSync(join(repo, dir))) {
      if (f.includes("node_modules") || f.startsWith("e2e/")) continue;
      const n = readFileSync(join(repo, dir, f), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\/?\*)/.test(l) && SHORT.test(l)).length;
      if (n) found[`${dir}/${f}`.replaceAll("\\", "/")] = n;
    }
  }
  const more = Object.entries(found).filter(([f, n]) => n > (STILL_SHORT[f] ?? 0)).map(([f, n]) => `${f}: ${n} (was ${STILL_SHORT[f] ?? 0})`);
  // a new message in the short shape: say what is wrong and what to do instead
  expect(more).toEqual([]);
  // rewritten ones: lower the number here, so it can't come back
  const fewer = Object.entries(STILL_SHORT).filter(([f, n]) => (found[f] ?? 0) < n).map(([f, n]) => `${f}: ${found[f] ?? 0} (listed ${n})`);
  expect(fewer).toEqual([]);
  // the messages this rule came from are in the new shape
  expect(found["packages/scanner/src/connectorsDraft.ts"]).toBeUndefined();
});
