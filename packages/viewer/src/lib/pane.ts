import { createContext, useContext } from "react";
import { readSetting, writeSetting } from "./settings.ts";

/** The right panel a view is drawn in (design: per-file views and side panels), if any: its strip names it and closes it. */
export const PanelContext = createContext<"diagram" | "preview" | undefined>(undefined);
export const usePanel = () => useContext(PanelContext);

const DOCK_SPLIT_KEY = "pervidere.dockSplit";
/** The Diagram's share of the dock's height while both panels are open (kept). */
export const readDockSplit = () => Math.min(0.8, Math.max(0.2, readSetting<number>(DOCK_SPLIT_KEY, 0.5)));
export const writeDockSplit = (r: number) => writeSetting(DOCK_SPLIT_KEY, r);

/**
 * Focus the user moved (Tab, F6): the area worked in (store `area`) follows it. A focus the app moved
 * itself (the canvas taking it after a pick elsewhere) doesn't: only a press or the keyboard does.
 */
export const keyboardFocus = (el: EventTarget) => el instanceof Element && el.matches(":focus-visible");
