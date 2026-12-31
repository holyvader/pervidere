import { type AppTheme, endThemePreview, getThemeState, previewCustomTheme, saveCustomTheme } from "@pervidere/design-system";
import { create } from "zustand";
import { setSettingsGuard } from "./leaveSettings.ts";

/*
 * The custom theme being edited: the whole app shows it at once, but it's stored only by Save.
 * Whatever leaves the editor goes through `leaveTheme`, which asks while there are changes (IDE-207).
 */
interface ThemeDraft {
  /** The theme with its changes; none while it is as stored. */
  draft?: AppTheme;
  /** What waits for the answer to "Save changes to this theme?". */
  leaving?: () => void;
}
export const useThemeDraft = create<ThemeDraft>(() => ({}));

const storedTheme = (id: string) => getThemeState().custom.find((t) => t.id === id);

/** What a theme's file would say, whatever order its colours were set in. */
const shape = (t: AppTheme) => JSON.stringify([t.label, t.shape ?? "cut", Object.entries(t.colors).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))]);

/** Shows a change at once, without storing it. Back to how it was: nothing is left to save. */
export function editTheme(theme: AppTheme) {
  const was = storedTheme(theme.id);
  if (!was) return;
  useThemeDraft.setState({ draft: shape(was) === shape(theme) ? undefined : theme });
  previewCustomTheme(theme);
}

/** Stores the changes. */
export function saveThemeDraft() {
  const { draft } = useThemeDraft.getState();
  useThemeDraft.setState({ draft: undefined });
  if (draft && storedTheme(draft.id)) saveCustomTheme(draft);
}

/** Drops the changes: the app looks as it did before them. */
export function dropThemeDraft() {
  if (!useThemeDraft.getState().draft) return;
  useThemeDraft.setState({ draft: undefined });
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
