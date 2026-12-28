import { TagChip } from "@pervidere/design-system";
import type { AgentDef } from "@pervidere/schema";

const COLOR: Record<string, string> = { builtin: "kind.module.fg", project: "accent.fg", user: "kind.hook.fg" };
const LABEL: Record<string, string> = { builtin: "Built-in", project: "Project", user: "User" };

/** Where an agent, a skill or a flow comes from: this project, your user, or the app itself. The same in every list. */
export function SourceBadge({ source }: { source: AgentDef["source"] }) {
  return <TagChip color={COLOR[source] ?? "fg.muted"}>{LABEL[source] ?? source}</TagChip>;
}
