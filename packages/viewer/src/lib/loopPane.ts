import { readSetting, writeSetting } from "./settings.ts";

/* The width of the flow editor's right panel, kept on this computer (IDE-126). */

const KEY = "pervidere.flowEditorPaneWidth";
export const PANE = { min: 260, max: 720, defaultWidth: 320 };
export const readPane = () => readSetting(KEY, PANE.defaultWidth);
export const savePane = (w: number) => writeSetting(KEY, w === PANE.defaultWidth ? undefined : w);
