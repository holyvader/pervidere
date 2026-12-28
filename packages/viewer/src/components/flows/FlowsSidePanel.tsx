import { ActionIconButton, Alert, Box, Button, Flex, PanelBar, Switch, Text, textPx } from "@pervidere/design-system";
import { IconPanelClose, IconPlay, IconPlus } from "@pervidere/design-system/icons";
import type { LibraryScope, LoopGraph } from "@pervidere/schema";
import { useEffect, useState } from "react";
import { useAiName } from "../../lib/agent.ts";
import { scopeFolder } from "../../lib/agentLibrary.ts";
import { flowId, type FlowRun, runName, runNow, showFlows, useFlowRuns } from "../../lib/flowRuns.ts";
import { STATE_WORDS, startsWords } from "../../lib/flowRunView.ts";
import { capital, timeWords } from "../../lib/flowSchedule.ts";
import { nextOf, startEvent, turnFlowOff, useFlowTriggers } from "../../lib/flowTriggers.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { shownName } from "../../lib/shownName.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { menuOn, openMenu } from "../../lib/menuHost.ts";
import { useExplorer } from "../../store.ts";
import { NewLoopForm } from "../agent/LoopList.tsx";
import { SourceBadge } from "../agent/SourceBadge.tsx";
import { flipFlow, flowEntries, runEntries } from "./flowsMenu.tsx";
import { useNow, useRuns } from "./useFlows.ts";
import "./flows.css";

/** The Flows side panel: the project's flows, each with what starts it and a switch, then their runs. */
export function FlowsSidePanel() {
  const { root, runs, waiting } = useRuns();
  const ai = useAiName();
  const loops = useLoopFiles((s) => (s.root === root ? s.loops : undefined));
  const error = useLoopFiles((s) => s.error);
  const shown = useFlowRuns((s) => s.shown) ?? runs[0]?.id;
  const [making, setMaking] = useState(false);
  useEffect(() => {
    if (root) void useLoopFiles.getState().load(root, true);
  }, [root]);
  const area = () => [{ type: "item" as const, value: "new", label: "New flow…", onSelect: () => setMaking(true) }, { type: "item" as const, value: "reload", label: "Read the flows again", onSelect: () => root && void useLoopFiles.getState().load(root, true) }];
  if (!root) return null;
  const graphOf = (r: FlowRun): LoopGraph | undefined => {
    const l = loops?.find((x) => x.name === r.flow && (x.scope ?? "project") === r.scope);
    return l && "graph" in l ? l.graph : undefined;
  };
  return (
    <>
      <div style={{ display: "contents" }} data-menu="" onContextMenu={menuOn(area)}>
        <PanelBar label="Flows">
          <ActionIconButton label="New flow" icon={<IconPlus />} size="2xs" color="fg.subtle" onClick={() => setMaking((m) => !m)} />
          <ActionIconButton label="Hide the side panel" icon={<IconPanelClose />} size="2xs" color="fg.subtle" onClick={() => useExplorer.getState().setTreeOpen(false)} />
        </PanelBar>
      </div>
      <div className="pv-fl-side" onContextMenu={menuOn(area)}>
        {making && <NewLoopForm onDone={() => setMaking(false)} />}
        {error && (
          <Box p="3">
            <Alert status="error" title="Couldn't read the flows">
              {error}
            </Alert>
          </Box>
        )}
        <div role="list" aria-label="Flows">
          {loops?.map((l) => ("graph" in l ? <FlowRow key={`${l.scope}:${l.name}`} root={root} graph={l.graph} scope={l.scope ?? "project"} run={runs.find((r) => r.state === "running" && r.flow === l.name && r.scope === (l.scope ?? "project"))} asks={waiting} /> : (
            <div key={`${l.scope}:${l.name}`} role="listitem" className="pv-fl-row">
              <span className="pv-fl-row__main">
                <span className="pv-fl__name">{l.name}</span>
                <span className="pv-fl__bad">Can't read this file: {l.invalid}</span>
              </span>
            </div>
          )))}
        </div>
        {loops && !loops.length && !making && (
          <Flex direction="column" align="flex-start" gap="2" px="3.5" py="3" color="fg.muted" fontSize={textPx(12.5)}>
            <Text>A flow is steps that {ai} and the app go through: by hand, on a schedule, or when something happens.</Text>
            <Button size="xs" variant="outline" onClick={() => setMaking(true)}>
              New flow
            </Button>
          </Flex>
        )}
        {runs.length > 0 && (
          <>
            <h2 className="pv-fl-side__head">Runs</h2>
            <div role="listbox" aria-label="Runs">
              {runs.map((r) => (
                <RunRow key={r.id} root={root} r={r} asks={waiting.has(r.id)} picked={r.id === shown} graph={graphOf(r)} />
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}

function FlowRow({ root, graph, scope, run, asks }: { root: string; graph: LoopGraph; scope: LibraryScope; run?: FlowRun; asks: ReadonlySet<string> }) {
  const id = flowId(root, scope, graph.name);
  const on = useFlowTriggers((s) => !!s.on[id]);
  const queued = useFlowTriggers((s) => s.waiting.includes(id));
  const now = useNow();
  const [deleting, setDeleting] = useState(false);
  const [err, setErr] = useState<string>();
  const starts = startEvent(graph) ? startsWords(graph) : undefined;
  const next = on ? nextOf(graph, now) : undefined;
  const words = run ? `Running since ${timeWords(new Date(run.at), now).replace("today ", "")}` : queued ? "Its turn is next, once the flow running now ends" : !starts ? (graph.description ?? "You run it") : !on ? "Off" : next ? `Next: ${timeWords(next, now)}` : "On";
  const remove = () =>
    void useLoopFiles
      .getState()
      .remove(graph.name, scope)
      .then(
        () => {
          useLoopEditor.getState().forget(root, graph.name, scope);
          turnFlowOff(root, scope, graph.name);
        },
        (e: Error) => setErr(e.message),
      );
  if (deleting)
    return (
      <Box role="listitem" className="pv-fl-row" display="block">
        <Text mb="1.5">
          Delete {shownName(graph)}? This removes {scopeFolder(scope)}/loops/{graph.name}.json. Its runs stay in the list.
        </Text>
        {err && (
          <Text mb="1.5" color="diff.removed.fg">
            {err}
          </Text>
        )}
        <Flex gap="2" justify="flex-end">
          <Button size="2xs" variant="outline" onClick={() => setDeleting(false)}>
            Cancel
          </Button>
          <Button size="2xs" colorPalette="red" onClick={remove}>
            Delete
          </Button>
        </Flex>
      </Box>
    );
  return (
    <div role="listitem" aria-label={shownName(graph)} className="pv-fl-row" data-running={run ? "" : undefined} onContextMenu={(e) => openMenu(e, () => flowEntries(root, graph, scope, () => (setErr(undefined), setDeleting(true))), shownName(graph))}>
      <button type="button" className="pv-fl-row__main" data-menu="" title="Open in the flow editor" onClick={() => useLoopEditor.getState().openLoop(root, graph, graph, scope)}>
        <span className="pv-fl-row__top">
          <span className="pv-fl__title-name" title={graph.name}>{shownName(graph)}</span>
          <SourceBadge source={scope} />
          {run && asks.has(run.id) && <span className="pv-fl__asks">Needs you</span>}
        </span>
        {starts && <span className="pv-fl-row__when">{starts}</span>}
        <span className="pv-fl__quiet">{words}</span>
      </button>
      <ActionIconButton label={`Run ${shownName(graph)} now`} icon={<IconPlay />} size="2xs" color="fg.subtle" onClick={() => void runNow(root, graph, scope, graph)} />
      {starts && <Switch size="sm" label={`Run ${shownName(graph)} by itself`} checked={on} onCheckedChange={() => flipFlow(root, graph, scope)} />}
    </div>
  );
}

function RunRow({ root, r, asks, picked, graph }: { root: string; r: FlowRun; asks: boolean; picked: boolean; graph?: LoopGraph }) {
  const now = useNow();
  return (
    <button type="button" role="option" aria-selected={picked} data-menu="" data-run={r.id} data-state={asks ? "asks" : r.state} className="pv-fl-run" title={r.detail} onClick={() => showFlows(r.id)} onContextMenu={(e) => openMenu(e, () => runEntries(root, r, graph), runName(r))}>
      <span className="pv-fl-run__state">{asks ? "Needs you" : STATE_WORDS[r.state]}</span>
      <span className="pv-fl-run__what">
        <span className="pv-fl__title-name">{runName(r)}</span>
        <span className="pv-fl__quiet">{r.why}</span>
        {r.changes === "waiting" && r.state !== "running" && <span className="pv-fl-run__changes">Its changes wait for you</span>}
      </span>
      <span className="pv-fl__quiet">{capital(timeWords(new Date(r.at), now)).replace("Today ", "")}</span>
    </button>
  );
}
