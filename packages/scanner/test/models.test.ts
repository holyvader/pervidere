import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DbFields, Snapshot } from "@pervidere/schema";
import { scan } from "../src/scan.ts";
import { MODEL_PROJECTS } from "./modelFixtures.ts";

const dirs: string[] = [];
const snaps: Record<string, Snapshot> = {};
beforeAll(async () => {
  for (const [name, files] of Object.entries(MODEL_PROJECTS)) {
    const dir = mkdtempSync(join(tmpdir(), `pv-${name}-`));
    dirs.push(dir);
    for (const [p, t] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), t);
    }
    snaps[name] = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
  }
});
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const say = (l: DbFields[] | undefined) => (l ?? []).map((f) => `${f.table.split(":")[1]}${f.relation ? ` (${f.relation})` : ""}: ${f.all ? "all of " : ""}${f.fields.join(", ")}${f.more ? " …" : ""}`).join(" + ");
const db = (project: string, id: string) => (snaps[project]!.nodes[id]!.dbCalls ?? []).map((c) => [`${c.op} ${c.name}`, say(c.reads), say(c.writes), say(c.filters)].join(" | "));
const tables = (project: string) => snaps[project]!.tables!.map((t) => `${t.name}: ${t.fields.map((f) => `${f.name}${f.relation ? ` → ${f.relation.split(":")[1]}` : ""}`).join(", ")}`).sort();

describe("Mongoose", () => {
  test("a model's schema is a table, with _id, timestamps and references", () => {
    expect(tables("mongoose")).toEqual(["Post: _id, title, author → User", "User: _id, name, password, tags, createdAt, updatedAt"]);
  });
  test("select, populate and sort; hidden fields only when asked for", () => {
    expect(db("mongoose", "service.js#list")).toEqual(["find Post | Post: title, author + User (author): name |  | Post: title, author"]);
    expect(db("mongoose", "service.js#one")).toEqual(["findById User | User: _id, name, createdAt, updatedAt |  | User: _id"]);
    expect(db("mongoose", "service.js#secret")).toEqual(["findOne User | User: all of _id, name, tags, createdAt, updatedAt, password |  | User: name"]);
  });
  test("what's written: operators, create, a document changed and saved", () => {
    expect(db("mongoose", "service.js#rename")).toEqual(["findByIdAndUpdate User | User: all of _id, name, tags, createdAt, updatedAt | User: name, tags | User: _id"]);
    expect(db("mongoose", "service.js#add")).toEqual(["create User |  | User: name, password | "]);
    expect(db("mongoose", "service.js#touch")[1]).toBe("save User |  | User: name | ");
    expect(db("mongoose", "service.js#drop")).toEqual(["deleteMany Post |  | Post: all of _id, title, author | Post: title"]);
  });
});

describe("Sequelize", () => {
  test("models by define, init and decorators, and how they're related", () => {
    expect(tables("sequelize")).toEqual(["Member: id, email, teamId, team → Team", "Post: id, title, views, tags → tag", "Team: id, name, members → Member", "tag: id, label"]);
  });
  test("attributes, include, where and order", () => {
    expect(db("sequelize", "src/service.ts#posts")).toEqual(["findAll Post | Post: title + tag (tags): label |  | Post: views, title"]);
    expect(db("sequelize", "src/service.ts#members")).toEqual(["findAndCountAll Member | Member: all of id, email, teamId + Team (team): all of id, name |  | "]);
  });
  test("update by a model takes the values first; a row's own update and destroy", () => {
    expect(db("sequelize", "src/service.ts#rename")).toEqual(["update Post |  | Post: title | Post: id"]);
    expect(db("sequelize", "src/service.ts#join").slice(1)).toEqual(["update Member |  | Member: teamId | ", "destroy Member |  | Member: all of id, email, teamId | "]);
  });
});

describe("Kysely", () => {
  test("the tables are the database type's", () => expect(tables("kysely")).toEqual(["person: id, name, team_id", "team: "]));
  test("aliases, joins, a query in steps", () => {
    expect(db("kysely", "src/people.ts#list")).toEqual(["selectFrom person | person: name + team: id |  | team: id + person: team_id, name, id"]);
    expect(db("kysely", "src/people.ts#find")).toEqual(["selectFrom person | person: all of id, name, team_id |  | person: name"]);
  });
  test("writes; a name the query makes itself is no table", () => {
    expect(db("kysely", "src/people.ts#add")).toEqual(["insertInto person | person: id | person: name, team_id | "]);
    expect(db("kysely", "src/people.ts#rename")).toEqual(["updateTable person |  | person: name | person: id"]);
    expect(db("kysely", "src/people.ts#drop")).toEqual(["deleteFrom person |  | person: all of id, name, team_id | person: id", "selectFrom person | person: id |  | "]);
  });
});
