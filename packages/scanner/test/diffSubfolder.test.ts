import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { scanDiff } from "../src/diffScan.ts";
import { git } from "../src/git.ts";

const ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-sub-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const repo = join(tmp, "repo");
const put = (path: string, text: string) => (mkdirSync(dirname(join(repo, path)), { recursive: true }), writeFileSync(join(repo, path), text));
const sh = (...args: string[]) => git(repo, args, ENV);

test("GIT-8 a project in a folder of the repository: a comparison names what changed elsewhere, apart", async () => {
  mkdirSync(repo);
  await sh("init", "-q", "-b", "main");
  put("web/package.json", `{ "name": "web" }`);
  put("web/src/App.tsx", "export function App() {\n  return <p>1</p>;\n}\n");
  put("web/src/moved.ts", "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
  put("api/server.ts", "v1\n");
  put("web-old/x.ts", "v1\n");
  await sh("add", "-A");
  await sh("commit", "-qm", "base");
  await sh("checkout", "-qb", "feature");
  put("web/src/App.tsx", "export function App() {\n  return <p>2</p>;\n}\n");
  put("api/server.ts", "v2\n");
  put("web-old/x.ts", "v2\n");
  mkdirSync(join(repo, "shared"));
  renameSync(join(repo, "web/src/moved.ts"), join(repo, "shared/moved.ts"));
  await sh("add", "-A");
  await sh("commit", "-qm", "feature");
  const opts = { base: "main", head: "feature", types: false, cache: false, treesDir: join(tmp, "trees") } as const;
  const d = (await scanDiff(join(repo, "web"), opts)).diff!;
  expect(d.files.map((f) => f.path)).toEqual(["src/App.tsx"]);
  expect(Object.entries(d.nodes).filter(([id]) => id.startsWith("src/App.tsx")).map(([, c]) => c)).toContain("changed");
  expect(d.outside!.map((f) => [f.status, f.path, f.from]).sort()).toEqual([
    ["modified", "../api/server.ts", undefined],
    ["modified", "../web-old/x.ts", undefined],
    ["renamed", "../shared/moved.ts", "src/moved.ts"],
  ]);
  expect((await scanDiff(repo, opts)).diff!.outside).toBeUndefined();
});
