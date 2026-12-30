import type { PanelValue } from "@pervidere/schema/panels";
import { allowedUrl, hasControlChar, PLUGIN_ICONS, PLUGIN_SOURCE_LIMITS, PLUGIN_TONES, type PluginIcon, type PluginInfo, type PluginSourceDecl, type PluginTone } from "@pervidere/schema/plugins";
import { sendSource } from "./pluginHost.ts";
import { stateOf, usePlugins } from "./pluginsStore.ts";

/*
 * A plugin's data sources (API v5), the app's side: a custom panel asks a running plugin for one of the
 * lists it declared (plugin.json `contributes.sources`), and the plugin answers with rows. The plugin's
 * code only answers: the rows are checked here (declared fields of the declared type, a link only to the
 * plugin's own link hosts, capped) and drawn by the app, so a panel never shows a plugin's page or markup.
 * The ask carries the fields a panel's block wants equal to a value, so a tracker can search for them; the
 * app tests every row again. Tested in test/pluginSources.test.ts.
 */

export interface SourceRow {
  id: string;
  values: Record<string, PanelValue | undefined>;
  url?: string;
  icon?: PluginIcon;
  tone?: PluginTone;
}
export interface SourceAnswer {
  rows: SourceRow[];
  /** Why there are none (or fewer than hoped), in the plugin's words. */
  note?: string;
  /** What some text fields hold now (a tracker's statuses), for the assistant that writes a panel. */
  hints?: Record<string, string[]>;
}
export interface SourceAsk {
  /** Field → the values a block wants it to equal (any of them). */
  where: Record<string, PanelValue[]>;
  /** Only the hints are wanted, no rows. */
  hints?: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const oneLine = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/[\r\n\t]+/g, " ").trim();
  return s && !hasControlChar(s) ? s.slice(0, max) : undefined;
};

/** A plugin's answer made safe, or what is wrong with it (told to the plugin, and the panel says it didn't answer). */
export function readAnswer(v: unknown, decl: PluginSourceDecl, links: readonly string[]): SourceAnswer | string {
  if (!isObj(v)) return "A source answers with an object: { rows, note, hints }";
  if (v.rows !== undefined && !Array.isArray(v.rows)) return "rows should be a list";
  const rows: SourceRow[] = [];
  const seen = new Set<string>();
  for (const r of ((v.rows as unknown[] | undefined) ?? []).slice(0, PLUGIN_SOURCE_LIMITS.rows)) {
    if (!isObj(r) || typeof r.id !== "string" || !r.id || r.id.length > PLUGIN_SOURCE_LIMITS.value || hasControlChar(r.id) || seen.has(r.id)) continue;
    seen.add(r.id);
    const given = isObj(r.values) ? r.values : {};
    const values: SourceRow["values"] = {};
    for (const f of decl.fields) {
      const x = given[f.id];
      if (f.type === "number") values[f.id] = typeof x === "number" && Number.isFinite(x) ? x : undefined;
      else if (f.type === "boolean") values[f.id] = typeof x === "boolean" ? x : undefined;
      else if (f.type === "time") values[f.id] = typeof x === "string" && x.length <= 40 && !Number.isNaN(Date.parse(x)) ? x : undefined;
      else if (f.type === "choice") values[f.id] = typeof x === "string" && (f.choices ?? []).includes(x) ? x : undefined;
      else values[f.id] = oneLine(x, PLUGIN_SOURCE_LIMITS.value);
    }
    const url = allowedUrl(r.url, links);
    rows.push({
      id: r.id,
      values,
      ...(url ? { url } : {}),
      ...(PLUGIN_ICONS.includes(r.icon as PluginIcon) ? { icon: r.icon as PluginIcon } : {}),
      ...((PLUGIN_TONES as readonly string[]).includes(r.tone as string) ? { tone: r.tone as PluginTone } : {}),
    });
  }
  const note = oneLine(v.note, PLUGIN_SOURCE_LIMITS.note);
  const hints: Record<string, string[]> = {};
  if (isObj(v.hints))
    for (const f of decl.fields) {
      const list = v.hints[f.id];
      if (f.type !== "text" || !Array.isArray(list)) continue;
      const kept = [...new Set(list.flatMap((x) => oneLine(x, 60) ?? []))].slice(0, 40);
      if (kept.length) hints[f.id] = kept;
    }
  return { rows, ...(note ? { note } : {}), ...(Object.keys(hints).length ? { hints } : {}) };
}

/** What the asks go through (tests swap it; there is no sandbox under bun). */
export const sourceIo = { sendSource };

interface Waiting {
  plugin: string;
  decl: PluginSourceDecl;
  done: (a: SourceAnswer) => void;
  timer: ReturnType<typeof setTimeout>;
}
const waiting = new Map<number, Waiting>();
let nextN = 0;

const infoOf = (id: string): PluginInfo | undefined => usePlugins.getState().list?.plugins.find((p) => p.id === id);
export const declOf = (plugin: string, source: string): PluginSourceDecl | undefined => infoOf(plugin)?.manifest?.contributes?.sources?.find((s) => s.id === source);
const nameOf = (plugin: string) => infoOf(plugin)?.manifest?.name ?? plugin;
const none = (note: string): SourceAnswer => ({ rows: [], note });

/** Whether the user turned the plugin on (it may still be starting). */
export const pluginOn = (plugin: string): boolean => {
  const s = usePlugins.getState();
  return !!infoOf(plugin) && !!s.consents[plugin]?.on && !s.masterOff;
};
const stateNow = (plugin: string) => {
  const info = infoOf(plugin);
  return info ? stateOf(info).state : undefined;
};
/** Waits while the plugin starts (the app just opened), at most `ms`. */
function whenStarted(plugin: string, ms: number): Promise<void> {
  if (stateNow(plugin) !== "starting") return Promise.resolve();
  return new Promise((done) => {
    const end = () => (clearTimeout(timer), stop(), done());
    const stop = usePlugins.subscribe(() => stateNow(plugin) !== "starting" && end());
    const timer = setTimeout(end, ms);
  });
}

/** Why a plugin's source has no rows before it is even asked; undefined when it can be asked. */
export function sourceBlocked(plugin: string, source: string): string | undefined {
  const name = nameOf(plugin);
  if (!infoOf(plugin)) return `The plugin "${plugin}" isn't installed. Add it in Settings › Plugins, or ask for the panel again without it.`;
  if (!declOf(plugin, source)) return `${name} has no list named "${source}" any more. Ask for the panel again.`;
  if (!pluginOn(plugin)) return `${name} is off. Turn it on in Settings › Plugins to see its rows here.`;
  return undefined;
}

/** Asks a plugin for one of its sources. It always answers: with rows, or with no rows and why. */
export async function askSource(plugin: string, source: string, ask: SourceAsk): Promise<SourceAnswer> {
  const blocked = sourceBlocked(plugin, source);
  if (blocked) return none(blocked);
  await whenStarted(plugin, 6000);
  const name = nameOf(plugin);
  const decl = declOf(plugin, source);
  if (!decl || stateNow(plugin) !== "running") return none(`${name} isn't running. Check it in Settings › Plugins, then try Refresh.`);
  const n = ++nextN;
  // only declared fields are named to the plugin
  const where = Object.fromEntries(Object.entries(ask.where).filter(([id]) => decl.fields.some((f) => f.id === id)));
  return new Promise((done) => {
    const quiet = () => (waiting.delete(n), done(none(`${name} didn't answer. Try Refresh. If it keeps happening, check Settings › Plugins.`)));
    waiting.set(n, { plugin, decl, done, timer: setTimeout(quiet, PLUGIN_SOURCE_LIMITS.answerMs) });
    if (!sourceIo.sendSource(plugin, source, n, { where, hints: ask.hints === true })) (clearTimeout(waiting.get(n)!.timer), quiet());
  });
}

/** A worker's `sources.answer(n, value)`: another plugin's request is left waiting for its own. Returns what is wrong, if anything. */
export function answerSource(from: string, n: number, value: unknown, links: readonly string[]): string | undefined {
  const w = waiting.get(n);
  if (!w || w.plugin !== from) return "Unknown request";
  clearTimeout(w.timer);
  waiting.delete(n);
  const name = nameOf(from);
  if (value === null) return void w.done(none(`${name} gave no rows. Try Refresh.`));
  const a = readAnswer(value, w.decl, links);
  if (typeof a === "string") {
    w.done(none(`${name}'s answer can't be shown (${a}). Check the plugin in Settings › Plugins.`));
    return a;
  }
  w.done(a);
  return undefined;
}

/** A stopped plugin's asks end now, not at their timeout. */
export function forgetSources(plugin: string) {
  for (const [n, w] of waiting) {
    if (w.plugin !== plugin) continue;
    clearTimeout(w.timer);
    waiting.delete(n);
    w.done(none(`${nameOf(plugin)} stopped. Check it in Settings › Plugins, then try Refresh.`));
  }
}
