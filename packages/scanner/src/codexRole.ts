import type { AgentDef } from "@pervidere/schema";
import { parse, TomlError } from "smol-toml";
import { equal, isRecord, type Raw } from "./mcp/format.ts";
import { joinSkills, splitSkills } from "./roleSkills.ts";
import { setInTable, type TomlValue } from "./mcp/toml.ts";

/*
 * Codex's own agents: one TOML file each (`.codex/agents/<name>.toml`), `name`, `description` and
 * `developer_instructions`, and any of Codex's settings for it (`model`, `sandbox_mode`…). A change
 * touches the keys the form has and is read back before it's written; everything else stays as it was.
 */

/** What the user calls it: a comment over everything else (Codex refuses a file with a key it doesn't know). */
const TITLE = /^((?:[ \t]*(?:#.*)?\r?\n)*?)# Display name: (.*?)[ \t]*(?:\r?\n|$)/;
const withTitle = (toml: string, title: string) => {
  const bare = toml.replace(TITLE, "$1");
  return title ? `# Display name: ${title}${toml.includes("\r\n") ? "\r\n" : "\n"}${bare}` : bare;
};

const text = (v: unknown) => (typeof v === "string" ? v : undefined);

/** An agent file read. `locked`: what the form can't edit; `broken`: why it can't be read at all. */
export function codexRole(toml: string, fallbackName: string, source: AgentDef["source"], file?: string): AgentDef & { effort?: string; broken?: true } {
  const at = { source, ...(file ? { file, id: fallbackName } : {}) };
  let raw: Raw;
  try {
    raw = parse(toml) as Raw;
  } catch (e) {
    const line = e instanceof TomlError ? ` (line ${e.line})` : "";
    return { name: fallbackName, description: "", prompt: "", ...at, broken: true, invalid: `The file isn't valid TOML${line}: fix it there` };
  }
  const access = text(raw.sandbox_mode);
  const effort = text(raw.model_reasoning_effort);
  const title = TITLE.exec(toml)?.[2]?.trim();
  const own = splitSkills(text(raw.developer_instructions) ?? "");
  const locked = [
    ...(/[\r\n]/.test(text(raw.description) ?? "") ? ["description"] : []),
    ...(raw.model !== undefined && text(raw.model) === undefined ? ["model"] : []),
    ...(raw.sandbox_mode !== undefined && access !== "read-only" ? ["access"] : []),
  ];
  return {
    name: text(raw.name) || fallbackName,
    ...(title && title !== (text(raw.name) || fallbackName) ? { title } : {}),
    description: text(raw.description) ?? "",
    ...at,
    ...(text(raw.model) ? { model: text(raw.model) } : {}),
    ...(effort ? { effort } : {}),
    ...(access === "read-only" ? { readOnly: true } : {}),
    prompt: own.prompt,
    ...(own.skills.length ? { skills: own.skills } : {}),
    ...(locked.length ? { locked } : {}),
  };
}

export interface CodexRoleForm {
  name?: string;
  /** "": none; absent: as it is. */
  title?: string;
  description: string;
  prompt: string;
  model?: string;
  readOnly?: boolean;
  skills?: readonly string[];
}

/** The file with the form's values (`file`: as it is now); throws when it can't be changed safely. */
export function writeCodexRole(file: string, form: CodexRoleForm): string {
  const title = TITLE.exec(file)?.[2]?.trim() ?? "";
  // set aside, so what is added goes under it
  const old = withTitle(file, "");
  const was = codexRole(old, "", "project");
  if (was.broken) throw new Error(was.invalid);
  const locked = new Set(was.locked);
  const before = parse(old) as Raw;
  const instructions = joinSkills(form.prompt.trim(), form.skills ?? []);
  const keys: Record<string, TomlValue | undefined> = {
    ...(form.name ? { name: form.name } : {}),
    ...(locked.has("description") ? {} : { description: form.description }),
    ...(locked.has("model") ? {} : { model: form.model || undefined }),
    ...(locked.has("access") ? {} : { sandbox_mode: form.readOnly ? "read-only" : undefined }),
    // the same text as it was: its own quotes and line breaks stay
    ...(old && (text(before.developer_instructions) ?? "").trim() === instructions ? {} : { developer_instructions: instructions }),
  };
  for (const [k, v] of Object.entries(keys)) if (before[k] === v) delete keys[k];
  // keys go to the file's top: a file that starts with a table needs a line there first
  const base = /^\s*\[/.test(old) ? `\n${old}` : old;
  const next = setInTable(base, [], keys).replace(/^\r?\n/, "");
  const want: Raw = { ...before };
  for (const [k, v] of Object.entries(keys)) if (v === undefined) delete want[k];
    else want[k] = v;
  let got: unknown;
  try {
    got = parse(next);
  } catch {
    /* compared below */
  }
  if (!isRecord(got) || !equal(got, want)) throw new Error("The file is written in a way Pervidere can't change safely: change it there");
  return withTitle(next, form.title ?? title);
}
