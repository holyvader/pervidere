import { type MenuEntry, type ThemeColorGroup, type ThemeColors, THEME_COLOR_FIELDS } from "@rae/design-system";
import { IconCopy } from "@rae/design-system/icons";
import { copyText, groups as menuGroups } from "../menus/elementMenu.tsx";

/**
 * The right-click menu of a group's live sample in the theme editor: reset the group's colours to
 * the defaults (when any is set), then Copy ▸ the group's colours as JSON (theme-file keys).
 */
export function colorGroupMenu(group: ThemeColorGroup, colors: ThemeColors, defaults: Partial<Record<keyof ThemeColors, string>>, reset: () => void): MenuEntry[] {
  const fields = THEME_COLOR_FIELDS.filter((f) => f.group === group);
  const set = fields.filter((f) => colors[f.key] !== undefined);
  const json = JSON.stringify(Object.fromEntries(fields.map((f) => [f.key, colors[f.key] ?? defaults[f.key]])), null, 2);
  return menuGroups(
    [{ type: "item", value: "reset", label: `Reset ${group} colours`, disabled: !set.length, onSelect: reset }],
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={14} />, entries: [{ type: "item", value: "copy-json", label: `${group} colours as JSON`, onSelect: () => copyText(json, `the ${group} colours`) }] }],
  );
}

/**
 * The right-click menu of one colour row in the theme editor: Reset to the default (an optional
 * seed that is set), then Copy ▸ the colour (hex) and its theme-file key.
 */
export function colorRowMenu(field: { key: keyof ThemeColors; label: string }, value: string, reset?: () => void): MenuEntry[] {
  return menuGroups(
    reset ? [{ type: "item", value: "reset", label: `Reset ${field.label} to the default`, onSelect: reset }] : [],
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
  );
}
