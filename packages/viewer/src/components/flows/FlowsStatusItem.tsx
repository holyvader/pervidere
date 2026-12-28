import { IconFlows } from "@pervidere/design-system/icons";
import { runName, showFlows } from "../../lib/flowRuns.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { runEntries } from "./flowsMenu.tsx";
import { useRuns } from "./useFlows.ts";
import "./flows.css";

/** The status bar's Flows item: only while a flow runs outside the chat, or its changes wait for you. */
export function FlowsStatusItem() {
  const { root, runs, waiting } = useRuns();
  const loops = useLoopFiles((s) => s.loops);
  const running = runs.find((r) => r.state === "running");
  const undecided = runs.filter((r) => r.changes === "waiting" && r.state !== "running");
  const r = running ?? undecided[0];
  if (!root || !r) return null;
  const asks = waiting.has(r.id);
  const text = asks ? "Flows · 1 needs you" : running ? `Flows · ${runName(r)} is running` : `Flows · ${undecided.length} with changes to take`;
  const loop = loops?.find((x) => x.name === r.flow && (x.scope ?? "project") === r.scope);
  return (
    <button type="button" className="pv-status__contracts pv-status__flows" data-asks={asks || undefined} data-menu="" onClick={() => showFlows(r.id)} onContextMenu={(e) => openMenu(e, () => runEntries(root, r, loop && "graph" in loop ? loop.graph : undefined), runName(r))}>
      <IconFlows size={12} aria-hidden /> {text}
    </button>
  );
}
