import { NOT_JSON, inManifest } from "@pervidere/schema/say";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants as fsc, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { AGENT_ENGINES, type AgentEngine } from "@pervidere/schema";
import { fakeNet, fakeNetOn, type FakeLogEntry } from "./fakeNet.ts";
import { PluginSecrets, secretValueError, selectStore } from "./keychain.ts";
import type { KeychainOwner } from "./keychainHandover.ts";
import { MEDIA, type MediaResult, NET, NET_STATUS, type NetCode, type NetDeps, NetError, NetLimiter, pluginFetch, pluginMedia, realResolve, realTransport } from "./pluginNet.ts";
import { allowedUrl, EXTENSION_RE, hasHiddenChar, fitsSlot, hostPatternError, LANGUAGE_ID_RE, PLUGIN_API_VERSION, PLUGIN_ICONS, PLUGIN_ID_RE, PLUGIN_ITEM_ID_RE, PLUGIN_PERMISSIONS, PLUGIN_SOURCE_FIELD_TYPES, PLUGIN_SOURCE_LIMITS, PLUGIN_VIEW_CONTAINERS, type PluginViewContainer, linkHostsOf, type PluginFile, type PluginIcon, type PluginInfo, type PluginList, type PluginManifest, type PluginPermission, type PluginSourceField, SECRET_ID_RE, SLOT_MESSAGE_KEYS, siteHostOf, slotOf, USERNAME_MESSAGE_KEYS, usernameError } from "@pervidere/schema/plugins";
import { type PanelSource, pluginPanelSources } from "@pervidere/schema/panels";

/*
 * Plugins on disk: `<plugins>/<id>/plugin.json` and the files it names. Both servers route
 * /api/plugins* to `pluginsRequest` (thin handlers; the rules are here). Read rules (spec §3.6, A14):
 * the folder is realpath'ed; a plugin folder is a real directory named like its id; any link
 * anywhere inside makes it invalid and nothing in it is read; every named file is a plain relative
 * path that lstat's as a regular file inside the plugin's real folder; caps on counts and sizes.
 * Plugin code is only ever returned as text (`/code`): it runs in the viewer's sandbox, never here.
 */

export const PLUGINS_MAX = 50;
export const FILES_MAX = 200;
export const PLUGIN_BYTES_MAX = 4 * 1024 * 1024;
export const FILE_MAX = 256 * 1024;
/** POST bodies (A15): read capped by the servers before parsing. */
export const PLUGINS_BODY_MAX = 2 * 1024 * 1024;
const DEPTH_MAX = 4;

/** The plugins folder: PERVIDERE_PLUGINS_DIR, else `<data>/plugins` (data = the folder beside the snapshots). */
export const pluginsDirFor = (dataDir: string, env: string | undefined = process.env.PERVIDERE_PLUGINS_DIR) => (env ? env : join(dataDir, "plugins"));

/**
 * The built-in plugins folder (the app's own plugins: Linear, Jira): the server's flag
 * (`--builtin-plugins`, the desktop app's resources), else PERVIDERE_BUILTIN_PLUGINS_DIR (set but empty:
 * none), else `fallback` (from source: the repo's `plugins/`). Read only: listed with `builtin`,
 * never written or removed; a user-folder plugin with the same id overrides it (`overridesBuiltin`).
 */
export function builtinPluginsDirFor(flag: string | undefined, fallback: string | undefined, env: string | undefined = process.env.PERVIDERE_BUILTIN_PLUGINS_DIR): string | undefined {
  if (flag) return flag;
  if (env !== undefined) return env || undefined;
  return fallback && existsSync(fallback) ? fallback : undefined;
}

/** Names a plugin can't take: the palette's own prefixes (A18), case ignored. */
export const RESERVED_NAMES = ["view", "preferences", "code", "plugins", "search", "compare", "claude", "codex", "gemini", "run script", "switch project", "close project", "react app explorer", "pervidere"];

const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
/** A path the manifest names: relative, `/`-separated, no `..`, no backslash, no leading dot segment. */
export const isSafeRelPath = (p: unknown): p is string => typeof p === "string" && p.length <= 200 && !p.includes("\\") && !p.startsWith("/") && !p.includes("\0") && p.split("/").every((s) => s !== "" && s !== "." && s !== ".." && !s.startsWith("."));

/** A source field's id: a word a panel's recipe names it by. */
const SOURCE_FIELD_RE = /^[a-z][a-zA-Z0-9]{0,29}$/;
const str = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\r\n]/.test(v);
/** The key dialog's text (labels, placeholders, messages): one line, and nothing that hides or reorders itself (re-check 1). */
const shown = (v: unknown, max: number): v is string => str(v, max) && !hasHiddenChar(v);
/** A hint in the key dialog: optional, up to `max`, nothing hidden (no line breaks either: a hint is one paragraph). */
const badHint = (v: unknown, max = 200) => v !== undefined && (typeof v !== "string" || v.length > max || hasHiddenChar(v));

/** Checks a parsed plugin.json against the rules of spec §7.1. `builtin`: it comes with the app, so it may be an assistant. */
export function validateManifest(v: unknown, folder: string, builtin = false): { manifest?: PluginManifest; errors: string[]; warnings: string[]; incompatible?: boolean } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!v || typeof v !== "object" || Array.isArray(v)) return { errors: ["plugin.json isn't an object"], warnings };
  const o = v as Record<string, unknown>;
  const engineId = AGENT_ENGINES.includes(o.id as AgentEngine);
  const isAssistant = builtin && engineId;
  const known = new Set(["$schema", "id", "name", "version", "apiVersion", "description", "author", "main", "permissions", "contributes", "network", "links", "secrets"]);
  for (const k of Object.keys(o)) if (!known.has(k)) warnings.push(`Unknown key "${k}" ignored`);
  if (typeof o.id !== "string" || !PLUGIN_ID_RE.test(o.id)) errors.push(`The id ${JSON.stringify(o.id ?? null).slice(0, 70)} isn't a valid plugin id (lowercase letters, digits, dashes)`);
  else if (o.id !== folder) errors.push(`The id "${o.id}" doesn't match its folder "${folder}"`);
  else if (engineId && !builtin) errors.push(`The id "${o.id}" is one of the app's own assistants`);
  if (!str(o.name, 60)) errors.push("name is required (one line, up to 60 characters)");
  else if (!isAssistant && RESERVED_NAMES.includes(o.name.trim().toLowerCase())) errors.push(`The name "${o.name}" is reserved by the app`);
  else if (o.name.includes(":")) errors.push("name can't contain a colon (the palette shows it as <name>: <command>)");
  if (typeof o.version !== "string" || !SEMVER.test(o.version)) errors.push("version must look like 1.2.3");
  if (typeof o.apiVersion !== "number" || !Number.isInteger(o.apiVersion) || o.apiVersion < 1) errors.push(inManifest("apiVersion", "a whole number from 1"));
  if (o.description !== undefined && (typeof o.description !== "string" || o.description.length > 200)) errors.push(inManifest("description", "text up to 200 characters"));
  if (o.author !== undefined && !str(o.author, 80)) errors.push(inManifest("author", "one line up to 80 characters"));
  if (o.main !== undefined && (!isSafeRelPath(o.main) || !o.main.endsWith(".js"))) errors.push(inManifest("main", "a relative path to a .js file inside the plugin"));
  const perms = o.permissions;
  if (perms !== undefined) {
    if (!Array.isArray(perms)) errors.push(inManifest("permissions", "a list"));
    else {
      if (o.main === undefined && perms.length) errors.push("permissions need main (code)");
      for (const p of perms) if (!PLUGIN_PERMISSIONS.includes(p as PluginPermission)) errors.push(`Unknown permission ${JSON.stringify(p).slice(0, 40)}`);
    }
  }
  const asked = (p: PluginPermission) => Array.isArray(perms) && perms.includes(p);
  validateNet(o, asked, errors);
  const c = o.contributes;
  const ids = new Set<string>();
  const list = (key: string, max: number): Record<string, unknown>[] => {
    const raw = (c as Record<string, unknown>)[key];
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) return (errors.push(inManifest(`contributes.${key}`, `a list`)), []);
    if (raw.length > max) errors.push(`contributes.${key}: at most ${max}`);
    return raw.slice(0, max).filter((x, i) => (x && typeof x === "object" && !Array.isArray(x)) || (errors.push(`contributes.${key}[${i}] isn't an object`), false)) as Record<string, unknown>[];
  };
  const itemId = (kind: string, id: unknown) => {
    if (typeof id !== "string" || !PLUGIN_ITEM_ID_RE.test(id)) return (errors.push(`A ${kind} id ${JSON.stringify(id ?? null).slice(0, 70)} isn't valid`), false);
    if (ids.has(`${kind}:${id}`)) return (errors.push(`The ${kind} id "${id}" is declared twice`), false);
    ids.add(`${kind}:${id}`);
    return true;
  };
  const path = (what: string, p: unknown) => isSafeRelPath(p) || (errors.push(`${what}: ${JSON.stringify(p ?? null).slice(0, 80)} is outside the plugin's folder (paths are relative, inside it)`), false);
  if (c !== undefined) {
    if (!c || typeof c !== "object" || Array.isArray(c)) errors.push(inManifest("contributes", "an object"));
    else {
      const knownC = new Set(["themes", "languages", "snippets", "commands", "menus", "statusItems", "views", "sources", "assistant"]);
      for (const k of Object.keys(c)) if (!knownC.has(k)) warnings.push(`Unknown contribution "${k}" ignored`);
      const assistant = (c as Record<string, unknown>).assistant;
      if (assistant !== undefined) {
        if (!isAssistant) errors.push("contributes.assistant is only for the app's own assistants");
        else if (!assistant || (assistant as { engine?: unknown }).engine !== o.id) errors.push(inManifest("contributes.assistant: engine", "the plugin's id"));
      }
      for (const t of list("themes", 20)) {
        itemId("theme", t.id);
        if (t.label !== undefined && !str(t.label, 40)) errors.push(inManifest(`Theme ${String(t.id)}: label`, `one line up to 40 characters`));
        path(`Theme ${String(t.id)}`, t.path);
      }
      for (const l of list("languages", 10)) {
        if (typeof l.id !== "string" || !LANGUAGE_ID_RE.test(l.id)) errors.push(`A language id ${JSON.stringify(l.id ?? null).slice(0, 40)} isn't valid`);
        else if (["script", "json", "yaml", "css", "scss", "less"].includes(l.id)) errors.push(`The language id "${l.id}" is built in`);
        if (!str(l.label, 40)) errors.push(`Language ${String(l.id)}: label is required (up to 40 characters)`);
        if (!Array.isArray(l.extensions) || !l.extensions.length || l.extensions.length > 10 || !l.extensions.every((e) => typeof e === "string" && EXTENSION_RE.test(e))) errors.push(inManifest(`Language ${String(l.id)}: extensions`, `1–10 like ".graphql"`));
        path(`Language ${String(l.id)}`, l.grammar);
        if (l.sample !== undefined && (typeof l.sample !== "string" || l.sample.length > 2000)) errors.push(inManifest(`Language ${String(l.id)}: sample`, `text up to 2,000 characters`));
      }
      for (const s of list("snippets", 10)) {
        if (typeof s.language !== "string") errors.push("A snippets entry needs a language");
        path("Snippets", s.path);
      }
      const commands = list("commands", 50);
      if (commands.length && o.main === undefined) errors.push("commands need main (code)");
      for (const cmd of commands) {
        itemId("command", cmd.id);
        if (!str(cmd.title, 60)) errors.push(`Command ${String(cmd.id)}: title is required (up to 60 characters)`);
        if (cmd.icon !== undefined && !PLUGIN_ICONS.includes(cmd.icon as PluginIcon)) errors.push(`Command ${String(cmd.id)}: the icon ${JSON.stringify(cmd.icon).slice(0, 30)} isn't one of the app's icons`);
      }
      const declared = (id: unknown) => typeof id === "string" && ids.has(`command:${id}`);
      const menus = (c as Record<string, unknown>).menus;
      if (menus !== undefined) {
        if (!menus || typeof menus !== "object" || Array.isArray(menus)) errors.push(inManifest("contributes.menus", "an object"));
        else {
          for (const k of Object.keys(menus)) if (k !== "editor/context") warnings.push(`Unknown menu "${k}" ignored`);
          const entries = (menus as Record<string, unknown>)["editor/context"];
          if (entries !== undefined) {
            if (!Array.isArray(entries) || entries.length > 10) errors.push('menus["editor/context"] must be a list of at most 10');
            else
              for (const m of entries as Record<string, unknown>[]) {
                if (!m || !declared(m.command)) errors.push(`A menu entry names a command that isn't declared: ${JSON.stringify(m?.command ?? null).slice(0, 40)}`);
                else if (m.languages !== undefined && (!Array.isArray(m.languages) || !m.languages.every((x) => typeof x === "string" && LANGUAGE_ID_RE.test(x)))) errors.push(inManifest(`Menu entry ${String(m.command)}: languages`, `language ids`));
              }
          }
        }
      }
      for (const s of list("statusItems", 3)) {
        itemId("status item", s.id);
        if (s.command !== undefined && !declared(s.command)) errors.push(`Status item ${String(s.id)} names a command that isn't declared`);
      }
      const views = list("views", 2);
      if (views.length && o.main === undefined) errors.push("views need main (code)");
      let tabsView: string | undefined;
      for (const v of views) {
        itemId("view", v.id);
        if (!str(v.title, 30)) errors.push(`View ${String(v.id)}: title is required (one line, up to 30 characters)`);
        if (!PLUGIN_ICONS.includes(v.icon as PluginIcon)) errors.push(`View ${String(v.id)}: the icon ${JSON.stringify(v.icon ?? null).slice(0, 30)} isn't one of the app's icons`);
        if (v.toolbar !== undefined && (!Array.isArray(v.toolbar) || v.toolbar.length > 3 || !v.toolbar.every(declared))) errors.push(`View ${String(v.id)}: toolbar must list at most 3 declared commands`);
        if (v.tabs !== undefined && typeof v.tabs !== "boolean") errors.push(inManifest(`View ${String(v.id)}: tabs`, `true or false`));
        // API v3: the container it starts in; older plugins (and a workspace view) stay in the left sidebar
        if (v.container !== undefined) {
          if (!PLUGIN_VIEW_CONTAINERS.includes(v.container as PluginViewContainer)) errors.push(inManifest(`View ${String(v.id)}: container`, `"left", "right" or "bottom"`));
          else if (typeof o.apiVersion === "number" && o.apiVersion < 3) {
            warnings.push(`View ${String(v.id)}: container needs apiVersion 3, so it starts in the left sidebar`);
            delete v.container;
          } else if (v.tabs === true) {
            warnings.push(`View ${String(v.id)}: a view with tabs is a workspace and stays in the activity bar, so container is ignored`);
            delete v.container;
          }
        }
        // API v4: a search box above the filters
        if (v.search !== undefined) {
          if (!str(v.search, 60)) errors.push(inManifest(`View ${String(v.id)}: search`, `the box's placeholder (one line, up to 60 characters)`));
          else if (typeof o.apiVersion === "number" && o.apiVersion < 4) {
            warnings.push(`View ${String(v.id)}: search needs apiVersion 4, so it has no search box`);
            delete v.search;
          }
        }
        if (v.tabs === true) {
          if (tabsView) {
            warnings.push(`View ${String(v.id)}: only one view per plugin can use tabs (${tabsView} does), so tabs is ignored`);
            delete v.tabs;
          } else tabsView = String(v.id);
        }
      }
      // API v5: lists the user's custom panels can read (schema/src/panels.ts); an older plugin's are left out
      const sources = list("sources", PLUGIN_SOURCE_LIMITS.sources);
      if (sources.length && o.main === undefined) errors.push("sources need main (code)");
      if (sources.length && typeof o.apiVersion === "number" && o.apiVersion < 5) {
        warnings.push("sources need apiVersion 5, so custom panels can't read them");
        delete (c as Record<string, unknown>).sources;
      } else
        for (const s of sources) {
          if (!itemId("source", s.id)) continue;
          const at = `Source ${String(s.id)}`;
          if (!str(s.title, PLUGIN_SOURCE_LIMITS.title)) errors.push(`${at}: title is required (one line, up to ${PLUGIN_SOURCE_LIMITS.title} characters)`);
          if (!str(s.says, PLUGIN_SOURCE_LIMITS.says)) errors.push(`${at}: says is required (what it lists, one line, up to ${PLUGIN_SOURCE_LIMITS.says} characters)`);
          for (const k of Object.keys(s)) if (!["id", "title", "says", "fields", "row", "sort", "view"].includes(k)) warnings.push(`${at}: unknown key "${k.slice(0, 40)}" ignored`);
          const fields = new Map<string, string>();
          if (!Array.isArray(s.fields) || !s.fields.length || s.fields.length > PLUGIN_SOURCE_LIMITS.fields) errors.push(inManifest(`${at}: fields`, `a list of 1 to ${PLUGIN_SOURCE_LIMITS.fields} fields`));
          else
            for (const f of s.fields as Record<string, unknown>[]) {
              const fid = f && typeof f === "object" ? f.id : undefined;
              if (typeof fid !== "string" || !SOURCE_FIELD_RE.test(fid) || fields.has(fid)) {
                errors.push(`${at}: a field id ${JSON.stringify(fid ?? null).slice(0, 40)} isn't valid (a lowercase word, each once)`);
                continue;
              }
              fields.set(fid, String(f.type));
              if (!str(f.label, PLUGIN_SOURCE_LIMITS.label)) errors.push(`${at}, field ${fid}: label is required (up to ${PLUGIN_SOURCE_LIMITS.label} characters)`);
              if (!PLUGIN_SOURCE_FIELD_TYPES.includes(f.type as PluginSourceField["type"])) errors.push(inManifest(`${at}, field ${fid}: type`, PLUGIN_SOURCE_FIELD_TYPES.join(", ")));
              if (f.says !== undefined && !str(f.says, PLUGIN_SOURCE_LIMITS.says)) errors.push(inManifest(`${at}, field ${fid}: says`, `one line up to ${PLUGIN_SOURCE_LIMITS.says} characters`));
              const choices = f.choices;
              if (f.type === "choice" ? !(Array.isArray(choices) && choices.length && choices.length <= PLUGIN_SOURCE_LIMITS.choices && choices.every((x) => str(x, 40)) && new Set(choices).size === choices.length) : choices !== undefined)
                errors.push(inManifest(`${at}, field ${fid}: choices`, f.type === "choice" ? `1 to ${PLUGIN_SOURCE_LIMITS.choices} different words` : `left out (only a choice field has them)`));
            }
          const row = s.row as Record<string, unknown> | undefined;
          if (!row || typeof row !== "object" || Array.isArray(row) || !fields.has(String(row.label)) || !["label", "kicker", "status", "tail"].every((k) => row[k] === undefined || (typeof row[k] === "string" && fields.has(row[k] as string))) || Object.keys(row).some((k) => !["label", "kicker", "status", "tail"].includes(k)))
            errors.push(inManifest(`${at}: row`, `{"label": a field, and optionally "kicker", "status", "tail": fields}`));
          const sort = s.sort as Record<string, unknown> | undefined;
          if (sort !== undefined && (!sort || typeof sort !== "object" || !fields.has(String(sort.by)) || (sort.desc !== undefined && typeof sort.desc !== "boolean") || Object.keys(sort).some((k) => k !== "by" && k !== "desc"))) errors.push(inManifest(`${at}: sort`, `{"by": a field, "desc": true or false}`));
          if (s.view !== undefined && !views.some((v) => v.id === s.view && v.tabs === true)) errors.push(`${at}: view names a view that isn't declared with "tabs": true`);
        }
    }
  }
  if (errors.length) return { errors, warnings };
  return { manifest: o as unknown as PluginManifest, errors, warnings, ...(typeof o.apiVersion === "number" && o.apiVersion > PLUGIN_API_VERSION ? { incompatible: true } : {}) };
}

const SECRET_HEADER = /^X-[A-Za-z0-9-]{1,40}$/;
const PRINTABLE = /^[\x20-\x7e]*$/;

/** `network`, `links` and `secrets` (spec §7.1 with A1, A2, A4): exact hosts, each secret's hosts within the network's. */
function validateNet(o: Record<string, unknown>, asked: (p: PluginPermission) => boolean, errors: string[]) {
  const hostList = (what: string, raw: unknown): string[] => {
    if (!Array.isArray(raw) || !raw.length) return (errors.push(`${what} must list 1–8 host names`), []);
    if (raw.length > 8) errors.push(`${what}: at most 8 hosts`);
    const out: string[] = [];
    for (const h of raw.slice(0, 8)) {
      const e = hostPatternError(h);
      if (e) errors.push(`${what}: ${e}`);
      else out.push(h as string);
    }
    return out;
  };
  let hosts: string[] = [];
  const slots = new Map<string, unknown>();
  if (o.network !== undefined) {
    const n = o.network as { hosts?: unknown; userHosts?: unknown } | null;
    if (!n || typeof n !== "object" || Array.isArray(n)) errors.push(inManifest("network", "an object with hosts"));
    else {
      if (n.hosts === undefined && n.userHosts === undefined) errors.push("network needs hosts or userHosts");
      if (n.hosts !== undefined) hosts = hostList("network.hosts", n.hosts);
      if (n.userHosts !== undefined) validateSlots(n.userHosts, slots, errors);
    }
    if (!asked("network")) errors.push("network.hosts needs the network permission");
  } else if (asked("network")) errors.push("The network permission needs network.hosts");
  if (o.links !== undefined) hostList("links", o.links);
  if (o.secrets === undefined) {
    if (asked("secrets")) errors.push("The secrets permission needs secrets declared");
    return;
  }
  if (!Array.isArray(o.secrets)) return void errors.push(inManifest("secrets", "a list"));
  if (!asked("secrets")) errors.push("secrets need the secrets permission");
  if (!asked("network")) errors.push("secrets need the network permission");
  if (o.secrets.length > 4) errors.push("secrets: at most 4");
  const seen = new Set<string>();
  for (const raw of o.secrets.slice(0, 4)) {
    const s = raw as Record<string, unknown> | null;
    if (!s || typeof s !== "object" || Array.isArray(s)) {
      errors.push("A secrets entry isn't an object");
      continue;
    }
    const id = typeof s.id === "string" ? s.id : "";
    if (!SECRET_ID_RE.test(id)) errors.push(`A secret id ${JSON.stringify(s.id ?? null).slice(0, 40)} isn't valid (lowercase letters, digits, dashes; no / or .)`);
    else if (seen.has(id)) errors.push(`The secret id "${id}" is declared twice`);
    seen.add(id);
    if (!shown(s.label, 40)) errors.push(`Secret ${id}: label is required (one line, up to 40 characters)`);
    if (badHint(s.hint)) errors.push(inManifest(`Secret ${id}: hint`, `text up to 200 characters`));
    if (s.helpUrl !== undefined && (typeof s.helpUrl !== "string" || s.helpUrl.length > 200 || !/^https:\/\//.test(s.helpUrl))) errors.push(inManifest(`Secret ${id}: helpUrl`, `an https URL up to 200 characters`));
    if (s.hosts !== undefined && s.userHost !== undefined) errors.push(`Secret ${id}: give hosts or userHost, not both`);
    else if (s.userHost !== undefined) {
      if (typeof s.userHost !== "string" || !slots.has(s.userHost)) errors.push(`Secret ${id}: ${JSON.stringify(s.userHost).slice(0, 40)} isn't one of network.userHosts`);
    } else for (const h of hostList(`Secret ${id}: hosts`, s.hosts)) if (!hosts.includes(h)) errors.push(`Secret ${id}: ${h} isn't one of network.hosts`);
    if (typeof s.header !== "string" || (s.header !== "Authorization" && !SECRET_HEADER.test(s.header))) errors.push(inManifest(`Secret ${id}: header`, `Authorization or X-…`));
    if (s.format !== undefined && s.scheme !== undefined) errors.push(`Secret ${id}: format and scheme can't both be set`);
    else if (s.format !== undefined && (typeof s.format !== "string" || s.format.length > 40 || !PRINTABLE.test(s.format) || s.format.split("{secret}").length !== 2)) errors.push(inManifest(`Secret ${id}: format`, `up to 40 printable characters with {secret} once`));
    if (s.scheme !== undefined) {
      if (s.scheme !== "basic") errors.push(inManifest(`Secret ${id}: scheme`, `"basic"`));
      else if (s.header !== "Authorization" || s.username === undefined) errors.push(`Secret ${id}: scheme basic needs the Authorization header and a username`);
    }
    if (s.username !== undefined) {
      const u = s.username as { label?: unknown; hint?: unknown; messages?: unknown } | null;
      if (s.scheme !== "basic") errors.push(`Secret ${id}: username needs scheme basic`);
      if (!u || typeof u !== "object" || Array.isArray(u) || !shown(u.label, 40)) errors.push(`Secret ${id}: username needs a label (one line, up to 40 characters)`);
      else {
        if (badHint(u.hint)) errors.push(inManifest(`Secret ${id}: username hint`, `text up to 200 characters`));
        validateMessages(u.messages, USERNAME_MESSAGE_KEYS, `Secret ${id}: username messages`, errors);
      }
    }
  }
}

/** `network.userHosts` (Jira spec §6.1): exactly one slot for now, with 1–2 suffixes like `.example.com`. */
function validateSlots(raw: unknown, slots: Map<string, unknown>, errors: string[]) {
  if (!Array.isArray(raw) || raw.length !== 1) return void errors.push("userHosts: one entry for now");
  for (const x of raw) {
    const s = x as Record<string, unknown> | null;
    if (!s || typeof s !== "object" || Array.isArray(s)) {
      errors.push("A userHosts entry isn't an object");
      continue;
    }
    const id = typeof s.id === "string" ? s.id : "";
    if (!SECRET_ID_RE.test(id) || slots.has(id)) {
      errors.push(`A host slot id ${JSON.stringify(s.id ?? null).slice(0, 40)} isn't valid`);
      continue;
    }
    slots.set(id, s);
    if (!shown(s.label, 40)) errors.push(`Host slot ${id}: label is required`);
    const sx = s.suffixes;
    if (!Array.isArray(sx) || !sx.length || sx.length > 2 || !sx.every((v) => typeof v === "string" && v.startsWith(".") && hostPatternError(v.slice(1)) === undefined)) errors.push(inManifest(`Host slot ${id}: suffixes`, `like .example.com`));
    if (s.placeholder !== undefined && !shown(s.placeholder, 60)) errors.push(inManifest(`Host slot ${id}: placeholder`, `one line up to 60 characters`));
    if (badHint(s.hint)) errors.push(inManifest(`Host slot ${id}: hint`, `text up to 200 characters`));
    validateMessages(s.messages, SLOT_MESSAGE_KEYS, `Host slot ${id}: messages`, errors);
  }
}

/** A plugin's own validation sentences (slot / username `messages`): known keys, one line each, no control characters. */
function validateMessages(raw: unknown, keys: readonly string[], what: string, errors: string[]) {
  if (raw === undefined) return;
  const o = raw as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || Array.isArray(o) || Object.keys(o).some((k) => !keys.includes(k))) return void errors.push(inManifest(`${what}`, `an object of ${keys.join(", ")}`));
  for (const [k, v] of Object.entries(o)) if (!shown(v, 160)) errors.push(inManifest(`${what}.${k}`, `one line up to 160 characters`));
}

/** A plugin folder's files (A14): lstat walk, links refused, dot entries skipped, depth and size caps. */
function walk(root: string): { files: string[]; error?: string } {
  const files: string[] = [];
  let bytes = 0;
  const go = (dir: string, rel: string, depth: number): string | undefined => {
    if (depth > DEPTH_MAX) return "Folders nested too deep (at most 4)";
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith(".")) continue;
      const full = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = lstatSync(full);
      if (st.isSymbolicLink()) return "The plugin contains a link: refused";
      if (st.isDirectory()) {
        const e = go(full, r, depth + 1);
        if (e) return e;
      } else if (st.isFile()) {
        files.push(r);
        bytes += st.size;
        if (files.length > FILES_MAX) return `Too many files (at most ${FILES_MAX})`;
        if (bytes > PLUGIN_BYTES_MAX) return "Too large (at most 4 MB)";
      } else return `${r} isn't a regular file`;
    }
    return undefined;
  };
  const error = go(root, "", 1);
  return { files, error };
}

/** Every file's bytes, read once: what the integrity is computed from and what is returned (A14). */
const readAll = (root: string, files: string[]): Map<string, Buffer> => new Map(files.map((f) => [f, readFileSync(join(root, f))]));

/** sha256 over the folder's files, in sorted order: each relative path, a NUL, its bytes. */
function integrityOfBytes(bytes: Map<string, Buffer>): string {
  const h = createHash("sha256");
  for (const f of [...bytes.keys()].sort()) {
    h.update(f);
    h.update("\0");
    h.update(bytes.get(f)!);
    h.update("\0");
  }
  return h.digest("hex");
}

export const integrityOf = (root: string, files?: string[]): string => integrityOfBytes(readAll(root, files ?? walk(root).files));

/** A file the manifest names, checked under the rules (§3.6): its text from the bytes already read, or why not. */
function readNamed(root: string, p: string, bytes: Map<string, Buffer>): { text: string } | { error: string } {
  if (!isSafeRelPath(p)) return { error: `${p} is outside the plugin's folder` };
  const full = join(root, p);
  let st;
  try {
    st = lstatSync(full);
  } catch {
    return { error: `${p} is missing` };
  }
  if (!st.isFile()) return { error: `${p} isn't a regular file` };
  let real: string;
  try {
    real = realpathSync(full);
  } catch {
    return { error: `${p} is missing` };
  }
  if (!real.startsWith(root + sep)) return { error: `${p} is outside the plugin's folder` };
  const b = bytes.get(p);
  if (!b) return { error: `${p} is missing` };
  if (Math.max(st.size, b.length) > FILE_MAX) return { error: `${p} is too large (at most 256 KB)` };
  return { text: b.toString("utf8") };
}

/** One plugin folder, read and checked; `code` also returns main's text, from the same read as the integrity. */
function readOne(dir: string, id: string, code = false, builtin = false): PluginInfo & { code?: string } {
  const info: PluginInfo & { code?: string } = { id, errors: [], warnings: [], hasCode: false, integrity: "", files: [] };
  const fail = (e: string) => (info.errors.push(e), info);
  const full = join(dir, id);
  const st = lstatSync(full);
  if (st.isSymbolicLink()) return fail("The plugin folder is a link: refused");
  if (!PLUGIN_ID_RE.test(id)) return fail(`The folder name "${id}" isn't a valid plugin id (lowercase letters, digits, dashes)`);
  let root: string;
  try {
    root = realpathSync(full);
  } catch {
    return fail("Couldn't read the folder");
  }
  const w = walk(root);
  if (w.error) return fail(w.error);
  const bytes = readAll(root, w.files);
  info.integrity = integrityOfBytes(bytes);
  if (!w.files.includes("plugin.json")) return fail("It has no plugin.json");
  const mf = readNamed(root, "plugin.json", bytes);
  if ("error" in mf) return fail(mf.error);
  let parsed: unknown;
  try {
    parsed = JSON.parse(mf.text);
  } catch {
    // (the engine's own message differs between Bun and Node: the two servers answer alike)
    return fail("plugin.json isn't JSON");
  }
  const v = validateManifest(parsed, id, builtin);
  info.warnings.push(...v.warnings);
  if (!v.manifest) return (info.errors.push(...v.errors), info);
  const m = v.manifest;
  info.manifest = m;
  if (v.incompatible) info.incompatible = true;
  info.hasCode = m.main !== undefined;
  const named = [...(m.contributes?.themes ?? []).map((t) => t.path), ...(m.contributes?.languages ?? []).map((l) => l.grammar), ...(m.contributes?.snippets ?? []).map((s) => s.path)];
  const files: PluginFile[] = [];
  for (const p of [...new Set(named)]) {
    const r = readNamed(root, p, bytes);
    if ("error" in r) info.errors.push(r.error);
    else files.push({ path: p, text: r.text });
  }
  if (m.main) {
    const r = readNamed(root, m.main, bytes);
    if ("error" in r) info.errors.push(r.error);
    else if (code) info.code = r.text;
  }
  if (!info.errors.length) info.files = files;
  return info;
}

/** A plugins folder's entries, read and checked (names sorted; at most `max`). */
function readFolder(dir: string, max: number, builtin = false): { real?: string; plugins: PluginInfo[]; truncated?: boolean } {
  if (!existsSync(dir)) return { plugins: [] };
  const real = realpathSync(dir);
  const names = readdirSync(real)
    .filter((n) => !n.startsWith("."))
    .filter((n) => {
      try {
        const st = lstatSync(join(real, n));
        return st.isDirectory() || st.isSymbolicLink();
      } catch {
        return false; // removed since readdir
      }
    })
    .sort();
  const plugins: PluginInfo[] = [];
  for (const n of names.slice(0, max)) {
    try {
      plugins.push(readOne(real, n, false, builtin));
    } catch (e) {
      plugins.push({ id: n, errors: [`Couldn't read it: ${(e as Error).message.slice(0, 120)}`], warnings: [], hasCode: false, integrity: "", files: [] });
    }
  }
  return { real, plugins, ...(names.length > max ? { truncated: true } : {}) };
}

const realOrSelf = (d: string) => {
  try {
    return realpathSync(d);
  } catch {
    return d;
  }
};
/** The built-in folder, unless it is the user folder itself (then its plugins are the built-in ones, and there are no user ones). */
const builtinOf = (dir: string, builtinDir: string | undefined): { builtin?: string; same: boolean } => (builtinDir ? { builtin: builtinDir, same: realOrSelf(builtinDir) === realOrSelf(dir) } : { same: false });

/**
 * The plugins folder's listing, merged with the built-in folder's (when given): a built-in plugin is
 * listed with `builtin: true`, unless the user folder has a folder with its id, which wins (listed
 * with `overridesBuiltin: true`). A missing folder is an empty list (and is not created). Sorted by id.
 */
export function readPlugins(dir: string, builtinDir?: string): PluginList {
  const { builtin, same } = builtinOf(dir, builtinDir);
  const out: PluginList = { dir, apiVersion: PLUGIN_API_VERSION, plugins: [] };
  const user = same ? { plugins: [] } : readFolder(dir, PLUGINS_MAX);
  if (user.truncated) out.truncated = true;
  out.plugins = user.plugins;
  if (!builtin) return out;
  out.builtinDir = builtin;
  const own = new Map(user.plugins.map((p) => [p.id, p]));
  for (const b of readFolder(builtin, PLUGINS_MAX, true).plugins) {
    const o = own.get(b.id);
    // the app's assistants are the app's own: a folder with that id can't take their place
    if (o && b.manifest?.contributes?.assistant) out.plugins[out.plugins.indexOf(o)] = { ...b, builtin: true, warnings: [...b.warnings, `A folder named "${b.id}" in your plugins folder is ignored: the id is the app's own`] };
    else if (o) o.overridesBuiltin = true;
    else out.plugins.push({ ...b, builtin: true });
  }
  out.plugins.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

let sourcesAt: { key: string; at: number; list: PanelSource[] } | undefined;
/**
 * The data sources the installed plugins declare, as the custom panels' catalogue lists them (API v5). A
 * plugin whose manifest has errors, or that is too new for this app, has none. Read again after 5 s.
 */
export function pluginSourcesOf(dir: string, builtinDir?: string, now = Date.now()): PanelSource[] {
  const key = `${dir}\n${builtinDir ?? ""}`;
  if (sourcesAt?.key === key && now - sourcesAt.at < 5000) return sourcesAt.list;
  const list = pluginPanelSources(readPlugins(dir, builtinDir).plugins.filter((p) => !!p.manifest && !p.errors.length && !p.incompatible));
  sourcesAt = { key, at: now, list };
  return list;
}

/**
 * Where plugin `id` is read from: the user folder when it has a folder (or link) of that name,
 * else the built-in folder when that has one; `root` is the real folder holding it.
 */
export function locatePlugin(dir: string, id: string, builtinDir?: string): { root: string; builtin: boolean } | undefined {
  const { builtin, same } = builtinOf(dir, builtinDir);
  const u = same ? undefined : holding(dir, id);
  if (u) return { root: u, builtin: false };
  const b = builtin ? holding(builtin, id) : undefined;
  return b ? { root: b, builtin: true } : undefined;
}

/** The real folder `d`, if it has an entry named `id` (links not followed). */
function holding(d: string, id: string): string | undefined {
  if (!existsSync(d)) return undefined;
  const real = realpathSync(d);
  try {
    lstatSync(join(real, id));
    return real;
  } catch {
    return undefined;
  }
}

/**
 * Whether `href` is a link an installed, valid plugin may open (review A1: its `links` or
 * `network.hosts`, https only; Jira A5: and the hosts saved for its slots, when `secrets` is given):
 * the desktop app's `/api/open` hands those to the system browser.
 */
export function isPluginLink(dir: string, href: string, secrets?: PluginSecrets, builtinDir?: string): boolean {
  try {
    return readPlugins(dir, builtinDir).plugins.some((p) => !!p.manifest && !p.errors.length && !!allowedUrl(href, linkHostsOf(p.manifest, secrets ? Object.values(secrets.savedHosts(p.id, p.manifest)) : [])));
  } catch {
    return false;
  }
}

type Answer = { status: number; body: unknown; stream?: MediaResult };
const fail = (status: number, error: string): Answer => ({ status, body: { error } });

/** A code plugin's main as text, with the integrity computed in the same read (A14). */
export function readCode(dir: string, id: string | null, builtinDir?: string): Answer {
  if (!id || !PLUGIN_ID_RE.test(id)) return fail(400, "A valid plugin id is required");
  const at = locatePlugin(dir, id, builtinDir);
  if (!at) return fail(404, "No such plugin");
  const info = readOne(at.root, id, true, at.builtin);
  if (info.errors.length || info.incompatible) return fail(409, "The plugin is invalid or incompatible");
  if (!info.hasCode || info.code === undefined) return fail(404, "The plugin has no code");
  return { status: 200, body: { code: info.code, integrity: info.integrity } };
}

// ── Install and remove (F3, spec §7.3 write rules 1–8) ───────────────────────────────────────────

export const INSTALL_FILES_MAX = 64;
const INSTALL_PATH = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*){0,3}$/;
const INSTALL_EXT = /\.(json|js|md|txt)$/;

/** lstat kind, links never followed. */
function kindAt(p: string): "missing" | "dir" | "other" {
  try {
    const st = lstatSync(p);
    return st.isDirectory() && !st.isSymbolicLink() ? "dir" : "other";
  } catch {
    return "missing";
  }
}

/** Writes a new plugin folder: checked whole first, then a fresh temp folder renamed into place. */
export function installPlugin(dir: string, body: unknown): Answer {
  const b = body as { id?: unknown; replace?: unknown; files?: unknown } | undefined;
  if (!b || typeof b !== "object") return fail(400, "Invalid JSON body");
  const id = b.id;
  if (typeof id !== "string" || !PLUGIN_ID_RE.test(id)) return fail(400, "A valid plugin id is required");
  if (!Array.isArray(b.files) || !b.files.length) return fail(400, "files are required");
  if (b.files.length > INSTALL_FILES_MAX) return fail(400, `At most ${INSTALL_FILES_MAX} files`);
  const seen = new Set<string>();
  const files: PluginFile[] = [];
  for (const f of b.files as { path?: unknown; text?: unknown }[]) {
    if (!f || typeof f.path !== "string" || typeof f.text !== "string") return fail(400, "Each file needs a path and its text");
    if (!INSTALL_PATH.test(f.path) || !isSafeRelPath(f.path)) return fail(400, `The path ${JSON.stringify(f.path).slice(0, 80)} isn't allowed`);
    if (!INSTALL_EXT.test(f.path)) return fail(400, `${f.path}: only .json, .js, .md and .txt files are installed`);
    if (seen.has(f.path)) return fail(400, `${f.path} is listed twice`);
    seen.add(f.path);
    files.push({ path: f.path, text: f.text });
  }
  const manifest = files.find((f) => f.path === "plugin.json");
  if (!manifest) return fail(400, "It has no plugin.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifest.text);
  } catch {
    return fail(400, "plugin.json isn't JSON");
  }
  const v = validateManifest(parsed, id);
  if (!v.manifest) return fail(400, v.errors[0] ?? "plugin.json isn't valid");
  mkdirSync(dir, { recursive: true });
  const root = realpathSync(dir);
  const target = join(root, id);
  const k = kindAt(target);
  if (k === "other") return fail(400, `${id} is a link or not a folder: refused`);
  if (k === "dir" && b.replace !== true) return fail(409, `A plugin with the id ${id} is already installed`);
  const tmp = join(root, `.tmp-${id}-${randomUUID().slice(0, 8)}`);
  try {
    mkdirSync(tmp);
    for (const f of files) {
      let at = tmp;
      for (const part of f.path.split("/").slice(0, -1)) {
        at = join(at, part);
        if (kindAt(at) === "missing") mkdirSync(at);
        if (kindAt(at) !== "dir") throw new Error(`${part} isn't a folder`);
      }
      const fd = openSync(join(tmp, f.path), fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | fsc.O_NOFOLLOW, 0o644);
      try {
        writeSync(fd, f.text);
      } finally {
        closeSync(fd);
      }
    }
    if (k === "dir") {
      const aside = join(root, `.old-${id}-${randomUUID().slice(0, 8)}`);
      renameSync(target, aside);
      renameSync(tmp, target);
      rmSync(aside, { recursive: true, force: true });
    } else renameSync(tmp, target);
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    return fail(500, `Couldn't install it: ${(e as Error).message}`);
  }
  return { status: 200, body: { ok: true } };
}

/**
 * Deletes a plugin's folder: a real directory directly inside the plugins folder (links inside are
 * unlinked, never followed). A built-in plugin can't be removed; a user folder overriding one can
 * (only the override goes: `builtin: true` in the answer says the built-in one takes its place).
 */
export function removePlugin(dir: string, body: unknown, builtinDir?: string): Answer {
  const id = (body as { id?: unknown } | undefined)?.id;
  if (typeof id !== "string" || !PLUGIN_ID_RE.test(id)) return fail(400, "A valid plugin id is required");
  const at = locatePlugin(dir, id, builtinDir);
  if (at?.builtin) return fail(400, `${id} is built in: it can't be removed (turn it off instead)`);
  const overrides = !!builtinDir && !!holding(builtinDir, id);
  if (!existsSync(dir)) return fail(404, "No such plugin");
  const root = realpathSync(dir);
  const target = join(root, id);
  const k = kindAt(target);
  if (k === "missing") return fail(404, "No such plugin");
  if (k !== "dir" || dirname(realpathSync(target)) !== root) return fail(400, `${id} is a link or not a folder: refused`);
  rmSync(target, { recursive: true, force: true });
  return { status: 200, body: { ok: true, ...(overrides ? { builtin: true } : {}) } };
}

export interface PluginsCtx {
  /** The user's plugins folder (install, remove, overrides). */
  dir: string;
  /** The built-in plugins folder (read only), if any: `builtinPluginsDirFor`. */
  builtinDir?: string;
}

/**
 * /api/plugins (GET list), /api/plugins/code?id= (GET), /install and /remove (POST, JSON; the
 * routes read the body capped at PLUGINS_BODY_MAX first, A15): what both servers answer. `sub` is
 * the part after /api/plugins ("", "/code", "/install", "/remove"); `body` the parsed JSON.
 */
export function pluginsRequest(sub: string, method: string | undefined, params: URLSearchParams, ctx: PluginsCtx, contentType = "", body?: unknown): Answer {
  if (sub === "" || sub === "/") {
    if (method !== "GET") return fail(405, "GET only");
    try {
      return { status: 200, body: readPlugins(ctx.dir, ctx.builtinDir) };
    } catch (e) {
      return fail(500, `Couldn't read the plugins folder: ${(e as Error).message}`);
    }
  }
  if (sub === "/code") {
    if (method !== "GET") return fail(405, "GET only");
    return readCode(ctx.dir, params.get("id"), ctx.builtinDir);
  }
  if (sub === "/install" || sub === "/remove") {
    if (method !== "POST") return fail(405, "POST only");
    if (!contentType.startsWith("application/json")) return fail(415, NOT_JSON);
    if (body === undefined) return fail(400, "Invalid JSON body");
    try {
      return sub === "/install" ? installPlugin(ctx.dir, body) : removePlugin(ctx.dir, body, ctx.builtinDir);
    } catch (e) {
      return fail(500, (e as Error).message);
    }
  }
  return fail(404, "Not found");
}

// ── Host API v2: network, secrets, the fake world (spec F2, F3, F0; §7.2) ────────────────────────

export interface PluginsApiCtx extends PluginsCtx {
  secrets: PluginSecrets;
  net: NetDeps;
  limiter: NetLimiter;
  /** Pictures, videos and recordings in tickets: their own, roomier limits (a video asks for many ranges). */
  mediaLimiter?: NetLimiter;
  /** PERVIDERE_FAKE_NET=1: the fake world's request log. */
  fakeLog?: FakeLogEntry[];
  test?: { net?: true; keychain?: true };
}

/** What both servers build once: the keychain, the network (real, or the fake world with PERVIDERE_FAKE_NET=1). */
export function pluginsContext(dir: string, dataDir: string, env: Record<string, string | undefined> = process.env, builtinDir?: string, owner?: KeychainOwner): PluginsApiCtx {
  const store = selectStore(env, undefined, owner);
  const fake = fakeNetOn(env) ? fakeNet() : undefined;
  const test = { ...(fake ? { net: true as const } : {}), ...(store.backend === "fake" ? { keychain: true as const } : {}) };
  return { dir, ...(builtinDir ? { builtinDir } : {}), secrets: new PluginSecrets(store, dataDir), net: fake?.deps ?? { resolve: realResolve, transport: realTransport() }, limiter: new NetLimiter(), mediaLimiter: new NetLimiter(Date.now, MEDIA), fakeLog: fake?.log, ...(Object.keys(test).length ? { test } : {}) };
}

/** The body cap per route (A15 / §7.2): the servers read capped before parsing. */
export const pluginsBodyMax = (sub: string) => (sub === "/fetch" ? NET.endpointBytes : sub === "/secrets/set" ? 8 * 1024 : sub === "/secrets/delete" ? 4 * 1024 : PLUGINS_BODY_MAX);

const netFail = (code: NetCode, message: string): Answer => ({ status: NET_STATUS[code], body: { error: message, code } });

/**
 * A plugin by id as on disk now, for a write on its behalf: present, valid, with code, and (`consent`
 * true: /fetch, /secrets/set) the integrity the user allowed, which must be sent (spec §3, §7.2).
 */
function pluginFor(ctx: PluginsCtx, id: unknown, integrity: unknown, consent: boolean): { info: PluginInfo; m: PluginManifest } | Answer {
  if (typeof id !== "string" || !PLUGIN_ID_RE.test(id)) return fail(400, "A valid plugin id is required");
  if (consent && typeof integrity !== "string") return netFail("invalid", "The plugin's integrity is required");
  const at = locatePlugin(ctx.dir, id, ctx.builtinDir);
  if (!at) return fail(404, "No such plugin");
  const info = readOne(at.root, id);
  if (!info.manifest || info.errors.length || info.incompatible || !info.hasCode) return netFail("changed", "The plugin is invalid or has no code");
  if (consent && integrity !== info.integrity) return netFail("changed", "The plugin changed since it was allowed: review it in Settings › Plugins");
  return { info, m: info.manifest };
}
const isAnswer = (x: unknown): x is Answer => !!x && typeof x === "object" && "status" in x && "body" in x;

/**
 * Every /api/plugins route both servers serve: the v1 routes (`pluginsRequest`) and /fetch,
 * /secrets, /secrets/set, /secrets/delete, /fake-net/log. Answers `Cache-Control: no-store` (the servers add it).
 */
export async function pluginsApi(sub: string, method: string | undefined, params: URLSearchParams, ctx: PluginsApiCtx, contentType = "", body?: unknown, range?: string): Promise<Answer> {
  const post = () => {
    if (method !== "POST") return fail(405, "POST only");
    if (!contentType.startsWith("application/json")) return fail(415, NOT_JSON);
    if (body === undefined || body === null || typeof body !== "object") return fail(400, "Invalid JSON body");
    return undefined;
  };
  const b = (body ?? {}) as Record<string, unknown>;
  if (sub === "/fake-net/log") {
    if (!ctx.fakeLog) return fail(404, "Not found");
    if (method !== "GET") return fail(405, "GET only");
    return { status: 200, body: { log: ctx.fakeLog } };
  }
  if (sub === "/fetch") {
    const bad = post();
    if (bad) return bad;
    const p = pluginFor(ctx, b.id, b.integrity, true);
    if (isAnswer(p)) return p;
    if (!(p.m.permissions ?? []).includes("network")) return netFail("denied", "The plugin doesn't have the network permission");
    const slot = ctx.limiter.take(p.info.id);
    if ("busy" in slot) return netFail("busy", slot.busy);
    try {
      const savedHosts = ctx.secrets.savedHosts(p.info.id, p.m);
      const r = await pluginFetch({ id: p.info.id, manifest: p.m, savedHosts }, b, ctx.net, (decl) => ctx.secrets.valueForRequest(p.info.id, decl, p.m, savedHosts[decl.id]));
      return { status: 200, body: r };
    } catch (e) {
      if (e instanceof NetError) return netFail(e.code, e.message);
      return netFail("network", (e as Error).message.slice(0, 200));
    } finally {
      slot.done();
    }
  }
  // A ticket's picture, video or recording (Bart 2026-12-15), for <img> / <video> / <audio> in the page:
  // GET ?id&integrity&url, streamed (`stream`), with the plugin's secret for that host added here.
  if (sub === "/media") {
    if (method !== "GET") return fail(405, "GET only");
    const p = pluginFor(ctx, params.get("id"), params.get("integrity"), true);
    if (isAnswer(p)) return p;
    if (!(p.m.permissions ?? []).includes("network")) return netFail("denied", "The plugin doesn't have the network permission");
    const limiter = (ctx.mediaLimiter ??= new NetLimiter(Date.now, MEDIA));
    const slot = limiter.take(p.info.id);
    if ("busy" in slot) return netFail("busy", slot.busy);
    try {
      const savedHosts = ctx.secrets.savedHosts(p.info.id, p.m);
      const m = await pluginMedia({ id: p.info.id, manifest: p.m, savedHosts }, params.get("url"), range, ctx.net, (decl) => ctx.secrets.valueForRequest(p.info.id, decl, p.m, savedHosts[decl.id]));
      // the slot is the request's until its bytes are sent (or the page stops reading)
      const body = m.body;
      const freed = (async function* () {
        try {
          yield* body;
        } finally {
          slot.done();
        }
      })();
      return { status: m.status, body: null, stream: { ...m, body: freed, cancel: () => (m.cancel(), slot.done()) } };
    } catch (e) {
      slot.done();
      if (e instanceof NetError) return netFail(e.code, e.message);
      return netFail("network", (e as Error).message.slice(0, 200));
    }
  }
  if (sub === "/secrets") {
    if (method !== "GET") return fail(405, "GET only");
    const p = pluginFor(ctx, params.get("id"), undefined, false);
    if (isAnswer(p)) return p;
    const secrets = await ctx.secrets.status(p.info.id, p.m.secrets ?? [], p.m);
    return { status: 200, body: { backend: ctx.secrets.backend, secrets } };
  }
  if (sub === "/secrets/delete") {
    // Forget works for a plugin that is off, invalid or whose folder is gone (code review S8): ids only
    const bad = post();
    if (bad) return bad;
    if (typeof b.id !== "string" || !PLUGIN_ID_RE.test(b.id)) return fail(400, "A valid plugin id is required");
    if (typeof b.name !== "string" || !SECRET_ID_RE.test(b.name)) return fail(400, "A valid secret name is required");
    try {
      await ctx.secrets.forget(b.id, b.name);
    } catch (e) {
      return fail(500, `Couldn't forget it: ${(e as Error).message.slice(0, 160)}`);
    }
    return { status: 200, body: { ok: true } };
  }
  if (sub === "/secrets/set") {
    const bad = post();
    if (bad) return bad;
    const p = pluginFor(ctx, b.id, b.integrity, true);
    if (isAnswer(p)) return p;
    const decl = typeof b.name === "string" ? p.m.secrets?.find((s) => s.id === b.name) : undefined;
    if (!decl || !(p.m.permissions ?? []).includes("secrets")) return fail(400, "That secret isn't declared by the plugin");
    // a slot secret comes with the host the user typed (checked by fitsSlot only, A1); a basic one with a user name (A8)
    const slot = slotOf(p.m, decl);
    if (decl.userHost && !slot) return fail(400, "That secret isn't declared by the plugin");
    if (!decl.userHost && b.host !== undefined) return fail(400, "This secret has no site to choose");
    if (decl.scheme !== "basic" && b.username !== undefined) return fail(400, "This secret has no user name");
    if (slot && !fitsSlot(b.host, slot)) {
      const r = siteHostOf(b.host, slot);
      return { status: 400, body: { error: "error" in r ? r.error : `Use just the site's address, like ${r.host}.`, field: "host" } };
    }
    const username = typeof b.username === "string" ? b.username.trim() : b.username;
    if (decl.scheme === "basic") {
      const bad = usernameError(username, decl.username);
      if (bad) return { status: 400, body: { error: bad, field: "username" } };
    }
    // a pasted key often brings a space or line break around it: trimmed, like the user name (impl review N5)
    const value = typeof b.value === "string" ? b.value.trim() : b.value;
    const why = secretValueError(value, decl.scheme === "basic" ? "token" : "key");
    if (why) return fail(400, why);
    try {
      await ctx.secrets.set(p.info.id, decl, value as string, { host: slot ? (b.host as string) : undefined, username: decl.scheme === "basic" ? (username as string) : undefined });
    } catch (e) {
      return fail(500, `Couldn't save it to the keychain: ${(e as Error).message.slice(0, 160)}`);
    }
    return { status: 200, body: { ok: true, backend: ctx.secrets.backend } };
  }
  const r = pluginsRequest(sub, method, params, ctx, contentType, body);
  if ((sub === "" || sub === "/") && r.status === 200 && ctx.test) return { status: 200, body: { ...(r.body as PluginList), test: ctx.test } };
  // removing an override keeps the saved keys: they are bound to the id, which the built-in plugin taking its place has too
  if (sub === "/remove" && r.status === 200 && typeof b.id === "string" && !(r.body as { builtin?: boolean }).builtin) await ctx.secrets.forgetAll(b.id).catch(() => {});
  return r;
}
