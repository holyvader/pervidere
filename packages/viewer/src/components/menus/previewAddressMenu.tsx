import type { MenuEntry } from "@rae/design-system";
import { IconCheck, IconCookie, IconCopy, IconDuplicate, IconEdit, IconMonitor, IconPhone, IconPlus, IconRestart, IconRoute, IconTablet, IconTag, IconTrash } from "@rae/design-system/icons";
import { FRAME_SIZES, type FrameSize, type PreviewAddress } from "../../lib/previewAddress.ts";
import { groups } from "./elementMenu.tsx";

/*
 * Right-click menus of Live preview's address bar (CLAUDE.md: every surface has one): the address
 * field, an address chip, a suggestion row, the frame-size switch and the ⋯ button. Group order:
 * navigate · the place's own actions · copy · destructive last. Unit tested in contextMenus.test.ts.
 */

export interface AddressMenuContext {
  /** The page's full address as the app sees it (`http://itkpl.ca.local:3000/offers`). */
  url: string;
  path: string;
  /** The named address shown, if the target is one. */
  address?: PreviewAddress;
  addresses: PreviewAddress[];
  connected: boolean;
  size: FrameSize;
  reload: () => void;
  hardReload: () => void;
  edit: () => void;
  clear: () => void;
  setSize: (s: FrameSize) => void;
  pick: (a: PreviewAddress) => void;
  editAddress: (a?: PreviewAddress) => void;
  duplicate: (a: PreviewAddress) => void;
  remove: (a: PreviewAddress) => void;
  copy: (text: string, what: string) => void;
}

const SIZE_ICON = { fit: <IconMonitor size={14} />, phone: <IconPhone size={14} />, tablet: <IconTablet size={14} /> };

/** The frame sizes, the current one ticked. */
export function sizeEntries(c: Pick<AddressMenuContext, "size" | "setSize">): MenuEntry[] {
  const all: [FrameSize, string][] = [["fit", "Fit the pane"], ...(Object.entries(FRAME_SIZES) as [FrameSize, { width: number; height: number; label: string }][]).map(([k, v]): [FrameSize, string] => [k, `${v.label} (${v.width} × ${v.height})`])];
  return all.map(([k, label]) => ({ type: "item", value: `size-${k}`, label, icon: SIZE_ICON[k], hint: c.size === k ? <IconCheck size={13} /> : undefined, onSelect: () => c.setSize(k) }));
}

const copyGroup = (c: AddressMenuContext): MenuEntry[] => {
  let origin = c.url;
  try {
    origin = new URL(c.url).origin;
  } catch {
    /* as it is */
  }
  return [
    {
      type: "submenu",
      value: "copy",
      label: "Copy",
      icon: <IconCopy size={14} />,
      entries: [
        { type: "item", value: "copy-url", label: "Address", hint: c.url, onSelect: () => c.copy(c.url, "the address") },
        { type: "item", value: "copy-path", label: "Path", hint: c.path, onSelect: () => c.copy(c.path, "the path") },
        { type: "item", value: "copy-origin", label: "Dev server", hint: origin, onSelect: () => c.copy(origin, "the dev server's address") },
        ...(c.address?.connect ? [{ type: "item" as const, value: "copy-connect", label: "Connects to", hint: c.address.connect, onSelect: () => c.copy(c.address!.connect!, "where it connects") }] : []),
      ],
    },
  ];
};

/** The other named addresses to switch to (keeping the page), as a submenu. */
function switchGroup(c: AddressMenuContext, current?: PreviewAddress): MenuEntry[] {
  const others = c.addresses.filter((a) => a.id !== current?.id);
  if (!others.length) return [];
  return [{ type: "submenu", value: "switch", label: "Switch to", icon: <IconTag size={14} />, entries: others.map((a) => ({ type: "item", value: `switch-${a.id}`, label: a.name, hint: a.url.replace(/^https?:\/\//, ""), onSelect: () => c.pick(a) })) }];
}

/** The address field (and the bar around it). */
export function addressFieldMenu(c: AddressMenuContext): MenuEntry[] {
  return groups(
    [
      { type: "item", value: "reload", label: "Reload", icon: <IconRestart size={14} />, disabled: !c.connected, onSelect: c.reload },
      { type: "item", value: "hard-reload", label: "Hard reload", disabled: !c.connected, onSelect: c.hardReload },
    ],
    switchGroup(c, c.address),
    [
      { type: "item", value: "edit", label: "Edit address", icon: <IconEdit size={14} />, onSelect: c.edit },
      c.address
        ? { type: "item", value: "edit-address", label: `Edit “${c.address.name}”…`, icon: <IconTag size={14} />, onSelect: () => c.editAddress(c.address) }
        : { type: "item", value: "save-address", label: "Save as a named address…", icon: <IconPlus size={14} />, onSelect: () => c.editAddress() },
      { type: "submenu", value: "size", label: "Size", icon: SIZE_ICON[c.size], entries: sizeEntries(c) },
    ],
    copyGroup(c),
    [{ type: "item", value: "clear", label: "Clear cookies and storage", icon: <IconCookie size={14} />, disabled: !c.connected, onSelect: c.clear }],
  );
}

/** A named address's chip (in the field, or in the suggestions' address row). */
export function addressChipMenu(c: AddressMenuContext, a: PreviewAddress): MenuEntry[] {
  const shown = c.address?.id === a.id;
  return groups(
    shown ? [] : [{ type: "item", value: "pick", label: `Switch to ${a.name}`, icon: <IconTag size={14} />, onSelect: () => c.pick(a) }],
    [
      { type: "item", value: "edit-address", label: "Edit…", icon: <IconEdit size={14} />, onSelect: () => c.editAddress(a) },
      { type: "item", value: "duplicate", label: "Duplicate", icon: <IconDuplicate size={14} />, onSelect: () => c.duplicate(a) },
      { type: "item", value: "new-address", label: "New address…", icon: <IconPlus size={14} />, onSelect: () => c.editAddress() },
    ],
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={14} />,
        entries: [
          { type: "item", value: "copy-url", label: "Address", hint: a.url, onSelect: () => c.copy(a.url, "the address") },
          ...(a.connect ? [{ type: "item" as const, value: "copy-connect", label: "Connects to", hint: a.connect, onSelect: () => c.copy(a.connect!, "where it connects") }] : []),
          { type: "item", value: "copy-name", label: "Name", hint: a.name, onSelect: () => c.copy(a.name, "the name") },
        ],
      },
    ],
    [{ type: "item", value: "delete", label: "Delete", icon: <IconTrash size={14} />, onSelect: () => c.remove(a) }],
  );
}

/** A suggestion row: a page of the app or a recent address. */
export function suggestionMenu(c: Pick<AddressMenuContext, "copy">, row: { label: string; url: string; go: () => void; forget?: () => void }): MenuEntry[] {
  return groups(
    [{ type: "item", value: "go", label: "Go", icon: <IconRoute size={14} />, onSelect: row.go }],
    [{ type: "item", value: "copy-url", label: "Copy address", icon: <IconCopy size={14} />, onSelect: () => c.copy(row.url, "the address") }],
    row.forget ? [{ type: "item", value: "forget", label: "Remove from recent", icon: <IconTrash size={14} />, onSelect: row.forget }] : [],
  );
}

/** The ⋯ button's menu (also the frame-size switch's right-click, sizes first there). */
export function moreMenu(c: AddressMenuContext): MenuEntry[] {
  return groups(
    [
      { type: "item", value: "hard-reload", label: "Hard reload", icon: <IconRestart size={14} />, disabled: !c.connected, onSelect: c.hardReload },
      { type: "item", value: "clear", label: "Clear cookies and storage", icon: <IconCookie size={14} />, hint: c.address?.name, disabled: !c.connected, onSelect: c.clear },
    ],
    sizeEntries(c),
    [
      c.address
        ? { type: "item", value: "edit-address", label: `Edit “${c.address.name}”…`, icon: <IconTag size={14} />, onSelect: () => c.editAddress(c.address) }
        : { type: "item", value: "save-address", label: "Save as a named address…", icon: <IconPlus size={14} />, onSelect: () => c.editAddress() },
    ],
    [{ type: "item", value: "copy-url", label: "Copy address", icon: <IconCopy size={14} />, onSelect: () => c.copy(c.url, "the address") }],
  );
}
