import type { AgentDef, AgentLibrary, LibraryScope, SkillDef, SkillTemplate } from "@pervidere/schema";
import { create } from "zustand";

/*
 * The agents and skills Claude Code reads for the open project (both servers' /api/agent/library,
 * scanner/src/agentLibrary.ts): listed by the Library page and the composer's Agent picker, saved and
 * deleted as `.claude` files of the project or of the user (`~/.claude`, every project), as picked.
 */

/** The "Save in" choice (Library form, New loop, the loop editor): its options and what each means. */
export const SCOPE_OPTIONS: { value: LibraryScope; label: string }[] = [
  { value: "project", label: "This project" },
  { value: "user", label: "My user" },
];
export const SCOPE_HINT: Record<LibraryScope, string> = {
  project: "In the project's .claude folder: anyone with the repository gets it.",
  user: "In your ~/.claude folder: yours, in every project.",
};
/** The folder a scope's files are in, as the user reads it. */
export const scopeFolder = (scope: LibraryScope | undefined) => (scope === "user" ? "~/.claude" : ".claude");

/** An agent's or skill's name (also its file's). */
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** A name a turn may send Claude Code (`agent`, `skillsOff`): the servers refuse any other (scanner agentLibrary.ts ENTRY_NAME). */
export const ENTRY_NAME = /^[a-z0-9][a-z0-9:_-]{0,63}$/;

/** The skills switched off that a turn can send: names the servers would refuse (an old setting, a renamed skill) are left out. */
export const sendableSkillsOff = (off: readonly string[]): string[] => off.filter((n) => ENTRY_NAME.test(n));
/** An agent name a turn can send, if it is one. */
export const sendableAgent = (name: string | undefined): string | undefined => (name && ENTRY_NAME.test(name) ? name : undefined);

export interface EntryForm {
  kind: "agent" | "skill";
  create: boolean;
  /** Where it is saved (default the project). */
  scope?: LibraryScope;
  /** An edit's current place: when it differs from `scope`, Save moves the entry there. */
  from?: LibraryScope;
  /** An edit's file (agents) or folder (skills), as listed: what the server writes, whatever `name` says. */
  id?: string;
  name: string;
  description: string;
  prompt: string;
  model?: string;
  tools?: string[];
}

/** A failed write: its status (409 exists, 404 gone…) and why. */
export class LibraryError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

interface LibraryState {
  /** The project listed. */
  root?: string;
  lib?: AgentLibrary;
  loading: boolean;
  error?: string;
  load: (root: string, again?: boolean) => Promise<void>;
  save: (form: EntryForm) => Promise<void>;
  /** `id`: the entry's file (agents) or folder (skills) name, as listed; `scope`: where it is. */
  remove: (kind: "agent" | "skill", id: string, scope?: LibraryScope) => Promise<void>;
}

const post = async (path: string, body: unknown) => {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new LibraryError(data.error ?? `${path} failed (${res.status})`, res.status);
  return data;
};

export const useLibrary = create<LibraryState>((set, get) => ({
  loading: false,
  load: async (root, again) => {
    if (!again && get().root === root && (get().lib || get().loading)) return;
    set({ root, loading: true, error: undefined, ...(get().root !== root ? { lib: undefined } : {}) });
    try {
      const res = await fetch(`/api/agent/library?path=${encodeURIComponent(root)}`);
      const data = (await res.json()) as AgentLibrary | { error: string };
      if (get().root !== root) return;
      if ("error" in data) set({ error: data.error, loading: false });
      else set({ lib: data, loading: false });
    } catch (e) {
      if (get().root === root) set({ error: (e as Error).message, loading: false });
    }
  },
  save: async (form) => {
    const root = get().root;
    if (!root) return;
    await post("/api/agent/library/save", { path: root, ...form });
    await get().load(root, true);
  },
  remove: async (kind, id, scope = "project") => {
    const root = get().root;
    if (!root) return;
    await post("/api/agent/library/delete", { path: root, kind, id, scope });
    await get().load(root, true);
  },
}));

/** The role options (the composer's Agent picker, a loop step's Role): Default, then built-in, project and user agents; one that's gone stays listed. */
export function agentOptions(lib: AgentLibrary | undefined, current: string, missingLabel = (n: string) => n): { value: string; label: string; group?: string }[] {
  const options: { value: string; label: string; group?: string }[] = [
    { value: "", label: "Default" },
    // a name Claude Code can't be asked for from here isn't offered (the Library flags it)
    ...(lib?.agents ?? []).filter((a) => !a.invalid).map((a) => ({ value: a.name, label: a.name, group: a.source === "builtin" ? "Built-in" : a.source === "project" ? "Project" : "User" })),
  ];
  if (current && !options.some((o) => o.value === current)) options.splice(1, 0, { value: current, label: missingLabel(current) });
  return options;
}

/** The Library's form state: the entry plus what the form shows as text. */
export interface FormState extends EntryForm {
  locked: string[];
  toolsText: string;
}

/** A new skill's form started from a template, or emptied again: what the user typed or changed over it stays. */
export function startFrom(form: FormState, to: SkillTemplate | undefined, was: SkillTemplate | undefined): FormState {
  const pick = (now: string, old: string | undefined, next: string | undefined) => (!now || now === old ? (next ?? "") : now);
  return { ...form, name: pick(form.name, was?.name, to?.name), description: pick(form.description, was?.description, to?.description), prompt: pick(form.prompt, was?.body, to?.body) };
}

/** The form for an agent or skill: an edit of the file it was listed from, or (`create`) a duplicate (of a built-in: in the project). */
export const formOf = (e: AgentDef | SkillDef, create: boolean): FormState => ({
  kind: "prompt" in e ? "agent" : "skill",
  create,
  scope: e.source === "user" ? "user" : "project",
  ...(create ? {} : { from: e.source === "user" ? "user" : "project" }),
  // an edit writes the file it was listed from, whatever its frontmatter name says
  ...(create ? {} : { id: e.id ?? e.name }),
  name: e.name,
  description: e.description,
  prompt: "prompt" in e ? e.prompt : (e.body ?? ""),
  model: "model" in e && e.model ? e.model : "",
  toolsText: "tools" in e && e.tools ? e.tools.join(", ") : "",
  // a duplicate is a new file: what was locked in the old one is written as the form has it
  locked: create ? [] : "locked" in e ? (e.locked ?? []) : [],
});
