import { PANEL_SOURCES, type PanelSource, panelSource, pluginPanelSources } from "@pervidere/schema/panels";
import type { PluginList } from "@pervidere/schema/plugins";
import { usePlugins } from "./pluginsStore.ts";

/*
 * Every source a custom panel can read here: the app's own (schema/src/panels.ts), then the lists the
 * installed plugins declare (API v5, `plugin:<plugin>/<source>`). Whether a plugin is on doesn't change
 * the catalogue: a panel made with Jira stays a valid panel while Jira is off, and says so in its blocks
 * (lib/pluginSources.ts). The servers build the same list from the plugins folder (scanner pluginSourcesOf).
 */

let memo: { list: PluginList | undefined; sources: readonly PanelSource[] } = { list: undefined, sources: PANEL_SOURCES };
export function catalogueOf(list: PluginList | undefined): readonly PanelSource[] {
  if (memo.list === list) return memo.sources;
  const more = pluginPanelSources((list?.plugins ?? []).filter((p) => !!p.manifest && !p.errors.length && !p.incompatible));
  memo = { list, sources: more.length ? [...PANEL_SOURCES, ...more] : PANEL_SOURCES };
  return memo.sources;
}
export const catalogue = () => catalogueOf(usePlugins.getState().list);
export const useCatalogue = () => catalogueOf(usePlugins((s) => s.list));
export const sourceOf = (id: string): PanelSource | undefined => panelSource(id, catalogue());

/** The plugin sources whose plugin is on: what an assistant is told about when it writes a panel. */
export function sourcesOn(): PanelSource[] {
  const s = usePlugins.getState();
  return s.masterOff ? [] : catalogue().filter((x) => x.plugin && s.consents[x.plugin.id]?.on);
}
