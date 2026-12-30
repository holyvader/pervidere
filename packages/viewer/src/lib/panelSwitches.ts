import { setThemeSync, useAppThemes } from "@pervidere/design-system";
import { PANEL_SWITCHES, type PanelSwitch, panelSwitch } from "@pervidere/schema/panels";
import { setEditorPrefs, useEditorPrefs } from "./editorPrefs.ts";
import { setPackagesSetting, usePackages } from "./packages.ts";
import { setUpdatesSetting, useUpdatesSettings } from "./updatesSettings.ts";
import { useExplorer } from "../store.ts";

/*
 * The app's switches a panel may show (stage 3 of custom panels; contract IDE-190, IDE-191): each id of
 * the schema's PANEL_SWITCHES bound to the very store Settings reads and writes, so a switch in a panel
 * and the one in Settings are one switch. A recipe names an id and nothing else; what isn't bound here
 * can't be drawn. test/panelSwitches.test.ts keeps the two lists and the Settings dialog's names equal.
 */
interface Binding {
  /** A hook: whether it is on now. */
  use: () => boolean;
  set: (on: boolean) => void;
}
const explorer = (key: "watchFiles" | "animateEdges" | "addWithFile" | "showAssets", set: "setWatchFiles" | "setAnimateEdges" | "setAddWithFile" | "setShowAssets"): Binding => ({
  use: () => useExplorer((s) => s[key]),
  set: (on) => useExplorer.getState()[set](on),
});
const editor = (key: "wrap" | "stickyScroll" | "previewTabs" | "followFile"): Binding => ({ use: () => useEditorPrefs((s) => s[key]), set: (on) => setEditorPrefs({ [key]: on }) });
const updates = (key: "whatChanged" | "outside" | "chip"): Binding => ({ use: () => useUpdatesSettings((s) => s[key]), set: (on) => setUpdatesSetting(key, on) });
const packages = (key: "on" | "subfolders"): Binding => ({ use: () => usePackages((s) => s[key]), set: (on) => setPackagesSetting(key, on) });

export const SWITCH_BINDINGS: Readonly<Record<string, Binding>> = {
  "theme-sync": { use: () => useAppThemes().sync, set: setThemeSync },
  watch: explorer("watchFiles", "setWatchFiles"),
  packages: packages("on"),
  "packages-subfolders": packages("subfolders"),
  "what-changed": updates("whatChanged"),
  "what-changed-outside": updates("outside"),
  "what-changed-chip": updates("chip"),
  animate: explorer("animateEdges", "setAnimateEdges"),
  "with-file": explorer("addWithFile", "setAddWithFile"),
  assets: explorer("showAssets", "setShowAssets"),
  "code-wrap": editor("wrap"),
  "code-sticky": editor("stickyScroll"),
  "preview-tabs": editor("previewTabs"),
  "follow-file": editor("followFile"),
};

export interface LiveSwitch extends PanelSwitch {
  use: () => boolean;
  set: (on: boolean) => void;
}
/** A switch a panel may show, or nothing: an id the app doesn't offer in panels is never drawn. */
export function liveSwitch(id: string): LiveSwitch | undefined {
  const decl = panelSwitch(id);
  const bound = Object.hasOwn(SWITCH_BINDINGS, id) ? SWITCH_BINDINGS[id] : undefined;
  return decl && bound ? { ...decl, ...bound } : undefined;
}
export const liveSwitches = (): LiveSwitch[] => PANEL_SWITCHES.flatMap((s) => liveSwitch(s.id) ?? []);
/** Settings, at the switch's own section. */
export const showInSettings = (s: PanelSwitch) => useExplorer.getState().setSettingsOpen(true, s.section);
