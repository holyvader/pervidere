import { type AppTheme, DEFAULT_SHAPE, type MenuEntry, THEME_COLOR_FIELDS, THEME_SHAPES, type ThemeColorGroup, type ThemeColors, type ThemeShape } from "@pervidere/design-system";
import { IconAgent, IconCopy } from "@pervidere/design-system/icons";
import { openAiTheme } from "../../lib/aiTheme.ts";
import { currentEngine } from "../../lib/agent.ts";
import { copyText, groups as menuGroups, later } from "../menus/menuParts.ts";

/**
 * The right-click menu of a group's live sample in the theme editor: Copy ▸ the group's colours as
 * JSON (theme-file keys), then reset the group's colours to the defaults (when any is set).
 */
export function colorGroupMenu(group: ThemeColorGroup, colors: ThemeColors, defaults: Partial<Record<keyof ThemeColors, string>>, reset: () => void): MenuEntry[] {
  const fields = THEME_COLOR_FIELDS.filter((f) => f.group === group);
  const set = fields.filter((f) => colors[f.key] !== undefined);
  const json = JSON.stringify(Object.fromEntries(fields.map((f) => [f.key, colors[f.key] ?? defaults[f.key]])), null, 2);
  // Reset drops the user's colours: destructive, so last (CLAUDE.md group order, N15)
  return menuGroups(
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={14} />, entries: [{ type: "item", value: "copy-json", label: `${group} colours as JSON`, onSelect: () => copyText(json, `the ${group} colours`) }] }],
    [{ type: "item", value: "reset", label: `Reset ${group} colours`, disabled: !set.length, onSelect: reset }],
  );
}

/**
 * The right-click menu of one colour row in the theme editor: Reset to the default (an optional
 * seed that is set), last; Copy ▸ the colour (hex) and its theme-file key first.
 */
export function colorRowMenu(field: { key: keyof ThemeColors; label: string }, value: string, reset?: () => void): MenuEntry[] {
  return menuGroups(
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={14} />,
        entries: [
          { type: "item", value: "copy-hex", label: `Colour (${value})`, onSelect: () => copyText(value, "the colour") },
          { type: "item", value: "copy-key", label: `Theme-file key (${field.key})`, onSelect: () => copyText(field.key, "the key") },
        ],
      },
    ],
    // destructive last (N15)
    reset ? [{ type: "item", value: "reset", label: `Reset ${field.label} to the default`, onSelect: reset }] : [],
  );
}

export const SHAPE_LABEL: Record<ThemeShape, string> = { simple: "Simple", round: "Round", cut: "Cut" };

/** The right-click menu of the theme's shape: the shapes it can take, Copy ▸ its theme-file line, back to the default. */
export function shapeMenu(shape: ThemeShape, set: (shape: ThemeShape) => void): MenuEntry[] {
  return menuGroups(
    THEME_SHAPES.map((s) => ({ type: "item" as const, value: s, label: `Use ${SHAPE_LABEL[s]}`, disabled: s === shape, onSelect: () => set(s) })),
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={14} />, entries: [{ type: "item", value: "copy-shape", label: `Theme-file line ("shape": "${shape}")`, onSelect: () => copyText(`"shape": "${shape}"`, "the shape") }] }],
    [{ type: "item", value: "reset", label: "Reset Shape to the default", disabled: shape === DEFAULT_SHAPE, onSelect: () => set(DEFAULT_SHAPE) }],
  );
}

/** The right-click menu of the theme editor's bar of buttons: the same, in the menus' order. */
export function themeEditorMenu(run: { save: () => void; cancel: () => void; duplicate: () => void; exportFile: () => void; copy: () => void; remove: () => void }, fresh = false): MenuEntry[] {
  return menuGroups(
    [
      { type: "item", value: "save", label: "Save", onSelect: run.save },
      { type: "item", value: "cancel", label: "Cancel", onSelect: run.cancel },
      // a new theme that isn't saved: there is nothing to copy or delete yet
      ...(fresh ? [] : [{ type: "item" as const, value: "duplicate", label: "Duplicate", onSelect: run.duplicate }]),
      { type: "item", value: "export", label: "Export file", onSelect: run.exportFile },
    ],
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={14} />, entries: [{ type: "item", value: "copy-json", label: "Theme as JSON", onSelect: run.copy }] }],
    fresh ? [] : [{ type: "submenu", value: "delete", label: "Delete", entries: [{ type: "item", value: "delete-now", label: "Delete for good", onSelect: run.remove }] }],
  );
}

/** The dialog, once the menu is gone; who was picked in the menu is known only now. */
const askTheme = (from?: AppTheme) => {
  const engine = currentEngine();
  later(() => openAiTheme(from, engine))();
};

/** A theme tile's entry that asks an assistant (named by lib/assistantMenus.ts, gone while every one is off). */
export const aiThemeEntry = (from: AppTheme): MenuEntry => ({ type: "item", value: "theme-ai", label: "New theme from this with Claude", icon: <IconAgent size={14} />, onSelect: () => askTheme(from) });

/** The right-click menu of the two New theme tiles. */
export const newThemeMenu = (create: () => void): MenuEntry[] =>
  menuGroups([{ type: "item", value: "new", label: "New theme from the one in use", onSelect: create }], [{ type: "item", value: "theme-ai", label: "New theme with Claude", icon: <IconAgent size={14} />, onSelect: () => askTheme() }]);

/** The right-click menu of the theme editor's box for asking an assistant. */
export function changeThemeMenu(o: { ask: string; making: boolean; says?: string; change: () => void; undo?: () => void }): MenuEntry[] {
  const { says } = o;
  return menuGroups(
    [{ type: "item", value: "undo", label: "Undo the last change", disabled: !o.undo || o.making, onSelect: () => o.undo?.() }],
    says ? [{ type: "item", value: "copy-says", label: "Copy the message", icon: <IconCopy size={14} />, onSelect: () => copyText(says, "the message") }] : [],
    [{ type: "item", value: "theme-change", label: "Change with Claude", icon: <IconAgent size={14} />, disabled: !o.ask.trim() || o.making, onSelect: o.change }],
  );
}

/** The right-click menu of "Save changes to this theme?": its three answers. */
export const leaveThemeMenu = (answer: (a: "stay" | "drop" | "save") => void): MenuEntry[] => [
  { type: "item", value: "save", label: "Save", onSelect: () => answer("save") },
  { type: "item", value: "stay", label: "Keep editing", onSelect: () => answer("stay") },
  { type: "item", value: "drop", label: "Don’t save", onSelect: () => answer("drop") },
];
