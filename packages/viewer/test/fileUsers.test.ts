import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { usersOfFile } from "../src/lib/fileUsers.ts";

const FILES: Record<string, string> = {
  "package.json": `{ "name": "users-app" }`,
  "src/format.ts": `export function money(n: number) { return n.toFixed(2); }\nexport function date(d: Date) { return d.toISOString(); }\nexport type Money = number;\n`,
  "src/price.tsx": `import { money, type Money } from './format';\nimport './price.css';\nexport function Price({ n }: { n: Money }) { return <b>{money(n)}</b>; }\n`,
  "src/when.tsx": `import { date } from './format';\nexport function When() { return <i>{date(new Date())}</i>; }\n`,
  "src/price.css": `b { color: red; }\n`,
  "src/alone.ts": `export const x = 1;\n`,
};

let dir = "";
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-users-"));
  for (const [p, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const moduleOf = (file: string) => Object.values(s.nodes).find((n) => n.kind === "module" && n.filePath === file)!.id;

test("the files that use a file, with the names each uses; most names first; not itself", () => {
  const users = usersOfFile(s, buildIndex(s), moduleOf("src/format.ts"));
  expect(users.map((u) => u.file)).toEqual(["src/price.tsx", "src/when.tsx"]);
  expect(users[0]!.names).toContain("money");
  expect(users[1]!.names).toEqual(["date"]);
});

test("a stylesheet: the file importing it; a file nothing uses: none", () => {
  const css = Object.values(s.nodes).find((n) => n.filePath === "src/price.css");
  expect(css).toBeDefined();
  expect(usersOfFile(s, buildIndex(s), css!.id).map((u) => u.file)).toEqual(["src/price.tsx"]);
  expect(usersOfFile(s, buildIndex(s), moduleOf("src/alone.ts"))).toEqual([]);
});
