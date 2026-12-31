import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCode, IconCopy, IconDiff, IconEdit, IconHistory, IconNewTab, IconOpen, IconPlus, IconRescan, IconScripts, IconSettings, IconTests, IconTrash } from "@pervidere/design-system/icons";
import type { HostRequestRow } from "@pervidere/schema";
import { useAgent } from "../../lib/agent.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { openChangesOf } from "../../lib/compareDialog.ts";
import { openGitLog, showRefHistory, useGitLog } from "../../lib/gitLog.ts";
import { openDiff } from "../../lib/gitStatus.ts";
import { showPanel } from "../../lib/panel.ts";
import { sourceOf } from "../../lib/panelCatalogue.ts";
import { cellText, type LiveRow, rowLook } from "../../lib/panelRows.ts";
import { isShown } from "../../lib/panelPlaces.ts";
import { duplicatePanel, entryOf, hidePanel, keepCopy, openPanelDialog, type PanelKey, panelClip, panelOf, panelViewId, pastePanel, sharePanel, stopSharing, usePanels } from "../../lib/panels.ts";
import { loadPanelData } from "../../lib/panelSources.ts";
import { type LiveButton, showPalette, trustProject } from "../../lib/panelCommands.ts";
import { type LiveSwitch, showInSettings } from "../../lib/panelSwitches.ts";
import { openTicket, viewKeyOf } from "../../lib/pluginBridge.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { useScripts } from "../../lib/scripts.ts";
import { showTests } from "../../lib/tests.ts";
import { viewInfo, whereIs } from "../../lib/viewContainers.ts";
import type { Place } from "../../lib/viewLayout.ts";
import { useExplorer } from "../../store.ts";
import { moveToEntries } from "../containers/viewMenus.tsx";
import { openMr } from "../gitlog/mrActions.ts";
import { mrMenu } from "../gitlog/mrMenus.tsx";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { historyEntries } from "../menus/historyMenu.tsx";
import { askClaudePath } from "../menus/fileTreeMenu.tsx";
import { copyText, groups, I, later } from "../menus/menuParts.ts";

/*
 * Custom panels: what a click on a row opens and every right-click menu (CLAUDE.md: every surface has one),
 * in the shared group order: navigate · the place's own · copy and reveal · Ask Claude · destructive last.
 * A row's menu is its kind's: a merge request has the Git workspace's own menu, a file the paths and reveal
 * of every file. The recipe has no say in it. Tested in test/panelMenus.test.ts.
 */

const item = (value: string, label: string, onSelect: () => void, more: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...more });
const root = () => useExplorer.getState().snapshot?.rootDir;

/** The request in the Compare dialog; the repository is read first when the Git workspace hasn't been opened yet. */
export async function openRequest(r: HostRequestRow) {
  const dir = root();
  const ready = () => useGitLog.getState().dir === dir && !!useGitLog.getState().refs;
  if (dir && !ready()) {
    openGitLog(dir);
    await new Promise<void>((done) => {
      const stop = useGitLog.subscribe(() => ready() && (stop(), done()));
      setTimeout(() => (stop(), done()), 8000);
    });
  }
  openMr(r);
}

/** What a click (or Enter) on a row does: it opens the thing inside the app. */
export function openRow(r: LiveRow) {
  if (r.request) return void openRequest(r.request);
  if (r.branch) return showRefHistory(r.branch.ref, root());
  if (r.file) return r.file.status === "deleted" ? openChangesOf(r.file.path) : openDiff(r.file.path);
  if (r.test) return openCode({ file: r.test.file, line: r.test.line ?? 1 });
  if (r.script) {
    useScripts.getState().show(r.script.name);
    showPanel("scripts");
  }
  // a plugin's row: its tab in the plugin's own workspace (a source with no such view has nothing to open)
  if (r.item?.view) {
    const look = rowLook(r);
    openTicket(viewKeyOf(r.item.plugin, r.item.view), { row: r.id, title: look.label, icon: look.icon, tone: look.tone, ...(look.kicker ? { kicker: look.kicker } : {}), ...(r.url ? { url: r.url } : {}) });
  }
}

/** Copy ▸ every field the row has, under the catalogue's names. */
function copyFields(source: string, r: LiveRow): MenuEntry {
  const fields = (sourceOf(source)?.fields ?? []).filter((f) => cellText(f, r.values[f.id]) !== "" && f.type !== "boolean");
  const link = r.item && r.url ? [item("copy:link", "Link", () => copyText(r.url!, "the link"))] : [];
  return { type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [...fields.slice(0, 8).map((f) => item(`copy:${f.id}`, f.label, () => copyText(String(r.values[f.id]), f.label.toLowerCase()))), ...link] };
}

/** A row's menu, by what the row is. */
export function rowMenu(source: string, r: LiveRow): MenuEntry[] {
  if (r.request) return mrMenu(r.request, { picked: true });
  const open = later(() => openRow(r));
  if (r.branch)
    return groups(
      [item("history", "Show its history", open, { icon: <IconHistory size={I} /> })],
      [copyFields(source, r)],
      [item("ask", "Ask Claude about this branch", () => askAbout(`the branch ${r.branch!.name}`), { icon: <IconAgent size={I} /> })],
    );
  if (r.file) {
    const gone = r.file.status === "deleted";
    return groups(
      [item("diff", "Show changes", gone ? later(open) : open, { icon: <IconDiff size={I} /> }), ...(gone ? [] : [item("code", "Open file", later(() => openCode({ file: r.file!.path, line: 1 })), { icon: <IconCode size={I} /> })])],
      [pathCopySubmenu(r.file.path), ...(gone ? [] : revealEntries(r.file.path))],
      gone ? [] : [askClaudePath({ path: r.file.path, folder: false })],
    );
  }
  if (r.test)
    return groups(
      [item("code", "Open the test", open, { icon: <IconCode size={I} /> }), item("tests", "Show in Tests", later(() => showTests()), { icon: <IconTests size={I} /> })],
      [copyFields(source, r)],
      [askClaudePath({ path: r.test.file, folder: false })],
    );
  if (r.item) {
    const look = rowLook(r);
    const what = [look.kicker, look.label].filter(Boolean).join(" ");
    return groups(
      r.item.view ? [item("open", `Open in ${r.item.name}`, open, { icon: <IconOpen size={I} /> })] : [],
      [copyFields(source, r), ...browserEntry(r)],
      [item("ask", "Ask Claude about this ticket", () => askAbout(`the ${r.item!.name} ticket ${what}`), { icon: <IconAgent size={I} /> })],
    );
  }
  return groups([item("output", "Show its output", open, { icon: <IconScripts size={I} /> })], [copyFields(source, r)]);
}

function askAbout(what: string) {
  const st = useAgent.getState();
  if (!st.open) st.setOpen(true);
  st.insertText(`About ${what}: `);
}

/** A row's link in the browser: only what the source gave. */
export const browserEntry = (r: LiveRow): MenuEntry[] => (r.url && !r.request ? [item("browser", "Open in browser", () => openInBrowser(r.url!), { icon: <IconNewTab size={I} /> })] : []);

/** A block's heading or empty space: its own refresh, and what the block reads. */
export function blockMenu(key: PanelKey, source: string | undefined): MenuEntry[] {
  const s = source ? sourceOf(source) : undefined;
  return groups([refreshEntry(key)], s ? [item("copy:source", `Copy what it reads (${s.title})`, () => copyText(s.id, "the source"), { icon: <IconCopy size={I} /> })] : [], [changeEntry(key)]);
}

/** A button of a panel: Run │ Trust the project… (when that is what it waits for) · Show the command palette │ Copy ▸ │ Change with an assistant… */
export function buttonMenu(key: PanelKey, b: LiveButton): MenuEntry[] {
  return groups(
    [item("run", "Run", later(b.run), { disabled: !!b.blocked, ...(b.keys ? { hint: b.keys } : {}) })],
    [...(b.untrusted ? [item("trust", "Trust the project…", later(trustProject))] : []), item("palette", "Show the command palette", later(showPalette))],
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [item("copy:name", "Name", () => copyText(b.label, "the name")), ...(b.keys ? [item("copy:keys", "Shortcut", () => copyText(b.keys!, "the shortcut"))] : []), ...(b.blocked ? [item("copy:why", "Why it can't run", () => copyText(b.blocked!, "the reason"))] : [])] }],
    [changeEntry(key)],
  );
}

/** A switch of a panel: Show in Settings │ Turn on / off │ Copy ▸ │ Change with an assistant… */
export function switchMenu(key: PanelKey, s: LiveSwitch, on: boolean): MenuEntry[] {
  return groups(
    [item("settings", "Show in Settings", later(() => showInSettings(s)), { icon: <IconSettings size={I} /> })],
    [item("toggle", on ? "Turn off" : "Turn on", () => s.set(!on))],
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [item("copy:name", "Name", () => copyText(s.label, "the name")), item("copy:place", "Where it is in Settings", () => copyText(`Settings › ${s.section} › ${s.label}`, "the place"))] }],
    [changeEntry(key)],
  );
}

const refreshEntry = (key: PanelKey) =>
  item("refresh", "Refresh", () => {
    const p = panelOf(key);
    if (p) loadPanelData(p, root(), true);
  }, { icon: <IconRescan size={I} /> });
const changeEntry = (key: PanelKey) => item("change", "Change with an assistant…", later(() => openPanelDialog({ mode: "change", key })), { icon: <IconAgent size={I} /> });

/**
 * The panel's own menu (its bar, its empty space, its row in Agents & flows, the "…" button): Show · Refresh ·
 * New panel… │ Rename… · Duplicate · Move to ▸ │ Copy ▸ · Show its file │ Change with an assistant… │ Delete…
 */
export function panelMenu(key: PanelKey, o: { show?: () => void } = {}): MenuEntry[] {
  const e = entryOf(key);
  if (!e) return newPanelMenu();
  const usable = "panel" in e;
  const view = viewInfo(panelViewId(key));
  const at = view ? whereIs(view.id) : undefined;
  const file = `${e.scope === "user" ? "~/" : ""}.claude/panels/${e.name}.json`;
  return groups(
    [...(o.show && usable ? [item("show", "Show panel", later(o.show), { icon: <IconOpen size={I} /> })] : []), ...(usable ? [refreshEntry(key)] : []), newPanelEntry()],
    usable ? [item("rename", "Rename…", later(() => openPanelDialog({ mode: "rename", key })), { icon: <IconEdit size={I} /> }), item("duplicate", "Duplicate", () => void duplicatePanel(key), { icon: <IconCopy size={I} /> }), ...(view && at ? [moveToEntries(view, at)] : [])] : [],
    // sharing (IDE-195): yours goes to the project; the project's can be copied or taken back
    usable
      ? e.scope === "user"
        ? [item("share", "Share with the project", () => void sharePanel(key))]
        : [item("keep", "Keep a copy for me", () => void keepCopy(key)), item("unshare", "Stop sharing (keep for me only)", () => void stopSharing(key)), ...(isShown(usePanels.getState().root, e) ? [item("hide", "Hide from the side bar", () => hidePanel(key))] : [])]
      : [],
    [
      { type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [item("copy:title", "Title", () => copyText("panel" in e ? e.panel.title : e.name, "the title")), item("copy:file", "File path", () => copyText(file, "the path")), ...(usable ? [item("copy:recipe", "Panel, to paste elsewhere", () => copyText(panelClip(key) ?? "", "the panel"))] : [])] },
      ...(e.scope === "project" ? [item("file", "Show its file", later(() => openCode({ file: `.claude/panels/${e.name}.json`, line: 1 })), { icon: <IconCode size={I} /> }), ...historyEntries(`.claude/panels/${e.name}.json`)] : []),
    ],
    usable ? [changeEntry(key)] : [],
    [item("delete", "Delete…", later(() => openPanelDialog({ mode: "delete", key })), { icon: <IconTrash size={I} /> })],
  );
}

/** `at`: picked on a rail, where nothing around it says what a panel is, so it says so itself. */
const newPanelEntry = (at?: Place) => {
  const open = !!usePanels.getState().root;
  return item("new", "New panel…", later(() => openPanelDialog({ mode: "new", ...(at ? { at } : {}) })), { icon: <IconPlus size={I} />, disabled: !open, ...(at ? { note: open ? "Say what it should show; an assistant makes it" : "Open a project first" } : {}) });
};
/** Where there is no panel yet (the Panels section's heading and empty space). */
export const newPanelMenu = (at?: Place): MenuEntry[] => [newPanelEntry(at), pasteEntry(at)];
/** An icon's menu on a rail with New panel… after what it shows (contract IDE-209): the panel opens in that icon's place. */
export function withNewPanel(entries: MenuEntry[], at: Place): MenuEntry[] {
  const i = entries.findIndex((e) => e.type === "separator");
  const own: MenuEntry[] = [{ type: "separator" }, newPanelEntry(at)];
  return i < 0 ? [...entries, ...own] : [...entries.slice(0, i), ...own, ...entries.slice(i)];
}
/** Paste panel: what Copy ▸ Panel gave, checked by the server as strictly as an assistant's answer, saved for you. */
const pasteEntry = (at?: Place) =>
  item(
    "paste",
    "Paste panel",
    () =>
      void (async () => {
        let text = "";
        try {
          text = await navigator.clipboard.readText();
        } catch {
          return useExplorer.getState().notify("The app couldn't read the clipboard. Allow it for this window, then paste again.", "warning");
        }
        const wrong = await pastePanel(text, "user", at);
        if (wrong) useExplorer.getState().notify(wrong, "failed");
      })(),
    { disabled: !usePanels.getState().root },
  );

/** Read by the tests: what a row of each kind says first. */
export const rowTitle = (r: LiveRow) => [rowLook(r).kicker, rowLook(r).label].filter(Boolean).join(" ");
