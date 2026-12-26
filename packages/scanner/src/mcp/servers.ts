import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { AGENT_ENGINES, type AgentEngine, ENGINE_NAME, type McpAssistant, type McpChange, type McpChecked, type McpDef, type McpEntry, type McpList, type McpPlace, type McpSaved, type McpServer } from "@pervidere/schema";
import { findClaude } from "../agent.ts";
import { type Answer, projectRoot } from "../agentLibrary.ts";
import { findEngine } from "../engines.ts";
import { answer, answers, mcpJsonFiles } from "./approval.ts";
import { checkServers } from "./check.ts";
import { mcpCommands } from "./commands.ts";
import { Broken, changed, type Homes, parseText, type Place, placeOf, rewrite, serversIn, shown, textOf } from "./files.ts";
import { changesFor, differences, extraKeys, isRecord, masked, newName, parseDef, type Raw, readDef, unmasked, Unsupported } from "./format.ts";

/*
 * The MCP servers of Claude Code, Codex and Gemini CLI, read from their own files and changed there: the app
 * keeps nothing of its own (Bart, 2026-12-26). Both servers route /api/mcp here (`mcpRequest`): the list, save
 * (each assistant's change on its own), use (a server from the repository) and check (asks the assistants).
 */

export interface McpContext {
  home?: string;
  check?: typeof checkServers;
  commands?: typeof mcpCommands;
}
const homesOf = (ctx: McpContext): Homes => (ctx.home ? { home: ctx.home, plain: true } : { home: homedir() });
const PLACES: Record<AgentEngine, McpPlace[]> = { claude: ["user", "local", "project"], codex: ["user", "project"], gemini: ["user", "project"] };

const installed = async (e: AgentEngine) => !!(e === "claude" ? findClaude().claude : (await findEngine(e)).path);

function content(p: Place): Raw {
  return parseText(p, textOf(p.file) ?? "");
}

/** Codex: `trust_level` in its own file, for the folder or its repository. Gemini: the closest rule in trustedFolders.json, unless the question is turned off. */
function untrusted(e: AgentEngine, dir: string, h: Homes): boolean {
  try {
    const user = content(placeOf(e, "user", dir, h));
    const above = (d: string): string[] => (dirname(d) === d ? [d] : [d, ...above(dirname(d))]);
    if (e === "codex") {
      const known = isRecord(user.projects) ? user.projects : {};
      const repo = above(dir).find((d) => existsSync(join(d, ".git")));
      const rule = [dir, repo].map((d) => (d ? known[d] : undefined)).find(isRecord);
      return rule?.trust_level !== "trusted";
    }
    if (e === "gemini") {
      const security = isRecord(user.security) ? user.security : {};
      if (isRecord(security.folderTrust) && security.folderTrust.enabled === false) return false;
      const rules = parseText({ assistant: "gemini" }, textOf(join(dirname(placeOf(e, "user", dir, h).file), "trustedFolders.json")) ?? "");
      const hits = Object.entries(rules)
        .map(([path, rule]) => ({ path: rule === "TRUST_PARENT" ? dirname(path) : path, yes: rule === "TRUST_FOLDER" || rule === "TRUST_PARENT" }))
        .filter((r) => dir === r.path || dir.startsWith(r.path.endsWith(sep) ? r.path : r.path + sep))
        .sort((a, b) => b.path.length - a.path.length);
      return !hits[0]?.yes;
    }
  } catch {
    /* said as a broken file */
  }
  return false;
}

/** Everything the assistants have for a project. Values stay in the files (`masked`). */
export async function listServers(project: string | undefined, ctx: McpContext = {}): Promise<McpList> {
  const h = homesOf(ctx);
  // no project open: only what's for every project
  const dir = project ?? h.home;
  const rows = new Map<string, McpServer & { defs: (McpDef | undefined)[] }>();
  const assistants: McpAssistant[] = [];
  const say = answers(dir, h);
  for (const e of AGENT_ENGINES) {
    const broken: NonNullable<McpAssistant["broken"]> = [];
    const [user, project] = [placeOf(e, "user", dir, h), placeOf(e, "project", dir, h)];
    const places: (Place & { above?: boolean })[] = PLACES[e].filter((p) => project || p === "user").map((p) => placeOf(e, p, dir, h));
    if (e === "claude" && project) for (const file of mcpJsonFiles(dir).slice(1)) if (existsSync(file)) places.push({ ...project, file, above: true });
    for (const p of places) {
      let servers: Record<string, Raw>;
      try {
        servers = serversIn(p, content(p));
      } catch (err) {
        const b = err as Broken;
        if (!broken.some((x) => x.file === p.file)) broken.push({ place: p.place, file: p.file, shown: shown(p.file, dir, h.home), ...(b.line ? { line: b.line } : {}), message: b.message });
        continue;
      }
      for (const [name, raw] of Object.entries(servers)) {
        const key = `${p.place} ${name}`;
        const row = rows.get(key) ?? { name, place: p.place, entries: [], defs: [] };
        rows.set(key, row);
        // the closest .mcp.json counts
        if (p.above && row.entries.some((x) => x.assistant === e)) continue;
        let def: McpDef | undefined;
        let why: string | undefined;
        try {
          def = readDef(e, raw);
        } catch (err) {
          if (!(err instanceof Unsupported)) throw err;
          why = err.message;
        }
        const first = row.defs.find((d) => d);
        const differs = def && first ? differences(first, def) : [];
        row.defs.push(def);
        const entry: McpEntry = {
          assistant: e,
          place: p.place,
          file: p.file,
          shown: shown(p.file, dir, h.home),
          ...(def ? { def: masked(def) } : {}),
          ...(why ? { why } : {}),
          extra: extraKeys(e, raw),
          ...(raw.enabled === false ? { off: true } : {}),
          ...(p.above ? { above: true } : {}),
          ...(differs.length ? { differs } : {}),
          ...(e === "claude" && p.place === "project" ? { use: say(name) } : {}),
        };
        row.entries.push(entry);
      }
    }
    assistants.push({ assistant: e, installed: await installed(e), files: { user: shown(user.file, dir, h.home), project: shown(project.file, dir, h.home) }, ...(broken.length ? { broken } : {}), ...(project && untrusted(e, dir, h) ? { untrusted: true } : {}) });
  }
  const order: McpPlace[] = ["user", "project", "local"];
  return { assistants, servers: [...rows.values()].map((r) => ({ name: r.name, place: r.place, entries: r.entries })).sort((a, b) => order.indexOf(a.place) - order.indexOf(b.place) || a.name.localeCompare(b.name)) };
}

const defAt = (p: Place, name: string): McpDef | undefined => {
  try {
    const raw = serversIn(p, content(p))[name];
    return raw && readDef(p.assistant, raw);
  } catch {
    return undefined;
  }
};

async function change(dir: string, name: string, c: McpChange, h: Homes, from: readonly (McpDef | undefined)[]): Promise<void> {
  const e = c.assistant;
  const p = placeOf(e, c.place, dir, h);
  const said = (err: unknown) => (err instanceof Broken ? new Error(`${shown(p.file, dir, h.home)} can't be read${err.line ? ` (line ${err.line})` : ""}: nothing was written`) : err);
  try {
    if (!c.def) {
      await rewrite(p, (text) => {
        if (!Object.hasOwn(serversIn(p, parseText(p, text)), name)) throw new Error("It isn't there any more");
        return changed(p, text, name, null);
      });
      if (e === "claude" && c.place === "project") await answer(dir, name, undefined);
      return;
    }
    const old = c.was && c.was !== c.place ? placeOf(e, c.was, dir, h) : undefined;
    const theirs = c.from ? PLACES[c.from].map((x) => defAt(placeOf(c.from!, x, dir, h), name)) : [];
    const def = unmasked(c.def, [...theirs, ...(c.add ? [] : [defAt(old ?? p, name)]), ...from]);
    if (old) {
      const raw = serversIn(old, content(old))[name];
      if (!raw) throw new Error("It isn't there any more");
      const next: Raw = { ...raw, ...changesFor(e, raw, def) };
      await rewrite(p, (text) => {
        if (Object.hasOwn(serversIn(p, parseText(p, text)), name)) throw new Error(`${shown(p.file, dir, h.home)} already has a server named ${name}`);
        return changed(p, text, name, next);
      });
      await rewrite(old, (text) => changed(old, text, name, null));
    } else
      await rewrite(p, (text) => {
        const raw = serversIn(p, parseText(p, text))[name];
        if (c.add && raw) throw new Error(`${shown(p.file, dir, h.home)} already has a server named ${name}`);
        if (!c.add && !raw) throw new Error("It isn't there any more");
        return changed(p, text, name, changesFor(e, raw ?? {}, def));
      });
    // your own: you've just put it there. Moved away: the answer goes with it
    if (e === "claude" && c.place === "project" && (c.add || old)) await answer(dir, name, true);
    else if (e === "claude" && old?.place === "project") await answer(dir, name, undefined);
  } catch (err) {
    throw said(err);
  }
}

const fail = (status: number, error: string): Answer => ({ status, body: { error } });
const isPlace = (v: unknown): v is McpPlace => v === "user" || v === "project" || v === "local";

/** The changes a save asks for, checked; a string says what's wrong. */
export function parseSave(b: Raw): { name: string; changes: McpChange[] } | string {
  if (typeof b.name !== "string" || !b.name || b.name === "__proto__" || b.name.length > 200) return "The name is missing";
  if (!Array.isArray(b.changes) || !b.changes.length || b.changes.length > AGENT_ENGINES.length) return "Pick at least one assistant";
  const changes: McpChange[] = [];
  for (const c of b.changes as unknown[]) {
    if (!isRecord(c) || !AGENT_ENGINES.includes(c.assistant as AgentEngine) || !isPlace(c.place) || (c.was !== undefined && !isPlace(c.was))) return "Each change needs an assistant and a place";
    const e = c.assistant as AgentEngine;
    if (changes.some((x) => x.assistant === e)) return "One change for each assistant";
    if (e !== "claude" && (c.place === "local" || c.was === "local")) return `${ENGINE_NAME[e]} has no place for only you in one project`;
    let def: McpDef | undefined;
    if (c.def !== undefined) {
      const d = parseDef(c.def);
      if (typeof d === "string") return d;
      def = d;
      if (c.add === true && !newName(b.name)) return "Name: letters, digits, - and _, starting with a letter or digit";
    }
    changes.push({ assistant: e, place: c.place, ...(def ? { def } : {}), ...(c.was ? { was: c.was as McpPlace } : {}), ...(c.add === true ? { add: true } : {}), ...(AGENT_ENGINES.includes(c.from as AgentEngine) ? { from: c.from as AgentEngine } : {}) });
  }
  return { name: b.name, changes };
}

/** Each assistant's change on its own: one that can't be made doesn't stop the others. */
export async function saveServer(dir: string, name: string, changes: McpChange[], ctx: McpContext = {}): Promise<McpSaved> {
  const h = homesOf(ctx);
  // where a held-back value comes from when an assistant gets the server for the first time
  const from = AGENT_ENGINES.flatMap((e) => PLACES[e].map((p) => defAt(placeOf(e, p, dir, h), name)));
  const results: McpSaved["results"] = [];
  for (const c of changes) {
    try {
      await change(dir, name, c, h, from);
      results.push({ assistant: c.assistant });
    } catch (err) {
      results.push({ assistant: c.assistant, error: (err as Error).message });
    }
  }
  return { results };
}

export const MCP_BODY_MAX = 512 * 1024;
/** /api/mcp (GET ?path=), /save, /use, /check and /commands (POST, JSON): what both servers answer. */
export async function mcpRequest(sub: string, method: string | undefined, params: URLSearchParams, contentType: string, body: unknown, ctx: McpContext = {}): Promise<Answer> {
  if (sub === "" || sub === "/") {
    if (method !== "GET") return fail(405, "GET only");
    const path = params.get("path");
    const dir = path ? projectRoot(path) : undefined;
    return typeof dir === "object" ? dir : { status: 200, body: await listServers(dir, ctx) };
  }
  if (sub !== "/save" && sub !== "/use" && sub !== "/check" && sub !== "/commands") return fail(404, "not found");
  if (method !== "POST") return fail(405, "POST only");
  if (!contentType.startsWith("application/json")) return fail(415, "Content-Type must be application/json");
  if (!isRecord(body)) return fail(400, "Invalid JSON body");
  const dir = projectRoot(typeof body.path === "string" && body.path ? body.path : homesOf(ctx).home);
  if (typeof dir !== "string") return dir;
  if (sub === "/check") return { status: 200, body: (await (ctx.check ?? checkServers)(dir)) satisfies McpChecked };
  if (sub === "/commands") {
    try {
      return { status: 200, body: { commands: await (ctx.commands ?? mcpCommands)(dir) } };
    } catch (e) {
      return fail(502, `Claude Code couldn't say: ${(e as Error).message.slice(0, 200)}`);
    }
  }
  if (sub === "/use") {
    if (typeof body.name !== "string" || !body.name || typeof body.use !== "boolean") return fail(400, "name and use are required");
    try {
      await answer(dir, body.name, body.use);
    } catch (e) {
      return fail(400, e instanceof Broken ? `.claude/settings.local.json can't be read${e.line ? ` (line ${e.line})` : ""}: the answer wasn't kept` : (e as Error).message);
    }
    return { status: 200, body: { ok: true } };
  }
  const s = parseSave(body);
  if (typeof s === "object" && !body.path && s.changes.some((c) => c.place !== "user" || (c.was && c.was !== "user"))) return fail(400, "Open a project first");
  return typeof s === "string" ? fail(400, s) : { status: 200, body: await saveServer(dir, s.name, s.changes, ctx) };
}
