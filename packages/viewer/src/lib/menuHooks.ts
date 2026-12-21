/*
 * What the menu bar (lib/appMenu.ts) reaches that lives in a component or in a module with side
 * effects at load (selectionHistory.ts listens on `window`): each place registers its function here
 * while it's mounted and calls `menuHooks.changed()` when what it offers changes. No imports: the
 * menu's unit tests load it without a DOM.
 */
export const menuHooks: {
  /** Back / Forward of the selection history (lib/selectionHistory.ts). */
  history: () => { canBack: boolean; canForward: boolean };
  back: () => void;
  forward: () => void;
  /** The folder switcher's popover (components/FolderSwitcher.tsx, ⌘O). */
  folderSwitcher?: () => void;
  /** The diagram's zoom buttons (components/canvas/CanvasChrome.tsx), while it's drawn. */
  zoom?: { zoomIn: () => void; zoomOut: () => void; fit: () => void };
  /** The top bar's branch chip (components/git/GitControls.tsx): its branch list, Fetch, Update project. */
  gitChip?: { openBranches: () => void; fetch: () => void; pull: () => void };
  /** Set by lib/appMenu.ts: something above changed, the menu's state is computed again. */
  changed: () => void;
} = {
  history: () => ({ canBack: false, canForward: false }),
  back: () => {},
  forward: () => {},
  changed: () => {},
};
