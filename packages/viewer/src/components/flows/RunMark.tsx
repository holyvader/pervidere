import { Spinner } from "@pervidere/design-system";
import { IconCheck, IconClose, IconInProgress, IconStop } from "@pervidere/design-system/icons";

/** How a run or a step stands, the same mark everywhere. */
export function RunMark({ state }: { state: "running" | "working" | "passed" | "done" | "failed" | "stopped" | "asks" | "waiting" }) {
  const look = state === "asks" || state === "waiting" ? "asks" : state === "passed" || state === "done" ? "passed" : state === "running" || state === "working" ? "running" : state;
  return (
    <span className="pv-fl-mark" data-state={look} aria-hidden>
      {look === "running" ? <Spinner size="xs" /> : look === "asks" ? <IconInProgress size={15} /> : look === "passed" ? <IconCheck size={15} /> : look === "failed" ? <IconClose size={15} /> : <IconStop size={13} />}
    </span>
  );
}
