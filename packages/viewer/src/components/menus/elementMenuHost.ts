import type { MouseEvent as ReactMouseEvent } from "react";
import { create } from "zustand";
import { dialogOf } from "./menuHost.ts";

/**
 * One right-click menu for an element anywhere that has no menu of its own to hold (the details'
 * links, Live preview's breadcrumb, Claude's mentions): `openElementMenu` on contextmenu, and
 * <ElementMenuHost /> (mounted once in App) shows it.
 */
export const useElementMenu = create<{ at?: { x: number; y: number }; id?: string; container?: HTMLElement | null }>(() => ({}));

export function openElementMenu(e: ReactMouseEvent | MouseEvent, id: string) {
  e.preventDefault();
  e.stopPropagation();
  useElementMenu.setState({ at: { x: e.clientX, y: e.clientY }, id, container: dialogOf(e.target) });
}

export const closeElementMenu = () => useElementMenu.setState({ at: undefined, id: undefined, container: undefined });
