/** Apps that talk to a database: golden snapshots, database.test.ts and the viewer's dbUse test. */
export const DB_PROJECTS: Record<string, Record<string, string>> = {
  prisma: {
    "package.json": `{ "name": "shop", "dependencies": { "next": "16", "@prisma/client": "7" } }`,
    "prisma/schema.prisma": `// the shop
model User {
  id       Int       @id
  email    String    @unique
  password String
  name     String?
  posts    Post[]
}

model Post {
  id        Int      @id
  slug      String   @unique
  title     String
  body      String
  published Boolean  @default(false)
  authorId  Int
  author    User     @relation(fields: [authorId], references: [id])
  tags      Tag[]
  @@index([slug])
}

model Tag {
  name  String @id
  posts Post[]
}
`,
    "lib/db.ts": `import { PrismaClient } from "@prisma/client";\nexport const db = new PrismaClient();\n`,
    "lib/selects.ts": `export const authorSelect = { id: true, name: true };\nexport const postInclude = { author: { select: authorSelect }, tags: true };\n`,
    "lib/posts.ts": `import { db } from "./db";
import { authorSelect, postInclude } from "./selects";
export async function listPosts(q?: string) {
  const where = { published: true, ...(q ? { title: { contains: q } } : {}) };
  return db.post.findMany({ where, select: { slug: true, title: true, author: { select: authorSelect } }, orderBy: { id: "desc" } });
}
export async function getPost(slug: string) {
  return db.post.findUnique({ where: { slug }, include: postInclude });
}
export async function createPost(email: string, data: { slug: string; title: string }) {
  return db.post.create({ data: { ...data, body: "", author: { connect: { email } }, tags: { create: [{ name: "new" }] } }, select: { id: true } });
}
export async function removePost(slug: string) {
  await db.$transaction(async (tx) => {
    await tx.post.deleteMany({ where: { slug } });
  });
}
export async function countPosts() {
  return db.post.count({ where: { OR: [{ published: true }, { author: { email: "a@b.c" } }] } });
}
export async function search(args: object) {
  await db.$queryRaw\`select 1\`;
  return db.post.findMany(args);
}
export function notADatabase(cart: { items: { delete(id: string): void } }) {
  cart.items.delete("x");
}
`,
    "app/layout.tsx": `export default function L({ children }: { children: unknown }) { return <html>{children as never}</html>; }\n`,
    "app/page.tsx": `import { listPosts } from "../lib/posts";\nexport default async function Home() { const posts = await listPosts(); return <ul>{posts.map((p) => <li key={p.slug}>{p.title}</li>)}</ul>; }\n`,
    "app/api/posts/[slug]/route.ts": `import { getPost, removePost } from "../../../../lib/posts";\nexport async function GET(_: Request, { params }: { params: { slug: string } }) { return Response.json(await getPost(params.slug)); }\nexport async function DELETE(_: Request, { params }: { params: { slug: string } }) { await removePost(params.slug); return new Response(); }\n`,
    "app/api/posts/route.ts": `import { createPost } from "../../../lib/posts";\nexport async function POST(r: Request) { return Response.json(await createPost("a@b.c", await r.json())); }\n`,
  },
  drizzle: {
    "package.json": `{ "name": "notes", "dependencies": { "drizzle-orm": "1" } }`,
    "src/schema.ts": `import { relations } from "drizzle-orm";
import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
export const users = pgTable("users", {
  id: integer("id").primaryKey(),
  email: text("email").notNull(),
  name: text("name"),
});
export const notes = pgTable("notes", (t) => ({
  id: t.integer().primaryKey(),
  title: t.text().notNull(),
  body: t.text(),
  ownerId: t.integer().references(() => users.id),
  editedAt: t.timestamp(),
}));
export const notesRelations = relations(notes, ({ one }) => ({ owner: one(users, { fields: [notes.ownerId], references: [users.id] }) }));
`,
    "src/db.ts": `import { drizzle } from "drizzle-orm/node-postgres";\nimport * as schema from "./schema";\nexport const db = drizzle("url", { schema });\nexport { schema };\n`,
    "src/notes.ts": `import { and, desc, eq } from "drizzle-orm";
import { db } from "./db";
import { notes, users } from "./schema";
import * as schema from "./schema";
export const list = () => db.select({ id: notes.id, title: notes.title, owner: { name: users.name } }).from(notes).leftJoin(users, eq(notes.ownerId, users.id)).where(and(eq(users.email, "a"), eq(notes.title, "b"))).orderBy(desc(notes.editedAt));
export const all = () => db.select().from(schema.notes);
export const one = (id: number) => db.query.notes.findFirst({ columns: { body: false }, with: { owner: { columns: { email: true } } }, where: eq(notes.id, id) });
export const add = (title: string, rest: object) => db.insert(notes).values({ title, ...rest }).returning({ id: notes.id });
export const edit = (id: number, body: string) => db.update(notes).set({ body, editedAt: new Date() }).where(eq(notes.id, id));
export const drop = (id: number) => db.delete(notes).where(eq(notes.id, id));
export const forget = (cache: Map<string, string>, key: string) => cache.delete(key);
`,
  },
};
