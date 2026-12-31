import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconClose, IconCopy, IconFile, IconOpen, IconPlay, IconRescan, IconSettings, IconStar } from "@pervidere/design-system/icons";
import type { PackageChange, PackageFolder } from "@pervidere/schema";
import { openCode, openPlainFile } from "../../lib/codeEditor.ts";
import { checkPackages, dismissPackages, ignoreFolder, installAndRunAgain, installPackages, notNow, type PackagesFailure, usePackages } from "../../lib/packages.ts";
import { causeText, changeText, failedText, folderText } from "../../lib/packagesText.ts";
import { useScripts } from "../../lib/scripts.ts";
import { openWelcome } from "../../lib/welcome.ts";
import { showCode, useExplorer } from "../../store.ts";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { copyText, groups, I, later } from "../menus/menuParts.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";

/*
 * The outdated packages' right-click menus (the status bar's list, the Welcome step, a script
 * that failed because of them), in the house order: navigate · own actions · copy · Ask Claude · putting away last.
 */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });
export const openPackagesSettings = () => useExplorer.getState().setSettingsOpen(true, "Project");
/** A folder as shown: its path, the project's own by its folder's name. */
export const folderName = (f: Pick<PackageFolder, "path" | "dir">) => f.path || f.dir.split("/").pop() || f.dir;
const under = (f: PackageFolder, file: string) => (f.path ? `${f.path}/${file}` : file);
/** The package.json that asks for a package, relative to the project ("../" goes away: `packages/a/../b`). */
export const askingFile = (f: PackageFolder, c: PackageChange) => {
  const out: string[] = [];
  for (const p of under(f, c.in[0] ? `${c.in[0]}/package.json` : "package.json").split("/")) if (p === ".." && out.length && out.at(-1) !== "..") out.pop(); else out.push(p);
  return out.join("/");
};
export function openAsking(f: PackageFolder, c: PackageChange) {
  const file = askingFile(f, c);
  if (file.startsWith("../")) return useExplorer.getState().notify(`${file} is outside the project`, "warning");
  if (!c.line) return openPlainFile(file);
  showCode();
  openCode({ file, line: c.line });
}

/** What the menus act with. */
export interface PackagesActions {
  folders: readonly PackageFolder[];
  busy: boolean;
  /** Every folder, or the ones named. */
  install: (dirs?: string[]) => void;
  check: () => void;
  welcome: () => void;
  dismiss: () => void;
  ignore: (dir: string) => void;
  output: () => void;
}
export const packagesActions = (root: string, folders: readonly PackageFolder[]): PackagesActions => ({
  folders,
  busy: !!usePackages.getState().busy[root],
  install: (dirs) => void installPackages(root, dirs),
  check: () => void checkPackages(root),
  welcome: () => openWelcome(root),
  dismiss: () => dismissPackages(root),
  ignore: ignoreFolder,
  output: () => useScripts.getState().show("(install)"),
});

/** Install all · Install in ▸ · Check again. */
export function installEntries(a: PackagesActions, disabled = a.busy): MenuEntry[] {
  return [
    item("install", a.folders.length > 1 ? "Install all" : "Install", () => a.install(), { icon: <IconPlay size={I} />, disabled }),
    ...(a.folders.length > 1 ? [{ type: "submenu" as const, value: "install-in", label: "Install in", entries: a.folders.map((f) => item(`install:${f.path}`, folderName(f), () => a.install([f.dir]), { disabled })) }] : []),
    item("check", "Check again", a.check, { icon: <IconRescan size={I} />, disabled: a.busy }),
  ];
}

const allText = (folders: readonly PackageFolder[]) => folders.map((f) => folderText(f, folderName(f))).join("\n\n");

/** The whole notice. `show`: from the chip, drops the list down. */
export function packagesEntries(a: PackagesActions, show?: () => void): MenuEntry[] {
  return groups(
    [...(show ? [item("show", "Show the packages", show, { icon: <IconOpen size={I} /> })] : []), item("welcome", "Open in Welcome", later(a.welcome), { icon: <IconStar size={I} /> })],
    [...installEntries(a), item("packages-settings", "Package settings…", later(openPackagesSettings), { icon: <IconSettings size={I} /> })],
    [item("copy-list", "Copy the list", () => copyText(allText(a.folders), "the list"), { icon: <IconCopy size={I} /> })],
    [item("ask", "Ask Claude what changed", later(() => askClaudeAbout(`${causeText(a.folders)}.\n${allText(a.folders)}`)), { icon: <IconAgent size={I} /> })],
    [item("dismiss", "Dismiss until they change", a.dismiss, { icon: <IconClose size={I} /> })],
  );
}

/** One folder. */
export function folderEntries(f: PackageFolder, a: PackagesActions): MenuEntry[] {
  const file = under(f, "package.json");
  return groups(
    [
      item("open", "Open package.json", later(() => openPlainFile(file)), { icon: <IconFile size={I} /> }),
      ...(f.lockfile && f.lockfile !== "bun.lockb" ? [item("lockfile", `Open ${f.lockfile}`, later(() => openPlainFile(under(f, f.lockfile!))), { icon: <IconFile size={I} /> })] : []),
    ],
    [
      item("install", "Install here", () => a.install([f.dir]), { icon: <IconPlay size={I} />, disabled: a.busy }),
      // a subfolder's install isn't one of the Scripts tab's
      ...(f.path ? [] : [item("output", "Show the install output", later(a.output))]),
    ],
    [item("copy-command", "Copy the command", () => copyText(f.command, "the command"), { icon: <IconCopy size={I} /> }), pathCopySubmenu(file), ...revealEntries(file)],
    [item("ask", "Ask Claude about these updates", later(() => askClaudeAbout(folderText(f, folderName(f)))), { icon: <IconAgent size={I} /> })],
    [item("ignore", "Ignore this folder", () => a.ignore(f.dir), { icon: <IconClose size={I} /> })],
  );
}

/** One package. */
export function packageEntries(f: PackageFolder, c: PackageChange, a: PackagesActions): MenuEntry[] {
  return groups(
    [
      item("line", "Go to its line in package.json", later(() => openAsking(f, c)), { icon: <IconFile size={I} /> }),
      ...(f.lockfile && f.lockfile !== "bun.lockb" ? [item("lockfile", `Open ${f.lockfile}`, later(() => openPlainFile(under(f, f.lockfile!))), { icon: <IconFile size={I} /> })] : []),
    ],
    [item("install", "Install here", () => a.install([f.dir]), { icon: <IconPlay size={I} />, disabled: a.busy })],
    [item("copy-name", "Copy name and version", () => copyText(`${c.name}@${c.want}`, `${c.name}@${c.want}`), { icon: <IconCopy size={I} /> })],
    [item("ask", "Ask Claude about this update", later(() => askClaudeAbout(changeText(c))), { icon: <IconAgent size={I} /> })],
  );
}

/** A script that failed because of its packages. */
export function failureEntries(f: PackagesFailure, busy: boolean): MenuEntry[] {
  return groups(
    [
      item("install-again", "Install and run again", () => void installAndRunAgain(f), { icon: <IconPlay size={I} />, disabled: busy }),
      item("packages-settings", "Package settings…", later(openPackagesSettings), { icon: <IconSettings size={I} /> }),
    ],
    [
      item("copy-reason", "Copy the reason", () => copyText(failedText(f.script, f.culprits), "the reason"), { icon: <IconCopy size={I} /> }),
      item("copy-command", "Copy the command", () => copyText(f.folder.command, "the command")),
      item("copy-list", "Copy the list", () => copyText(folderText(f.folder, folderName(f.folder)), "the list")),
    ],
    [item("not-now", "Not now", () => notNow(f.run), { icon: <IconClose size={I} /> })],
  );
}
