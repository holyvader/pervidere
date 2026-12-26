/** Mongoose, Sequelize and Kysely: golden snapshots and models.test.ts. */
export const MODEL_PROJECTS: Record<string, Record<string, string>> = {
  mongoose: {
    "package.json": `{ "name": "mongo", "dependencies": { "mongoose": "8" } }`,
    "models/user.js": `const mongoose = require("mongoose");
const userSchema = mongoose.Schema({
  name: { type: String, required: true },
  password: { type: String, select: false },
  tags: [String],
}, { timestamps: true });
const User = mongoose.model("User", userSchema);
module.exports = User;
`,
    "models/index.js": `module.exports.User = require("./user");\nmodule.exports.Post = require("./post");\n`,
    "models/post.js": `const { Schema, model } = require("mongoose");\nmodule.exports = model("Post", new Schema({ title: String, author: { type: Schema.Types.ObjectId, ref: "User" } }));\n`,
    "service.js": `const { Post, User } = require("./models");
const list = (q) => Post.find({ $or: [{ title: q }, { author: q }] }).select("title author").populate("author", "name").sort("-title");
const one = (id) => User.findById(id).select("-tags");
const secret = (id) => User.findOne({ name: id }).select("+password");
const rename = (id, name) => User.findByIdAndUpdate(id, { $set: { name }, $push: { tags: "x" } }, { new: true });
const add = (name) => User.create({ name, password: "p" });
async function touch(id) {
  const user = await User.findById(id);
  user.name = "y";
  await user.save();
}
const drop = () => Post.deleteMany({ title: /x/ });
module.exports = { list, one, secret, rename, add, touch, drop };
`,
  },
  sequelize: {
    "package.json": `{ "name": "seq", "dependencies": { "sequelize": "6", "sequelize-typescript": "2" } }`,
    "src/models.ts": `import { DataTypes, Model } from "sequelize";
import { sequelize } from "./db";
export const Tag = sequelize.define("tag", { label: DataTypes.STRING }, { timestamps: false });
export class Post extends Model {}
Post.init({ title: { type: DataTypes.STRING }, views: DataTypes.INTEGER }, { sequelize, timestamps: false });
Post.hasMany(Tag, { as: "tags" });
`,
    "src/team.ts": `import { BelongsTo, Column, HasMany, Model, Table } from "sequelize-typescript";
@Table
export class Team extends Model { @Column name: string; @HasMany(() => Member) members: Member[]; }
@Table({ tableName: "members" })
export class Member extends Model { @Column email: string; @Column teamId: number; @BelongsTo(() => Team, "teamId") team: Team; }
`,
    "src/db.ts": `import { Sequelize } from "sequelize";\nexport const sequelize = new Sequelize("x");\n`,
    "src/service.ts": `import { Post, Tag } from "./models";
import { Member, Team } from "./team";
export const posts = () => Post.findAll({ attributes: ["title"], where: { views: 1 }, include: [{ model: Tag, as: "tags", attributes: ["label"] }], order: [["title", "ASC"]] });
export const members = () => Member.findAndCountAll({ include: [Team] });
export const rename = (id: number) => Post.update({ title: "x" }, { where: { id } });
export async function join(id: number) {
  const member = await Member.findByPk(id);
  await member.update({ teamId: 2 });
  await member.destroy();
}
`,
  },
  kysely: {
    "package.json": `{ "name": "ky", "dependencies": { "kysely": "0.28" } }`,
    "src/schema.ts": `import type { Generated } from "kysely";\nexport interface PersonTable { id: Generated<number>; name: string; team_id: number }\nexport interface DB { person: PersonTable; team: { id: number } }\n`,
    "src/db.ts": `import { Kysely } from "kysely";\nimport type { DB } from "./schema";\nexport const db = new Kysely<DB>({} as never);\n`,
    "src/people.ts": `import { db } from "./db";
export const list = () => db.selectFrom("person as p").innerJoin("team as t", "t.id", "p.team_id").select(["p.name", "t.id as team"]).where("name", "=", "x").orderBy("p.id desc").execute();
export async function find(q?: string) {
  let query = db.selectFrom("person").selectAll();
  if (q) query = query.where("name", "like", q);
  return query.execute();
}
export const add = (name: string) => db.insertInto("person").values({ name, team_id: 1 }).returning("id").execute();
export const rename = (id: number) => db.updateTable("person").set({ name: "x" }).where("id", "=", id).execute();
export const drop = () => db.with("old", (q) => q.selectFrom("person").select("id")).deleteFrom("person").where("id", "in", (eb) => eb.selectFrom("old").select("old.id")).execute();
`,
  },
};
