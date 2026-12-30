import { PANEL_COMMANDS, type PanelCommand, panelCommand } from "@pervidere/schema/panels";
import { openPalette } from "./codeEditor.ts";
import { type Command, listCommands } from "./commands.ts";
import { reviewTrust, useTrust } from "./workspaceTrust.ts";
import { useExplorer } from "../store.ts";

/*
 * The app's commands a panel may show as buttons (contracts IDE-192 to IDE-194): each id of the schema's
 * PANEL_COMMANDS found in the command palette's own list, so a button runs exactly what the palette runs
 * and says what the palette says. A recipe names an id and nothing else. One of the "run" group works only
 * in a project you trust. test/panelCommands.test.ts keeps every command of the palette in one of the
 * schema's two lists.
 */
export interface LiveButton {
  decl: PanelCommand;
  /** The palette's name for it now, else the schema's. */
  label: string;
  keys?: string;
  /** Why it can't run now; then `run` does nothing. */
  blocked?: string;
  /** Blocked only because the project isn't trusted. */
  untrusted?: boolean;
  run: () => void;
}

const root = () => useExplorer.getState().snapshot?.rootDir;
export const projectTrusted = () => {
  const r = root();
  return !!r && useTrust.getState().trusted[r] === true;
};
export const TRUST_FIRST = "Trust the project to run this";

/** A button as it stands now. `commands` is the palette's list (read once per block). */
export function liveButton(id: string, commands: readonly Command[] = listCommands(), trusted = projectTrusted()): LiveButton | undefined {
  const decl = panelCommand(id);
  if (!decl) return undefined;
  const now = commands.find((c) => c.id === id);
  const untrusted = decl.group === "run" && !trusted;
  const blocked = untrusted ? TRUST_FIRST : now ? undefined : `${decl.label} needs ${decl.needs ?? "something that isn't there now"}`;
  return {
    decl,
    label: now?.label ?? decl.label,
    ...(now?.keys ? { keys: now.keys } : {}),
    ...(blocked ? { blocked } : {}),
    ...(untrusted ? { untrusted } : {}),
    run: () => {
      // found again at the click: what the palette offers may have changed since the panel was drawn
      if (decl.group === "run" && !projectTrusted()) return;
      listCommands().find((c) => c.id === id)?.run();
    },
  };
}
export const liveButtons = (ids: readonly string[]): LiveButton[] => {
  const commands = listCommands();
  const trusted = projectTrusted();
  return ids.flatMap((id) => liveButton(id, commands, trusted) ?? []);
};
export const showPalette = () => openPalette("commands");
export const trustProject = () => reviewTrust();
export const allPanelCommands = () => PANEL_COMMANDS;
