import { type AppTheme, allThemes, type SelectOption, useAppThemes } from "@pervidere/design-system";
import { type EditorLanguage, type EditorThemeChoice, FOLLOW_APP, SAME_AS_DEFAULT } from "./editorThemes.ts";

/* The Editor colours settings' select options (components/settings). */

/** The themes as select options, grouped as the picker groups them. */
function themeOptions(themes: readonly AppTheme[]): SelectOption[] {
  // plugin themes first (A9): their ids aren't custom-, and they aren't built in
  const group = (t: AppTheme) => (t.plugin ? "Plugins" : t.builtIn === false || t.id.startsWith("custom-") ? "Custom" : t.mode === "dark" ? "Dark" : "Light");
  return themes.map((t) => ({ value: t.id, label: t.label, group: group(t) }));
}

const nameOf = (id: string, themes: readonly AppTheme[], app: AppTheme) => (id === FOLLOW_APP ? app.label : (themes.find((t) => t.id === id)?.label ?? app.label));

/** The editor default's options: the app theme, then every theme. */
export function useDefaultOptions(): SelectOption[] {
  const { custom, active } = useAppThemes();
  return [{ value: FOLLOW_APP, label: `Follow app theme (${active.label})` }, ...themeOptions(allThemes(custom))];
}

/** A language's options: the editor default (named), the app theme, then every theme. */
export function useLanguageOptions(choice: EditorThemeChoice): SelectOption[] {
  const { custom, active } = useAppThemes();
  const themes = allThemes(custom);
  return [
    { value: SAME_AS_DEFAULT, label: `Editor default (${nameOf(choice.default, themes, active)})` },
    { value: FOLLOW_APP, label: `Follow app theme (${active.label})` },
    ...themeOptions(themes),
  ];
}

/** A language's value in its select: what it's set to, or "default". */
export const languageValue = (choice: EditorThemeChoice, lang: EditorLanguage) => choice.languages[lang] ?? SAME_AS_DEFAULT;

