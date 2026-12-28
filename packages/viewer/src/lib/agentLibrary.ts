import { type AgentDef, type AgentEngine, type AgentLibrary, ENGINE_NAME, type LibraryScope, type SkillDef, type SkillTemplate } from "@pervidere/schema";
import { create } from "zustand";
import { shownName, withIds } from "./shownName.ts";

/*
 * The agents and skills the assistant in use has for the open project (both servers' /api/agent/library,
 * scanner/src/agentLibrary.ts): listed by the Library page and the composer's Agent picker, saved and
 * deleted as that assistant's own files, in the project or in the user's home folder (every project), as picked.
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

/** Where each assistant keeps its agents and its new skills (scanner agentLibrary.ts has the whole of it). */
const FOLDERS: Record<AgentEngine, { agent: string; skill: string }> = {
  claude: { agent: ".claude/agents", skill: ".claude/skills" },
  codex: { agent: ".codex/agents", skill: ".agents/skills" },
  gemini: { agent: ".gemini/agents", skill: ".gemini/skills" },
};
export const libraryFolder = (e: AgentEngine, kind: "agent" | "skill", scope: LibraryScope | undefined) => `${scope === "user" ? "~/" : ""}${FOLDERS[e][kind]}`;
export const libraryHint = (e: AgentEngine, kind: "agent" | "skill", scope: LibraryScope) =>
  scope === "user" ? `In your ${libraryFolder(e, kind, scope)}: yours, in every project.` : `In the project's ${libraryFolder(e, kind, scope)}: anyone with the repository gets it.`;
/** An entry's file as the user reads it. */
export const entryPath = (e: AgentDef | SkillDef): string => e.place ?? `${scopeFolder(e.source === "user" ? "user" : "project")}/${"prompt" in e ? `agents/${e.id ?? e.name}.md` : `skills/${e.id ?? e.name}/SKILL.md`}`;

/** Whose library is asked for when it isn't said: the assistant in use (lib/assistantWiring.ts). */
export const libraryHooks: { engine: () => AgentEngine; place: () => AgentEngine } = { engine: () => "claude", place: () => "claude" };

/** An agent's or skill's name (also its file's). */
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** A name a turn may send (`agent`, `skillsOff`): the servers refuse any other (scanner agentLibrary.ts ENTRY_NAME). */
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
  /** What the user calls it ("": only its name). */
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
  /** Whose it is. */
  engine: AgentEngine;
  lib?: AgentLibrary;
  loading: boolean;
  error?: string;
  load: (root: string, again?: boolean) => Promise<void>;
  save: (form: EntryForm) => Promise<void>;
  /** `id`: the entry's file (agents) or folder (skills) name, as listed; `scope`: where it is. */
  remove: (kind: "agent" | "skill", id: string, scope?: LibraryScope) => Promise<void>;
  /** Gives an entry to another assistant, in that one's own files; what of it stayed behind, if anything. */
  copyTo: (kind: "agent" | "skill", id: string, scope: LibraryScope, to: AgentEngine) => Promise<string | undefined>;
}

const post = async (path: string, body: unknown) => {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { error?: string; warning?: string };
  if (!res.ok) throw new LibraryError(data.error ?? `${path} failed (${res.status})`, res.status);
  return data;
};

/** An assistant's agents and skills as they are now (a flow's, whoever is on screen). */
export async function readLibrary(root: string, engine: AgentEngine): Promise<AgentLibrary> {
  const res = await fetch(`/api/agent/library?${new URLSearchParams({ path: root, ...(engine === "claude" ? {} : { engine }) })}`);
  const data = (await res.json()) as AgentLibrary | { error: string };
  if ("error" in data) throw new Error(data.error);
  return data;
}

/** Every list read, the chat's and the Agents & flows view's: a change made in one is read again in the others of its project. */
const lists: { get: () => LibraryState; set: (s: Partial<LibraryState>) => void }[] = [];
const readOthers = (self: () => LibraryState, root: string) => {
  for (const { get } of lists) if (get !== self && get().root === root) void get().load(root, true);
};
/** What was just read, for every list of the same assistant's. */
const share = (root: string, engine: AgentEngine, lib: AgentLibrary) => {
  for (const { get, set } of lists) if (get().root === root && get().engine === engine) set({ lib, loading: false, error: undefined });
};

const makeLibrary = (whose: () => AgentEngine) => create<LibraryState>((set, get) => (lists.push({ get, set }), {
  engine: "claude",
  loading: false,
  load: async (root, again) => {
    const engine = whose();
    const same = get().root === root && get().engine === engine;
    if (!again && same && (get().lib || get().loading)) return;
    set({ root, engine, loading: true, error: undefined, ...(same ? {} : { lib: undefined }) });
    const current = () => get().root === root && get().engine === engine;
    try {
      const lib = await readLibrary(root, engine);
      if (current()) share(root, engine, lib);
    } catch (e) {
      if (current()) set({ error: (e as Error).message, loading: false });
    }
  },
  save: async (form) => {
    const { root, engine } = get();
    if (!root) return;
    await post("/api/agent/library/save", { path: root, engine, ...form });
    readOthers(get, root);
    await get().load(root, true);
  },
  remove: async (kind, id, scope = "project") => {
    const { root, engine } = get();
    if (!root) return;
    await post("/api/agent/library/delete", { path: root, engine, kind, id, scope });
    readOthers(get, root);
    await get().load(root, true);
  },
  copyTo: async (kind, id, scope, to) => {
    const { root, engine } = get();
    if (!root) return undefined;
    const { warning } = await post("/api/agent/library/copy", { path: root, engine, to, kind, id, scope });
    readOthers(get, root);
    return warning;
  },
}));

/** What the assistant in use reads: the chat's pickers, the flow editor. */
export const useLibrary = makeLibrary(() => libraryHooks.engine());
/** What the Agents & flows view lists: any assistant's that is on, whoever the chat is with. */
export const usePlaceLibrary = makeLibrary(() => libraryHooks.place());
export type LibraryStore = typeof useLibrary;

/** What the app says once an entry was given to another assistant. */
export const copiedText = (name: string, to: AgentEngine, warning?: string) => `${name} added to ${ENGINE_NAME[to]}.${warning ? ` ${warning}.` : ""}`;

/** The role options (the composer's Agent picker, a loop step's Role): Default, then built-in, project and user agents; one that's gone stays listed. */
export function agentOptions(lib: AgentLibrary | undefined, current: string, missingLabel = (n: string) => n): { value: string; label: string; group?: string }[] {
  const options: { value: string; label: string; group?: string }[] = [
    { value: "", label: "Default" },
    // a name the assistant can't be asked for from here isn't offered (the Library flags it)
    ...(lib?.agents ?? []).filter((a) => !a.invalid).map((a) => ({ value: a.name, label: shownName(a), group: a.source === "builtin" ? "Built-in" : a.source === "project" ? "Project" : "User" })),
  ];
  if (current && !options.some((o) => o.value === current)) options.splice(1, 0, { value: current, label: missingLabel(current) });
  return withIds(options);
}

/** The skill options of a flow's step: none, then the assistant's own and the app's; one that's gone stays listed. */
export function skillOptions(lib: AgentLibrary | undefined, current: string): { value: string; label: string; group?: string }[] {
  const seen = new Set<string>();
  const options: { value: string; label: string; group?: string }[] = [
    { value: "", label: "None" },
    ...(lib?.skills ?? []).flatMap((s) => (s.invalid || seen.has(s.name) || !seen.add(s.name) ? [] : [{ value: s.name, label: shownName(s), group: s.source === "builtin" ? "Built-in" : s.source === "project" ? "Project" : "User" }])),
  ];
  if (current && !seen.has(current)) options.splice(1, 0, { value: current, label: `${current} (missing)` });
  return withIds(options);
}

/** The Library's form state: the entry plus what the form shows as text. */
export interface FormState extends EntryForm {
  locked: string[];
  toolsText: string;
  title: string;
  /** A new one's name (its id) was written by the user: it doesn't follow the title. */
  ownId?: boolean;
}

/** A new skill's form started from a template, or emptied again: what the user typed or changed over it stays. */
export function startFrom(form: FormState, to: SkillTemplate | undefined, was: SkillTemplate | undefined): FormState {
  const pick = (now: string, old: string | undefined, next: string | undefined) => (!now || now === old ? (next ?? "") : now);
  const title = pick(form.title, was?.label, to?.label);
  // the template's id goes with its name; one the user wrote, or made from their own name, stays
  const name = form.ownId || (title && title !== to?.label) ? form.name : (to?.name ?? "");
  return { ...form, title, name, description: pick(form.description, was?.description, to?.description), prompt: pick(form.prompt, was?.body, to?.body) };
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
  title: shownName(e),
  // your own copy of a built-in skill is there to take its place, which it does only under the same id
  ...(create && e.source === "builtin" && !("prompt" in e) ? { ownId: true } : {}),
  description: e.description,
  prompt: "prompt" in e ? e.prompt : (e.body ?? ""),
  model: "model" in e && e.model ? e.model : "",
  toolsText: "tools" in e && e.tools ? e.tools.join(", ") : "",
  ...("readOnly" in e && e.readOnly ? { readOnly: true } : {}),
  ...("skills" in e && e.skills ? { skills: e.skills } : {}),
  // a duplicate is a new file: what was locked in the old one is written as the form has it
  locked: create ? [] : "locked" in e ? (e.locked ?? []) : [],
});
