import { Button, Flex, Modal, Text } from "@pervidere/design-system";
import { flowStarts, type LoopGraph } from "@pervidere/schema";
import { useState } from "react";
import { engineOf } from "../../lib/agent.ts";
import { nameOf, useAssistants } from "../../lib/assistants.ts";
import { flowId, type FlowPlace, runNow, setPlace, useFlowRuns } from "../../lib/flowRuns.ts";
import { PUBLISHES, publishesWork } from "../../lib/flowFiles.ts";
import { PLACES, startsWords } from "../../lib/flowRunView.ts";
import { timeWords } from "../../lib/flowSchedule.ts";
import { nextOf, turnFlowOn } from "../../lib/flowTriggers.ts";
import { shownName } from "../../lib/shownName.ts";
import { useMenuHost } from "../../lib/menuHost.ts";
import { copyText } from "../menus/menuParts.ts";
import "./flows.css";

/**
 * Asked before a flow runs outside the chat for the first time, and each time one is turned on: where it
 * works. Nothing is picked for you.
 */
export function FlowAskDialog() {
  const asking = useFlowRuns((s) => s.asking);
  if (!asking) return null;
  return <Ask key={`${flowId(asking.root, asking.scope, asking.graph.name)} ${asking.on ? 1 : 0}`} {...asking} />;
}

function facts(g: LoopGraph, on: boolean): [string, string][] {
  const scripts = [...new Set(g.nodes.flatMap((n) => (n.kind === "script" ? [n.script] : [])))];
  const asks = [g.nodes.some((n) => n.kind === "action" && n.do === "push") && "pushing", g.nodes.some((n) => n.kind === "action" && n.do === "request") && "opening a PR / MR", g.nodes.some((n) => n.kind === "human") && "its checkpoints"].filter(Boolean) as string[];
  const next = on ? nextOf(g) : undefined;
  return [
    ...(on ? [["Starts", startsWords(g)] as [string, string]] : []),
    ...(next ? [["First run", timeWords(next)] as [string, string]] : []),
    ...(scripts.length ? [["Runs scripts", scripts.join(", ")] as [string, string]] : []),
    ["Asks you before", [...asks, "running commands you haven't allowed"].join(", ")],
    ...(on ? [["Tells you when", "it needs an answer or fails"] as [string, string]] : []),
  ];
}

function Ask({ root, graph, scope, on }: { root: string; graph: LoopGraph; scope: "project" | "user"; on?: true }) {
  const id = flowId(root, scope, graph.name);
  // a run has a conversation of its own: it starts with the assistant picked last
  const ai = nameOf(useAssistants((s) => engineOf({}, s)));
  const [picked, pick] = useState<FlowPlace | undefined>(() => useFlowRuns.getState().place[id]);
  // a copy that begins with your uncommitted work must not be pushed
  const noCopy = !!on && publishesWork(graph, flowStarts(graph));
  const place = noCopy && picked === "copy" ? undefined : picked;
  const close = () => useFlowRuns.setState({ asking: undefined });
  const go = async () => {
    if (!place) return;
    close();
    if (on) return turnFlowOn(root, scope, graph, place);
    setPlace(id, place);
    return runNow(root, graph, scope, graph);
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      size="md" resizeId="flow-ask"
      title={on ? `Let ${shownName(graph)} run by itself?` : `Run ${shownName(graph)}`}
      description={on ? "On this computer, while Pervidere runs with this project open." : "In the Flows view, apart from the chat."}
      onContextMenu={(e) => {
        e.preventDefault();
        useMenuHost.setState({ at: { x: e.clientX, y: e.clientY }, entries: [{ type: "item", value: "copy", label: "Copy the flow's name", onSelect: () => copyText(shownName(graph), "the name") }], container: (e.target as HTMLElement).closest<HTMLElement>("[role=dialog]") });
      }}
      footer={
        <Flex gap="2" align="center" w="full" justify="flex-end">
          {!place && (
            <Text flex="1" color="fg.muted">
              Choose where it works first.
            </Text>
          )}
          <Button size="sm" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button size="sm" colorPalette="accent" disabled={!place} onClick={() => void go()}>
            {on ? "Turn on" : "Run"}
          </Button>
        </Flex>
      }
    >
      <div className="pv-fl-ask" data-flow-ask={on ? "on" : "run"}>
        <dl>
          {facts(graph, !!on).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <PlaceChoice value={place} onChange={pick} noCopy={noCopy} />
        <p className="pv-fl__quiet">{ai}'s edits are accepted without asking.{on ? " It turns off after 3 failed runs in a row, or when its file changes outside the app." : ""}</p>
      </div>
    </Modal>
  );
}

export function PlaceChoice({ value, onChange, noCopy }: { value: FlowPlace | undefined; onChange: (p: FlowPlace) => void; noCopy?: boolean }) {
  return (
    <fieldset className="pv-fl-place">
      <legend>Where should it work?</legend>
      {PLACES.map((p) => (
        <label key={p.value} data-picked={value === p.value || undefined}>
          <input type="radio" name="flow-place" checked={value === p.value} disabled={noCopy && p.value === "copy"} onChange={() => onChange(p.value)} />
          <span>
            <b>{p.label}</b>
            <span>{noCopy && p.value === "copy" ? PUBLISHES : p.text}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
