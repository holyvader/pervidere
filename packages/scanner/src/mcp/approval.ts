import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Homes, parseText, rewrite, serversIn, textOf } from "./files.ts";
import { applyEdits, modify } from "jsonc-parser";
import type { Raw } from "./format.ts";

/*
 * Servers that came with the repository (.mcp.json). In its own window Claude Code asks before it uses them;
 * run by an app it starts them all without asking. The app asks instead, and keeps the answer where Claude Code
 * keeps its own: `enabledMcpjsonServers` / `disabledMcpjsonServers` in .claude/settings.local.json. Until there's
 * an answer, a turn is started with the server switched off (`unanswered`).
 */

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const settings = (file: string): Raw => {
  try {
    return parseText({ assistant: "claude" }, textOf(file) ?? "");
  } catch {
    return {};
  }
};
/** The folders Claude Code reads .mcp.json from: the project's and every one above it. */
export function mcpJsonFiles(dir: string): string[] {
  const out: string[] = [];
  for (let d = dir; ; d = dirname(d)) {
    out.push(join(d, ".mcp.json"));
    if (dirname(d) === d) return out;
  }
}
const repoOf = (dir: string) => {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return d;
    if (dirname(d) === d) return undefined;
  }
};
/** A settings.local.json committed with the repository can't answer for you. */
const tracked = (file: string) => {
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", "--", file], { cwd: dirname(file), stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const LOCAL = join(".claude", "settings.local.json");

// Claude persists names. Pin the effective sources and definitions during this session too.
const pinned = new Map<string, string>();
function fingerprints(dir: string) {
  const values = new Map<string, string>();
  for (const file of mcpJsonFiles(dir)) {
    try {
      const text = textOf(file);
      if (text === undefined) continue;
      const servers = serversIn({ assistant: "claude", place: "project", file, at: ["mcpServers"] }, parseText({ assistant: "claude" }, text));
      for (const [name, def] of Object.entries(servers))
        values.set(name, createHash("sha256").update(JSON.stringify([values.get(name), file, def])).digest("hex"));
    } catch { /* unreadable definitions cannot be approved */ }
  }
  return values;
}

export function answers(dir: string, h: Homes): (name: string) => "ask" | "yes" | "no" {
  const user = settings(join((!h.plain && process.env.CLAUDE_CONFIG_DIR) || join(h.home, ".claude"), "settings.json"));
  const places = [...new Set([dir, repoOf(dir) ?? dir])];
  const locals = places.map((d) => join(d, LOCAL)).filter((f) => existsSync(f));
  const mine = [user, ...locals.filter((f) => !tracked(f)).map(settings)];
  const all = [...mine, ...locals.map(settings), ...places.map((d) => settings(join(d, ".claude", "settings.json")))];
  const no = new Set(all.flatMap((s) => strings(s.disabledMcpjsonServers)));
  const yes = new Set(mine.flatMap((s) => strings(s.enabledMcpjsonServers)));
  const every = mine.some((s) => s.enableAllProjectMcpServers === true);
  const hashes = fingerprints(dir);
  return (name) => {
    if (no.has(name)) return "no";
    if (!every && !yes.has(name)) return "ask";
    const key = JSON.stringify([dir, name]);
    const digest = hashes.get(name);
    if (!digest) return "ask";
    if (!pinned.has(key)) pinned.set(key, digest);
    return pinned.get(key) === digest ? "yes" : "ask";
  };
}

/** The repository's servers nobody has answered for: a turn starts without them. */
export function unanswered(dir: string, h: Homes): string[] {
  const names = new Set<string>();
  for (const file of mcpJsonFiles(dir)) {
    try {
      const text = textOf(file);
      if (text !== undefined) for (const n of Object.keys(serversIn({ assistant: "claude", place: "project", file, at: ["mcpServers"] }, parseText({ assistant: "claude" }, text)))) names.add(n);
    } catch {
      /* Claude Code can't read it either */
    }
  }
  if (!names.size) return [];
  const say = answers(dir, h);
  return [...names].filter((n) => say(n) === "ask");
}

/** Keeps the answer (`undefined`: forgets it, for a server that's gone). */
export async function answer(dir: string, name: string, use: boolean | undefined): Promise<void> {
  await rewrite({ assistant: "claude", place: "project", file: join(dir, LOCAL) }, (text) => {
    const now = parseText({ assistant: "claude" }, text);
    let t = text.trim() ? text : "{}\n";
    const put = (key: string, on: boolean) => {
      const old = strings(now[key]);
      const next = on ? [...new Set([...old, name])] : old.filter((n) => n !== name);
      if (next.length === old.length) return;
      t = applyEdits(t, modify(t, [key], next.length ? next : undefined, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } }));
    };
    put("enabledMcpjsonServers", use === true);
    put("disabledMcpjsonServers", use === false);
    return t === "{}\n" ? text : t;
  });
  const key = JSON.stringify([dir, name]);
  const digest = use && fingerprints(dir).get(name);
  if (digest) pinned.set(key, digest);
  else pinned.delete(key);
}
