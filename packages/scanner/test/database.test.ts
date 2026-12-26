import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DbCall, DbFields, Snapshot } from "@pervidere/schema";
import { parsePrismaSchema } from "../src/frameworks/database/prismaSchema.ts";
import { scan } from "../src/scan.ts";
import { affectsScan } from "../src/watch.ts";
import { DB_PROJECTS } from "./databaseFixtures.ts";

const dirs: string[] = [];
async function scanDb(name: string): Promise<Snapshot> {
  const dir = mkdtempSync(join(tmpdir(), `pv-db-${name}-`));
  dirs.push(dir);
  for (const [p, t] of Object.entries(DB_PROJECTS[name]!)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return scan(dir, { cache: false, types: false, mergeSingleExport: false });
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const words = (l: DbFields[] | undefined) => (l ?? []).map((p) => `${p.relation ? `${p.relation}→` : ""}${p.table.split(":")[1]}: ${p.all ? "all " : ""}${p.fields.join(",")}${p.more ? "…" : ""}`);
const callsOf = (s: Snapshot, id: string): DbCall[] => s.nodes[id]?.dbCalls ?? [];

describe("Prisma", () => {
  let s: Snapshot;
  beforeAll(async () => {
    s = await scanDb("prisma");
  });
  const call = (fn: string) => callsOf(s, `lib/posts.ts#${fn}`).at(-1)!;

  test("the schema's tables, their fields and relations", () => {
    expect(s.tables?.map((t) => t.name)).toEqual(["User", "Post", "Tag"]);
    const post = s.tables!.find((t) => t.name === "Post")!;
    expect(post).toMatchObject({ file: "prisma/schema.prisma", line: 10 });
    expect(post.fields.map((f) => f.name)).toEqual(["id", "slug", "title", "body", "published", "authorId", "author", "tags"]);
    expect(post.fields.find((f) => f.name === "author")).toMatchObject({ type: "User", relation: "prisma:User", line: 17 });
  });
  test("DB-1 select reads the fields it names, a relation's too, through constants of other files", () => {
    expect(call("listPosts")).toMatchObject({ via: "prisma", op: "findMany", table: "prisma:Post", name: "post", line: 5 });
    expect(words(call("listPosts").reads)).toEqual(["author→User: id,name", "Post: slug,title"]);
    expect(words(call("listPosts").filters)).toEqual(["Post: published,title,id"]);
  });
  test("DB-1 without a select, every field of the table; include adds the relations", () => {
    expect(words(call("getPost").reads)).toEqual(["Post: all id,slug,title,body,published,authorId", "author→User: id,name", "tags→Tag: all name"]);
    expect(words(call("getPost").filters)).toEqual(["Post: slug"]);
  });
  test("DB-2 what it writes, in the relations too; a spread of something unknown is said", () => {
    expect(words(call("createPost").writes)).toEqual(["Post: body…", "tags→Tag: name"]);
    expect(words(call("createPost").reads)).toEqual(["Post: id"]);
    expect(words(call("createPost").filters)).toEqual(["author→User: email"]);
  });
  test("inside a transaction; a delete writes the whole row", () => {
    expect(call("removePost")).toMatchObject({ op: "deleteMany", table: "prisma:Post" });
    expect(words(call("removePost").writes)).toEqual(["Post: all id,slug,title,body,published,authorId"]);
    expect(call("removePost").reads).toBeUndefined();
  });
  test("a count reads no field, and looks through OR and relations", () => {
    expect(call("countPosts").reads).toBeUndefined();
    expect(words(call("countPosts").filters)).toEqual(["Post: published", "author→User: email"]);
  });
  test("DB-2 raw SQL and arguments made elsewhere are kept, marked unknown", () => {
    const [raw, find] = callsOf(s, "lib/posts.ts#search");
    expect(raw).toMatchObject({ op: "$queryRaw", unknown: true });
    expect(raw!.table).toBeUndefined();
    expect(find).toMatchObject({ table: "prisma:Post", unknown: true });
  });
  test("something else with a delete() is no database call; the calls aren't listed as a library's again", () => {
    expect(callsOf(s, "lib/posts.ts#notADatabase")).toEqual([]);
    for (const n of Object.values(s.nodes)) if (n.dbCalls) expect(n.libraryCalls ?? []).toEqual([]);
  });
  test("a changed schema is read again", () => expect(affectsScan("prisma/schema.prisma")).toBe(true));
  test("views, comments and optional fields in a schema", () => {
    expect(parsePrismaSchema("view V { // x\n  a Int?  // b\n  // c Int\n  d String[]\n}", "s")).toMatchObject([{ name: "V", fields: [{ name: "a", type: "Int?" }, { name: "d", type: "String[]" }] }]);
  });
});

describe("Drizzle", () => {
  let s: Snapshot;
  beforeAll(async () => {
    s = await scanDb("drizzle");
  });
  const call = (fn: string) => callsOf(s, `src/notes.ts#${fn}`)[0]!;

  test("tables from their constants, columns by either way of writing them, relations", () => {
    const notes = s.tables!.find((t) => t.name === "notes")!;
    expect(notes).toMatchObject({ id: "drizzle:notes", file: "src/schema.ts", line: 8 });
    expect(notes.fields.map((f) => `${f.name} ${f.type}`)).toEqual(["id integer", "title text", "body text", "ownerId integer", "editedAt timestamp", "owner users"]);
  });
  test("select: the columns picked, joined, looked for and sorted by", () => {
    expect(words(call("list").reads)).toEqual(["notes: id,title", "users: name"]);
    expect(words(call("list").filters)).toEqual(["notes: ownerId,title,editedAt", "users: id,email"]);
  });
  test("select() reads every column, through a namespace too", () => {
    expect(words(call("all").reads)).toEqual(["notes: all id,title,body,ownerId,editedAt"]);
  });
  test("db.query: columns left out, relations with", () => {
    expect(words(call("one").reads)).toEqual(["notes: id,title,ownerId,editedAt", "owner→users: email"]);
    expect(words(call("one").filters)).toEqual(["notes: id"]);
  });
  test("insert, update, delete; returning", () => {
    expect([words(call("add").writes), words(call("add").reads)]).toEqual([["notes: title…"], ["notes: id"]]);
    expect([words(call("edit").writes), words(call("edit").filters)]).toEqual([["notes: body,editedAt"], ["notes: id"]]);
    expect(words(call("drop").writes)).toEqual(["notes: all id,title,body,ownerId,editedAt"]);
  });
  test("a Map's delete() is no database call", () => expect(callsOf(s, "src/notes.ts#forget")).toEqual([]));
});
