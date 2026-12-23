import type { MenuEntry } from "@pervidere/design-system";
import type { ReactNode } from "react";
import { IconCheck, IconCookie, IconCopy, IconDuplicate, IconEdit, IconFit, IconKey, IconMonitor, IconPhone, IconPlus, IconResponsive, IconRestart, IconRotate, IconRoute, IconTag, IconTrash } from "@pervidere/design-system/icons";
import { type FrameSize, frameViewport, phoneById, phonesByBrand, type PreviewAddress } from "../../lib/previewAddress.ts";
import { groups } from "./elementMenu.tsx";

/*
 * Right-click menus of Live preview's address bar (CLAUDE.md: every surface has one): the address
 * field, an address chip, a suggestion row, the frame-size switch, the phone picker, the responsive
 * size and the ⋯ button. Group order:
 * navigate · the place's own actions · copy · destructive last. Unit tested in contextMenus.test.ts.
 */

/** The frame's size and what changes it (the size switch, the phone picker, the responsive size). */
export interface FrameMenuContext {
  size: FrameSize;
  setSize: (s: FrameSize) => void;
  /** The phone picked (id in PHONES), kept when another size is shown. */
  phone: string;
  setPhone: (id: string) => void;
  /** The phone turned on its side. */
  landscape: boolean;
  /** Phone: turn it; responsive: swap width and height. */
  rotate: () => void;
  responsive: { width: number; height: number };
  setResponsive: (s: { width: number; height: number }) => void;
  /** Responsive sized to the whole pane (when it's known). */
  fillPane?: () => void;
  copy: (text: string, what: string) => void;
}

export interface AddressMenuContext extends FrameMenuContext {
  /** The page's full address as the app sees it (`http://itkpl.ca.local:3000/offers`). */
  url: string;
  path: string;
  /** The named address shown, if the target is one. */
  address?: PreviewAddress;
  addresses: PreviewAddress[];
  connected: boolean;
  reload: () => void;
  hardReload: () => void;
  edit: () => void;
  clear: () => void;
  pick: (a: PreviewAddress) => void;
  editAddress: (a?: PreviewAddress) => void;
  duplicate: (a: PreviewAddress) => void;
  remove: (a: PreviewAddress) => void;
  /** The saved logins' menu (previewLoginMenu.tsx). */
  logins: MenuEntry[];
}

const SIZE_ICON: Record<FrameSize, ReactNode> = { fit: <IconMonitor size={14} />, phone: <IconPhone size={14} />, responsive: <IconResponsive size={14} /> };
const tick = (on: boolean) => (on ? <IconCheck size={13} /> : undefined);
const dims = (s: { width: number; height: number }) => `${s.width} × ${s.height}`;

/** Widths to jump to in responsive mode (common breakpoints), the height kept. */
export const RESPONSIVE_WIDTHS: [number, string][] = [
  [320, "Small phone"],
  [375, "Phone"],
  [768, "Tablet"],
  [1024, "Small laptop"],
  [1280, "Laptop"],
  [1440, "Desktop"],
];

/** The phones by brand (a label each), the picked one ticked when phones are shown; picking one shows it. */
export function phoneEntries(c: Pick<FrameMenuContext, "size" | "phone" | "landscape" | "setPhone">): MenuEntry[] {
  const out: MenuEntry[] = [];
  for (const [brand, phones] of phonesByBrand()) {
    if (out.length) out.push({ type: "separator" });
    out.push({ type: "label", label: brand });
    for (const p of phones)
      out.push({
        type: "item",
        value: `phone-${p.id}`,
        label: p.name,
        icon: tick(c.size === "phone" && c.phone === p.id),
        hint: c.landscape ? dims({ width: p.height, height: p.width }) : dims(p),
        onSelect: () => c.setPhone(p.id),
      });
  }
  return out;
}

const rotateLabel = (c: Pick<FrameMenuContext, "size" | "landscape">) => (c.size === "responsive" ? "Swap width and height" : c.landscape ? "Turn upright" : "Turn to landscape");

/** The frame sizes, the current one ticked: Fit · Phone ▸ · Responsive, then turning it. */
export function sizeEntries(c: FrameMenuContext): MenuEntry[] {
  const phone = phoneById(c.phone);
  return [
    { type: "item", value: "size-fit", label: "Fit the pane", icon: SIZE_ICON.fit, hint: tick(c.size === "fit"), onSelect: () => c.setSize("fit") },
    { type: "submenu", value: "size-phone", label: c.size === "phone" ? `Phone: ${phone.name}` : "Phone", icon: SIZE_ICON.phone, hint: tick(c.size === "phone"), entries: phoneEntries(c) },
    { type: "item", value: "size-responsive", label: `Responsive (${dims(c.responsive)})`, icon: SIZE_ICON.responsive, hint: tick(c.size === "responsive"), onSelect: () => c.setSize("responsive") },
    { type: "item", value: "rotate", label: rotateLabel(c), icon: <IconRotate size={14} />, disabled: c.size === "fit", onSelect: c.rotate },
  ];
}

/** The phone picker (its click and right-click): the phones · turn · copy the size. */
export function phonePickerMenu(c: FrameMenuContext): MenuEntry[] {
  const v = frameViewport(c) ?? phoneById(c.phone);
  return groups(phoneEntries(c), [{ type: "item", value: "rotate", label: rotateLabel(c), icon: <IconRotate size={14} />, onSelect: c.rotate }], [{ type: "item", value: "copy-size", label: "Copy size", icon: <IconCopy size={14} />, hint: dims(v), onSelect: () => c.copy(dims(v), "the size") }]);
}

/** Responsive mode's size (the W × H fields' row and the frame's edges): widths · fill, swap · copy · back to fit. */
export function responsiveMenu(c: FrameMenuContext): MenuEntry[] {
  const r = c.responsive;
  return groups(
    RESPONSIVE_WIDTHS.map(([w, label]) => ({ type: "item" as const, value: `width-${w}`, label, hint: `${w} px`, icon: tick(r.width === w), onSelect: () => c.setResponsive({ width: w, height: r.height }) })),
    [
      ...(c.fillPane ? [{ type: "item" as const, value: "fill", label: "Fill the pane", icon: <IconFit size={14} />, onSelect: c.fillPane }] : []),
      { type: "item", value: "rotate", label: "Swap width and height", icon: <IconRotate size={14} />, onSelect: c.rotate },
      { type: "submenu", value: "phone", label: "Phone", icon: SIZE_ICON.phone, entries: phoneEntries(c) },
    ],
    [{ type: "item", value: "copy-size", label: "Copy size", icon: <IconCopy size={14} />, hint: dims(r), onSelect: () => c.copy(dims(r), "the size") }],
    [{ type: "item", value: "fit", label: "Fit the pane", icon: SIZE_ICON.fit, onSelect: () => c.setSize("fit") }],
  );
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

const loginsEntry = (c: AddressMenuContext): MenuEntry => ({ type: "submenu", value: "logins", label: "Logins", icon: <IconKey size={14} />, entries: c.logins });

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
      loginsEntry(c),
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
      loginsEntry(c),
    ],
    [{ type: "item", value: "copy-url", label: "Copy address", icon: <IconCopy size={14} />, onSelect: () => c.copy(c.url, "the address") }],
  );
}
