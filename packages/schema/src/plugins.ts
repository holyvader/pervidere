/**
 * Plugins (user-level folders with a `plugin.json`): the manifest, what the servers list, and the
 * shared id rules. Read by @rae/scanner/plugins (both servers) and the viewer (lib/plugins*.ts).
 * Host API v2 adds network, secrets, side views, git and Claude threads (each behind a permission
 * or a declaration); the host-pattern and branch-name rules here are the one implementation the
 * validator, the page and the server share.
 */
export const PLUGIN_API_VERSION = 2;
export type PluginPermission = "editor:read" | "editor:write" | "network" | "secrets" | "git:read" | "git:branch" | "threads:create";
export const PLUGIN_PERMISSIONS: readonly PluginPermission[] = ["editor:read", "editor:write", "network", "secrets", "git:read", "git:branch", "threads:create"];

/** A plugin's id: also its folder's name. No `.`, so `plugin-<id>.<theme>` splits one way (A9). */
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** An id inside a plugin (theme, command, status item, view). */
export const PLUGIN_ITEM_ID_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;
/** A secret's id: no `.` and no `/`, so `<plugin>/<secret>` names one keychain entry one way. */
export const SECRET_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** A language id (also used in a `[data-rae-lang="…"]` selector, A13). */
export const LANGUAGE_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
/** A file extension a language claims. */
export const EXTENSION_RE = /^\.[a-z0-9]{1,12}$/;

/** The icon names a plugin may use (mapped to design-system icons by the viewer). */
export const PLUGIN_ICONS = ["issues", "list", "check", "circle", "dot", "branch", "agent", "link", "refresh", "key", "warning", "error", "user", "tag", "folder", "file", "plugin"] as const;
export type PluginIcon = (typeof PLUGIN_ICONS)[number];
export const PLUGIN_TONES = ["default", "muted", "success", "warning", "danger"] as const;
export type PluginTone = (typeof PLUGIN_TONES)[number];

export interface PluginSecretDecl {
  id: string;
  label: string;
  hint?: string;
  helpUrl?: string;
  /** Exact host names (each one of `network.hosts`) the secret may be sent to. */
  hosts: string[];
  /** `Authorization` or `X-…`. */
  header: string;
  /** Contains `{secret}` once; default `{secret}`. */
  format?: string;
}

export interface PluginViewDecl {
  id: string;
  title: string;
  icon: PluginIcon;
  /** Up to 3 declared command ids, drawn in the panel's bar. */
  toolbar?: string[];
  /** A workspace view: its rows open documents in ticket tabs that replace the main area. */
  tabs?: boolean;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: number;
  description?: string;
  author?: string;
  /** A relative path to a .js file: makes it a code plugin. */
  main?: string;
  permissions?: PluginPermission[];
  /** With the `network` permission: the exact hosts it may reach through the app. */
  network?: { hosts: string[] };
  /** Hosts its links (row urls, help links) may open in the browser; no permission (A1). */
  links?: string[];
  secrets?: PluginSecretDecl[];
  contributes?: {
    themes?: { id: string; label?: string; path: string }[];
    languages?: { id: string; label: string; extensions: string[]; grammar: string; sample?: string }[];
    snippets?: { language: string; path: string }[];
    commands?: { id: string; title: string; icon?: PluginIcon }[];
    menus?: { "editor/context"?: { command: string; languages?: string[] }[] };
    statusItems?: { id: string; command?: string }[];
    views?: PluginViewDecl[];
  };
}

export interface PluginFile {
  path: string;
  text: string;
}

export interface PluginInfo {
  /** The folder's name. */
  id: string;
  /** Absent when unreadable. */
  manifest?: PluginManifest;
  /** Non-empty = invalid. */
  errors: string[];
  warnings: string[];
  /** apiVersion > PLUGIN_API_VERSION. */
  incompatible?: boolean;
  hasCode: boolean;
  /** sha256 hex over the folder's files (sorted relative path + bytes). */
  integrity: string;
  /** The declarative files the manifest names (themes, grammars, snippets), never `main`. */
  files: PluginFile[];
}

export interface PluginList {
  dir: string;
  apiVersion: number;
  plugins: PluginInfo[];
  truncated?: boolean;
  /** RAE_FAKE_NET=1 / RAE_FAKE_KEYCHAIN=1: the plugin network / keychain are simulated (F0.4). */
  test?: { net?: true; keychain?: true };
}

/** Where the plugin secrets are kept: the OS keychain, this run of the server only, or the test fake. */
export type SecretBackend = "os" | "session" | "fake";

/** A branch's ticket, recorded by the app in `git config branch.<name>.raeissue` (design §17). */
export interface BranchIssue {
  plugin: string;
  view: string;
  row: string;
  kicker: string;
  title: string;
  url?: string;
}

/** The WHATWG URL parser (in every runtime the schema runs in; declared here, as the schema has no DOM / Node types). */
declare const URL: new (s: string) => { protocol: string; username: string; password: string; port: string; hostname: string; href: string };

/** Any control character (C0 or DEL): no header injection, no line breaks. */
export const hasControlChar = (s: string) => [...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

// ── Host patterns (spec §7.3 with A4: exact hosts only) ─────────────────────────────────────────

/** Why a host pattern is invalid, or undefined when it's a valid exact host name. */
export function hostPatternError(p: unknown): string | undefined {
  if (typeof p !== "string" || !p) return "must be a host name";
  if (p.includes("*")) return `${JSON.stringify(p)}: wildcards come later`;
  if (p.length > 253) return `${JSON.stringify(p).slice(0, 60)}: longer than 253 characters`;
  if (!/^[a-z0-9.-]+$/.test(p)) return `${JSON.stringify(p).slice(0, 60)} isn't a lower-case host name`;
  const labels = p.split(".");
  if (labels.length < 2) return `${JSON.stringify(p)}: a single label isn't allowed`;
  for (const l of labels) {
    if (!l || l.length > 63 || l.startsWith("-") || l.endsWith("-")) return `${JSON.stringify(p)} isn't a valid host name`;
    if (/^[0-9]+$/.test(l) || /^0x[0-9a-f]*$/.test(l)) return `${JSON.stringify(p)}: an IP address or numeric label isn't allowed`;
    if (l.startsWith("xn--")) return `${JSON.stringify(p)}: punycode names aren't allowed`;
  }
  return undefined;
}
export const isHostPattern = (p: unknown): p is string => hostPatternError(p) === undefined;
/** Whether `host` (lower case, no trailing dot) is matched by an exact pattern. */
export const matchHost = (pattern: string, host: string) => isHostPattern(pattern) && pattern === host;
/** Whether any of `patterns` matches `host`. */
export const anyHost = (patterns: readonly string[] | undefined, host: string) => !!patterns?.some((p) => matchHost(p, host));

/** An https URL whose host is in `hosts` (links + network hosts, A1): the URL, else undefined. */
export function allowedUrl(raw: unknown, hosts: readonly string[], max = 2048): string | undefined {
  if (typeof raw !== "string" || raw.length > max) return undefined;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.port) return undefined;
    return anyHost(hosts, u.hostname) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** The hosts a plugin's links may open: `links` + `network.hosts`. */
export const linkHostsOf = (m: Pick<PluginManifest, "links" | "network"> | undefined): string[] => [...(m?.links ?? []), ...(m?.network?.hosts ?? [])];

// ── Branch names a plugin may create (spec §3.4) ─────────────────────────────────────────────────

/** git's own branch-name rules (`check-ref-format --branch`), the same as scanner/src/git.ts isBranchName. */
export function gitBranchName(name: string): boolean {
  if (!name || name.length > 250 || name.startsWith("-") || name === "@") return false;
  for (const ch of name) {
    const c = ch.charCodeAt(0);
    if (c <= 0x20 || c === 0x7f || "~^:?*[\\".includes(ch)) return false;
  }
  if (name.includes("..") || name.includes("@{") || name.includes("//") || name.endsWith("/") || name.endsWith(".")) return false;
  return name.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"));
}

/** Why a plugin can't create this branch, or undefined: git's rules, ≤ 100 characters, not `rae/…` (threads), never HEAD or refs/…. */
export function pluginBranchError(name: unknown): string | undefined {
  if (typeof name !== "string" || !name) return "The branch name is empty";
  if (name.length > 100) return "The branch name is longer than 100 characters";
  if (name === "HEAD" || name.startsWith("refs/")) return `${name} can't be a branch name`;
  if (name === "rae" || name.startsWith("rae/")) return "Branches under rae/ belong to Claude threads";
  if (!gitBranchName(name)) return `${name} isn't a valid branch name`;
  return undefined;
}
