import { assistantOf, assistantSwitch } from "./assistants.ts";
import { type AppTheme, fromVsCodeTheme, OPTIONAL_COLOR_KEYS, parseThemeFile, stripJsonc, THEME_COLOR_KEYS } from "@pervidere/design-system";
import type { PluginHostSlot, PluginInfo, PluginManifest, PluginPermission, PluginSecretDecl } from "@pervidere/schema/plugins";
import { type LanguageInput, validateGrammar } from "./pluginLanguages.ts";

/*
 * The plugins' pure rules (unit-tested in test/plugins.test.ts): whether a plugin runs, its themes
 * and languages as the app takes them, and the crash-loop guard. No store, no DOM.
 */

/** What the user allowed, per plugin (`pervidere.plugins`). */
export interface Consent {
  on: boolean;
  integrity: string;
  permissions: PluginPermission[];
  /** The network hosts, link hosts and secret bindings the consent dialog showed (A1, A2): one new → review. */
  hosts?: string[];
}
export type Consents = Record<string, Consent>;

export type PluginStateName = "off" | "on" | "run" | "needs-review" | "invalid" | "incompatible";

/**
 * A plugin's state from its listing and its consent (spec §3.4): code runs only while on, with the
 * same integrity and permissions that cover the manifest's; else it needs review. A declarative
 * plugin stays on across file changes.
 */
export function pluginState(info: PluginInfo, consent: Consent | undefined): { state: PluginStateName; reason?: "changed" | "permission" } {
  if (info.errors.length || !info.manifest) return { state: "invalid" };
  if (info.incompatible) return { state: "incompatible" };
  // an assistant has no code to allow, and Claude is on until it's turned off (lib/assistants.ts)
  if (assistantOf(info)) return { state: assistantSwitch(info.id, { [info.id]: consent }) ? "on" : "off" };
  if (!consent?.on) return { state: "off" };
  if (!info.hasCode) return { state: "on" };
  const asked = info.manifest.permissions ?? [];
  if (!asked.every((p) => consent.permissions.includes(p))) return { state: "needs-review", reason: "permission" };
  if (!consentHosts(info.manifest).every((h) => consent.hosts?.includes(h))) return { state: "needs-review", reason: "permission" };
  if (consent.integrity !== info.integrity) return { state: "needs-review", reason: "changed" };
  return { state: "run" };
}

/**
 * What a consent covers besides permissions (A1, A2): `net:<host>`, `link:<host>`, each host slot
 * `slot:<id>:<suffixes>` and each secret's binding `secret:<id>:<hosts>:<header>:<format>` — for a
 * slot secret `secret:<id>:@<slot>:<header>:<format or scheme>` (Jira A3). A changed one is new, so it
 * needs review. A plugin without slots or schemes gets the same keys as before (Linear: byte-identical).
 */
export function consentHosts(m: Pick<PluginManifest, "network" | "links" | "secrets">): string[] {
  return [...(m.network?.hosts ?? []).map((h) => `net:${h}`), ...(m.network?.userHosts ?? []).map(slotKey), ...(m.links ?? []).map((h) => `link:${h}`), ...(m.secrets ?? []).map(secretKey)];
}
/** A host slot's consent key. */
export const slotKey = (s: Pick<PluginHostSlot, "id" | "suffixes">) => `slot:${s.id}:${s.suffixes.join(",")}`;
/** A secret's consent key (one function for consentHosts and the consent dialog's "New" chip). */
export const secretKey = (s: PluginSecretDecl) => `secret:${s.id}:${s.userHost ? `@${s.userHost}` : (s.hosts ?? []).join(",")}:${s.header}:${s.scheme ?? s.format ?? "{secret}"}`;

/** A plugin theme's id (A9): splits one way, a plugin id has no dot. */
export const pluginThemeId = (pluginId: string, themeId: string) => `plugin-${pluginId}.${themeId}`;

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/**
 * A plugin's themes (F4, A8): its files through the app's own importer. In our format a colour that
 * is present but not a hex makes that theme invalid (the warning names it); missing ones are filled
 * from the mode's default and reported. The id, label and plugin are the app's, not the file's.
 */
export function pluginThemes(info: PluginInfo): { themes: AppTheme[]; warnings: string[] } {
  const themes: AppTheme[] = [];
  const warnings: string[] = [];
  const m = info.manifest;
  if (!m) return { themes, warnings };
  for (const t of m.contributes?.themes ?? []) {
    const text = info.files.find((f) => f.path === t.path)?.text;
    if (text === undefined) continue;
    let v: unknown;
    try {
      v = JSON.parse(stripJsonc(text));
    } catch {
      v = undefined;
    }
    const colors = v && typeof v === "object" && !fromVsCodeTheme(v) ? (v as { colors?: Record<string, unknown> }).colors : undefined;
    const bad = colors && typeof colors === "object" ? [...THEME_COLOR_KEYS, ...OPTIONAL_COLOR_KEYS].filter((k) => k in colors && !(typeof colors[k] === "string" && HEX.test((colors[k] as string).trim()))) : [];
    if (bad.length) {
      warnings.push(`${t.id}: "${bad[0]}" isn't a colour like #1e2430, so the theme wasn't added`);
      continue;
    }
    const r = parseThemeFile(text);
    if ("error" in r) {
      warnings.push(`${t.id}: ${r.error}`);
      continue;
    }
    if (r.filled.length) warnings.push(`${t.id}: ${r.filled.length} colour${r.filled.length === 1 ? " was" : "s were"} missing and filled from the default ${r.theme.mode} theme`);
    themes.push({ ...r.theme, id: pluginThemeId(info.id, t.id), label: (t.label ?? r.theme.label).slice(0, 40), plugin: { id: info.id, name: m.name } });
  }
  return { themes, warnings };
}

/** A plugin's languages with their grammars checked (F5); a grammar that fails is a warning, not an error. */
export function pluginLanguageInputs(info: PluginInfo): { languages: LanguageInput[]; warnings: string[] } {
  const languages: LanguageInput[] = [];
  const warnings: string[] = [];
  const m = info.manifest;
  if (!m) return { languages, warnings };
  for (const l of m.contributes?.languages ?? []) {
    const text = info.files.find((f) => f.path === l.grammar)?.text;
    let v: unknown;
    try {
      v = JSON.parse(text ?? "");
    } catch {
      warnings.push(`${l.label}: the grammar isn't JSON`);
      continue;
    }
    const g = validateGrammar(v);
    if (!g.grammar) {
      warnings.push(`${l.label}: ${g.errors.slice(0, 3).join("; ")}`);
      continue;
    }
    languages.push({ id: l.id, label: l.label, extensions: l.extensions, grammar: g.grammar, ...(l.sample ? { sample: l.sample } : {}), plugin: { id: info.id, name: m.name }, source: text });
  }
  return { languages, warnings };
}

/** The crash-loop guard (A20): code plugins were being started when the app last closed. */
export const STARTING_KEY = "pervidere.pluginsStarting";
export const STARTING_CLEAR_MS = 10_000;
export const shouldPauseCode = (startingAt: unknown): boolean => typeof startingAt === "number" && startingAt > 0;

/**
 * The language guard (review S1): `<plugin>/<language>` while a plugin language's first parse may
 * still be running; cleared 2 s later or when the page is left. Found at boot: that parse never
 * returned (the app froze), so the language stays off this session.
 */
export const PARSING_KEY = "pervidere.pluginLangParsing";
export const PARSING_CLEAR_MS = 2000;
/** A language's key in the tripped set and the guard: `<plugin>/<language>`. */
export const langKey = (plugin: string, lang: string) => `${plugin}/${lang}`;

/** Cancels and forgets a plugin's pending status updates (keys `<id>/<item>`), so none lands after it stops. */
export function dropTimers(timers: Map<string, ReturnType<typeof setTimeout>>, id: string) {
  for (const [key, t] of timers) {
    if (!key.startsWith(`${id}/`)) continue;
    clearTimeout(t);
    timers.delete(key);
  }
}

/**
 * The Plugins page's chip colours (design D3, owner checkpoint 2): what a plugin adds in the module
 * grey, what it asks for in amber ("needs your attention"). `TagChip` makes a CSS variable of the
 * token as it is, so each must be a leaf colour token (`kind.module.solid`, not `kind.module`).
 */
export const PLUGIN_CHIP_COLOR = {
  contribution: "kind.module.solid",
  permission: "diff.changed.solid",
  runsCode: "kind.module.solid",
  newPermission: "diff.changed.solid",
  builtin: "kind.module.solid",
} as const;
