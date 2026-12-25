import type { MenuEntry } from "@pervidere/design-system";
import type { ReactNode, MouseEvent as ReactMouseEvent } from "react";
import { create } from "zustand";
import { rememberMenuOrigin, restoreMenuOrigin } from "./focusReturn.ts";

/*
 * One right-click menu for any place that has no ContextMenu of its own to hold (CLAUDE.md: every
 * UI surface has one): `openMenu(e, entries, title)` on contextmenu, and <MenuHost /> (mounted once
 * in App) shows it. Inside a dialog it renders in the dialog (the dialog's layer would take the
 * pointer away from a menu outside it).
 */

export interface MenuState {
  at?: { x: number; y: number };
  entries: MenuEntry[];
  title?: ReactNode;
  /** The dialog the right-click was in, if any: the menu renders inside it. */
  container?: HTMLElement | null;
  /** The document it opens in: the live preview may have a window of its own. */
  doc?: Document;
}
/** The document an event happened in. */
export const docOf = (target: EventTarget | null): Document | undefined => (target as Node | null)?.ownerDocument ?? undefined;

export const useMenuHost = create<MenuState>(() => ({ entries: [] }));

/** The dialog an event happened in (the menu must render inside it), else none. */
export function dialogOf(target: EventTarget | null): HTMLElement | null {
  const el = target as HTMLElement | null;
  return el?.closest?.<HTMLElement>("[role=dialog], [role=alertdialog]") ?? null;
}

/**
 * Opens `entries` at the pointer. Nothing opens when there are no entries (the event is still
 * stopped, so no panel behind it opens its own).
 */
export function openMenu(e: ReactMouseEvent | MouseEvent, entries: MenuEntry[] | (() => MenuEntry[]), title?: ReactNode) {
  e.preventDefault();
  e.stopPropagation();
  const list = typeof entries === "function" ? entries() : entries;
  if (!list.length) return;
  rememberMenuOrigin(e.target);
  useMenuHost.setState({ at: { x: e.clientX, y: e.clientY }, entries: list, title, container: dialogOf(e.target), doc: docOf(e.target) });
}

/** Opens `entries` under a button (a dropdown such as the Coverage bar's Side by side ▾), from the mouse or the keyboard. */
export function openMenuBelow(el: HTMLElement, entries: MenuEntry[], title?: ReactNode) {
  if (!entries.length) return;
  const r = el.getBoundingClientRect();
  rememberMenuOrigin(el);
  useMenuHost.setState({ at: { x: r.left, y: r.bottom + 2 }, entries, title, container: dialogOf(el), doc: el.ownerDocument });
}

/** Closes the menu; the focus goes back where it was opened from when it would fall to <body> (test report m4). */
export const closeMenu = () => {
  const wasOpen = !!useMenuHost.getState().at;
  useMenuHost.setState({ at: undefined, entries: [], title: undefined, container: undefined, doc: undefined });
  if (wasOpen) restoreMenuOrigin();
};

/** A handler for `onContextMenu`: `onContextMenu={menuOn(() => entries, title)}`. */
export const menuOn =
  (entries: () => MenuEntry[], title?: ReactNode | (() => ReactNode)) =>
  (e: ReactMouseEvent) =>
    openMenu(e, entries, typeof title === "function" ? (title as () => ReactNode)() : title);
