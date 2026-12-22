import type { CloneHost, CloneRepo } from "@pervidere/schema";
import type { MenuEntry } from "@pervidere/design-system";
import { IconCheck, IconCopy, IconDownload, IconExternal, IconFolderOpen, IconLink, IconRescan } from "@pervidere/design-system/icons";
import { copyText, groups, I } from "../menus/elementMenu.tsx";

/*
 * The Clone dialog's right-click menus (CLAUDE.md: every surface has one; they render inside the
 * dialog through openMenu): a repository row, a host chip, and the dialog's own area. Group order:
 * navigate · the place's own actions · copy.
 */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });

export interface RepoMenuActions {
  clone: () => void;
  openOnHost: (url: string) => void;
  /** Clone over the other protocol than the host's. */
  cloneWith?: { label: string; run: () => void };
}

/** A repository row: Open on <host> · Clone / Clone with SSH|HTTPS · Copy ▸. */
export function repoMenuEntries(r: CloneRepo, a: RepoMenuActions): MenuEntry[] {
  const copy: MenuEntry[] = [
    item("copy:https", "HTTPS clone URL", () => copyText(r.httpsUrl, "the HTTPS clone URL")),
    ...(r.sshUrl ? [item("copy:ssh", "SSH clone URL", () => copyText(r.sshUrl!, "the SSH clone URL"))] : []),
    item("copy:path", "Path", () => copyText(r.fullPath, "the repository path")),
    ...(r.webUrl ? [item("copy:web", "Page link", () => copyText(r.webUrl!, "the page link"))] : []),
  ];
  return groups(
    r.webUrl ? [item("open-host", `Open on ${r.host}`, () => a.openOnHost(r.webUrl!), { icon: <IconExternal size={I} /> })] : [],
    [item("clone", `Clone ${r.name}`, a.clone, { icon: <IconDownload size={I} /> }), ...(a.cloneWith ? [item("clone-with", a.cloneWith.label, a.cloneWith.run)] : [])],
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: copy }],
  );
}

export interface HostMenuActions {
  showOnly: () => void;
  showAll: () => void;
  refresh: () => void;
  openOnHost: (url: string) => void;
}

/** A host chip: show only it / all · Read again · Copy the sign-in command (a signed-out host). */
export function hostMenuEntries(h: CloneHost | undefined, current: string, a: HostMenuActions): MenuEntry[] {
  if (!h)
    return groups([item("show-all", "Show all hosts", a.showAll, { icon: current === "all" ? <IconCheck size={I} /> : undefined })], [item("refresh", "Read the lists again", a.refresh, { icon: <IconRescan size={I} /> })]);
  const login = h.error?.match(/`([^`]+auth login[^`]*)`/)?.[1];
  return groups(
    [item("open-host", `Open ${h.host}`, () => a.openOnHost(`https://${h.host}`), { icon: <IconExternal size={I} /> })],
    [
      item("show-only", `Show only ${h.host}`, a.showOnly, { icon: current === h.host ? <IconCheck size={I} /> : undefined }),
      item("show-all", "Show all hosts", a.showAll),
      item("refresh", "Read the lists again", a.refresh, { icon: <IconRescan size={I} /> }),
    ],
    [item("copy:host", "Copy host name", () => copyText(h.host, "the host name")), ...(login ? [item("copy:login", `Copy \u201c${login}\u201d`, () => copyText(login, "the sign-in command"))] : [])],
  );
}

export interface AreaMenuActions {
  refresh: () => void;
  pasteUrl: () => void;
  pickList: () => void;
  browse: () => void;
  clone?: () => void;
  destination?: string;
}

/** The dialog's own area: Clone · Paste URL / Pick from my repositories · Choose folder… · Read again · Copy destination. */
export function cloneAreaMenuEntries(source: "list" | "url", a: AreaMenuActions): MenuEntry[] {
  return groups(
    [
      ...(a.clone ? [item("clone", "Clone", a.clone, { icon: <IconDownload size={I} /> })] : []),
      source === "list" ? item("paste-url", "Paste a URL instead", a.pasteUrl, { icon: <IconLink size={I} /> }) : item("pick-list", "Pick from my repositories", a.pickList),
      item("browse", "Choose folder…", a.browse, { icon: <IconFolderOpen size={I} /> }),
      item("refresh", "Read the lists again", a.refresh, { icon: <IconRescan size={I} /> }),
    ],
    a.destination ? [item("copy:dest", "Copy destination path", () => copyText(a.destination!, "the destination path"))] : [],
  );
}
