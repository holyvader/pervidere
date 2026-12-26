import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { MenuEntry } from "@pervidere/design-system";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { DB_PROJECTS } from "../../scanner/test/databaseFixtures.ts";
import { databaseEntries, dbCallEntries, fieldEntries, routeDatabaseEntries, tableEntries } from "../src/components/views/databaseMenu.tsx";
import { callTree, hasCallTree } from "../src/graph/callTree.ts";
import { callWords, dbMarkdown, dbSummary, dbUse, fieldsLine, ownersUsing, routesUsing } from "../src/graph/dbUse.ts";
import { DEFAULT_EXCLUDED } from "../src/graph/packages.ts";
import { buildIndex, type GraphIndex } from "../src/graph/relations.ts";

const filter = { excluded: new Set(DEFAULT_EXCLUDED), hideAll: false, showAssets: false };
let dir: string;
let s: Snapshot;
let index: GraphIndex;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-dbuse-"));
  for (const [p, t] of Object.entries(DB_PROJECTS.prisma!)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
  index = buildIndex(s);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const API = "route:/api/posts/[slug]";
const labels = (es: MenuEntry[]) => es.flatMap((e) => (e.type === "separator" ? [] : [String(e.label)]));

describe("what a route does with the database", () => {
  test("DB-3 an API route: tables and fields through the functions it calls, the ones it writes first", () => {
    const u = dbUse(s, index, API, filter);
    expect(u.tables.map((t) => [t.name, t.read, t.write])).toEqual([["Post", true, true], ["Tag", true, false], ["User", true, false]]);
    const user = u.tables.find((t) => t.name === "User")!;
    expect(user.fields.map((f) => [f.name, f.type, f.read])).toEqual([["id", "Int", true], ["name", "String?", true]]);
    expect(u.tables[0]!.fields.find((f) => f.name === "slug")).toMatchObject({ read: true, write: true, filter: true });
    expect(dbSummary(u)).toBe("reads 3 tables, writes 1 table");
  });
  test("DB-3 a page: what its server component loads; a field only looked for isn't read", () => {
    const u = dbUse(s, index, "route:/", filter);
    const post = u.tables.find((t) => t.name === "Post")!;
    expect(post.fields.filter((f) => f.read).map((f) => f.name)).toEqual(["slug", "title"]);
    expect(post.fields.find((f) => f.name === "published")).toMatchObject({ read: false, filter: true });
    expect(fieldsLine(post)).toBe("slug, title");
  });
  test("a function, and a whole file", () => {
    expect(dbUse(s, index, "lib/posts.ts#getPost", filter).tables.map((t) => fieldsLine(t))).toEqual(["all 6 fields", "name", "id, name"]);
    const file = dbUse(s, index, "lib/posts.ts", filter);
    expect(file.unknown).toHaveLength(1);
    expect(dbSummary(file)).toBe("reads 3 tables, writes 2 tables, 1 raw SQL call");
  });
  test("the other way round: who uses a table, or one of its fields", () => {
    expect(routesUsing(s, index, filter, "prisma:User", "name").map((r) => r.route)).toEqual(["route:/", API]);
    expect(routesUsing(s, index, filter, "prisma:User", "password")).toEqual([]);
    expect(routesUsing(s, index, filter, "prisma:Tag").map((r) => [r.route, r.write])).toEqual([["route:/api/posts", true], [API, false]]);
    expect(ownersUsing(s, "prisma:Post", "body").map((o) => s.nodes[o.id]!.name)).toEqual(["getPost", "createPost", "removePost"]);
  });
  test("as a Markdown table", () => {
    expect(dbMarkdown(dbUse(s, index, "route:/", filter)).split("\n")).toEqual(["| Table | Reads | Writes | Looks up by |", "| --- | --- | --- | --- |", "| Post | slug, title | – | id, title, published |", "| User | id, name | – | – |"]);
  });
});

describe("in the call tree", () => {
  test("a call to the database is a leaf at its line, in words", () => {
    const { rows } = callTree(s, index, "app/page.tsx#Home");
    const list = rows.find((r) => r.kind === "el");
    expect(list?.kind === "el" && list.kids).toMatchObject([{ kind: "db", owner: "lib/posts.ts#listPosts", call: { line: 5 } }]);
    expect(hasCallTree(s, index, "lib/posts.ts#listPosts")).toBe(true);
    const words = (fn: string) => callWords(s.nodes[`lib/posts.ts#${fn}`]!.dbCalls!.at(-1)!);
    expect(words("listPosts")).toBe("reads author: id, name + slug, title · where published, title, id");
    expect(words("getPost")).toBe("reads all fields + author: id, name + tags: all fields · where slug");
    expect(words("removePost")).toBe("deletes rows · where slug");
    expect(words("search")).toBe("its arguments are made elsewhere");
    expect(callWords(s.nodes["lib/posts.ts#search"]!.dbCalls![0]!)).toBe("raw SQL: its tables can't be told from the code");
  });
});

describe("right-click menus", () => {
  test("a table, a field, the headline and a call: the schema, who else uses it, copy, Ask Claude", () => {
    const u = dbUse(s, index, API, filter);
    const post = u.tables[0]!;
    const act = { open: false, toggle: () => {} };
    expect(labels(tableEntries(s, index, filter, post, act))).toEqual(["Show the fields", "Open in the schema", "Routes that use it (3)", "Calls that use it (6)", "Copy its name", "Ask Claude about this table"]);
    expect(labels(fieldEntries(s, index, filter, post, post.fields.find((f) => f.name === "slug")!))).toEqual(["Open the call", "Open in the schema", "Routes that use it (2)", "Calls that use it (3)", "Copy its name", "Ask Claude about this field"]);
    expect(labels(databaseEntries(u, { expandAll: () => {}, collapseAll: () => {} }))).toEqual(["Show every table's fields", "Collapse all", "Copy as Markdown table", "Ask Claude about this"]);
    expect(labels(routeDatabaseEntries(u, () => {}))).toEqual(["Show the tables (3)", "Copy as Markdown table", "Ask Claude about this"]);
    const call = s.nodes["lib/posts.ts#getPost"]!.dbCalls![0]!;
    expect(labels(dbCallEntries(s, index, filter, "lib/posts.ts#getPost", call))).toEqual(["Open the call", "Open in the schema", "Routes that use it (3)", "Calls that use it (6)", "Copy what it does", "Ask Claude about this call"]);
  });
});
