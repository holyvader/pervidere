/**
 * Plugins (user-level folders with a `plugin.json`): the manifest, what the servers list, and the
 * shared id rules. Read by @pervidere/scanner/plugins (both servers) and the viewer (lib/plugins*.ts).
 * Host API v2 adds network, secrets, side views, git and Claude threads (each behind a permission
 * or a declaration); v3 lets a view name its container (`views[].container`); v4 gives a
 * view a search box (`views[].search`). The host-pattern and branch-name rules here are the one implementation the
 * validator, the page and the server share.
 */
import type { AgentEngine } from "./index.ts";
import { isAppBranchName } from "./legacy.ts";

export const PLUGIN_API_VERSION = 5;
/** Where a plugin view lives (v3): the left sidebar (default), the right sidebar or the bottom panel; the user can move it. */
export type PluginViewContainer = "left" | "right" | "bottom";
export const PLUGIN_VIEW_CONTAINERS: readonly PluginViewContainer[] = ["left", "right", "bottom"];
export type PluginPermission = "editor:read" | "editor:write" | "network" | "secrets" | "git:read" | "git:branch" | "threads:create";
export const PLUGIN_PERMISSIONS: readonly PluginPermission[] = ["editor:read", "editor:write", "network", "secrets", "git:read", "git:branch", "threads:create"];

/** A plugin's id: also its folder's name. No `.`, so `plugin-<id>.<theme>` splits one way (A9). */
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** An id inside a plugin (theme, command, status item, view). */
export const PLUGIN_ITEM_ID_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;
/** A secret's id: no `.` and no `/`, so `<plugin>/<secret>` names one keychain entry one way. */
export const SECRET_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** A language id (also used in a `[data-pv-lang="…"]` selector, A13). */
export const LANGUAGE_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
/** A file extension a language claims. */
export const EXTENSION_RE = /^\.[a-z0-9]{1,12}$/;

/** The icon names a plugin may use (mapped to design-system icons by the viewer). */
export const PLUGIN_ICONS = ["issues", "list", "check", "circle", "dot", "branch", "agent", "link", "refresh", "key", "warning", "error", "user", "tag", "folder", "file", "plugin", "ticket", "kanban"] as const;
export type PluginIcon = (typeof PLUGIN_ICONS)[number];
export const PLUGIN_TONES = ["default", "muted", "success", "warning", "danger"] as const;
export type PluginTone = (typeof PLUGIN_TONES)[number];

export interface PluginSecretDecl {
  id: string;
  label: string;
  hint?: string;
  helpUrl?: string;
  /** Exact host names (each one of `network.hosts`) the secret may be sent to. Exactly one of `hosts` / `userHost`. */
  hosts?: string[];
  /** A `network.userHosts` slot id: the secret goes only to the host the user typed with it (Jira spec §3.1). */
  userHost?: string;
  /** `Authorization` or `X-…`. */
  header: string;
  /** Contains `{secret}` once; default `{secret}`. Not with `scheme`. */
  format?: string;
  /** `basic`: the app asks for a user name too and sends `Basic base64(username:secret)` (Jira spec §3.2). */
  scheme?: "basic";
  /** With `scheme: "basic"`: the second field the app draws. */
  username?: { label: string; hint?: string; messages?: PluginUsernameMessages };
}

/** Sentences a basic scheme's user-name field says instead of the app's generic ones (one line each). */
export interface PluginUsernameMessages {
  /** Empty field; default "Enter your <label> first." */
  empty?: string;
}
export const USERNAME_MESSAGE_KEYS = ["empty"] as const;

/** Sentences a host slot says instead of the app's generic ones (one line each); the rest stay generic. */
export interface PluginSlotMessages {
  /** Empty field; default "Enter your <label> first." */
  empty?: string;
  /** A port; default "Leave out the port. <product> sites don't use one." */
  port?: string;
  /** Another suffix; default "The address must end in <suffixes>." */
  suffix?: string;
}
export const SLOT_MESSAGE_KEYS = ["empty", "port", "suffix"] as const;

/** A host the user chooses (typed in the app's own key dialog, saved with the secret): one label + a suffix. */
export interface PluginHostSlot {
  id: string;
  label: string;
  /** 1–2 entries like `.atlassian.net` (a leading dot, ≥ 2 labels after it). */
  suffixes: string[];
  placeholder?: string;
  hint?: string;
  messages?: PluginSlotMessages;
}

export interface PluginViewDecl {
  id: string;
  title: string;
  icon: PluginIcon;
  /** Up to 3 declared command ids, drawn in the panel's bar. */
  toolbar?: string[];
  /** A workspace view: its rows open documents in ticket tabs that replace the main area. */
  tabs?: boolean;
  /** API v3: the container it starts in (default "left"); not with `tabs` (a workspace stays in the activity bar). */
  container?: PluginViewContainer;
  /** API v4: the view gets a search box with this placeholder; what is typed goes to `views.onSearch`. */
  search?: string;
}

/** API v5: one field of a data source's rows. */
export interface PluginSourceField {
  id: string;
  label: string;
  type: "text" | "number" | "boolean" | "time" | "choice";
  /** A `choice` field's values. */
  choices?: string[];
  /** What it is, when the label doesn't say (told to an assistant). */
  says?: string;
}
/**
 * API v5: a list the plugin can give to the user's custom panels (`pervidere.sources.provide(id, handler)`).
 * A panel reads it as `plugin:<plugin>/<id>`; the app draws the rows, the plugin only answers with them.
 */
export interface PluginSourceDecl {
  id: string;
  title: string;
  /** What it lists, in a few words (told to an assistant). */
  says: string;
  fields: PluginSourceField[];
  /** The fields a row is drawn from: its title, the short mark before it (a ticket's number), its state, and the quiet end. */
  row: { label: string; kicker?: string; status?: string; tail?: string };
  sort?: { by: string; desc?: boolean };
  /** A view of the plugin declared with `tabs`: a click on a row opens that row's tab there. */
  view?: string;
}
export const PLUGIN_SOURCE_LIMITS = { sources: 4, fields: 16, choices: 24, title: 40, says: 200, label: 30, rows: 200, value: 200, note: 200, answerMs: 20_000 } as const;
export const PLUGIN_SOURCE_FIELD_TYPES: readonly PluginSourceField["type"][] = ["text", "number", "boolean", "time", "choice"];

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
  /** With the `network` permission: the exact hosts it may reach through the app, and/or one host slot the user fills. */
  network?: { hosts?: string[]; userHosts?: PluginHostSlot[] };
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
    /** API v5: lists the user's custom panels can read. */
    sources?: PluginSourceDecl[];
    /** The app's own assistants only (plugins/claude, codex, gemini): the plugin turns that assistant on or off. */
    assistant?: { engine: AgentEngine };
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
  /** Read from the app's built-in plugins folder (Linear, Jira): can't be removed. */
  builtin?: true;
  /** A user-folder plugin with a built-in plugin's id: it is used instead (removing it brings the built-in one back). */
  overridesBuiltin?: true;
}

export interface PluginList {
  /** The user's plugins folder. */
  dir: string;
  /** The app's built-in plugins folder, when there is one. */
  builtinDir?: string;
  apiVersion: number;
  plugins: PluginInfo[];
  truncated?: boolean;
  /** PERVIDERE_FAKE_NET=1 / PERVIDERE_FAKE_KEYCHAIN=1: the plugin network / keychain are simulated (F0.4). */
  test?: { net?: true; keychain?: true };
}

/** Where the plugin secrets are kept: the OS keychain, this run of the server only, or the test fake. */
export type SecretBackend = "os" | "session" | "fake";

/** A branch's ticket, recorded by the app in `git config branch.<name>.pervidereissue` (design §17). */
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
/**
 * Text that can hide or reorder itself on screen: any control character (C0, DEL, C1), any format
 * character (bidi overrides and isolates, zero-width spaces and joiners, the BOM), and the line and
 * paragraph separators. Refused in the manifest text the key dialog shows (labels, hints, messages).
 */
export const hasHiddenChar = (s: string) => /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(s);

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

/**
 * Any web link (Bart 2026-12-15: ticket text from Jira / Linear is trusted, so its links all open): http(s)
 * only, no user name or password in it, at most `max` characters. Never file:, javascript:, other apps' schemes.
 */
export function webUrl(raw: unknown, max = 2048): string | undefined {
  if (typeof raw !== "string" || raw.length > max) return undefined;
  try {
    const u = new URL(raw);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

/** The hosts a plugin's links may open: `links` + `network.hosts` (+ `saved`: the hosts the user saved for its slots). */
export const linkHostsOf = (m: Pick<PluginManifest, "links" | "network"> | undefined, saved: readonly string[] = []): string[] => [...(m?.links ?? []), ...(m?.network?.hosts ?? []), ...saved];

// ── Host slots and the basic scheme (Jira spec §3.1–§3.2, review A1, A3, A8) ─────────────────────

/** The hosts a secret may go to: its declared `hosts`, or the one host saved for its slot (none before a save). */
export const secretHostsOf = (d: Pick<PluginSecretDecl, "hosts" | "userHost">, savedHost?: string | null): string[] => (d.userHost ? (savedHost ? [savedHost] : []) : (d.hosts ?? []));

/** The slot a secret names, as declared now. */
export const slotOf = (m: Pick<PluginManifest, "network"> | undefined, d: Pick<PluginSecretDecl, "userHost">): PluginHostSlot | undefined => (d.userHost ? m?.network?.userHosts?.find((s) => s.id === d.userHost) : undefined);

/**
 * Whether an already-bare, lower-case host fits a slot: a valid exact host that is exactly one label +
 * one of the suffixes (`acme.atlassian.net`; not `atlassian.net`, `a.b.atlassian.net`,
 * `acme.atlassian.net.evil.com`, `acme.atlassian.net.`). The server checks only this (A1).
 */
export function fitsSlot(host: unknown, slot: Pick<PluginHostSlot, "suffixes"> | undefined): host is string {
  if (typeof host !== "string" || !slot || hostPatternError(host) !== undefined) return false;
  return slot.suffixes.some((s) => s.startsWith(".") && host.length > s.length && host.endsWith(s) && !host.slice(0, -s.length).includes("."));
}

/** "Jira site" → "Jira": the product a slot's generic copy names. */
export const productOf = (label: string) => label.replace(/\s+(site|address|host)$/i, "") || label;

/**
 * What people paste for a slot (`https://Acme.atlassian.net/jira/…`, a trailing dot, spaces), as the
 * bare lower-case host, or one sentence saying what's wrong (design §1's table; first failing rule wins).
 * Steps (A1): trim; `https://` added only without a scheme; WHATWG URL; userinfo, a port or another
 * scheme refused; one trailing dot stripped; `hostPatternError`, then `fitsSlot`.
 */
export function siteHostOf(input: unknown, slot: Pick<PluginHostSlot, "label" | "suffixes" | "messages">): { host: string } | { error: string } {
  const raw = typeof input === "string" ? input.trim() : "";
  const own = slot.messages ?? {};
  const suffix = slot.suffixes[0] ?? "";
  const example = `acme${suffix}`;
  if (!raw) return { error: own.empty ?? `Enter your ${slot.label} first.` };
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(raw);
  if (scheme && scheme[1]!.toLowerCase() !== "https") return { error: `Use the https:// address of your ${slot.label}.` };
  let u: { protocol: string; username: string; password: string; port: string; hostname: string };
  try {
    u = new URL(scheme ? raw : `https://${raw}`);
  } catch {
    return { error: "That isn't a site address." };
  }
  if (u.protocol !== "https:") return { error: `Use the https:// address of your ${slot.label}.` };
  if (u.username || u.password) return { error: `Use just the site's address, like ${example}.` };
  if (u.port) return { error: own.port ?? `Leave out the port. ${productOf(slot.label)} sites don't use one.` };
  const host = u.hostname.endsWith(".") ? u.hostname.slice(0, -1) : u.hostname;
  if (!host || host.startsWith("[")) return { error: "That isn't a site address." };
  const labels = host.split(".");
  if (/^[0-9.]+$/.test(host) || labels.some((l) => /^[0-9]+$/.test(l) || /^0x[0-9a-f]*$/.test(l))) return { error: "Use your site's name, not a number or an IP address." };
  if (labels.some((l) => l.startsWith("xn--"))) return { error: "Use the site's address as shown in your browser." };
  if (labels.length < 2) return { error: `Type the whole address, like ${example}.` };
  if (slot.suffixes.some((s) => host === s.slice(1))) return { error: `Add your site's name before ${suffix}.` };
  if (hostPatternError(host) !== undefined) return { error: "That isn't a site address." };
  if (slot.suffixes.some((s) => host.endsWith(s))) {
    if (!fitsSlot(host, slot)) return { error: `Use your site's own address: one name before ${suffix}.` };
    return { host };
  }
  return { error: own.suffix ?? `The address must end in ${slot.suffixes.join(" or ")}.` };
}

/** Why a basic scheme's user name can't be saved (A8; RFC 7617: no colon), or undefined. Trimmed first. */
export function usernameError(v: unknown, decl?: { label: string; messages?: PluginUsernameMessages }): string | undefined {
  const s = typeof v === "string" ? v.trim() : "";
  const label = decl?.label ?? "email";
  if (!s) return decl?.messages?.empty ?? `Enter your ${label.toLowerCase()} first.`;
  if (hasControlChar(s)) return `The ${label.toLowerCase()} can't contain line breaks or control characters.`;
  if (s.includes(":")) return `The ${label.toLowerCase()} can't contain a colon.`;
  if (s.length > 254) return "That's longer than 254 characters.";
  return undefined;
}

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

/**
 * Why the Git panel's New branch can't use this name (design §3 F11 copy), or undefined. git's rules
 * (`gitBranchName`), plus never `HEAD`, `refs/…` or `pervidere/…` (Claude threads' branches).
 */
export function branchNameProblem(name: string): string | undefined {
  if (!name) return "Not a valid branch name";
  if (name.length > 250) return "Too long (250 characters at most)";
  if (/\s/.test(name)) return "Spaces aren't allowed";
  if (name.startsWith("-")) return "Can't start with “-”";
  if (name.includes("..")) return "Can't contain “..”";
  if (name.endsWith("/") || name.endsWith(".lock")) return "Can't end with “/” or “.lock”";
  if (isAppBranchName(name)) return `Branches under ${name.split("/")[0]}/ belong to assistant threads`;
  if (name === "HEAD" || name.startsWith("refs/") || !gitBranchName(name)) return "Not a valid branch name";
  return undefined;
}

/** Why a plugin can't create this branch, or undefined: git's rules, ≤ 100 characters, not `pervidere/…` (threads), never HEAD or refs/…. */
export function pluginBranchError(name: unknown): string | undefined {
  if (typeof name !== "string" || !name) return "The branch name is empty";
  if (name.length > 100) return "The branch name is longer than 100 characters";
  if (name === "HEAD" || name.startsWith("refs/")) return `${name} can't be a branch name`;
  if (isAppBranchName(name)) return `Branches under ${name.split("/")[0]}/ belong to assistant threads`;
  if (!gitBranchName(name)) return `${name} isn't a valid branch name`;
  return undefined;
}

/** Byte-identical iframe script for the production CSP. */
export const PLUGIN_BOOT = `
(function () {
  function take(e) {
    if (e.source !== parent || !e.data || typeof e.data.code !== "string" || !e.ports || !e.ports[0]) return;
    removeEventListener("message", take);
    var w = new Worker(URL.createObjectURL(new Blob([e.data.code], { type: "text/javascript" })));
    w.onerror = function (ev) { ev.preventDefault(); parent.postMessage({ t: "error", message: String(ev.message).slice(0, 200) }, "*"); };
    w.postMessage(null, [e.ports[0]]);
  }
  addEventListener("message", take);
  parent.postMessage({ t: "ready" }, "*");
})();
`;
