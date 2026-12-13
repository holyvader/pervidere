import { randomUUID } from "node:crypto";
import { closeSync, constants as fsc, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentDef, AgentLibrary, SkillDef } from "@rae/schema";

/*
 * The agents and skills Claude Code reads for a project, as the files it reads them from:
 * `.claude/agents/<name>.md` and `.claude/skills/<name>/SKILL.md`, in the project and in ~/.claude,
 * plus the app's own built-in agents (passed to the SDK as `agents` when picked). The Library page
 * (viewer components/agent/Library.tsx) lists them and writes the project's; both servers route
 * /api/agent/library* to `libraryRequest` (thin handlers, the logic and its rules here).
 *
 * Frontmatter without a YAML dependency: the reader takes top-level `key: value` lines; the writer
 * replaces or appends only the keys it knows (name, description, model, tools) and keeps every other
 * line byte for byte. A known key whose value isn't a single-line scalar the form can edit is
 * `locked`: shown read-only and never rewritten.
 */

/** An agent's or skill's name: also its file name, so checked before any path is built. */
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/**
 * A name the app sends Claude Code (`agent`, `skillsOff`; `plugin:name` too): never an option, never a
 * path. Entries whose name isn't one are listed, flagged `invalid`, and never sent.
 */
export const ENTRY_NAME = /^[a-z0-9][a-z0-9:_-]{0,63}$/;
export const INVALID_NAME = "Claude Code can't be asked for this name from here: use lowercase letters, digits and dashes";
/** An entry's file or folder name as listed (`id`): one path segment, never `.`/`..` or hidden. */
export const isEntryId = (v: unknown): v is string => typeof v === "string" && /^[^/\\\0.][^/\\\0]{0,199}$/.test(v) && !/[\r\n]/.test(v);
/** A model or a tool name (never a leading `*`, `&`…: YAML would read them as aliases or anchors). */
export const VALUE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:()*, -]{0,199}$/;
/** The models the form offers (absent = Claude Code's default). */
export const MODELS = ["opus", "sonnet", "haiku", "fable"];
/** Entries listed per kind and source. */
export const LIST_MAX = 200;
/** Files bigger than this are skipped. */
export const FILE_MAX = 256 * 1024;

/** What a reviewer's reply must end with, for a loop to read its verdict. */
export const VERDICT_PROTOCOL =
  "End your reply with a verdict on its own line: `VERDICT: DONE` when the work is complete and correct, or `VERDICT: CHANGES` followed by a short list of what must change.";

export const BUILTIN_AGENTS: AgentDef[] = [
  {
    name: "explainer",
    description: "Explains how a part of the project works, without changing anything.",
    source: "builtin",
    tools: ["Read", "Grep", "Glob"],
    prompt: "You explain code. Read the files involved, then explain clearly and briefly how the asked-about part of the project works: what renders what, where data comes from, and why. Never edit files.",
  },
  {
    name: "reviewer",
    description: "Reviews Claude's changes for bugs and unfinished work, and gives a verdict.",
    source: "builtin",
    tools: ["Read", "Grep", "Glob"],
    prompt: `You review changes to a React / Next.js project. Read the task and the changed files, look for bugs, missing pieces and broken conventions, and list concrete problems. Never edit files. ${VERDICT_PROTOCOL}`,
  },
  {
    name: "refactorer",
    description: "Restructures code without changing what it does.",
    source: "builtin",
    prompt: "You refactor React / Next.js code: smaller components, clearer names, less duplication, without changing behaviour. Keep each change focused and explain what moved where.",
  },
  {
    name: "test-writer",
    description: "Writes tests for the code it is pointed at, in the project's test setup.",
    source: "builtin",
    prompt: "You write tests. Find the project's test runner and conventions, then add focused tests for the code you are pointed at. Run them when you can, and fix what you wrote until they pass.",
  },
];

// ── Frontmatter ──────────────────────────────────────────────────────────────────────────────────

export interface Frontmatter {
  /** Top-level single-line scalars, unquoted. */
  data: Record<string, string>;
  /** Top-level keys whose value isn't a single-line scalar (a list, a block), with the list items when it is a list. */
  complex: Record<string, string[] | undefined>;
  /** The text after the frontmatter (all of it when there's none). */
  body: string;
  /** Whether the text starts with a frontmatter block. */
  has: boolean;
}

const unquote = (v: string): string => {
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v;
};

/** Where the frontmatter is: its lines, and where the body starts (offset). */
function split(text: string): { lines: string[]; end: number; bodyAt: number } | undefined {
  if (!/^---\r?\n/.test(text)) return undefined;
  const first = text.indexOf("\n") + 1;
  const re = /^---[ \t]*(\r?\n|$)/gm;
  re.lastIndex = first;
  const m = re.exec(text);
  if (!m) return undefined;
  const inner = text.slice(first, m.index);
  return { lines: inner ? inner.replace(/\n$/, "").split("\n") : [], end: m.index, bodyAt: m.index + m[0].length };
}

const KEY_LINE = /^([A-Za-z_][\w-]*):(.*)$/;

export function parseFrontmatter(text: string): Frontmatter {
  const s = split(text);
  if (!s) return { data: {}, complex: {}, body: text, has: false };
  const data: Record<string, string> = {};
  const complex: Record<string, string[] | undefined> = {};
  const lines = s.lines.map((l) => l.replace(/\r$/, ""));
  for (let i = 0; i < lines.length; i++) {
    const m = KEY_LINE.exec(lines[i]!);
    if (!m) continue;
    const key = m[1]!;
    const value = m[2]!.trim();
    const raw = /^["']/.test(value) ? value : value.replace(/\s+#.*$/, "").trim();
    // what follows, indented or as `- item`: the value is a block (a list, a map)
    const rest: string[] = [];
    for (let j = i + 1; j < lines.length && /^(\s+\S|-\s|-$)/.test(lines[j]!); j++) rest.push(lines[j]!);
    if (!raw && rest.length) {
      const items = rest.every((l) => /^\s*-\s/.test(l)) ? rest.map((l) => unquote(l.replace(/^\s*-\s+/, "").trim())) : undefined;
      complex[key] = items;
    } else if (/^\[.*\]$/.test(raw)) {
      complex[key] = raw.slice(1, -1).split(",").map((x) => unquote(x.trim())).filter(Boolean);
    } else if (/^[|>{]/.test(raw) || rest.length) {
      complex[key] = undefined;
    } else data[key] = unquote(raw);
  }
  return { data, complex, body: text.slice(s.bodyAt), has: true };
}

/** A value as a YAML scalar: quoted (JSON) when plain YAML would read it as something else. */
export function yamlScalar(v: string): string {
  if (!v || /: |\s#|:$/.test(v) || /^[[\]{}*&!|>'"%@`,?#-]/.test(v) || v !== v.trim() || /^(true|false|yes|no|on|off|null|~|[-+.]?\d)/i.test(v)) return JSON.stringify(v);
  return v;
}

/** The keys the form writes, in the order they're appended. */
const KNOWN = ["name", "description", "model", "tools"] as const;
export type KnownKey = (typeof KNOWN)[number];

/**
 * The frontmatter with the known keys set (undefined or "": removed), every other line kept byte for
 * byte; keys in `locked` aren't touched. `body`, when given, replaces the text after it (kept as it
 * is when it says the same).
 */
export function writeFrontmatter(text: string, values: Partial<Record<KnownKey, string>>, locked: string[] = [], body?: string): string {
  const s = split(text);
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  let lines = s ? s.lines : [];
  const oldBody = s ? text.slice(s.bodyAt) : text;
  // the original line endings, so untouched lines stay as they were
  const crs = lines.map((l) => l.endsWith("\r"));
  lines = lines.map((l) => l.replace(/\r$/, ""));
  for (const key of KNOWN) {
    if (!(key in values) || locked.includes(key)) continue;
    const v = values[key];
    const at = lines.findIndex((l) => KEY_LINE.exec(l)?.[1] === key);
    if (at >= 0) {
      // a block value (a list, a map) is never rewritten: the caller should have locked it
      const next = lines[at + 1];
      if (next !== undefined && /^(\s+\S|-\s|-$)/.test(next) && !lines[at]!.split(":").slice(1).join(":").trim()) continue;
      if (v) lines[at] = `${key}: ${yamlScalar(v)}`;
      else {
        lines.splice(at, 1);
        crs.splice(at, 1);
      }
    } else if (v) {
      // appended after the last line (a trailing empty line stays last)
      const end = lines.length && lines.at(-1) === "" ? lines.length - 1 : lines.length;
      lines.splice(end, 0, `${key}: ${yamlScalar(v)}`);
      crs.splice(end, 0, nl === "\r\n");
    }
  }
  const head = `---${nl}${lines.map((l, i) => (crs[i] ? `${l}\r` : l)).join("\n")}${lines.length ? "\n" : ""}---${nl}`;
  const keepBody = body === undefined || body.trim() === oldBody.trim();
  return head + (keepBody ? (s ? oldBody : `${nl}${oldBody}`) : `${nl}${body.trim()}${nl}`);
}

// ── Reading ──────────────────────────────────────────────────────────────────────────────────────

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return undefined;
  }
};

/** A regular file's text, if it is one (never through a link) and not too big; `big` when skipped for size. */
function readSmall(file: string): { text?: string; big?: boolean } {
  try {
    const st = lstatSync(file);
    if (!st.isFile()) return {};
    if (st.size > FILE_MAX) return { big: true };
    return { text: readFileSync(file, "utf8") };
  } catch {
    return {};
  }
}

const listNames = (dir: string): string[] => {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
};

const toolsOf = (v: string | undefined) =>
  v
    ?.split(",")
    .map((t) => t.trim())
    .filter(Boolean);

/** An agent file read: its definition, with `locked` naming what the form can't edit. */
export function agentFromText(text: string, fallbackName: string, source: AgentDef["source"], file?: string): AgentDef {
  const fm = parseFrontmatter(text);
  const locked = KNOWN.filter((k) => k in fm.complex) as string[];
  const model = fm.data.model;
  // a model the form can't offer (an id, `inherit`, `x[1m]`) stays as written
  if (model !== undefined && (!VALUE_RE.test(model) || !MODELS.includes(model)) && !locked.includes("model")) locked.push("model");
  const toolsText = fm.data.tools;
  if (toolsText !== undefined && !(toolsOf(toolsText) ?? []).every((t) => VALUE_RE.test(t)) && !locked.includes("tools")) locked.push("tools");
  const tools = "tools" in fm.complex ? fm.complex.tools : toolsOf(toolsText);
  // the name Claude Code knows it by: its frontmatter's, else the file's
  const name = fm.data.name || fallbackName;
  return {
    name,
    description: fm.data.description ?? "",
    source,
    ...(model ? { model } : {}),
    ...(tools?.length ? { tools } : {}),
    prompt: fm.body.trim(),
    ...(file ? { file, id: fallbackName } : {}),
    ...(locked.length ? { locked } : {}),
    ...(ENTRY_NAME.test(name) ? {} : { invalid: INVALID_NAME }),
  };
}

/** The agents and skills for a project: built-ins (unless a file agent has the name), the project's, the user's. */
export function readLibrary(project: string, home: string = homedir()): AgentLibrary {
  const root = real(project) ?? project;
  let truncated = false;
  const agents: AgentDef[] = [];
  const skills: SkillDef[] = [];
  const readAgents = (dir: string, source: "project" | "user") => {
    const names = listNames(dir).filter((n) => n.endsWith(".md"));
    if (names.length > LIST_MAX) truncated = true;
    for (const n of names.slice(0, LIST_MAX)) {
      const file = join(dir, n);
      const r = readSmall(file);
      if (r.big) truncated = true;
      if (r.text !== undefined) agents.push(agentFromText(r.text, n.slice(0, -3), source, file));
    }
  };
  const readSkills = (dir: string, source: "project" | "user") => {
    const names = listNames(dir).filter((n) => !n.startsWith("."));
    if (names.length > LIST_MAX) truncated = true;
    for (const n of names.slice(0, LIST_MAX)) {
      const file = join(dir, n, "SKILL.md");
      const r = readSmall(file);
      if (r.big) truncated = true;
      if (r.text === undefined) continue;
      const fm = parseFrontmatter(r.text);
      const name = fm.data.name || n;
      skills.push({ name, description: fm.data.description ?? "", source, file, body: fm.body.trim(), id: n, ...(ENTRY_NAME.test(name) ? {} : { invalid: INVALID_NAME }) });
    }
  };
  readAgents(join(root, ".claude", "agents"), "project");
  readSkills(join(root, ".claude", "skills"), "project");
  const userDir = join(home, ".claude");
  if (real(userDir) !== real(join(root, ".claude"))) {
    readAgents(join(userDir, "agents"), "user");
    readSkills(join(userDir, "skills"), "user");
  }
  const fileNames = new Set(agents.map((a) => a.name));
  return { agents: [...BUILTIN_AGENTS.filter((b) => !fileNames.has(b.name)), ...agents], skills, ...(truncated ? { truncated } : {}) };
}

/** A built-in agent's definition for the SDK's `agents`, when no file agent has that name. */
export function builtinFor(project: string, name: string, home?: string): AgentDef | undefined {
  const b = BUILTIN_AGENTS.find((a) => a.name === name);
  if (!b) return undefined;
  return readLibrary(project, home).agents.some((a) => a.name === name && a.source !== "builtin") ? undefined : b;
}

// ── Writing ──────────────────────────────────────────────────────────────────────────────────────

export interface Answer {
  status: number;
  body: unknown;
}
const fail = (status: number, error: string): Answer => ({ status, body: { error } });

export interface SaveRequest {
  path: string;
  kind: "agent" | "skill";
  create: boolean;
  /** The frontmatter name: written when creating (also the new file's name); an edit keeps the file's. */
  name: string;
  /** An edit's file (agents) or folder (skills), as listed (`id`); defaults to `name`. */
  id?: string;
  description: string;
  prompt: string;
  model?: string;
  tools?: string[];
}

const oneLine = (v: string) => !/[\r\n]/.test(v);

/** Checks a save body (rule 2): kind and name first, then the single-line fields. */
export function parseSave(body: unknown): SaveRequest | Answer {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (b.kind !== "agent" && b.kind !== "skill") return fail(400, "kind must be agent or skill");
  // creating names the new file; an edit addresses the file it was listed from (`id`)
  if (b.create !== false || b.id === undefined) {
    if (typeof b.name !== "string" || !NAME_RE.test(b.name)) return fail(400, "name: lowercase letters, digits and dashes, starting with a letter or digit");
  } else if (!isEntryId(b.id)) return fail(400, "id must be the entry's file or folder name");
  if (typeof b.path !== "string" || !b.path) return fail(400, "path is required");
  if (typeof b.create !== "boolean") return fail(400, "create must be true or false");
  if (typeof b.description !== "string") return fail(400, "description is required");
  if (!oneLine(b.description)) return fail(400, "description must be one line");
  if (b.description.length > 1000) return fail(400, "description must be up to 1000 characters");
  if (typeof b.prompt !== "string") return fail(400, "prompt is required");
  if (b.prompt.length > FILE_MAX) return fail(400, `prompt must be up to ${FILE_MAX / 1024} KB`);
  if (b.model !== undefined && b.model !== "" && (typeof b.model !== "string" || !oneLine(b.model) || !VALUE_RE.test(b.model))) return fail(400, "model must be a model name");
  if (b.tools !== undefined && (!Array.isArray(b.tools) || b.tools.length > 100 || !b.tools.every((t) => typeof t === "string" && oneLine(t) && VALUE_RE.test(t)))) return fail(400, "tools must be tool names");
  return {
    path: b.path,
    kind: b.kind,
    create: b.create,
    name: typeof b.name === "string" ? b.name : "",
    ...(!b.create && b.id !== undefined ? { id: b.id as string } : {}),
    description: b.description,
    prompt: b.prompt,
    ...(typeof b.model === "string" && b.model ? { model: b.model } : {}),
    ...(Array.isArray(b.tools) ? { tools: b.tools as string[] } : {}),
  };
}

/** The project's real folder (rule 3), or an answer refusing it. */
export function projectRoot(path: string): string | Answer {
  const root = real(path);
  try {
    if (!root || !statSync(root).isDirectory()) return fail(400, `Not a folder: ${path}`);
  } catch {
    return fail(400, `Not a folder: ${path}`);
  }
  return root;
}

/** lstat: "missing", "dir", "file", or "other" (a link, a device…). */
export function kindAt(p: string): "missing" | "dir" | "file" | "other" {
  try {
    const st = lstatSync(p);
    return st.isSymbolicLink() ? "other" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
  } catch {
    return "missing";
  }
}

/** Walks (and with `make`, creates) the folders under the project one level at a time, refusing links (rule 4). */
export function folders(root: string, parts: string[], make: boolean): string | Answer {
  let at = root;
  for (const p of parts) {
    at = join(at, p);
    let k = kindAt(at);
    if (k === "missing" && make) {
      try {
        mkdirSync(at);
      } catch {
        /* made meanwhile: checked again below */
      }
      k = kindAt(at);
    }
    if (k === "missing") return fail(404, "Not found");
    if (k !== "dir") return fail(400, `${p} is a link or not a folder: refused`);
  }
  return at;
}

/** Where an entry's file is: its folders under the project, and the file's name. */
const placeOf = (kind: "agent" | "skill", name: string) => (kind === "agent" ? { parts: [".claude", "agents"], file: `${name}.md` } : { parts: [".claude", "skills", name], file: "SKILL.md" });

/** Writes `text` to `target` through a temp file in the same folder (rule 5); `create`: never over an existing file (409). */
export function publish(dir: string, target: string, text: string, create: boolean): Answer | undefined {
  const tmp = join(dir, `.rae-${randomUUID()}.tmp`);
  const fd = openSync(tmp, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | fsc.O_NOFOLLOW, 0o644);
  try {
    writeSync(fd, text);
  } catch (e) {
    // a failed write (disk full, quota) leaves no temp file behind
    closeSync(fd);
    try {
      unlinkSync(tmp);
    } catch {
      /* gone already */
    }
    throw e;
  }
  closeSync(fd);
  try {
    if (create) {
      // link fails when the name exists, even if it appeared after the check: nothing is overwritten
      try {
        linkSync(tmp, target);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") return fail(409, "already exists");
        throw e;
      }
    } else renameSync(tmp, target);
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      /* renamed */
    }
  }
  return undefined;
}

/** Whether `key` (a file or folder name, or a built-in's name) is a built-in or user entry, not the project's. */
const isBuiltinOrUser = (root: string, kind: "agent" | "skill", key: string, home?: string) => {
  const lib = readLibrary(root, home);
  return kind === "agent" ? lib.agents.some((a) => (a.id ?? a.name) === key && a.source !== "project") : lib.skills.some((s) => (s.id ?? s.name) === key && s.source === "user");
};

export interface WriteContext {
  /** The folder a session runs in, if one does: writes wait (409). */
  running?: string;
  home?: string;
}

/** Saves a project agent or skill (the write rules in the spec, §3). */
export function saveEntry(body: unknown, ctx: WriteContext = {}): Answer {
  const req = parseSave(body);
  if ("status" in req) return req;
  if (ctx.running) return fail(409, "Claude is working: try again when it's done");
  const root = projectRoot(req.path);
  if (typeof root !== "string") return root;
  // the file: the new name when creating, the listed file or folder when editing
  const key = req.create ? req.name : (req.id ?? req.name);
  const { parts, file } = placeOf(req.kind, key);
  // only the folders that exist are checked first: an edit of a missing entry must not create them
  if (!req.create) {
    const dir = folders(root, parts, false);
    if (typeof dir !== "string") {
      if (dir.status === 404) return isBuiltinOrUser(root, req.kind, key, ctx.home) ? fail(403, "Built-in and user entries are read-only: duplicate it to the project") : fail(404, "This entry no longer exists");
      return dir;
    }
  }
  const dir = folders(root, parts, req.create);
  if (typeof dir !== "string") return dir;
  const target = join(dir, file);
  const k = kindAt(target);
  if (k === "other") return fail(400, "The file is a link or not a regular file: refused");
  if (req.create && k !== "missing") return fail(409, "already exists");
  if (!req.create && k === "missing") return isBuiltinOrUser(root, req.kind, key, ctx.home) ? fail(403, "Built-in and user entries are read-only: duplicate it to the project") : fail(404, "This entry no longer exists");
  let text: string;
  // an edit keeps the file's name line as it is (the form shows it read-only)
  const named = req.create ? { name: req.name } : {};
  if (req.kind === "agent") {
    const old = k === "file" ? readFileSync(target, "utf8") : `---\n---\n`;
    const locked = k === "file" ? (agentFromText(old, key, "project").locked ?? []) : [];
    text = writeFrontmatter(old, { ...named, description: req.description, model: req.model ?? "", tools: req.tools?.join(", ") ?? "" }, locked, req.prompt);
  } else {
    const old = k === "file" ? readFileSync(target, "utf8") : `---\n---\n`;
    text = writeFrontmatter(old, { ...named, description: req.description }, [], req.prompt);
  }
  try {
    const refused = publish(dir, target, text, req.create);
    if (refused) return refused;
  } catch (e) {
    return fail(400, `Couldn't write ${file}: ${(e as Error).message}`);
  }
  return { status: 200, body: { ok: true, file: target } };
}

/** Deletes a project agent or skill (rule 7): a regular file only; a skill's folder goes when that leaves it empty. */
export function removeEntry(body: unknown, ctx: WriteContext = {}): Answer {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (b.kind !== "agent" && b.kind !== "skill") return fail(400, "kind must be agent or skill");
  // the file or folder it was listed from (`id`), whatever its frontmatter name; `name` when there's none
  if (b.id !== undefined) {
    if (!isEntryId(b.id)) return fail(400, "id must be the entry's file or folder name");
  } else if (typeof b.name !== "string" || !NAME_RE.test(b.name)) return fail(400, "name: lowercase letters, digits and dashes, starting with a letter or digit");
  const key = (b.id ?? b.name) as string;
  if (typeof b.path !== "string" || !b.path) return fail(400, "path is required");
  if (ctx.running) return fail(409, "Claude is working: try again when it's done");
  const root = projectRoot(b.path);
  if (typeof root !== "string") return root;
  const { parts, file } = placeOf(b.kind, key);
  const dir = folders(root, parts, false);
  if (typeof dir !== "string") return dir.status === 404 && isBuiltinOrUser(root, b.kind, key, ctx.home) ? fail(403, "Built-in and user entries are read-only") : dir;
  const target = join(dir, file);
  const k = kindAt(target);
  if (k === "missing") return isBuiltinOrUser(root, b.kind, key, ctx.home) ? fail(403, "Built-in and user entries are read-only") : fail(404, "Not found");
  if (k !== "file") return fail(400, "The file is a link or not a regular file: refused");
  try {
    unlinkSync(target);
  } catch (e) {
    return fail(400, `Couldn't delete ${file}: ${(e as Error).message}`);
  }
  if (b.kind === "skill") {
    try {
      rmdirSync(dir); // never recursive: a folder with more in it stays
    } catch {
      /* not empty */
    }
  }
  return { status: 200, body: { ok: true } };
}

/**
 * /api/agent/library (GET ?path=), /library/save and /library/delete (POST, JSON): what both servers
 * answer. `sub` is the part after /library ("", "/save", "/delete"); `body` the parsed JSON (undefined
 * when it didn't parse).
 */
export function libraryRequest(sub: string, method: string | undefined, params: URLSearchParams, contentType: string, body: unknown, ctx: WriteContext = {}): Answer {
  if (sub === "" || sub === "/") {
    if (method !== "GET") return fail(405, "GET only");
    const path = params.get("path");
    if (!path) return fail(400, "path is required");
    return { status: 200, body: readLibrary(path, ctx.home) };
  }
  if (sub !== "/save" && sub !== "/delete") return fail(404, "not found");
  if (method !== "POST") return fail(405, "POST only");
  if (!contentType.startsWith("application/json")) return fail(415, "Content-Type must be application/json");
  if (body === undefined) return fail(400, "Invalid JSON body");
  return sub === "/save" ? saveEntry(body, ctx) : removeEntry(body, ctx);
}
