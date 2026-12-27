import { parse } from "smol-toml";

/*
 * Changes to one table of a TOML file (Codex's config.toml) that leave every other character of it, the
 * comments included, as they were. It reads only as much as it needs: where each header and `key = value`
 * starts and ends. Whoever calls it reads the result again and compares (files.ts): a file written in a way
 * this doesn't follow is refused, never damaged.
 */

interface Statement {
  start: number;
  /** After the value (a comment and the line's end follow). */
  end: number;
  key: string[];
  valueAt: number;
}
interface Section {
  path: string[];
  start: number;
  /** After the header's `]`. */
  head: number;
  statements: Statement[];
}

/** A dotted key's parts: bare, "quoted" or 'literal'. */
export function keyParts(text: string): string[] {
  const parts: string[] = [];
  for (const m of text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+)/g)) parts.push(m[1] !== undefined ? (JSON.parse(`"${m[1]}"`) as string) : (m[2] ?? m[3]!));
  return parts;
}

/** After a string that starts at `i`. */
function skipString(t: string, i: number): number {
  const q = t[i]!;
  const triple = t.startsWith(q.repeat(3), i);
  const close = triple ? q.repeat(3) : q;
  let at = i + close.length;
  while (at < t.length) {
    if (q === '"' && t[at] === "\\") at += 2;
    else if (t.startsWith(close, at)) {
      at += close.length;
      // up to two quotes may stand right before the closing three
      while (triple && t[at] === q) at++;
      return at;
    } else at++;
  }
  return at;
}
const lineEnd = (t: string, i: number) => {
  const n = t.indexOf("\n", i);
  return n < 0 ? t.length : n;
};

function read(t: string): Section[] {
  const sections: Section[] = [{ path: [], start: 0, head: 0, statements: [] }];
  let i = 0;
  while (i < t.length) {
    const c = t[i]!;
    if (/\s/.test(c)) i++;
    else if (c === "#") i = lineEnd(t, i);
    else if (c === "[") {
      const start = i;
      const many = t[i + 1] === "[";
      i += many ? 2 : 1;
      const from = i;
      while (i < t.length && t[i] !== "]") i = t[i] === '"' || t[i] === "'" ? skipString(t, i) : i + 1;
      const path = keyParts(t.slice(from, i));
      i += many ? 2 : 1;
      sections.push({ path, start, head: i, statements: [] });
    } else {
      const start = i;
      while (i < t.length && t[i] !== "=" && t[i] !== "\n") i = t[i] === '"' || t[i] === "'" ? skipString(t, i) : i + 1;
      const key = keyParts(t.slice(start, i));
      i++;
      while (t[i] === " " || t[i] === "\t") i++;
      const valueAt = i;
      let depth = 0;
      let end = i;
      while (i < t.length) {
        const v = t[i]!;
        if (v === '"' || v === "'") end = i = skipString(t, i);
        else if (v === "#") i = lineEnd(t, i);
        else if (v === "\n" && !depth) break;
        else {
          if (v === "[" || v === "{") depth++;
          if (v === "]" || v === "}") depth--;
          i++;
          if (!/\s/.test(v)) end = i;
        }
      }
      sections.at(-1)!.statements.push({ start, end, key, valueAt });
    }
  }
  return sections;
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const under = (path: string[], top: string[]) => path.length >= top.length && top.every((x, i) => x === path[i]);
const keyText = (k: string) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));

export type TomlValue = string | number | boolean | string[] | Record<string, string>;
export function tomlValue(v: TomlValue): string {
  // JSON's strings are TOML's basic strings, but for DEL
  if (typeof v === "string") {
    if (!v.includes("\n")) return JSON.stringify(v).replaceAll("\u007f", "\\u007F");
    // a text of several lines, as a person would write it
    const body = v.split("\n").map((l) => JSON.stringify(l).slice(1, -1).replaceAll("\u007f", "\\u007F").replace(/\\"(?!\\"|$)/g, '"')).join("\n");
    return `"""\n${body}"""`;
  }
  if (Array.isArray(v)) return `[${v.map(tomlValue).join(", ")}]`;
  if (typeof v === "object") return `{ ${Object.entries(v).map(([k, x]) => `${keyText(k)} = ${tomlValue(x)}`).join(", ")} }`;
  return String(v);
}

/** Cuts whole lines: from the start of `from`'s line to after `to`'s line end. */
function cutLines(t: string, from: number, to: number): string {
  const start = t.lastIndexOf("\n", from - 1) + 1;
  return t.slice(0, start) + t.slice(Math.min(t.length, lineEnd(t, to) + 1));
}
const endOf = (s: Section) => s.statements.at(-1)?.end ?? s.head;

/** Sets (or with `undefined` takes out) keys of a table, adding the table at the end when it isn't there. */
export function setInTable(text: string, table: string[], keys: Record<string, TomlValue | undefined>): string {
  let t = text;
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  if (!read(t).some((s) => same(s.path, table))) {
    const lines = Object.entries(keys).filter((e) => e[1] !== undefined).map(([k, v]) => `${keyText(k)} = ${tomlValue(v!)}`);
    const before = t.trimEnd();
    return `${before}${before ? nl + nl : ""}[${table.map(keyText).join(".")}]${nl}${lines.map((l) => l + nl).join("")}`;
  }
  for (const [key, value] of Object.entries(keys)) {
    const own = read(t).find((s) => same(s.path, [...table, key]));
    if (own && value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length) {
      // a table of its own ([mcp_servers.x.env]): line by line, so its comments stay
      const now = (own.statements.map((s) => s.key) as string[][]).filter((k) => k.length === 1).map((k) => k[0]!);
      const next: Record<string, TomlValue | undefined> = { ...Object.fromEntries(now.filter((k) => !(k in value)).map((k) => [k, undefined])) };
      const parsed = own.statements.map((s) => t.slice(s.start, s.end)).join("\n");
      const old = parse(parsed) as Record<string, unknown>;
      for (const [k, v] of Object.entries(value)) if (old[k] !== v) next[k] = v;
      t = setInTable(t, own.path, next);
      continue;
    }
    if (own) t = cutLines(t, own.start, endOf(own));
    const main = read(t).find((s) => same(s.path, table))!;
    const at = main.statements.find((s) => same(s.key, [key]));
    if (value === undefined) {
      if (at) t = cutLines(t, at.start, at.end);
    } else if (at) t = t.slice(0, at.valueAt) + tomlValue(value) + t.slice(at.end);
    else {
      const after = lineEnd(t, endOf(main));
      const line = `${keyText(key)} = ${tomlValue(value)}`;
      t = after >= t.length ? `${t}${nl}${line}${nl}` : `${t.slice(0, after + 1)}${line}${nl}${t.slice(after + 1)}`;
    }
  }
  return t;
}

/** Takes a table out, with the tables under it. */
export function removeTable(text: string, table: string[]): string {
  let t = text;
  for (const s of read(t).filter((x) => x.path.length && under(x.path, table)).reverse()) {
    t = cutLines(t, s.start, endOf(s));
    // one empty line between its neighbours
    const at = t.lastIndexOf("\n", s.start - 1) + 1;
    const rest = t.slice(at).replace(/^(?:[ \t]*\r?\n)+/, "");
    // the last one: no empty line left at the end
    t = rest ? t.slice(0, at) + rest : t.slice(0, at).replace(/(\r?\n)(?:[ \t]*\r?\n)+$/, "$1");
  }
  return t;
}
