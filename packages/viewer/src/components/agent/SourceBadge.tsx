import { TagChip } from "@pervidere/design-system";
import type { AgentDef } from "@pervidere/schema";
import { SOURCE_NAME } from "../../lib/shownName.ts";

const COLOR: Record<string, string> = { builtin: "kind.module.fg", project: "accent.fg", user: "kind.hook.fg" };

/** Where an agent, a skill or a flow comes from: this project, your user, or the app itself. The same in every list. */
export function SourceBadge({ source }: { source: AgentDef["source"] }) {
  return <TagChip color={COLOR[source] ?? "fg.muted"}>{SOURCE_NAME[source] ?? source}</TagChip>;
}
