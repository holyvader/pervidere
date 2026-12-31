import { type AppTheme, endThemePreview, getThemeState, previewCustomTheme, saveCustomTheme, setAppTheme } from "@pervidere/design-system";
import { create } from "zustand";
import { setSettingsGuard } from "./leaveSettings.ts";

/*
 * The custom theme being edited: the whole app shows it at once, but it's stored only by Save.
 * A new one an assistant made (`startTheme`, IDE-209) isn't stored anywhere until then: not saved, it's gone.
 * Whatever leaves the editor goes through `leaveTheme`, which asks while there are changes (IDE-208).
 */
interface ThemeDraft {
  /** The theme with its changes; none while it is as stored. */
  draft?: AppTheme;
  /** The draft is a new theme that was never stored. */
  fresh?: boolean;
  /** What waits for the answer to "Save changes to this theme?". */
  leaving?: () => void;
}
export const useThemeDraft = create<ThemeDraft>(() => ({}));

const storedTheme = (id: string) => getThemeState().custom.find((t) => t.id === id);

/** What a theme's file would say, whatever order its colours were set in. */
const shape = (t: AppTheme) => JSON.stringify([t.label, t.shape ?? "cut", Object.entries(t.colors).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))]);

/** The theme as the editor shows it: with its changes, or a new one. */
export const themeOnScreen = (id: string): AppTheme | undefined => {
  const { draft } = useThemeDraft.getState();
  return draft?.id === id ? draft : storedTheme(id);
};

/** Shows a new theme without storing it. */
export function startTheme(theme: AppTheme) {
  useThemeDraft.setState({ draft: theme, fresh: true });
  previewCustomTheme(theme);
}

/** Shows a change at once, without storing it. Back to how it was: nothing is left to save. */
export function editTheme(theme: AppTheme) {
  const { draft, fresh } = useThemeDraft.getState();
  if (fresh && draft?.id === theme.id) {
    useThemeDraft.setState({ draft: theme });
    return previewCustomTheme(theme);
  }
  const was = storedTheme(theme.id);
  if (!was) return;
  useThemeDraft.setState({ draft: shape(was) === shape(theme) ? undefined : theme });
  previewCustomTheme(theme);
}

/** Stores the changes; a new theme is the one in use from then on. */
export function saveThemeDraft() {
  const { draft, fresh } = useThemeDraft.getState();
  useThemeDraft.setState({ draft: undefined, fresh: undefined });
  if (!draft || !(fresh || storedTheme(draft.id))) return;
  saveCustomTheme(draft);
  if (fresh) setAppTheme(draft.id);
}

/** Drops the changes: the app looks as it did before them. */
export function dropThemeDraft() {
  if (!useThemeDraft.getState().draft) return;
  useThemeDraft.setState({ draft: undefined, fresh: undefined });
  endThemePreview();
}

/** Leaves the editor: at once, or after the answer when there are changes. */
export function leaveTheme(go: () => void) {
  if (useThemeDraft.getState().draft) useThemeDraft.setState({ leaving: go });
  else go();
}

/** The answer: `stay` keeps editing, the others go on to where one was going. */
export function answerLeaving(answer: "stay" | "drop" | "save") {
  const { leaving } = useThemeDraft.getState();
  useThemeDraft.setState({ leaving: undefined });
  if (answer === "stay") return;
  if (answer === "save") saveThemeDraft();
  else dropThemeDraft();
  leaving?.();
}

setSettingsGuard(leaveTheme);
