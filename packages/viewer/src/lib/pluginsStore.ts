import type { PluginInfo, PluginList } from "@pervidere/schema/plugins";
import { create } from "zustand";
import { type Consents, pluginState, type PluginStateName } from "./pluginRules.ts";
import { readSetting } from "./settings.ts";

/* The plugins there are and what each does now. Apart from plugins.ts, which starts them. */

export type RuntimeState = { status: "starting" | "running" | "failed"; reason?: string };

export interface PluginsState {
  list?: PluginList;
  loading: boolean;
  error?: string;
  consents: Consents;
  masterOff: boolean;
  /** A20: code plugins not started because the app closed while starting them. */
  paused: boolean;
  runtime: Record<string, RuntimeState>;
  /** Messages over the size limit, and plugin notices not shown, per plugin (the Plugins page's only counts). */
  dropped: Record<string, { messages: number; notices: number }>;
  /** Warnings the viewer found (themes, grammars, extensions), per plugin. */
  found: Record<string, string[]>;
  /** A language the breaker turned off (A11c), per plugin. */
  slow: Record<string, string>;
  /** The status items' texts: `<plugin>/<item>` → text. */
  status: Record<string, string>;
}

export const CONSENTS = "pervidere.plugins";

export const MASTER = "pervidere.pluginsOff";

export const usePlugins = create<PluginsState>(() => ({
  loading: false,
  consents: readSetting<Consents>(CONSENTS, {}),
  masterOff: readSetting(MASTER, false),
  paused: false,
  runtime: {},
  dropped: {},
  found: {},
  slow: {},
  status: {},
}));

/** A plugin's state as the page shows it (consent + listing + what its sandbox did). */
export function stateOf(info: PluginInfo, s: Pick<PluginsState, "consents" | "runtime" | "paused" | "masterOff"> = usePlugins.getState()): { state: PluginStateName | "starting" | "running" | "failed" | "paused"; reason?: string } {
  const base = pluginState(info, s.consents[info.id]);
  if (base.state !== "run") return base;
  // the master switch (D4): nothing runs, the row keeps its own state ("On · all off")
  if (s.masterOff) return { state: "on" };
  if (s.paused) return { state: "paused" };
  const r = s.runtime[info.id];
  return r ? { state: r.status, reason: r.reason } : { state: "starting" };
}

/** Reads the plugins folder again; plugins.ts, which then starts and stops them, puts itself here. */
export const pluginFolder: { read: () => Promise<void> } = { read: async () => {} };
