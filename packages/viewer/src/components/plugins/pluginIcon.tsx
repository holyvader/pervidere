import { IconAgent, IconBranch, IconCheck, IconCircle, IconDot, IconError, IconFile, IconFolder, IconIssues, IconKanban, IconKey, IconLink, IconList, IconPlugin, IconRescan, IconTag, IconTicket, IconUser, IconWarning } from "@rae/design-system/icons";
import type { ComponentType, ReactNode } from "react";
import type { Icon, Tone } from "../../lib/pluginViews.ts";

/** A plugin's icon names (schema PLUGIN_ICONS) → design-system icons (design §7). */
const ICONS: Record<Icon, ComponentType<{ size?: number }>> = {
  issues: IconIssues,
  list: IconList,
  check: IconCheck,
  circle: IconCircle,
  dot: IconDot,
  branch: IconBranch,
  agent: IconAgent,
  link: IconLink,
  refresh: IconRescan,
  key: IconKey,
  warning: IconWarning,
  error: IconError,
  user: IconUser,
  tag: IconTag,
  folder: IconFolder,
  file: IconFile,
  plugin: IconPlugin,
  ticket: IconTicket,
  kanban: IconKanban,
};

/** Tones never use blue (blue is selection): design §8. */
const TONE_COLOR: Record<Tone, string> = {
  default: "var(--chakra-colors-fg-muted)",
  muted: "var(--chakra-colors-fg-subtle)",
  success: "var(--chakra-colors-diff-added-fg)",
  warning: "var(--chakra-colors-diff-changed-fg)",
  danger: "var(--chakra-colors-diff-removed-fg)",
};

/** `tone={null}`: the surrounding colour (the activity bar). */
export function PluginIcon({ name, tone, size = 14 }: { name?: Icon; tone?: Tone | null; size?: number }) {
  const C = ICONS[name ?? "dot"] ?? IconDot;
  return (
    <span className="rae-picon" style={tone === null ? undefined : { color: TONE_COLOR[tone ?? "default"] }} aria-hidden>
      <C size={size} />
    </span>
  );
}

/** A command's icon from the manifest, when it names one; else `fallback`. */
export function CommandIcon({ name, size = 13, fallback = null }: { name?: string; size?: number; fallback?: ReactNode }) {
  return name && name in ICONS ? <PluginIcon name={name as Icon} size={size} /> : <>{fallback}</>;
}
