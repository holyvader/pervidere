import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { DbTable } from "@pervidere/schema";

/** A `schema.prisma`'s models (and views, composite types) as tables. */
export function parsePrismaSchema(text: string, file: string): DbTable[] {
  const out: DbTable[] = [];
  let cur: DbTable | undefined;
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\/\/.*$/, "").trim();
    const open = /^(model|view|type)\s+(\w+)\s*\{/.exec(line);
    if (open) {
      cur = { id: `prisma:${open[2]}`, name: open[2]!, via: "prisma", file, line: i + 1, fields: [] };
      out.push(cur);
    } else if (line.startsWith("}")) cur = undefined;
    else if (cur) {
      const f = /^(\w+)\s+(\w+(?:\("[^"]*"\))?(?:\[\])?\??)/.exec(line);
      if (f) cur.fields.push({ name: f[1]!, type: f[2]!, line: i + 1 });
    }
  });
  const byName = new Set(out.map((t) => t.name));
  for (const t of out) for (const f of t.fields) if (byName.has(f.type.replace(/\W+$/, ""))) f.relation = `prisma:${f.type.replace(/\W+$/, "")}`;
  return out;
}

const SKIP = /^(node_modules|dist|build|out|coverage|migrations)$|^\./;
function find(dir: string, depth: number, out: string[]) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isFile() && e.name.endsWith(".prisma")) out.push(join(dir, e.name));
    else if (e.isDirectory() && depth > 0 && !SKIP.test(e.name)) find(join(dir, e.name), depth - 1, out);
  }
}

/** The project's Prisma schema: its own `.prisma` files, else those of the repository around it (a monorepo's `packages/db`). */
export function prismaTables(rootDir: string): DbTable[] {
  const files: string[] = [];
  find(rootDir, 6, files);
  for (let dir = rootDir; !files.length && !existsSync(join(dir, ".git")) && dirname(dir) !== dir; ) {
    dir = dirname(dir);
    if (existsSync(join(dir, ".git")) || existsSync(join(dir, "package.json"))) find(dir, 5, files);
  }
  files.sort();
  // one schema may be several files: relations go across them
  const texts = files.map((f) => ({ f, tables: parsePrismaSchema(readFileSync(f, "utf8"), relative(rootDir, f)) }));
  const all = new Map<string, DbTable>();
  for (const { tables } of texts) for (const t of tables) if (!all.has(t.id)) all.set(t.id, t);
  for (const t of all.values()) for (const f of t.fields) if (!f.relation && all.has(`prisma:${f.type.replace(/\W+$/, "")}`)) f.relation = `prisma:${f.type.replace(/\W+$/, "")}`;
  return [...all.values()];
}
