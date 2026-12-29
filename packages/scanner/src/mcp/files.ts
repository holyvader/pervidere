import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants as fsc, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { AgentEngine, McpPlace } from "@pervidere/schema";
import { applyEdits, modify, type ParseError, parse as parseJsonc, printParseErrorCode } from "jsonc-parser";
import { parse as parseToml, TomlError } from "smol-toml";
import { equal, isRecord, type Raw } from "./format.ts";
import { removeTable, setInTable, type TomlValue } from "./toml.ts";

/*
 * Where Claude Code, Codex and Gemini CLI keep their MCP servers, and changing one server there. The files
 * are the assistants' own (they work without the app), so a change touches that server's keys only, keeps
 * comments and everything the app doesn't know, and is read back before it's written: when the result isn't
 * exactly the old content with that change, nothing is written.
 */

export interface Homes {
  home: string;
  /** Tests: only `home`, not the folders the environment names. */
  plain?: boolean;
}
export interface Place {
  assistant: AgentEngine;
  place: McpPlace;
  file: string;
  /** The servers' object in the file. */
  at: string[];
}

export function placeOf(e: AgentEngine, place: McpPlace, dir: string, h: Homes): Place {
  const env = (n: string) => (h.plain ? undefined : process.env[n]);
  if (e === "codex") return { assistant: e, place, file: place === "user" ? join(env("CODEX_HOME") || join(h.home, ".codex"), "config.toml") : join(dir, ".codex", "config.toml"), at: ["mcp_servers"] };
  if (e === "gemini") return { assistant: e, place, file: join(place === "user" ? env("GEMINI_CLI_HOME") || h.home : dir, ".gemini", "settings.json"), at: ["mcpServers"] };
  const own = join(env("CLAUDE_CONFIG_DIR") || h.home, ".claude.json");
  return place === "project" ? { assistant: e, place, file: join(dir, ".mcp.json"), at: ["mcpServers"] } : { assistant: e, place, file: own, at: place === "user" ? ["mcpServers"] : ["projects", dir, "mcpServers"] };
}

/** A file as the user reads it: `~/…`, or its path in the project. */
export function shown(file: string, dir: string, home: string): string {
  const inside = relative(dir, file);
  if (inside && !inside.startsWith("..") && !inside.startsWith(sep)) return inside.split(sep).join("/");
  return file === home || file.startsWith(home + sep) ? `~${file.slice(home.length).split(sep).join("/")}` : file;
}

/** A file that isn't valid: where. */
export class Broken extends Error {
  constructor(
    message: string,
    readonly line?: number,
  ) {
    super(message[0]!.toUpperCase() + message.slice(1));
  }
}

/** The file's text; none when there's no file. */
export function textOf(file: string): string | undefined {
  try {
    const info = statSync(file);
    if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Broken("Expected a file of at most 2 MiB");
    return readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT" || (e as NodeJS.ErrnoException).code === "ENOTDIR") return undefined;
    throw e instanceof Broken ? e : new Broken((e as Error).message);
  }
}

const WORDS = (code: string) => code.replace(/([A-Z])/g, " $1").trim().toLowerCase();
export function parseText(p: Pick<Place, "assistant">, text: string): Raw {
  if (!text.trim()) return {};
  if (p.assistant === "codex") {
    try {
      return parseToml(text) as Raw;
    } catch (e) {
      if (e instanceof TomlError) throw new Broken(e.message.split("\n")[0]!.replace(/^Invalid TOML document: /, ""), e.line);
      throw e;
    }
  }
  const errors: ParseError[] = [];
  // Gemini CLI allows comments in its settings, Claude Code doesn't
  const own = p.assistant === "gemini";
  const v: unknown = parseJsonc(text, errors, { disallowComments: !own, allowTrailingComma: own });
  const first = errors[0];
  if (first) throw new Broken(WORDS(printParseErrorCode(first.error)), text.slice(0, first.offset).split("\n").length);
  if (!isRecord(v)) throw new Broken("It isn't a list of settings");
  return v;
}

const down = (o: unknown, path: readonly string[]): unknown => path.reduce<unknown>((x, k) => (isRecord(x) && Object.hasOwn(x, k) ? x[k] : undefined), o);
/** The servers in it, by name. */
export function serversIn(p: Place, content: Raw): Record<string, Raw> {
  const s = down(content, p.at);
  return isRecord(s) ? (Object.fromEntries(Object.entries(s).filter((e) => isRecord(e[1]))) as Record<string, Raw>) : {};
}

const UNSURE = "The file is written in a way Pervidere can't change safely: change it there";
const simple = (v: unknown): v is TomlValue => ["string", "number", "boolean"].includes(typeof v) || (Array.isArray(v) && v.every((x) => typeof x === "string")) || (isRecord(v) && Object.values(v).every((x) => typeof x === "string"));

/** The text with one server's keys changed (`undefined`: a key taken out), or the server gone (`changes` null). */
export function changed(p: Place, text: string, name: string, changes: Raw | null): string {
  const before = parseText(p, text);
  const server = [...p.at, name];
  const old = down(before, server);
  let next: string;
  if (p.assistant === "codex") {
    if (changes && !Object.values(changes).every((v) => v === undefined || simple(v))) throw new Error(UNSURE);
    next = changes ? setInTable(text, server, changes as Record<string, TomlValue | undefined>) : removeTable(text, server);
  } else {
    const indent = /^([ \t]+)\S/m.exec(text)?.[1] ?? "  ";
    const formattingOptions = { insertSpaces: indent[0] !== "\t", tabSize: indent.length, eol: text.includes("\r\n") ? "\r\n" : "\n" };
    const set = (t: string, path: string[], v: unknown) => applyEdits(t, modify(t, path, v, { formattingOptions }));
    const base = text.trim() ? text : "{}\n";
    if (!changes) next = set(base, server, undefined);
    else if (!isRecord(old)) next = set(base, server, Object.fromEntries(Object.entries(changes).filter((e) => e[1] !== undefined)));
    else next = Object.entries(changes).reduce((t, [k, v]) => set(t, [...server, k], v), base);
  }
  // read back: the old content with this one change, and nothing else
  const want = structuredClone(before);
  let at: Raw = want;
  for (const k of p.at) at = (isRecord(at[k]) ? at[k] : (at[k] = {})) as Raw;
  if (!changes) delete at[name];
  else {
    const mine: Raw = isRecord(at[name]) ? at[name] : {};
    for (const [k, v] of Object.entries(changes)) if (v === undefined) delete mine[k];
      else mine[k] = v;
    at[name] = mine;
  }
  let got: Raw;
  try {
    got = parseText(p, next);
  } catch {
    throw new Error(UNSURE);
  }
  // an emptied list of servers may go or stay
  const tidy = (r: Raw) => {
    const holder = down(r, p.at.slice(0, -1));
    const last = p.at.at(-1)!;
    if (isRecord(holder) && isRecord(holder[last]) && !Object.keys(holder[last]).length) delete holder[last];
    return r;
  };
  if (!equal(tidy(got), tidy(want))) throw new Error(UNSURE);
  return next;
}

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
/** Claude Code rewrites ~/.claude.json while it runs, under this lock (a folder beside it, stale after 10 s): the app takes it too. */
async function locked<T>(file: string, wait: number, run: () => T): Promise<T> {
  const lock = `${file}.lock`;
  const until = Date.now() + wait;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let stale = false;
      try {
        stale = Date.now() - statSync(lock).mtimeMs > 10_000;
        if (stale) rmdirSync(lock);
      } catch {
        /* gone meanwhile */
      }
      if (!stale && Date.now() > until) throw new Error("Claude Code is using its settings file: try again in a moment");
      if (!stale) await sleep(50);
    }
  }
  try {
    return run();
  } finally {
    try {
      rmdirSync(lock);
    } catch {
      /* taken as stale */
    }
  }
}

const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/** Writes what `next` makes of the file as it is now. The project's: never through a link. Yours may be one (dotfiles): the real file is written. */
export async function rewrite(p: Pick<Place, "assistant" | "place" | "file">, next: (text: string) => string, wait = 3000): Promise<void> {
  const mine = p.place !== "project";
  let file = p.file;
  if (mine) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    try {
      file = realpathSync(file);
    } catch {
      /* new */
    }
  } else {
    if (isLink(file) || isLink(dirname(file))) throw new Error("The file is a link: change it there");
    mkdirSync(dirname(file), { recursive: true });
  }
  const run = () => {
    const old = textOf(file);
    const text = next(old ?? "");
    if (text === old) return;
    const mode = old === undefined ? (mine ? 0o600 : 0o644) : statSync(file).mode & 0o777;
    const tmp = join(dirname(file), `.pv-${randomUUID()}.tmp`);
    try {
      const fd = openSync(tmp, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | fsc.O_NOFOLLOW, mode);
      try {
        writeSync(fd, text);
      } finally {
        closeSync(fd);
      }
      chmodSync(tmp, mode);
      renameSync(tmp, file);
    } catch (e) {
      try {
        unlinkSync(tmp);
      } catch {
        /* never made */
      }
      throw e;
    }
  };
  // the lock is on the path Claude Code uses, link or not
  if (p.assistant === "claude" && mine) await locked(p.file, wait, run);
  else run();
}
