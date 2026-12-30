import { expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * MSG-1: an error message says in plain words what is wrong and what to do about it. A message in the old short
 * shape (`work: the ways to a sender…`, `engine must be one of…`) names a field of a request instead: it tells a
 * user nothing. The code is searched for that shape; the files that still have such messages are counted here.
 * A count only goes down: rewrite a message and lower its file's number (or remove the file from the list). A
 * new message in that shape, anywhere, fails this test.
 */
const SHORT = /(fail|bad|error)\((4[0-9][0-9], )?["`][a-zA-Z]+: |return ["`][a-z][a-zA-Z]*: |["`][^"`]{0,60} must be [^"`]*["`]/;
const STILL_SHORT: Record<string, number> = {
  "packages/desktop/e2e/menu.ts": 1,
  "packages/desktop/main.cjs": 1,
  "packages/scanner/src/agent.ts": 16,
  "packages/scanner/src/agentAttachments.ts": 3,
  "packages/scanner/src/agentHistory.ts": 2,
  "packages/scanner/src/agentLibrary.ts": 23,
  "packages/scanner/src/agentLoops.ts": 36,
  "packages/scanner/src/apiGuard.ts": 1,
  "packages/scanner/src/appUpdate.ts": 1,
  "packages/scanner/src/backends.ts": 10,
  "packages/scanner/src/clone.ts": 1,
  "packages/scanner/src/codeNav.ts": 8,
  "packages/scanner/src/connectors.ts": 10,
  "packages/scanner/src/contractsDraft.ts": 4,
  "packages/scanner/src/contractsRoutes.ts": 3,
  "packages/scanner/src/debugger/cdp.ts": 1,
  "packages/scanner/src/fakeHost.ts": 1,
  "packages/scanner/src/fakeJira.ts": 1,
  "packages/scanner/src/fakeNet.ts": 1,
  "packages/scanner/src/flowDraft.ts": 4,
  "packages/scanner/src/flowFileRules.ts": 2,
  "packages/scanner/src/flowFiles.ts": 4,
  "packages/scanner/src/forks.ts": 12,
  "packages/scanner/src/gitApi.ts": 1,
  "packages/scanner/src/gitBranch.ts": 1,
  "packages/scanner/src/gitBranchRoutes.ts": 1,
  "packages/scanner/src/gitCommit.ts": 6,
  "packages/scanner/src/gitLog.ts": 2,
  "packages/scanner/src/gitWrite.ts": 4,
  "packages/scanner/src/mcp/format.ts": 1,
  "packages/scanner/src/mcp/routes.ts": 1,
  "packages/scanner/src/pluginNet.ts": 7,
  "packages/scanner/src/plugins.ts": 31,
  "packages/scanner/src/reviewWrite.ts": 8,
  "packages/scanner/src/sessionDiff.ts": 2,
  "packages/scanner/src/terminal.ts": 2,
  "packages/scanner/src/tests.ts": 14,
  "packages/scanner/src/threads.ts": 1,
  "packages/scanner/src/threadsFinish.ts": 3,
  "packages/scanner/src/worktrees.ts": 3,
  "packages/server/src/server.ts": 25,
  "packages/viewer/src/lib/loopGraph.ts": 2,
  "packages/viewer/src/lib/pluginHost.ts": 18,
  "packages/viewer/src/lib/pluginLanguages.ts": 5,
  "packages/viewer/src/lib/pluginViews.ts": 16,
};

test("MSG-1 an error message says in plain words what is wrong and what to do; the ones that don't yet are counted and only get fewer", () => {
  const repo = join(import.meta.dir, "../../..");
  const found: Record<string, number> = {};
  for (const dir of ["packages/scanner/src", "packages/server/src", "packages/viewer/src", "packages/desktop"]) {
    for (const f of new Glob("**/*.{ts,tsx,cjs}").scanSync(join(repo, dir))) {
      if (f.includes("node_modules")) continue;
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
