import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { EXTENSION_RE, LANGUAGE_ID_RE, PLUGIN_API_VERSION, PLUGIN_ID_RE, PLUGIN_ITEM_ID_RE, PLUGIN_PERMISSIONS, type PluginFile, type PluginInfo, type PluginList, type PluginManifest, type PluginPermission } from "@rae/schema/plugins";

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

/** The plugins folder: RAE_PLUGINS_DIR, else `<data>/plugins` (data = the folder beside the snapshots). */
export const pluginsDirFor = (dataDir: string, env: string | undefined = process.env.RAE_PLUGINS_DIR) => (env ? env : join(dataDir, "plugins"));

/** Names a plugin can't take: the palette's own prefixes (A18), case ignored. */
export const RESERVED_NAMES = ["view", "preferences", "code", "plugins", "search", "compare", "claude", "run script", "switch project", "close project", "react app explorer"];

const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
/** A path the manifest names: relative, `/`-separated, no `..`, no backslash, no leading dot segment. */
export const isSafeRelPath = (p: unknown): p is string => typeof p === "string" && p.length <= 200 && !p.includes("\\") && !p.startsWith("/") && !p.includes("\0") && p.split("/").every((s) => s !== "" && s !== "." && s !== ".." && !s.startsWith("."));

const str = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\r\n]/.test(v);

/** Checks a parsed plugin.json against the rules of spec §7.1. */
export function validateManifest(v: unknown, folder: string): { manifest?: PluginManifest; errors: string[]; warnings: string[]; incompatible?: boolean } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!v || typeof v !== "object" || Array.isArray(v)) return { errors: ["plugin.json isn't an object"], warnings };
  const o = v as Record<string, unknown>;
  const known = new Set(["$schema", "id", "name", "version", "apiVersion", "description", "author", "main", "permissions", "contributes"]);
  for (const k of Object.keys(o)) if (!known.has(k)) warnings.push(`Unknown key "${k}" ignored`);
  if (typeof o.id !== "string" || !PLUGIN_ID_RE.test(o.id)) errors.push(`The id ${JSON.stringify(o.id ?? null).slice(0, 70)} isn't a valid plugin id (lowercase letters, digits, dashes)`);
  else if (o.id !== folder) errors.push(`The id "${o.id}" doesn't match its folder "${folder}"`);
  if (!str(o.name, 60)) errors.push("name is required (one line, up to 60 characters)");
  else if (RESERVED_NAMES.includes(o.name.trim().toLowerCase())) errors.push(`The name "${o.name}" is reserved by the app`);
  if (typeof o.version !== "string" || !SEMVER.test(o.version)) errors.push("version must look like 1.2.3");
  if (typeof o.apiVersion !== "number" || !Number.isInteger(o.apiVersion) || o.apiVersion < 1) errors.push("apiVersion must be a whole number from 1");
  if (o.description !== undefined && (typeof o.description !== "string" || o.description.length > 200)) errors.push("description must be text up to 200 characters");
  if (o.author !== undefined && !str(o.author, 80)) errors.push("author must be one line up to 80 characters");
  if (o.main !== undefined && (!isSafeRelPath(o.main) || !o.main.endsWith(".js"))) errors.push("main must be a relative path to a .js file inside the plugin");
  const perms = o.permissions;
  if (perms !== undefined) {
    if (!Array.isArray(perms)) errors.push("permissions must be a list");
    else {
      if (o.main === undefined && perms.length) errors.push("permissions need main (code)");
      for (const p of perms) if (!PLUGIN_PERMISSIONS.includes(p as PluginPermission)) errors.push(`Unknown permission ${JSON.stringify(p).slice(0, 40)}`);
    }
  }
  const c = o.contributes;
  const ids = new Set<string>();
  const list = (key: string, max: number): Record<string, unknown>[] => {
    const raw = (c as Record<string, unknown>)[key];
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) return (errors.push(`contributes.${key} must be a list`), []);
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
    if (!c || typeof c !== "object" || Array.isArray(c)) errors.push("contributes must be an object");
    else {
      const knownC = new Set(["themes", "languages", "snippets", "commands", "menus", "statusItems"]);
      for (const k of Object.keys(c)) if (!knownC.has(k)) warnings.push(`Unknown contribution "${k}" ignored`);
      for (const t of list("themes", 20)) {
        itemId("theme", t.id);
        if (t.label !== undefined && !str(t.label, 40)) errors.push(`Theme ${String(t.id)}: label must be one line up to 40 characters`);
        path(`Theme ${String(t.id)}`, t.path);
      }
      for (const l of list("languages", 10)) {
        if (typeof l.id !== "string" || !LANGUAGE_ID_RE.test(l.id)) errors.push(`A language id ${JSON.stringify(l.id ?? null).slice(0, 40)} isn't valid`);
        else if (["script", "json", "css", "scss", "less"].includes(l.id)) errors.push(`The language id "${l.id}" is built in`);
        if (!str(l.label, 40)) errors.push(`Language ${String(l.id)}: label is required (up to 40 characters)`);
        if (!Array.isArray(l.extensions) || !l.extensions.length || l.extensions.length > 10 || !l.extensions.every((e) => typeof e === "string" && EXTENSION_RE.test(e))) errors.push(`Language ${String(l.id)}: extensions must be 1–10 like ".graphql"`);
        path(`Language ${String(l.id)}`, l.grammar);
        if (l.sample !== undefined && (typeof l.sample !== "string" || l.sample.length > 2000)) errors.push(`Language ${String(l.id)}: sample must be text up to 2,000 characters`);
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
      }
      const declared = (id: unknown) => typeof id === "string" && ids.has(`command:${id}`);
      const menus = (c as Record<string, unknown>).menus;
      if (menus !== undefined) {
        if (!menus || typeof menus !== "object" || Array.isArray(menus)) errors.push("contributes.menus must be an object");
        else {
          for (const k of Object.keys(menus)) if (k !== "editor/context") warnings.push(`Unknown menu "${k}" ignored`);
          const entries = (menus as Record<string, unknown>)["editor/context"];
          if (entries !== undefined) {
            if (!Array.isArray(entries) || entries.length > 10) errors.push('menus["editor/context"] must be a list of at most 10');
            else
              for (const m of entries as Record<string, unknown>[]) {
                if (!m || !declared(m.command)) errors.push(`A menu entry names a command that isn't declared: ${JSON.stringify(m?.command ?? null).slice(0, 40)}`);
                else if (m.languages !== undefined && (!Array.isArray(m.languages) || !m.languages.every((x) => typeof x === "string" && LANGUAGE_ID_RE.test(x)))) errors.push(`Menu entry ${String(m.command)}: languages must be language ids`);
              }
          }
        }
      }
      for (const s of list("statusItems", 3)) {
        itemId("status item", s.id);
        if (s.command !== undefined && !declared(s.command)) errors.push(`Status item ${String(s.id)} names a command that isn't declared`);
      }
    }
  }
  if (errors.length) return { errors, warnings };
  return { manifest: o as unknown as PluginManifest, errors, warnings, ...(typeof o.apiVersion === "number" && o.apiVersion > PLUGIN_API_VERSION ? { incompatible: true } : {}) };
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

/** sha256 over the folder's files, in sorted order: each relative path, a NUL, its bytes. */
export function integrityOf(root: string, files?: string[]): string {
  const list = files ?? walk(root).files;
  const h = createHash("sha256");
  for (const f of [...list].sort()) {
    h.update(f);
    h.update("\0");
    h.update(readFileSync(join(root, f)));
    h.update("\0");
  }
  return h.digest("hex");
}

/** A file the manifest names, read under the rules (§3.6): text, or why not. */
function readNamed(root: string, p: string): { text: string } | { error: string } {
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
  if (st.size > FILE_MAX) return { error: `${p} is too large (at most 256 KB)` };
  return { text: readFileSync(real, "utf8") };
}

/** One plugin folder, read and checked; `code` also returns main's text, from the same read as the integrity. */
function readOne(dir: string, id: string, code = false): PluginInfo & { code?: string } {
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
  info.integrity = integrityOf(root, w.files);
  if (!w.files.includes("plugin.json")) return fail("It has no plugin.json");
  const mf = readNamed(root, "plugin.json");
  if ("error" in mf) return fail(mf.error);
  let parsed: unknown;
  try {
    parsed = JSON.parse(mf.text);
  } catch {
    // (the engine's own message differs between Bun and Node: the two servers answer alike)
    return fail("plugin.json isn't JSON");
  }
  const v = validateManifest(parsed, id);
  info.warnings.push(...v.warnings);
  if (!v.manifest) return (info.errors.push(...v.errors), info);
  const m = v.manifest;
  info.manifest = m;
  if (v.incompatible) info.incompatible = true;
  info.hasCode = m.main !== undefined;
  const named = [...(m.contributes?.themes ?? []).map((t) => t.path), ...(m.contributes?.languages ?? []).map((l) => l.grammar), ...(m.contributes?.snippets ?? []).map((s) => s.path)];
  const files: PluginFile[] = [];
  for (const p of [...new Set(named)]) {
    const r = readNamed(root, p);
    if ("error" in r) info.errors.push(r.error);
    else files.push({ path: p, text: r.text });
  }
  if (m.main) {
    const r = readNamed(root, m.main);
    if ("error" in r) info.errors.push(r.error);
    else if (code) info.code = r.text;
  }
  if (!info.errors.length) info.files = files;
  return info;
}

/** The plugins folder's listing. A missing folder is an empty list (and is not created). */
export function readPlugins(dir: string): PluginList {
  const out: PluginList = { dir, apiVersion: PLUGIN_API_VERSION, plugins: [] };
  if (!existsSync(dir)) return out;
  const real = realpathSync(dir);
  const names = readdirSync(real)
    .filter((n) => !n.startsWith("."))
    .filter((n) => {
      const st = lstatSync(join(real, n));
      return st.isDirectory() || st.isSymbolicLink();
    })
    .sort();
  if (names.length > PLUGINS_MAX) out.truncated = true;
  for (const n of names.slice(0, PLUGINS_MAX)) {
    try {
      out.plugins.push(readOne(real, n));
    } catch (e) {
      out.plugins.push({ id: n, errors: [`Couldn't read it: ${(e as Error).message.slice(0, 120)}`], warnings: [], hasCode: false, integrity: "", files: [] });
    }
  }
  return out;
}

type Answer = { status: number; body: unknown };
const fail = (status: number, error: string): Answer => ({ status, body: { error } });

/** A code plugin's main as text, with the integrity computed in the same read (A14). */
export function readCode(dir: string, id: string | null): Answer {
  if (!id || !PLUGIN_ID_RE.test(id)) return fail(400, "A valid plugin id is required");
  if (!existsSync(dir)) return fail(404, "No such plugin");
  const real = realpathSync(dir);
  try {
    lstatSync(join(real, id));
  } catch {
    return fail(404, "No such plugin");
  }
  const info = readOne(real, id, true);
  if (info.errors.length || info.incompatible) return fail(409, "The plugin is invalid or incompatible");
  if (!info.hasCode || info.code === undefined) return fail(404, "The plugin has no code");
  return { status: 200, body: { code: info.code, integrity: info.integrity } };
}

export interface PluginsCtx {
  dir: string;
}

/**
 * /api/plugins (GET list) and /api/plugins/code?id= (GET): what both servers answer. `sub` is the
 * part after /api/plugins ("", "/code").
 */
export function pluginsRequest(sub: string, method: string | undefined, params: URLSearchParams, ctx: PluginsCtx): Answer {
  if (sub === "" || sub === "/") {
    if (method !== "GET") return fail(405, "GET only");
    try {
      return { status: 200, body: readPlugins(ctx.dir) };
    } catch (e) {
      return fail(500, `Couldn't read the plugins folder: ${(e as Error).message}`);
    }
  }
  if (sub === "/code") {
    if (method !== "GET") return fail(405, "GET only");
    return readCode(ctx.dir, params.get("id"));
  }
  return fail(404, "Not found");
}
