/**
 * Plugins (user-level folders with a `plugin.json`): the manifest, what the servers list, and the
 * shared id rules. Read by @rae/scanner/plugins (both servers) and the viewer (lib/plugins*.ts).
 */
export const PLUGIN_API_VERSION = 1;
export type PluginPermission = "editor:read" | "editor:write";
export const PLUGIN_PERMISSIONS: readonly PluginPermission[] = ["editor:read", "editor:write"];

/** A plugin's id: also its folder's name. No `.`, so `plugin-<id>.<theme>` splits one way (A9). */
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** An id inside a plugin (theme, command, status item). */
export const PLUGIN_ITEM_ID_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;
/** A language id (also used in a `[data-rae-lang="…"]` selector, A13). */
export const LANGUAGE_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
/** A file extension a language claims. */
export const EXTENSION_RE = /^\.[a-z0-9]{1,12}$/;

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
  contributes?: {
    themes?: { id: string; label?: string; path: string }[];
    languages?: { id: string; label: string; extensions: string[]; grammar: string; sample?: string }[];
    snippets?: { language: string; path: string }[];
    commands?: { id: string; title: string }[];
    menus?: { "editor/context"?: { command: string; languages?: string[] }[] };
    statusItems?: { id: string; command?: string }[];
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
}
