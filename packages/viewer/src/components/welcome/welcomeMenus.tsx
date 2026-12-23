import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCheck, IconClose, IconCopy, IconExternal, IconOpen, IconPlay, IconRescan, IconSettings, IconSplit, IconTerminal, IconTicket } from "@pervidere/design-system/icons";
import type { BranchIssue } from "@pervidere/schema/plugins";
import { openCodeToSide, openPlainFile, useCodeEditor, closeAllTabs } from "../../lib/codeEditor.ts";
import { newTerminal, typeInto, useTerminals } from "../../lib/terminal.ts";
import { MOD } from "../../lib/views.tsx";
import { closeWelcome, setWelcomeOpens, WELCOME_OPTIONS, type WelcomeOpens } from "../../lib/welcome.ts";
import type { Step } from "../../lib/welcomeSteps.ts";
import { useExplorer } from "../../store.ts";
import { copySubmenu, copyText, groups, I, later, showInSubmenu } from "../menus/elementMenu.tsx";
import { installEntries, openPackagesSettings, type PackagesActions } from "../packages/packagesMenus.tsx";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { attachEntries } from "../tickets/ticketMenus.tsx";
import { askClaudePath } from "../menus/fileTreeMenu.tsx";

/* The Welcome tab's right-click menus, in the house order: navigate · own actions · copy · Ask Claude · closing last. */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });

export const openWelcomeSettings = () => useExplorer.getState().setSettingsOpen(true, "Welcome");
const settingsItem = () => item("settings", "Welcome settings…", later(openWelcomeSettings), { icon: <IconSettings size={I} /> });

/** What opens the tab by itself, ticked: a click switches one. */
const opensItems = (opens: WelcomeOpens) => WELCOME_OPTIONS.map((w) => item(`opens:${w.value}`, w.label, () => setWelcomeOpens(w.value, !opens[w.value]), { icon: opens[w.value] ? <IconCheck size={I} /> : undefined }));
/** The footer's "Open this tab". */
export const opensEntries = (opens: WelcomeOpens): MenuEntry[] => groups(opensItems(opens), [settingsItem()]);

/** The tab, and the page's empty area. */
export function welcomeTabEntries(o: { opens: WelcomeOpens; files: number; check: () => void }): MenuEntry[] {
  return groups(
    [item("check", "Check again what is missing", o.check, { icon: <IconRescan size={I} /> })],
    [
      {
        type: "submenu",
        value: "opens",
        label: "Open this tab",
        entries: opensItems(o.opens),
      },
      settingsItem(),
    ],
    [
      item("close", "Close", () => closeWelcome(), { icon: <IconClose size={I} />, hint: `${MOD}W` }),
      item("others", "Close others", closeAllTabs, { disabled: !o.files }),
      item("all", "Close all", () => (closeWelcome(), closeAllTabs())),
    ],
  );
}

/** A setup step: do it, by hand in the Terminal, or skip it. */
export function stepEntries(s: Step, o: { run: () => void; output: () => void; skip: (on: boolean) => void; packages?: PackagesActions }): MenuEntry[] {
  const open = s.state === "todo" || s.state === "failed" || s.state === "skipped";
  return groups(
    [
      ...(o.packages ? installEntries(o.packages, !open) : [item("run", s.action, o.run, { icon: <IconPlay size={I} />, disabled: !open })]),
      ...(s.command ? [item("terminal", "Run in the Terminal", later(() => void runInTerminal(s.command!)), { icon: <IconTerminal size={I} />, disabled: !open })] : []),
      ...(s.script ? [item("output", "Show its output", later(o.output), { disabled: s.state === "todo" || s.state === "skipped" })] : []),
      ...(s.state === "skipped" ? [item("unskip", "Don't skip this step", () => o.skip(false))] : [item("skip", "Skip this step", () => o.skip(true), { disabled: s.state !== "todo" })]),
    ],
    s.command ? [item("copy", "Copy the command", () => copyText(s.command!, "the command"), { icon: <IconCopy size={I} /> })] : [],
    o.packages && [item("packages-settings", "Package settings…", later(openPackagesSettings), { icon: <IconSettings size={I} /> })],
  );
}

/** A new shell in the project with the command typed in and run. */
async function runInTerminal(command: string) {
  const root = useExplorer.getState().snapshot?.rootDir;
  const before = new Set(useTerminals.getState().terminals.map((t) => t.id));
  await newTerminal();
  const s = useTerminals.getState();
  const id = root ? s.active[root] : undefined;
  if (id && !before.has(id)) typeInto(id, `${command}\r`);
}

/** Opens a file with Code beside it. */
export function openToSide(file: string) {
  openPlainFile(file);
  if (useCodeEditor.getState().active === file) openCodeToSide();
}

/** A file or route row (`id`: its element, when the scan has one). */
export function fileRowEntries(file: string, id: string | undefined, open: () => void, ai: boolean): MenuEntry[] {
  const copy = (id && copySubmenu([id])) || pathCopySubmenu(file);
  const show = id ? showInSubmenu(id) : undefined;
  return groups(
    [item("open", "Open", open, { icon: <IconOpen size={I} /> }), item("side", "Open to the side", () => openToSide(file), { icon: <IconSplit size={I} /> })],
    [copy, ...(show ? [show] : []), ...revealEntries(file)],
    ai ? [askClaudePath({ path: file, folder: false })] : [],
  );
}

/** The branch's ticket. */
export function ticketEntries(issue: BranchIssue, o: { url?: string; open: () => void; browser: () => void; plan?: () => void; attach: () => void; detach: () => void }): MenuEntry[] {
  return groups(
    [
      item("ticket", "Open the ticket", o.open, { icon: <IconTicket size={I} /> }),
      ...(o.url ? [item("browser", "Open in the browser", o.browser, { icon: <IconExternal size={I} /> })] : []),
    ],
    attachEntries(issue, o),
    [
      ...(o.url ? [item("copy-link", "Copy the link", () => copyText(o.url!, "the link"), { icon: <IconCopy size={I} /> })] : []),
      item("copy-key", `Copy ${issue.kicker}`, () => copyText(issue.kicker, issue.kicker), { icon: <IconCopy size={I} /> }),
    ],
    o.plan ? [item("plan", "Ask Claude for a plan", o.plan, { icon: <IconAgent size={I} /> })] : [],
  );
}

/** A plain row (Render tree, Diagram, New worktree…): what a click does. */
export const rowEntries = (label: string, open: () => void): MenuEntry[] => [item("open", label, later(open), { icon: <IconOpen size={I} /> })];
