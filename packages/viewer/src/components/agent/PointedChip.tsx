import { IconCheck, IconPlus } from "@pervidere/design-system/icons";
import { useMemo } from "react";
import { useAgent } from "../../lib/agent.ts";
import { SELECTION_MAX } from "../../lib/agentRefs.ts";
import { placeOf } from "../../lib/chatTerminal.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { type Pointed, usePointed } from "../../lib/pointed.ts";
import { pointedEntries, whereOf } from "./refMenus.tsx";
import "./attachments.css";

const POINTED_NOUN: Record<Pointed["how"], string> = { lines: "The lines selected in the code", selection: "What you have selected", file: "The file you have open" };

/**
 * What's pointed at (lib/pointed.ts), offered over the message box: one press includes it with every
 * message from then on, another leaves it out. On or off is kept; what it names follows what you have
 * open or selected. Nothing it names is sent while it's off.
 */
export function PointedChip({ one }: { /** A chat in the terminal is told of one place. */ one?: boolean }) {
  const pointed = usePointed();
  const attached = useAgent((s) => s.refs);
  const on = useAgent((s) => s.includePointed);
  const refs = useMemo(() => {
    if (one) return [placeOf(pointed?.refs ?? [])].filter((r) => !!r);
    return pointed?.refs.filter((r) => !attached.some((a) => a.id === r.id)) ?? [];
  }, [pointed, attached, one]);
  if (!pointed || !refs.length) return null;
  const shown = refs.slice(0, 3).map((r) => r.label).join(", ");
  const more = refs.length - 3;
  return (
    <button
      type="button"
      className="pv-include pv-cut pv-cut--sm"
      data-include={pointed.how}
      data-menu=""
      aria-pressed={on}
      title={`${POINTED_NOUN[pointed.how]}${on ? " goes with your messages. Press to leave it out." : " isn't sent. Press to include it with your messages."}\n${refs.slice(0, 12).map(whereOf).join("\n")}${pointed.cut ? `\nOnly the first ${SELECTION_MAX} selected` : ""}`}
      // a mouse press leaves the focus in the message box: typing goes on
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => useAgent.getState().setIncludePointed(!on)}
      onContextMenu={(e) => openMenu(e, () => pointedEntries(refs, on), shown)}
    >
      {on ? <IconCheck size={13} aria-hidden /> : <IconPlus size={13} aria-hidden />}
      <span>{on ? "Included" : "Include"}</span>
      <span className="pv-include__what">{shown}</span>
      {more > 0 && <span>+{more} more</span>}
    </button>
  );
}
