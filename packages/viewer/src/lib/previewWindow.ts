import { mirrorLook } from "@pervidere/design-system";
import { flushSync } from "react-dom";
import { previewWindowHooks, useExplorer } from "../store.ts";
import { onMenuKey } from "./menuKey.ts";

/*
 * The live preview in a window of its own (Bart, 2026-12-25), to put on another screen: the desktop app
 * only. The window is empty (public/preview-window.html) and this app draws the preview in it through a
 * portal (components/views/PreviewWindow.tsx), so it is the same app: picks, menus, Debug and Claude's
 * marks work across both. packages/desktop/main.cjs lets this one window open, remembers its place, and
 * points the debugger at it. The page in the frame loads again on each move, at the address it was on.
 */

/** Where the desktop shell looks (previewWindow.cjs): this page, under this name. */
export const PREVIEW_PAGE = "/preview-window.html";
export const PREVIEW_NAME = "pervidere-preview";

/** Only the desktop app has it. */
export const canMovePreview = (agent = navigator.userAgent) => / Electron\//.test(agent);

let win: Window | undefined;
let stopLook: (() => void) | undefined;
let opening = false;
/** The preview's window while it's out. */
export const previewWindow = () => (useExplorer.getState().previewOut ? win : undefined);

/** The page is this app's and has loaded: only then can it be drawn in. */
async function loaded(w: Window): Promise<boolean> {
  for (let i = 0; i < 400 && !w.closed; i++) {
    try {
      if (w.location.pathname === PREVIEW_PAGE && w.document.readyState === "complete") return true;
    } catch {
      return false;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

export async function movePreviewOut(): Promise<void> {
  if (useExplorer.getState().previewOut) return showPreviewWindow();
  if (opening || !canMovePreview() || !useExplorer.getState().snapshot) return;
  opening = true;
  try {
    const w = window.open(PREVIEW_PAGE, PREVIEW_NAME, "popup,width=1100,height=800");
    if (!w || !(await loaded(w))) {
      w?.close();
      return useExplorer.getState().notify("Couldn't open the live preview's window", "failed");
    }
    win = w;
    stopLook = mirrorLook(w);
    w.addEventListener("keydown", onMenuKey);
    // closed by its own button: the preview comes back, while its document is still there to leave
    w.addEventListener("pagehide", () => win === w && land(false));
    const { panels, dockMax, area } = useExplorer.getState();
    const next = { ...panels, preview: false };
    useExplorer.setState({ previewOut: true, panels: next, dockMax: dockMax && next.diagram, ...(area === "preview" ? { area: "editor" as const } : {}) });
  } finally {
    opening = false;
  }
}

/** The preview back in the right dock (`shown`), and its window gone. */
function land(close: boolean) {
  const w = win;
  win = undefined;
  stopLook?.();
  stopLook = undefined;
  if (!useExplorer.getState().previewOut) return;
  // drawn out of that window before its document goes
  flushSync(() => useExplorer.setState((s) => ({ previewOut: false, panels: { ...s.panels, preview: true } })));
  if (close) w?.close();
}
export const bringPreviewBack = () => land(true);

export const titlePreviewWindow = (title: string) => {
  if (win) win.document.title = title;
};

/** That window in front: the shell raises it (a page can't raise a window in Electron). */
export function showPreviewWindow() {
  if (win) useExplorer.setState((s) => ({ previewRaise: s.previewRaise + 1 }));
}
previewWindowHooks.show = showPreviewWindow;

// this window goes, or loads again: the other can't stay without it
if (typeof window !== "undefined") window.addEventListener("pagehide", () => win?.close());

/** The window you work in: a copy or a screenshot asked for in the preview's belongs to it (the other can't use the clipboard without the focus). */
export const windowInUse = (): Window => {
  const w = previewWindow();
  return w && !w.closed && w.document.hasFocus() ? w : window;
};
