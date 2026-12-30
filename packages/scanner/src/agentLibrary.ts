import { NOT_JSON, appSent, youGave } from "@pervidere/schema/say";
import { under } from "./projectAccess.ts";
import { randomUUID } from "node:crypto";
import { closeSync, constants as fsc, copyFileSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AGENT_ENGINES, type AgentDef, type AgentEngine, type AgentLibrary, ENGINE_NAME, type SkillDef, TITLE_MAX } from "@pervidere/schema";
import { codexRole, writeCodexRole } from "./codexRole.ts";
import { BUILTIN_SKILLS } from "./contractSkill.ts";
import { joinSkills, splitSkills } from "./roleSkills.ts";
import { shown } from "./mcp/files.ts";
import { accessibilityPrompt, SKILL_TEMPLATES, securityPrompt } from "./reviewChecklists.ts";

/*
 * The agents and skills Claude Code reads for a project, as the files it reads them from:
 * `.claude/agents/<name>.md` and `.claude/skills/<name>/SKILL.md`, in the project and in ~/.claude,
 * plus the app's own built-in agents (passed to the SDK as `agents` when picked); and those Codex and
 * Gemini CLI read, in their own folders (`PLACES`; Codex's agents are TOML, codexRole.ts). The Library page
 * (viewer components/agent/EntryEditor.tsx) lists them and writes them where the user picks (`scope`: the
 * project's `.claude` or the user's `~/.claude`, and moves an entry between the two); both servers route
 * /api/agent/library* to `libraryRequest` (thin handlers, the logic and its rules here).
 *
 * Frontmatter without a YAML dependency: the reader takes top-level `key: value` lines; the writer
 * replaces or appends only the keys it knows (name, display_name, description, model, tools, skills) and keeps every other
 * line byte for byte. A known key whose value isn't a single-line scalar the form can edit is
 * `locked`: shown read-only and never rewritten.
 *
 * What the user calls an entry (`title`, any words) is kept where each assistant leaves it alone: an agent's
 * `display_name` (Gemini CLI's own field, Claude Code passes over it), a skill's `metadata.title` (the place the
 * skill format has for an app's own data), and a comment at the top of Codex's files (it refuses unknown keys).
 */

/** An agent's or skill's name: also its file name, so checked before any path is built. */
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/**
 * A name the app sends Claude Code (`agent`, `skillsOff`; `plugin:name` too): never an option, never a
 * path. Entries whose name isn't one are listed, flagged `invalid`, and never sent.
 */
export const ENTRY_NAME = /^[a-z0-9][a-z0-9:_-]{0,63}$/;
const invalidName = (engine: AgentEngine) => `${engine === "claude" ? "Claude Code" : ENGINE_NAME[engine]} can't be asked for this name from here: use lowercase letters, digits and dashes`;
export const INVALID_NAME = invalidName("claude");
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
    title: "Explainer",
    description: "Explains how a part of the project works, without changing anything.",
    source: "builtin",
    tools: ["Read", "Grep", "Glob"],
    prompt: "You explain code. Read the files involved, then explain clearly and briefly how the asked-about part of the project works: what renders what, where data comes from, and why. Never edit files.",
  },
  {
    name: "reviewer",
    title: "Reviewer",
    description: "Reviews the changes for bugs and unfinished work, and gives a verdict.",
    source: "builtin",
    tools: ["Read", "Grep", "Glob"],
    prompt: `You review changes to a React / Next.js project. Read the task and the changed files, look for bugs, missing pieces and broken conventions, and list concrete problems. Never edit files. ${VERDICT_PROTOCOL}`,
  },
  {
    name: "security-reviewer",
    title: "Security reviewer",
    description: "Reviews changes against the OWASP Top 10 security risks, and gives a verdict.",
    source: "builtin",
    tools: ["Read", "Grep", "Glob"],
    prompt: `${securityPrompt}\n\n${VERDICT_PROTOCOL}`,
  },
  {
    name: "accessibility-reviewer",
    title: "Accessibility reviewer",
    description: "Reviews the interface against WCAG 2.2, levels A and AA, and gives a verdict.",
    source: "builtin",
    tools: ["Read", "Grep", "Glob"],
    prompt: `${accessibilityPrompt}\n\n${VERDICT_PROTOCOL}`,
  },
  {
    name: "refactorer",
    title: "Refactorer",
    description: "Restructures code without changing what it does.",
    source: "builtin",
    prompt: "You refactor React / Next.js code: smaller components, clearer names, less duplication, without changing behaviour. Keep each change focused and explain what moved where.",
  },
  {
    name: "test-writer",
    title: "Test writer",
    description: "Writes tests for the code it is pointed at, in the project's test setup.",
    source: "builtin",
    prompt: "You write tests. Find the project's test runner and conventions, then add focused tests for the code you are pointed at. Run them when you can, and fix what you wrote until they pass.",
  },
];

/** Claude Code's names for tools that only read, as Gemini CLI calls them. */
const GEMINI_READS = ["read_file", "read_many_files", "list_directory", "glob", "grep_search"];
const READS = new Set(["Read", "Grep", "Glob", "LS", ...GEMINI_READS, "search_file_content"]);
/** Whether an agent is limited to reading: its own setting (Codex), or a list of tools that only read. */
export const onlyReads = (a: Pick<AgentDef, "tools" | "readOnly">): boolean => a.readOnly === true || (!!a.tools?.length && a.tools.every((t) => READS.has(t)));

/** The app's built-in agents as an assistant has them: the same prompts, their limits in its own words. */
const builtinsOf = (engine: AgentEngine): AgentDef[] =>
  engine === "claude"
    ? BUILTIN_AGENTS
    : BUILTIN_AGENTS.map(({ tools, ...a }) => ({ ...a, ...(!onlyReads({ tools }) ? {} : engine === "codex" ? { readOnly: true } : { tools: GEMINI_READS }) }));

// ── Where each assistant keeps them ──────────────────────────────────────────────────────────────

/**
 * An assistant's folders, under the project and under the home folder. Skills: every folder it reads, the
 * one that wins a shared name first (`.agents/skills` is a place several assistants read); new ones go to `newSkills`.
 */
const PLACES: Record<AgentEngine, { agents: string[]; ext: ".md" | ".toml"; skills: string[][]; newSkills: string[]; userSkills?: string[][] }> = {
  claude: { agents: [".claude", "agents"], ext: ".md", skills: [[".claude", "skills"]], newSkills: [".claude", "skills"] },
  codex: { agents: [".codex", "agents"], ext: ".toml", skills: [[".agents", "skills"]], newSkills: [".agents", "skills"], userSkills: [[".codex", "skills"]] },
  gemini: { agents: [".gemini", "agents"], ext: ".md", skills: [[".agents", "skills"], [".gemini", "skills"]], newSkills: [".gemini", "skills"] },
};
/** Where an assistant keeps new skills, under the project or the home folder. */
export const skillsFolder = (engine: AgentEngine) => PLACES[engine].newSkills.join("/");
/** Where an assistant keeps its agents, under the project or the home folder. */
export const agentsFolder = (engine: AgentEngine) => PLACES[engine].agents.join("/");
const skillPlaces = (engine: AgentEngine, scope: Scope) => [...PLACES[engine].skills, ...(scope === "user" ? (PLACES[engine].userSkills ?? []) : [])];

/** One of the user's own folders (`~/.codex`…), where the assistant's environment puts it. */
function userFolder(name: string, home: string): string {
  if (home === homedir()) {
    if (name === ".codex" && process.env.CODEX_HOME) return process.env.CODEX_HOME;
    if (name === ".gemini" && process.env.GEMINI_CLI_HOME) return join(process.env.GEMINI_CLI_HOME, name);
  }
  return join(home, name);
}

// ── Frontmatter ──────────────────────────────────────────────────────────────────────────────────

export interface Frontmatter {
  /** Top-level single-line scalars, unquoted. */
  data: Record<string, string>;
  /** Top-level keys whose value isn't a single-line scalar (a list, a block), with the list items when it is a list. */
  complex: Record<string, string[] | undefined>;
  /** The keys of `complex` whose list is on the key's own line (`[a, b]`). */
  inline: string[];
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
  if (!s) return { data: {}, complex: {}, inline: [], body: text, has: false };
  const data: Record<string, string> = {};
  const complex: Record<string, string[] | undefined> = {};
  const inline: string[] = [];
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
      if (!rest.length) inline.push(key);
      complex[key] = raw.slice(1, -1).split(",").map((x) => unquote(x.trim())).filter(Boolean);
    } else if (/^[|>{]/.test(raw) || rest.length) {
      complex[key] = undefined;
    } else data[key] = unquote(raw);
  }
  return { data, complex, inline, body: text.slice(s.bodyAt), has: true };
}

/** A value as a YAML scalar: quoted (JSON) when plain YAML would read it as something else. */
export function yamlScalar(v: string): string {
  if (!v || /: |\s#|:$/.test(v) || /^[[\]{}*&!|>'"%@`,?#-]/.test(v) || v !== v.trim() || /^(true|false|yes|no|on|off|null|~|[-+.]?\d)/i.test(v)) return JSON.stringify(v);
  return v;
}

/** The keys the form writes, in the order they're appended. */
const KNOWN = ["name", "display_name", "description", "model", "tools", "skills"] as const;
export type KnownKey = (typeof KNOWN)[number];

/**
 * The frontmatter with the known keys set (undefined or "": removed), every other line kept byte for
 * byte; keys in `locked` aren't touched. `body`, when given, replaces the text after it (kept as it
 * is when it says the same).
 */
export function writeFrontmatter(text: string, values: Partial<Record<KnownKey, string | string[]>>, locked: string[] = [], body?: string): string {
  const s = split(text);
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  let lines = s ? s.lines : [];
  const oldBody = s ? text.slice(s.bodyAt) : text;
  // the original line endings, so untouched lines stay as they were
  const crs = lines.map((l) => l.endsWith("\r"));
  lines = lines.map((l) => l.replace(/\r$/, ""));
  for (const key of KNOWN) {
    if (!(key in values) || locked.includes(key)) continue;
    const given = values[key];
    const v = Array.isArray(given) ? given.length > 0 : !!given;
    const line = `${key}: ${Array.isArray(given) ? `[${given.map((x) => JSON.stringify(x)).join(", ")}]` : yamlScalar(given ?? "")}`;
    const at = lines.findIndex((l) => KEY_LINE.exec(l)?.[1] === key);
    if (at >= 0) {
      // a list a line: one line now, unless it says the same
      if (key === "skills" && Array.isArray(given)) {
        if (parseFrontmatter(text).complex.skills?.join() === given.join()) continue;
        while (/^\s*-\s/.test(lines[at + 1] ?? "")) {
          lines.splice(at + 1, 1);
          crs.splice(at + 1, 1);
        }
      }
      // a block value (a list, a map) is never rewritten: the caller should have locked it
      const next = lines[at + 1];
      if (next !== undefined && /^(\s+\S|-\s|-$)/.test(next) && !lines[at]!.split(":").slice(1).join(":").trim()) continue;
      if (v) lines[at] = line;
      else {
        lines.splice(at, 1);
        crs.splice(at, 1);
      }
    } else if (v) {
      // appended after the last line (a trailing empty line stays last)
      const end = lines.length && lines.at(-1) === "" ? lines.length - 1 : lines.length;
      lines.splice(end, 0, line);
      crs.splice(end, 0, nl === "\r\n");
    }
  }
  const head = `---${nl}${lines.map((l, i) => (crs[i] ? `${l}\r` : l)).join("\n")}${lines.length ? "\n" : ""}---${nl}`;
  const keepBody = body === undefined || body.trim() === oldBody.trim();
  return head + (keepBody ? (s ? oldBody : `${nl}${oldBody}`) : `${nl}${body.trim()}${nl}`);
}

/** The lines of the frontmatter's `metadata` block: where its key is, and its `title` in it. */
function metaTitle(lines: string[]): { at: number; block: boolean; title: number } {
  const at = lines.findIndex((l) => KEY_LINE.exec(l)?.[1] === "metadata");
  if (at < 0) return { at, block: false, title: -1 };
  const block = !KEY_LINE.exec(lines[at]!)![2]!.replace(/(^|\s)#.*$/, "").trim();
  const indent = /^\s+(?=\S)/.exec(lines[at + 1] ?? "")?.[0];
  let title = -1;
  if (block && indent) for (let i = at + 1; i < lines.length && /^(\s|$)/.test(lines[i]!) && title < 0; i++) if (lines[i]!.startsWith(`${indent}title:`)) title = i;
  return { at, block, title };
}

/** What the user calls a skill: `metadata.title`. */
export function skillTitle(text: string): string {
  const lines = split(text)?.lines.map((l) => l.replace(/\r$/, "")) ?? [];
  const { title } = metaTitle(lines);
  const raw = title < 0 ? "" : lines[title]!.trim().slice("title:".length).trim();
  return /^[|>[{&*]/.test(raw) ? "" : unquote(/^["']/.test(raw) ? raw : raw.replace(/\s+#.*$/, "")).trim();
}

/** The skill's text with `metadata.title` set ("": taken away), every other line as it was; throws when `metadata` is written in a way it can't be put in. */
export function writeSkillTitle(text: string, title: string): string {
  if (skillTitle(text) === title) return text;
  const s = split(text);
  if (!s) return text;
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const cr = nl === "\r\n" ? "\r" : "";
  const lines = [...s.lines];
  const { at, block, title: has } = metaTitle(lines.map((l) => l.replace(/\r$/, "")));
  if (at >= 0 && !block) throw new Error("its metadata is on one line: write the name there, as title");
  const indent = at >= 0 ? (/^\s+(?=\S)/.exec(lines[at + 1] ?? "")?.[0] ?? "  ") : "  ";
  const line = `${indent}title: ${yamlScalar(title)}${cr}`;
  if (has >= 0) {
    if (title) lines[has] = line;
    else {
      lines.splice(has, 1);
      // nothing else in it: the block goes too
      if (!/^\s+\S/.test(lines[at + 1] ?? "")) lines.splice(at, 1);
    }
  } else if (at >= 0) lines.splice(at + 1, 0, line);
  else lines.splice(lines.at(-1)?.trim() === "" ? lines.length - 1 : lines.length, 0, `metadata:${cr}`, line);
  return `---${nl}${lines.join("\n")}${lines.length ? "\n" : ""}---${nl}${text.slice(s.bodyAt)}`;
}

/** A title as it's shown and written; none when it only says the name again. */
const titled = (title: string | undefined, name: string): { title?: string } => (title && title !== name ? { title } : {});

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
export function agentFromText(text: string, fallbackName: string, source: AgentDef["source"], file?: string, engine: AgentEngine = "claude"): AgentDef {
  const fm = parseFrontmatter(text);
  const locked = KNOWN.filter((k) => k in fm.complex) as string[];
  const model = fm.data.model;
  // a model the form can't offer (an id, `inherit`, `x[1m]`) stays as written
  if (model !== undefined && (!VALUE_RE.test(model) || (engine === "claude" && !MODELS.includes(model))) && !locked.includes("model")) locked.push("model");
  const toolsText = fm.data.tools;
  if (toolsText !== undefined && !(toolsOf(toolsText) ?? []).every((t) => VALUE_RE.test(t)) && !locked.includes("tools")) locked.push("tools");
  // Gemini's tools are a YAML list: one of plain names on one line can be edited
  if (engine === "gemini" && fm.inline.includes("tools") && fm.complex.tools?.every((t) => VALUE_RE.test(t) && !t.includes(","))) locked.splice(locked.indexOf("tools"), 1);
  // Claude Code's `skills`: a list of names, however it's written; the others' are in the instructions
  const own = engine === "claude" ? undefined : splitSkills(fm.body);
  const skills = own ? own.skills : "skills" in fm.complex ? fm.complex.skills : toolsOf(fm.data.skills);
  if (skills?.every((s) => ENTRY_NAME.test(s))) {
    if (locked.includes("skills")) locked.splice(locked.indexOf("skills"), 1);
  } else if (skills && !locked.includes("skills")) locked.push("skills");
  const tools = "tools" in fm.complex ? fm.complex.tools : toolsOf(toolsText);
  // the name Claude Code knows it by: its frontmatter's, else the file's
  const name = fm.data.name || fallbackName;
  return {
    name,
    ...titled(fm.data.display_name, name),
    description: fm.data.description ?? "",
    source,
    ...(model ? { model } : {}),
    ...(tools?.length ? { tools } : {}),
    ...(skills?.length ? { skills } : {}),
    prompt: own ? own.prompt : fm.body.trim(),
    ...(file ? { file, id: fallbackName } : {}),
    ...(locked.length ? { locked } : {}),
    ...(ENTRY_NAME.test(name) ? {} : { invalid: invalidName(engine) }),
  };
}

/** The agents and skills an assistant has in a project: built-ins (unless a file agent has the name), the project's, the user's. */
export function readLibrary(project: string, home: string = homedir(), engine: AgentEngine = "claude", allDefinitions = false): AgentLibrary {
  const root = real(project) ?? project;
  let truncated = false;
  const agents: AgentDef[] = [];
  const skills: SkillDef[] = [];
  const { agents: agentsAt, ext } = PLACES[engine];
  // (Claude's are named by their scope's folder)
  const place = (file: string) => (engine === "claude" ? {} : { place: shown(file, root, home) });
  const readAgents = (dir: string, source: "project" | "user") => {
    const names = listNames(dir).filter((n) => n.endsWith(ext));
    if (names.length > LIST_MAX) truncated = true;
    for (const n of names.slice(0, LIST_MAX)) {
      const file = join(dir, n);
      if (source === "project" && !under(root, real(file) ?? file)) continue;
      const r = readSmall(file);
      if (r.big) truncated = true;
      if (r.text === undefined) continue;
      const key = n.slice(0, -ext.length);
      if (engine === "codex") {
        const { broken: _, effort: __, ...a } = codexRole(r.text, key, source, file);
        agents.push({ ...a, ...place(file), ...(a.invalid || ENTRY_NAME.test(a.name) ? {} : { invalid: invalidName(engine) }) });
      } else agents.push({ ...agentFromText(r.text, key, source, file, engine), ...place(file) });
    }
  };
  const readSkills = (dir: string, source: "project" | "user", taken: Set<string>) => {
    const names = listNames(dir).filter((n) => !n.startsWith("."));
    if (names.length > LIST_MAX) truncated = true;
    for (const n of names.slice(0, LIST_MAX)) {
      const file = join(dir, n, "SKILL.md");
      if (source === "project" && !under(root, real(file) ?? file)) continue;
      const r = readSmall(file);
      if (r.big) truncated = true;
      if (r.text === undefined) continue;
      const fm = parseFrontmatter(r.text);
      const name = fm.data.name || n;
      // the same skill in two folders the assistant reads: the one it uses
      if (engine !== "claude") {
        if (!allDefinitions && (taken.has(`n:${name}`) || taken.has(`i:${n}`))) continue;
        taken.add(`n:${name}`).add(`i:${n}`);
      }
      skills.push({ name, ...titled(skillTitle(r.text), name), description: fm.data.description ?? "", source, file, body: fm.body.trim(), id: n, ...place(file), ...(ENTRY_NAME.test(name) ? {} : { invalid: invalidName(engine) }) });
    }
  };
  for (const source of ["project", "user"] as const) {
    // a project that is the home folder: its files once
    const base = (top: string) => {
      if (source === "project") return join(root, top);
      const mine = userFolder(top, home);
      return real(mine) !== undefined && real(mine) === real(join(root, top)) ? undefined : mine;
    };
    const at = base(agentsAt[0]!);
    if (at) readAgents(join(at, ...agentsAt.slice(1)), source);
    const taken = new Set<string>();
    for (const [top, ...rest] of skillPlaces(engine, source)) {
      const dir = base(top!);
      if (dir) readSkills(join(dir, ...rest), source, taken);
    }
  }
  const fileNames = new Set(agents.map((a) => a.name));
  const skillNames = new Set(skills.map((s) => s.name));
  return { agents: [...builtinsOf(engine).filter((b) => !fileNames.has(b.name)), ...agents], skills: [...BUILTIN_SKILLS.filter((b) => !skillNames.has(b.name)), ...skills], skillTemplates: SKILL_TEMPLATES, ...(truncated ? { truncated } : {}) };
}

/** A built-in agent's definition for the SDK's `agents`, when no file agent has that name. */
export function builtinFor(project: string, name: string, home?: string): AgentDef | undefined {
  const b = BUILTIN_AGENTS.find((a) => a.name === name);
  if (!b) return undefined;
  return readLibrary(project, home).agents.some((a) => a.name === name && a.source !== "builtin") ? undefined : b;
}

/** Bare names cannot disambiguate definitions from different sources. */
export function ambiguousEntry(engine: AgentEngine, dir: string, agent: string | undefined, names: string[], home?: string) {
  if (!agent && !names.length) return;
  const lib = readLibrary(dir, home, engine, true);
  if (agent) {
    const definitions = lib.agents.filter(a => a.name === agent && a.source !== "builtin");
    if (definitions.length > 1 || (definitions.length && builtinsOf(engine).some(a => a.name === agent))) return agent;
  }
  const linked = lib.agents.find(a => a.name === agent)?.skills ?? [];
  for (const raw of [...names, ...linked]) {
    const name = raw.replace(/^[$/]/, "");
    const definitions = lib.skills.filter(s => (s.name === name || s.id === name) && s.source !== "builtin");
    if (definitions.length > 1 || (definitions.length && BUILTIN_SKILLS.some(s => s.name === name))) return name;
  }
}

/** An agent as a turn of Codex or Gemini takes it on (the app hands it over: neither starts as one of its agents by itself). */
export interface TurnRole {
  name: string;
  prompt: string;
  model?: string;
  /** Codex's `model_reasoning_effort`. */
  effort?: string;
  /** It only reads: the turn runs in Read only, whatever the panel's mode. */
  readOnly: boolean;
  /** Skills it works with, by name. */
  skills?: string[];
  /** The only tools it may use (Gemini's names and wildcards). */
  tools?: string[];
}

/** The agent of that name an assistant has here: the project's, else the user's, else the built-in one. */
export function roleFor(engine: Exclude<AgentEngine, "claude">, project: string, name: string, home?: string): TurnRole | undefined {
  const found = readLibrary(project, home, engine).agents.filter((a) => a.name === name && !a.invalid);
  const a = found.find((x) => x.source === "project") ?? found[0];
  if (!a) return undefined;
  const effort = engine === "codex" && a.file ? codexRole(readSmall(a.file).text ?? "", a.name, a.source).effort : undefined;
  const model = a.model && a.model !== "inherit" ? a.model : undefined;
  return { name: a.name, prompt: a.prompt, ...(model ? { model } : {}), ...(effort ? { effort } : {}), readOnly: onlyReads(a), ...(a.skills?.length ? { skills: a.skills } : {}), ...(engine === "gemini" && a.tools?.length ? { tools: a.tools } : {}) };
}

/** A message without the slash of the app's own skills it names, and their text: they have no file an assistant could start. */
export function withBuiltinSkills(prompt: string, named: readonly SkillDef[]): { prompt: string; text: string } {
  const own = named.filter((s) => s.source === "builtin");
  return {
    prompt: own.reduce((t, s) => t.replace(new RegExp(`(?<=^|\\s)/${s.name}(?=\\s|$)`, "g"), `the skill "${s.name}"`), prompt),
    text: own.map((s) => `The user asks for the skill "${s.name}". Follow it:\n<skill name="${s.name}">\n${s.body ?? ""}\n</skill>`).join("\n\n"),
  };
}

/** The skills a message names (`/name`, a word of its own) that the assistant has here and that aren't off. */
export function skillsNamed(engine: AgentEngine, project: string, prompt: string, off: readonly string[] = [], home?: string): SkillDef[] {
  return skillsCalled(engine, project, Array.from(prompt.matchAll(/(?<=^|\s)\/([\w:.-]+)(?=\s|$)/g), (m) => m[1]!), off, home);
}
/** The skills of these names that the assistant has here and that aren't off. */
export function skillsCalled(engine: AgentEngine, project: string, names: readonly string[], off: readonly string[] = [], home?: string): SkillDef[] {
  const words = new Set(names);
  if (!words.size) return [];
  const all = readLibrary(project, home, engine).skills.filter((s) => !s.invalid && words.has(s.name) && !off.includes(s.name));
  // the project's over the user's of the same name
  return all.filter((s, i) => all.findIndex((x) => x.name === s.name) === i);
}

// ── Writing ──────────────────────────────────────────────────────────────────────────────────────

export interface Answer {
  status: number;
  body: unknown;
}
const fail = (status: number, error: string): Answer => ({ status, body: { error } });

/** Where an entry or a loop lives: the project's `.claude` folder, or the user's `~/.claude`. */
export type Scope = "project" | "user";
export const isScope = (v: unknown): v is Scope => v === "project" || v === "user";

export interface SaveRequest {
  path: string;
  /** Whose agent or skill it is (default Claude's). */
  engine: AgentEngine;
  kind: "agent" | "skill";
  create: boolean;
  /** Where it is written (default the project). */
  scope: Scope;
  /** An edit's current place (default `scope`): when it differs from `scope`, the entry moves there. */
  from: Scope;
  /** The frontmatter name: written when creating (also the new file's name); an edit keeps the file's. */
  name: string;
  /** An edit's file (agents) or folder (skills), as listed (`id`); defaults to `name`. */
  id?: string;
  /** What the user calls it; "": only its name; absent: as it is. */
  title?: string;
  description: string;
  prompt: string;
  model?: string;
  tools?: string[];
  /** Codex's agents: it only reads. */
  readOnly?: boolean;
  /** An agent's skills, by name. */
  skills?: string[];
}

const isEngine = (v: unknown): v is AgentEngine => AGENT_ENGINES.includes(v as AgentEngine);
const BAD_ENGINE = appSent("engine", `one of ${AGENT_ENGINES.join(", ")}`);

// oxlint-disable-next-line no-control-regex -- deliberately matching control characters
const CONTROL = /[\0-\x1f\x7f\u0085\u2028\u2029]/;
const oneLine = (v: string) => !/[\r\n]/.test(v);

/** Checks a save body (rule 2): kind and name first, then the single-line fields. */
export function parseSave(body: unknown): SaveRequest | Answer {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (b.kind !== "agent" && b.kind !== "skill") return fail(400, appSent("kind", "agent or skill"));
  if (b.engine !== undefined && !isEngine(b.engine)) return fail(400, BAD_ENGINE);
  const engine = (b.engine as AgentEngine | undefined) ?? "claude";
  // creating names the new file; an edit addresses the file it was listed from (`id`)
  if (b.create !== false || b.id === undefined) {
    if (typeof b.name !== "string" || !NAME_RE.test(b.name)) return fail(400, youGave("The name", "lowercase letters, digits and dashes, starting with a letter or digit"));
  } else if (!isEntryId(b.id)) return fail(400, appSent("id", "the entry's file or folder name"));
  if (typeof b.path !== "string" || !b.path) return fail(400, "path is required");
  if (typeof b.create !== "boolean") return fail(400, appSent("create", "true or false"));
  if (b.scope !== undefined && !isScope(b.scope)) return fail(400, appSent("scope", "project or user"));
  if (b.from !== undefined && !isScope(b.from)) return fail(400, appSent("from", "project or user"));
  if (b.create && b.from !== undefined) return fail(400, "from is only for an edit");
  if (b.title !== undefined && (typeof b.title !== "string" || b.title.length > TITLE_MAX || CONTROL.test(b.title))) return fail(400, youGave("The title", `one line, up to ${TITLE_MAX} characters`));
  if (typeof b.description !== "string") return fail(400, "description is required");
  if (!oneLine(b.description)) return fail(400, youGave("The description", "one line"));
  if (b.description.length > 1000) return fail(400, youGave("The description", "up to 1000 characters"));
  // Codex and Gemini leave out an entry that doesn't say what it's for
  if (engine !== "claude" && !b.description.trim()) return fail(400, `Write a description: ${ENGINE_NAME[engine]} leaves out ${b.kind}s without one`);
  if (typeof b.prompt !== "string") return fail(400, "prompt is required");
  if (b.prompt.length > FILE_MAX) return fail(400, youGave("The instructions", `up to ${FILE_MAX / 1024} KB`));
  if (b.model !== undefined && b.model !== "" && (typeof b.model !== "string" || !oneLine(b.model) || !VALUE_RE.test(b.model))) return fail(400, youGave("The model", "a model name"));
  if (b.tools !== undefined && (!Array.isArray(b.tools) || b.tools.length > 100 || !b.tools.every((t) => typeof t === "string" && oneLine(t) && VALUE_RE.test(t)))) return fail(400, youGave("The tools", "tool names"));
  if (b.skills !== undefined && (!Array.isArray(b.skills) || b.skills.length > 20 || !b.skills.every((x) => typeof x === "string" && ENTRY_NAME.test(x)))) return fail(400, youGave("The skills", "up to 20 skill names"));
  if (b.readOnly !== undefined && typeof b.readOnly !== "boolean") return fail(400, appSent("readOnly", "true or false"));
  return {
    path: b.path,
    engine,
    kind: b.kind,
    create: b.create,
    scope: isScope(b.scope) ? b.scope : "project",
    from: isScope(b.from) ? b.from : isScope(b.scope) ? b.scope : "project",
    name: typeof b.name === "string" ? b.name : "",
    ...(!b.create && b.id !== undefined ? { id: b.id as string } : {}),
    ...(typeof b.title === "string" ? { title: b.title.trim() } : {}),
    description: b.description,
    prompt: b.prompt,
    ...(typeof b.model === "string" && b.model ? { model: b.model } : {}),
    ...(Array.isArray(b.tools) ? { tools: b.tools as string[] } : {}),
    ...(b.readOnly ? { readOnly: true } : {}),
    ...(Array.isArray(b.skills) ? { skills: b.skills as string[] } : {}),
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

/**
 * An assistant's folder (`.claude`, `.codex`…) of a scope: the project's (walked from its root, refusing a link), or the
 * user's `~/.claude` (which may itself be a link to a dotfiles folder, as Claude Code allows: its real
 * folder is used, and everything under it is walked refusing links). `make` creates it when missing.
 */
function topFolder(root: string, scope: Scope, name: string, home: string, make: boolean): string | Answer {
  if (scope === "project") return folders(root, [name], make);
  const dir = userFolder(name, home);
  if (kindAt(dir) === "missing") {
    if (!make) return fail(404, "Not found");
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch {
      /* made meanwhile: checked below */
    }
  }
  const r = real(dir);
  try {
    if (!r || !statSync(r).isDirectory()) return fail(400, `~/${name} is not a folder`);
  } catch {
    return fail(400, `~/${name} is not a folder`);
  }
  return r;
}
export const claudeDir = (root: string, scope: Scope, home: string, make: boolean) => topFolder(root, scope, ".claude", home, make);

/** A scope's folder for a kind of entry as the user reads it (messages, the viewer's Delete text). */
export const scopeLabel = (scope: Scope) => (scope === "user" ? "~/.claude" : ".claude");

type Kind = "agent" | "skill";
const fileOf = (engine: AgentEngine, kind: Kind, key: string) => (kind === "agent" ? `${key}${PLACES[engine].ext}` : "SKILL.md");

/** The folder new entries go to, made when missing, or why not. */
function newDir(engine: AgentEngine, root: string, scope: Scope, kind: Kind, key: string, home: string): string | Answer {
  const [top, ...rest] = kind === "agent" ? PLACES[engine].agents : PLACES[engine].newSkills;
  const base = topFolder(root, scope, top!, home, true);
  if (typeof base !== "string") return base;
  return folders(base, kind === "agent" ? rest : [...rest, key], true);
}

/** The folder an entry is in (the first of the assistant's folders that has it), or why not. */
function entryDir(engine: AgentEngine, root: string, scope: Scope, kind: Kind, key: string, home: string): string | Answer {
  let missing: Answer = fail(404, "Not found");
  for (const [top, ...rest] of kind === "agent" ? [PLACES[engine].agents] : skillPlaces(engine, scope)) {
    const base = topFolder(root, scope, top!, home, false);
    const dir = typeof base === "string" ? folders(base, kind === "agent" ? rest : [...rest, key], false) : base;
    if (typeof dir === "string") {
      if (kindAt(join(dir, fileOf(engine, kind, key))) !== "missing") return dir;
    } else if (dir.status !== 404) missing = dir;
  }
  return missing;
}

/** Writes `text` to `target` through a temp file in the same folder (rule 5); `create`: never over an existing file (409). */
export function publish(dir: string, target: string, text: string, create: boolean): Answer | undefined {
  const tmp = join(dir, `.pv-${randomUUID()}.tmp`);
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

/** Whether `key` is a built-in agent's name (with no file agent of that name): those are read-only. */
const isBuiltin = (engine: AgentEngine, root: string, kind: Kind, key: string, home?: string) => kind === "agent" && readLibrary(root, home, engine).agents.some((a) => a.name === key && a.source === "builtin");
const READ_ONLY = "Built-in agents are read-only: duplicate it to save your own copy";

export interface WriteContext {
  /** The folder a session runs in, if one does: writes wait (409). */
  running?: string;
  home?: string;
}

/**
 * Saves an agent or skill in its scope (the write rules in the spec, §3). An edit whose `from` differs
 * from `scope` moves it: the file is written in the new place as a new file (never over one there,
 * 409) from the old file's text (so lines the form doesn't edit stay), then the old one is removed.
 */
export function saveEntry(body: unknown, ctx: WriteContext = {}): Answer {
  const req = parseSave(body);
  if ("status" in req) return req;
  if (ctx.running) return fail(409, "An assistant is working: try again when it's done");
  const root = projectRoot(req.path);
  if (typeof root !== "string") return root;
  const home = ctx.home ?? homedir();
  // the file: the new name when creating, the listed file or folder when editing
  const key = req.create ? req.name : (req.id ?? req.name);
  const { engine } = req;
  const file = fileOf(engine, req.kind, key);
  const moving = !req.create && req.from !== req.scope;
  // an edit reads the file where it is now; only the folders that exist are walked: a missing entry's are never created
  let oldDir: string | undefined;
  let old: string | undefined;
  if (!req.create) {
    const dir = entryDir(engine, root, req.from, req.kind, key, home);
    if (typeof dir !== "string") return dir.status === 404 ? (isBuiltin(engine, root, req.kind, key, ctx.home) ? fail(403, READ_ONLY) : fail(404, "This entry no longer exists")) : dir;
    const k = kindAt(join(dir, file));
    if (k !== "file") return fail(400, "The file is a link or not a regular file: refused");
    // a skill's folder can hold more than SKILL.md (scripts, references): moving only the file would break it
    if (moving && req.kind === "skill" && listNames(dir).some((n) => n !== "SKILL.md")) return fail(400, "This skill's folder has other files: move it by hand");
    oldDir = dir;
    old = readFileSync(join(dir, file), "utf8");
  }
  // a new one: never beside one of that name in another folder the assistant reads
  if (req.create || moving) {
    const there = entryDir(engine, root, req.scope, req.kind, key, home);
    if (typeof there === "string" && kindAt(join(there, file)) === "file") return fail(409, "already exists");
  }
  const dir = req.create || moving ? newDir(engine, root, req.scope, req.kind, key, home) : oldDir!;
  if (typeof dir !== "string") return dir;
  const target = join(dir, file);
  const k = kindAt(target);
  if (k === "other" || k === "dir") return fail(400, "The file is a link or not a regular file: refused");
  if ((req.create || moving) && k !== "missing") return fail(409, "already exists");
  let text: string;
  // an edit keeps the file's name line as it is (the form shows it read-only)
  const named = req.create ? { name: req.name } : {};
  const base = old ?? `---\n---\n`;
  // the same as the name: nothing to keep
  const title = req.title === undefined ? undefined : req.title === key ? "" : req.title;
  if (req.kind === "agent" && engine === "codex") {
    try {
      text = writeCodexRole(old ?? "", { ...named, ...(title === undefined ? {} : { title }), description: req.description, prompt: req.prompt, model: req.model, readOnly: req.readOnly, skills: req.skills ?? (old === undefined ? [] : codexRole(old, "", "project").skills) });
    } catch (e) {
      return fail(400, (e as Error).message);
    }
  } else if (req.kind === "agent") {
    const was = old !== undefined ? agentFromText(old, key, "project", undefined, engine) : undefined;
    const locked = was?.locked ?? [];
    const skills = req.skills ?? was?.skills ?? [];
    text = writeFrontmatter(base, { ...named, ...(title === undefined ? {} : { display_name: title }), description: req.description, model: req.model ?? "", tools: engine === "gemini" ? (req.tools ?? []) : (req.tools?.join(", ") ?? ""), ...(engine === "claude" ? { skills } : {}) }, locked, engine === "claude" ? req.prompt : joinSkills(req.prompt.trim(), skills));
  } else {
    text = writeFrontmatter(base, { ...named, description: req.description }, [], req.prompt);
    try {
      if (title !== undefined) text = writeSkillTitle(text, title);
    } catch (e) {
      return fail(400, `Couldn't write the name: ${(e as Error).message}`);
    }
  }
  try {
    const refused = publish(dir, target, text, req.create || moving);
    if (refused) return refused;
  } catch (e) {
    return fail(400, `Couldn't write ${file}: ${(e as Error).message}`);
  }
  if (moving && oldDir) {
    try {
      unlinkSync(join(oldDir, file));
      if (req.kind === "skill") rmdirSync(oldDir);
    } catch (e) {
      return { status: 200, body: { ok: true, file: target, warning: `Saved in ${engine === "claude" ? scopeLabel(req.scope) : shown(target, root, home)}, but the old file stayed: ${(e as Error).message}` } };
    }
  }
  return { status: 200, body: { ok: true, file: target } };
}

/** Deletes an agent or skill in its scope (rule 7): a regular file only; a skill's folder goes when that leaves it empty. */
export function removeEntry(body: unknown, ctx: WriteContext = {}): Answer {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (b.kind !== "agent" && b.kind !== "skill") return fail(400, appSent("kind", "agent or skill"));
  // the file or folder it was listed from (`id`), whatever its frontmatter name; `name` when there's none
  if (b.id !== undefined) {
    if (!isEntryId(b.id)) return fail(400, appSent("id", "the entry's file or folder name"));
  } else if (typeof b.name !== "string" || !NAME_RE.test(b.name)) return fail(400, youGave("The name", "lowercase letters, digits and dashes, starting with a letter or digit"));
  const key = (b.id ?? b.name) as string;
  if (typeof b.path !== "string" || !b.path) return fail(400, "path is required");
  if (b.scope !== undefined && !isScope(b.scope)) return fail(400, appSent("scope", "project or user"));
  if (b.engine !== undefined && !isEngine(b.engine)) return fail(400, BAD_ENGINE);
  const engine = (b.engine as AgentEngine | undefined) ?? "claude";
  if (ctx.running) return fail(409, "An assistant is working: try again when it's done");
  const root = projectRoot(b.path);
  if (typeof root !== "string") return root;
  const file = fileOf(engine, b.kind, key);
  const dir = entryDir(engine, root, isScope(b.scope) ? b.scope : "project", b.kind, key, ctx.home ?? homedir());
  if (typeof dir !== "string") return dir.status === 404 && isBuiltin(engine, root, b.kind, key, ctx.home) ? fail(403, "Built-in agents are read-only") : dir;
  const target = join(dir, file);
  const k = kindAt(target);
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

/** A skill's folder copied to another assistant at most: files, and all of them together. */
const COPY_FILES = 200;
const COPY_BYTES = 20 * 1024 * 1024;

/** The regular files under a folder (relative), or why they can't be copied. */
function filesUnder(dir: string): { rel: string[]; size: number }[] | string {
  const out: { rel: string[]; size: number }[] = [];
  let bytes = 0;
  const walk = (at: string[]): string | undefined => {
    for (const n of listNames(join(dir, ...at))) {
      const rel = [...at, n];
      const p = join(dir, ...rel);
      const k = kindAt(p);
      if (k === "dir") {
        const why = walk(rel);
        if (why) return why;
      } else if (k !== "file") return `${rel.join("/")} is a link: copy the skill by hand`;
      else {
        const { size } = lstatSync(p);
        bytes += size;
        out.push({ rel, size });
        if (out.length > COPY_FILES || bytes > COPY_BYTES) return "This skill's folder is too big to copy from here: copy it by hand";
      }
    }
    return undefined;
  };
  return walk([]) ?? out;
}

/**
 * Gives an assistant's agent or skill to another one (`engine` → `to`), in the same scope and in that one's own
 * format. A role's model stays behind (they have different ones), and so does a list of tools it can't say the
 * same way: the answer says so. Never over one of that name.
 */
export function copyEntry(body: unknown, ctx: WriteContext = {}): Answer {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (b.kind !== "agent" && b.kind !== "skill") return fail(400, appSent("kind", "agent or skill"));
  if (!isEngine(b.engine) || !isEngine(b.to)) return fail(400, BAD_ENGINE);
  if (b.engine === b.to) return fail(400, "Pick another assistant");
  if (!isEntryId(b.id)) return fail(400, appSent("id", "the entry's file or folder name"));
  if (!isScope(b.scope)) return fail(400, appSent("scope", "project or user"));
  if (typeof b.path !== "string" || !b.path) return fail(400, "path is required");
  if (ctx.running) return fail(409, "An assistant is working: try again when it's done");
  const { kind, engine, to, scope, id } = { kind: b.kind as Kind, engine: b.engine, to: b.to, scope: b.scope, id: b.id };
  const root = projectRoot(b.path);
  if (typeof root !== "string") return root;
  const home = ctx.home ?? homedir();
  const lib = readLibrary(root, home, engine);
  const e = (kind === "agent" ? lib.agents : lib.skills).find((x) => x.source === scope && x.id === id);
  if (!e) return fail(404, "This entry no longer exists");
  if (e.invalid) return fail(400, e.invalid);
  if (!NAME_RE.test(e.name)) return fail(400, INVALID_NAME);
  const has = readLibrary(root, home, to)[kind === "agent" ? "agents" : "skills"].some((x) => x.name === e.name && x.source === scope);
  if (has) return fail(409, `${ENGINE_NAME[to]} already has ${e.name}`);
  const description = e.description.replace(/\s+/g, " ").trim();
  if (kind === "agent") {
    const a = e as AgentDef;
    const reads = onlyReads(a);
    const there = new Set(readLibrary(root, home, to).skills.map((x) => x.name));
    const strangers = (a.skills ?? []).filter((x) => !there.has(x));
    const left = [...(a.model && a.model !== "inherit" ? ["its model"] : []), ...(a.tools?.length && !reads ? ["its list of tools"] : [])];
    const r = saveEntry({ path: root, engine: to, kind, create: true, scope, name: a.name, ...(a.title ? { title: a.title.slice(0, TITLE_MAX) } : {}), description, prompt: a.prompt, ...(a.skills?.length ? { skills: a.skills } : {}), ...(!reads ? {} : to === "codex" ? { readOnly: true } : { tools: to === "gemini" ? GEMINI_READS : ["Read", "Grep", "Glob"] }) }, ctx);
    const said = [...(left.length ? [`Without ${left.join(" and ")}: set ${left.length > 1 ? "them" : "it"} there`] : []), ...(strangers.length ? [`${ENGINE_NAME[to]} doesn't have its ${strangers.length > 1 ? "skills" : "skill"} ${strangers.join(", ")} yet`] : [])];
    return r.status === 200 && said.length ? { status: 200, body: { ...(r.body as object), warning: said.join(". ") } } : r;
  }
  if (to !== "claude" && !description) return fail(400, `Write a description first: ${ENGINE_NAME[to]} leaves out skills without one`);
  const from = entryDir(engine, root, scope, kind, id, home);
  if (typeof from !== "string") return from;
  const files = filesUnder(from);
  if (typeof files === "string") return fail(400, files);
  if (typeof entryDir(to, root, scope, kind, e.name, home) === "string") return fail(409, `${ENGINE_NAME[to]} already has ${e.name}`);
  const dir = newDir(to, root, scope, kind, e.name, home);
  if (typeof dir !== "string") return dir;
  if (listNames(dir).length) return fail(409, `${shown(dir, root, home)} has files in it already`);
  try {
    // SKILL.md last: a copy cut short isn't a skill
    for (const { rel } of files.toSorted((x, y) => Number(x.rel.join() === "SKILL.md") - Number(y.rel.join() === "SKILL.md"))) {
      const into = rel.length > 1 ? folders(dir, rel.slice(0, -1), true) : dir;
      if (typeof into !== "string") return into;
      copyFileSync(join(from, ...rel), join(into, rel.at(-1)!), fsc.COPYFILE_EXCL);
    }
  } catch (err) {
    return fail(400, `Couldn't copy ${e.name}: ${(err as Error).message}`);
  }
  return { status: 200, body: { ok: true, file: join(dir, "SKILL.md") } };
}

/**
 * /api/agent/library (GET ?path=&engine=), /library/save, /library/delete and /library/copy (POST, JSON): what both servers
 * answer. `sub` is the part after /library ("", "/save", "/delete", "/copy"); `body` the parsed JSON (undefined
 * when it didn't parse).
 */
export function libraryRequest(sub: string, method: string | undefined, params: URLSearchParams, contentType: string, body: unknown, ctx: WriteContext = {}): Answer {
  if (sub === "" || sub === "/") {
    if (method !== "GET") return fail(405, "GET only");
    const path = params.get("path");
    if (!path) return fail(400, "path is required");
    const engine = params.get("engine") ?? "claude";
    if (!isEngine(engine)) return fail(400, BAD_ENGINE);
    return { status: 200, body: readLibrary(path, ctx.home, engine) };
  }
  if (sub !== "/save" && sub !== "/delete" && sub !== "/copy") return fail(404, "not found");
  if (method !== "POST") return fail(405, "POST only");
  if (!contentType.startsWith("application/json")) return fail(415, NOT_JSON);
  if (body === undefined) return fail(400, "Invalid JSON body");
  return sub === "/save" ? saveEntry(body, ctx) : sub === "/copy" ? copyEntry(body, ctx) : removeEntry(body, ctx);
}
