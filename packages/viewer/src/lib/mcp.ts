import { AGENT_ENGINES, type AgentEngine, MCP_KEPT, type McpAssistant, type McpChange, type McpChecked, type McpCommand, type McpDef, type McpEntry, type McpList, type McpPlace, type McpSaved, type McpServer, type McpState } from "@pervidere/schema";
import { create } from "zustand";
import { mcpHooks } from "./agent.ts";
import { nameOf } from "./assistants.ts";

/*
 * The assistants' MCP servers (Settings › MCP servers; both servers' /api/mcp, scanner/src/mcp). Each assistant
 * keeps its own in its own files; the app reads them each time and changes them there. What's here is only the
 * last reading and the last check, for the screen.
 */

// ── What a row says ──────────────────────────────────────────────────────────────────────────────

/** An entry's state in words: the first of what stops it, else what the last check said. `sign`: a sign-in helps. */
export interface McpSays {
  text: string;
  tone: "plain" | "good" | "warn" | "bad";
  message?: string;
  sign?: boolean;
}
const capital = (t: string) => t[0]!.toUpperCase() + t.slice(1);

export function entrySays(name: string, e: McpEntry, a: McpAssistant | undefined, checked: McpChecked | undefined): McpSays {
  if (a && !a.installed) return { text: "Isn't installed", tone: "plain" };
  if (e.use === "ask") return { text: "Waiting for your OK", tone: "warn" };
  if (e.use === "no") return { text: "Not used", tone: "plain" };
  if (e.off) return { text: "Off", tone: "plain", message: `Turned off in ${e.shown}` };
  // Codex leaves out only the project's servers; Gemini all of them
  if (a?.untrusted && (e.assistant === "gemini" || e.place === "project")) return { text: "Folder not trusted", tone: "warn", message: `${nameOf(e.assistant)} uses ${e.assistant === "gemini" ? "MCP servers" : "a project's MCP servers"} only in a folder you trust: start it in a terminal in this folder and say yes` };
  const r = checked?.results.find((x) => x.assistant === e.assistant && x.name === name);
  const state: McpState | undefined = r?.state;
  if (state === "sign-in") return { text: "Sign in needed", tone: "warn", sign: true };
  if (state === "failed") return { text: e.def?.type === "command" ? "Didn't start" : "Can't connect", tone: "bad", message: r!.message };
  if (e.differs) return { text: `Different ${e.differs.join(", ")}`, tone: "warn" };
  if (state === "connected") return { text: "Connected", tone: "good" };
  if (state === "off") return { text: "Off", tone: "plain" };
  // (in a folder it hasn't been started in, Claude Code checks nothing)
  if (state === "unchecked" || state === "waiting") return { text: "Not checked", tone: "plain", message: r!.message ?? `${nameOf(e.assistant)} checks it once you've started it in a terminal in this folder` };
  return e.why ? { text: capital("not shown"), tone: "plain", message: e.why } : { text: "", tone: "plain" };
}

/** The assistants a server can be added to: here, readable, and without one of that name in that place. */
export const canAdd = (s: McpServer, list: McpList): AgentEngine[] =>
  s.place === "local" || !s.entries.some((e) => e.def && !e.above) ? [] : list.assistants.filter((a) => a.installed && !a.broken?.some((b) => b.place === s.place) && !s.entries.some((e) => e.assistant === a.assistant)).map((a) => a.assistant);

/** The command that signs an assistant in to a server, run in the Terminal; none for a name a shell could read another way. */
export const signInCommand = (e: AgentEngine, name: string): string | undefined => (!/^[A-Za-z0-9][\w.-]*$/.test(name) ? undefined : e === "gemini" ? `gemini -i "/mcp auth ${name}"` : `${e} mcp login ${name}`);

// ── The form ─────────────────────────────────────────────────────────────────────────────────────

/** A command as one line; a part with spaces or quotes in quotes. */
export const joinCommand = (d: Pick<McpDef, "command" | "args">): string => [d.command ?? "", ...(d.args ?? [])].map((p) => (/^[^\s"'\\]+$/.test(p) ? p : `"${p.replace(/(["\\])/g, "\\$1")}"`)).join(" ");
/** That line's parts, as a shell would split it (quotes and backslashes only: nothing is run or expanded). */
export function splitCommand(line: string): string[] | undefined {
  const out: string[] = [];
  let part: string | undefined;
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && /["\\]/.test(line[i + 1] ?? "")) part += line[++i]!;
      else part += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      part ??= "";
    } else if (/\s/.test(c)) {
      if (part !== undefined) out.push(part);
      part = undefined;
    } else if (c === "\\" && /["'\\\s]/.test(line[i + 1] ?? "")) part = (part ?? "") + line[++i]!;
    else part = (part ?? "") + c;
  }
  if (quote) return undefined;
  if (part !== undefined) out.push(part);
  return out;
}

/** A definition as the form's fields hold it. */
export interface McpFields {
  type: McpDef["type"];
  url: string;
  line: string;
  /** Headers or variables, in order; an empty row is left out. */
  pairs: { k: string; v: string }[];
}
export const fieldsOf = (d?: McpDef): McpFields => ({ type: d?.type ?? "http", url: d?.url ?? "", line: d?.type === "command" ? joinCommand(d) : "", pairs: Object.entries((d?.type === "command" ? d.env : d?.headers) ?? {}).map(([k, v]) => ({ k, v })) });
/** The fields as a definition, or what's missing. */
export function defOf(f: McpFields): McpDef | string {
  const pairs = f.pairs.map((p) => ({ k: p.k.trim(), v: p.v })).filter((p) => p.k || p.v);
  const what = f.type === "command" ? "variable" : "header";
  if (pairs.some((p) => !p.k)) return `A ${what} has no name`;
  if (new Set(pairs.map((p) => p.k)).size !== pairs.length) return `Two ${what}s have the same name`;
  const values = pairs.length ? Object.fromEntries(pairs.map((p) => [p.k, p.v])) : undefined;
  if (f.type !== "command") return f.url.trim() ? { type: f.type, url: f.url.trim(), ...(values ? { headers: values } : {}) } : "Write the server's address";
  const parts = splitCommand(f.line);
  if (!parts) return "A quote in the command isn't closed";
  if (!parts.length) return "Write the command that starts the server";
  return { type: "command", command: parts[0]!, ...(parts.length > 1 ? { args: parts.slice(1) } : {}), ...(values ? { env: values } : {}) };
}
/** What's typed over a held value replaces it whole. */
export const typedOver = (v: string) => (v === MCP_KEPT ? v : v.replaceAll("\u2022", ""));

/** Entries that say the same, together: one set of fields each. The first is the one the others differ from. */
export function sameEntries(entries: readonly McpEntry[]): McpEntry[][] {
  const out: McpEntry[][] = [];
  for (const e of entries) {
    if (!e.def || e.above) continue;
    const key = (x: McpEntry) => JSON.stringify([x.def, x.differs ?? []]);
    const own = out.find((g) => key(g[0]!) === key(e));
    if (own) own.push(e);
    else out.push([e]);
  }
  return out;
}

/** What Save writes for an edit: only the assistants whose server or place changed. */
export function editChanges(groups: { entries: McpEntry[]; def: McpDef; from?: AgentEngine }[], from: McpPlace, to: McpPlace): McpChange[] {
  return groups.flatMap((g) =>
    g.entries
      .filter((e) => from !== to || !!g.from || JSON.stringify(e.def) !== JSON.stringify(g.def))
      .map((e) => ({ assistant: e.assistant, place: to, def: g.def, ...(from !== to ? { was: from } : {}), ...(g.from && g.from !== e.assistant ? { from: g.from } : {}) })),
  );
}

export const placeLabel = (p: McpPlace, project: string): string => (p === "user" ? "All projects" : p === "project" ? `Only ${project}` : `Only you, in ${project}`);

// ── The last reading ─────────────────────────────────────────────────────────────────────────────

interface McpStore {
  /** The project read for; "" with none open. */
  root?: string;
  list?: McpList;
  error?: string;
  checked?: McpChecked;
  checking: boolean;
  /** The servers' commands for Claude, as it last told them, by project; none: not told since the servers changed. */
  commands: Record<string, McpCommand[] | undefined>;
  asking: boolean;
  /** Starts the servers to ask their commands (the "/" list's row). What went wrong, if anything. */
  ask: (root: string) => Promise<string | undefined>;
  load: (root: string) => Promise<void>;
  check: () => Promise<void>;
  /** What went wrong, for each assistant it did. */
  save: (name: string, changes: McpChange[]) => Promise<string[]>;
  use: (name: string, use: boolean) => Promise<string | undefined>;
}

async function post<T>(sub: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/mcp/${sub}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Pervidere's server didn't answer (${res.status})`);
  return data;
}

let reading = 0;
export const useMcp = create<McpStore>((set, get) => ({
  checking: false,
  commands: {},
  asking: false,
  ask: async (root) => {
    if (get().asking) return undefined;
    set({ asking: true });
    try {
      const { commands } = await post<{ commands: McpCommand[] }>("commands", { path: root });
      set((s) => ({ commands: { ...s.commands, [root]: commands } }));
      return undefined;
    } catch (e) {
      return (e as Error).message;
    } finally {
      set({ asking: false });
    }
  },
  load: async (root) => {
    const n = ++reading;
    if (get().root !== root) set({ root, list: undefined, checked: undefined, error: undefined });
    try {
      const res = await fetch(`/api/mcp?path=${encodeURIComponent(root)}`);
      const data = (await res.json()) as McpList & { error?: string };
      if (n !== reading) return;
      if (!res.ok) set({ error: data.error ?? `Pervidere's server didn't answer (${res.status})` });
      else set({ list: data, error: undefined });
    } catch (e) {
      if (n === reading) set({ error: (e as Error).message });
    }
  },
  check: async () => {
    const root = get().root;
    if (root === undefined || get().checking) return;
    set({ checking: true });
    try {
      const checked = await post<McpChecked>("check", { path: root });
      if (get().root === root) set({ checked, error: undefined });
    } catch (e) {
      if (get().root === root) set({ error: (e as Error).message });
    } finally {
      set({ checking: false });
    }
    await get().load(get().root!);
  },
  save: async (name, changes) => {
    const root = get().root ?? "";
    try {
      const { results } = await post<McpSaved>("save", { path: root, name, changes });
      // what it was found to be before the change says nothing about it now
      const done = new Set(results.filter((r) => !r.error).map((r) => r.assistant));
      set((s) => ({ ...(s.checked ? { checked: { ...s.checked, results: s.checked.results.filter((r) => r.name !== name || !done.has(r.assistant)) } } : {}) }));
      if (changes.some((c) => c.assistant === "claude")) set((s) => ({ commands: { ...s.commands, [root]: undefined } }));
      return results.filter((r) => r.error).map((r) => `${nameOf(r.assistant)}: ${r.error}`);
    } catch (e) {
      return [(e as Error).message];
    } finally {
      await get().load(root);
    }
  },
  use: async (name, use) => {
    const root = get().root ?? "";
    try {
      await post("use", { path: root, name, use });
      set((s) => ({ commands: { ...s.commands, [root]: undefined } }));
    } catch (e) {
      return (e as Error).message;
    } finally {
      await get().load(root);
    }
    return undefined;
  },
}));

mcpHooks.commands = (root, commands) => useMcp.setState((s) => ({ commands: { ...s.commands, [root]: commands } }));

/** Whether Claude has a server here that may have commands: one to ask when they aren't known. */
export const claudeHasServers = (list: McpList | undefined): boolean => !!list?.servers.some((s) => s.entries.some((e) => e.assistant === "claude" && !e.off && (!e.use || e.use === "yes")));

/** Servers that came with the repository and wait for an answer (Claude starts without them). */
export const waiting = (list: McpList | undefined): { name: string; entry: McpEntry }[] => (list?.servers ?? []).flatMap((s) => s.entries.filter((e) => e.use === "ask").map((entry) => ({ name: s.name, entry })));
/** What a server runs or reaches, on one line. */
export const whatIs = (d: McpDef | undefined): string => (!d ? "" : d.type === "command" ? joinCommand(d) : (d.url ?? ""));
export const ENGINES = AGENT_ENGINES;
