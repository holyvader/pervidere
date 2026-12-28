import { ActionIconButton, Alert, Box, Button, Flex, PanelBar, SearchInput, SegmentedControl, Select, Spinner, Switch, Text, textPx } from "@pervidere/design-system";
import { IconPanelClose, IconPlay, IconPlus } from "@pervidere/design-system/icons";
import { type AgentEngine, ENGINE_NAME, type LibraryScope, type LoopGraph } from "@pervidere/schema";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useAgent, useEngine } from "../../lib/agent.ts";
import { scopeFolder, usePlaceLibrary } from "../../lib/agentLibrary.ts";
import { useAssistants } from "../../lib/assistants.ts";
import { flowId, type FlowRun, runName, runNow, showFlows, useFlowRuns } from "../../lib/flowRuns.ts";
import { STATE_WORDS, startsWords } from "../../lib/flowRunView.ts";
import { capital, timeWords } from "../../lib/flowSchedule.ts";
import { nextOf, startEvent, turnFlowOff, useFlowTriggers } from "../../lib/flowTriggers.ts";
import { draftKey, isPinned, type Kind, KIND_NAME, KINDS, pageKey, type PlaceItem, placeItems, placeList, readPlace, SOURCES, unsavedNew, usePlace } from "../../lib/libraryPlace.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { loopRowChips } from "../../lib/loopGraph.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { menuOn, openMenu } from "../../lib/menuHost.ts";
import { SOURCE_NAME, shownName } from "../../lib/shownName.ts";
import { useExplorer } from "../../store.ts";
import { SourceBadge } from "../agent/SourceBadge.tsx";
import { DeleteEntry } from "./DeleteEntry.tsx";
import { entryEntries, pinEntry } from "./entryMenu.tsx";
import { flipFlow, flowEntries, runEntries } from "./flowsMenu.tsx";
import { useNow, useRuns } from "./useFlows.ts";
import "./flows.css";

/**
 * The Agents & flows side panel (Bart, 2026-12-28: dozens of skills, agents and flows, easy to find, each saying
 * whose it is): one search over all three, one kind at a time, what's pinned first. The flows' runs stay in sight under them.
 */
export function FlowsSidePanel() {
  const { root, runs, waiting } = useRuns();
  const aiOn = useAssistants((s) => s.on.length > 0);
  const several = useAssistants((s) => s.on.length > 1);
  const all = useAssistants((s) => s.on);
  const loops = useLoopFiles((s) => (s.root === root ? s.loops : undefined));
  const lib = usePlaceLibrary((s) => (s.root === root && aiOn ? s.lib : undefined));
  const errors = { flow: useLoopFiles((s) => s.error), entry: usePlaceLibrary((s) => (aiOn ? s.error : undefined)) };
  const { tab: picked, query, from, pins, drafts, page } = usePlace();
  const inUse = useEngine();
  const chosen = usePlace((s) => s.engine);
  const engine = usePlaceLibrary((s) => s.engine);
  const shown = useFlowRuns((s) => s.shown) ?? runs[0]?.id;
  const list = useRef<HTMLDivElement>(null);
  const tab = aiOn ? picked : "flow";
  useEffect(() => {
    if (root) void useLoopFiles.getState().load(root, true);
  }, [root]);
  // whoever is listed: picked here, else the chat's; again when an assistant is done, which may have written one
  const working = useAgent((s) => s.running);
  useEffect(() => {
    if (root && aiOn) void readPlace(root);
  }, [root, aiOn, all, chosen, inUse, working]);
  // written outside the app meanwhile
  useEffect(() => {
    if (!root) return;
    const back = () => (void useLoopFiles.getState().load(root, true), aiOn && void readPlace(root));
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [root, aiOn]);
  const items = useMemo(() => placeItems(lib, loops), [lib, loops]);
  if (!root) return null;
  const l = placeList(items, { tab, query, from, pinned: (it) => isPinned(pins, root, it) });
  const looking = !!query.trim();
  const make = (kind: Kind) => usePlace.setState({ page: { kind, at: "new" }, tab: kind });
  const again = () => (void useLoopFiles.getState().load(root, true), aiOn && void readPlace(root));
  const area = () => [...(aiOn ? KINDS : (["flow"] as const)).map((k) => ({ type: "item" as const, value: `new-${k}`, label: `New ${k}…`, onSelect: () => make(k) })), { type: "separator" as const }, { type: "item" as const, value: "reload", label: "Read them again", onSelect: again }];
  const graphOf = (r: FlowRun): LoopGraph | undefined => {
    const f = loops?.find((x) => x.name === r.flow && (x.scope ?? "project") === r.scope);
    return f && "graph" in f ? f.graph : undefined;
  };
  const kinds = aiOn ? KINDS : (["flow"] as const);
  const mine = aiOn ? unsavedNew(drafts, root, engine).filter((d) => looking || d.page.kind === tab) : [];
  const error = looking ? (errors.flow ?? errors.entry) : tab === "flow" ? errors.flow : errors.entry;
  const reading = !error && (looking || tab !== "flow" ? aiOn && !lib : !loops);
  const nothing = !items.some((it) => it.kind === tab && it.source !== "builtin");
  const step = (e: KeyboardEvent<HTMLElement>, to: 1 | -1) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    if (!rows.length) return;
    e.preventDefault();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    rows[at < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, at + to))]!.focus();
  };
  const row = (it: PlaceItem) => {
    if (it.entry) return <EntryRow key={it.key} root={root} it={it} picked={page?.at === "entry" && page.key === it.key} says={looking} />;
    const f = it.flow!;
    if (!("graph" in f))
      return (
        <div key={it.key} role="listitem" className="pv-fl-row" onContextMenu={menuOn(area)}>
          <span className="pv-fl-row__main">
            <span className="pv-fl-row__top">
              <span className="pv-fl__title-name">{f.name}</span>
              <SourceBadge source={it.source} />
            </span>
            <span className="pv-fl__bad">Can't read this file: {f.invalid}</span>
          </span>
        </div>
      );
    return <FlowRow key={it.key} root={root} it={it} steps={f.steps} graph={f.graph} scope={f.scope ?? "project"} run={runs.find((r) => r.state === "running" && r.flow === f.name && r.scope === (f.scope ?? "project"))} asks={waiting} />;
  };
  return (
    <>
      <div style={{ display: "contents" }} data-menu="" onContextMenu={menuOn(area)}>
        <PanelBar label={aiOn ? "Agents & flows" : "Flows"}>
          <ActionIconButton label={`New ${tab}`} icon={<IconPlus />} size="2xs" color="fg.subtle" onClick={() => make(tab)} />
          <ActionIconButton label="Hide the side panel" icon={<IconPanelClose />} size="2xs" color="fg.subtle" onClick={() => useExplorer.getState().setTreeOpen(false)} />
        </PanelBar>
      </div>
      <div className="pv-fl-side" role="region" aria-label={aiOn ? "Agents and flows" : "Flows"} onContextMenu={menuOn(area)}>
        <div className="pv-lib__tools">
          <SearchInput
            size="xs"
            value={query}
            placeholder={aiOn ? "Find a flow, agent or skill" : "Find a flow"}
            aria-label={aiOn ? "Find a flow, agent or skill" : "Find a flow"}
            onValueChange={(v) => usePlace.setState({ query: v })}
            onKeyDown={(e) => (e.key === "Escape" && query ? (e.stopPropagation(), usePlace.setState({ query: "" })) : e.key === "ArrowDown" && step(e, 1))}
          />
          {aiOn && (
            <SegmentedControl
              // none is picked while every kind is looked through (it keeps the last one unless it starts so)
              key={String(looking)}
              label="Show"
              value={looking ? "" : tab}
              options={kinds.map((k) => ({ value: k, label: `${KIND_NAME[k]} ${l.counts[k]}` }))}
              onValueChange={(v) => (usePlace.setState({ tab: v as Kind, query: "" }), again())}
            />
          )}
          <div role="group" aria-label="Where it comes from" className="pv-lib__from">
            {(["all", ...(aiOn ? SOURCES : SOURCES.filter((s) => s !== "builtin"))] as const).map((s) => (
              <button key={s} type="button" aria-pressed={from === s} onClick={() => usePlace.setState({ from: s })}>
                {s === "all" ? "All" : SOURCE_NAME[s]} {l.from[s]}
              </button>
            ))}
          </div>
          {several && (looking || tab !== "flow") && (
            <Select size="xs" label="Whose agents and skills" value={engine} options={all.map((e) => ({ value: e, label: `${ENGINE_NAME[e]}'s agents and skills` }))} onValueChange={(v) => usePlace.setState({ engine: v as AgentEngine, page: undefined })} />
          )}
        </div>
        <div className="pv-lib__list" ref={list} onKeyDown={(e) => (e.key === "ArrowDown" ? step(e, 1) : e.key === "ArrowUp" && step(e, -1))}>
          {error && (
            <Box p="3">
              <Alert status="error" title={tab === "flow" && !looking ? "Couldn't read the flows" : "Couldn't read all of them"}>
                <Text mb="2">{error}</Text>
                <Button size="xs" variant="outline" onClick={again}>
                  Try again
                </Button>
              </Alert>
            </Box>
          )}
          {reading && (
            <Flex justify="center" py="4">
              <Spinner size="sm" />
            </Flex>
          )}
          {mine.length > 0 && (
            <>
              <h2 className="pv-lib__head">Not saved yet</h2>
              <div role="list" aria-label="Not saved yet">
                {mine.map((d) => (
                  <div key={pageKey(d.page)} role="listitem" className="pv-fl-row" data-picked={(page && pageKey(page) === pageKey(d.page)) || undefined}>
                    <button type="button" data-row="" className="pv-fl-row__main" onClick={() => usePlace.setState({ page: d.page })}>
                      <span className="pv-fl__title-name">{d.form.title.trim() || `New ${d.page.kind}`}</span>
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
          {l.groups.map((g) => (
            <section key={`${g.kind}${g.pinned}`}>
              {(looking || l.groups.length > 1 || g.pinned || mine.length > 0) && (
                <h2 className="pv-lib__head">
                  {looking ? KIND_NAME[g.kind] : g.pinned ? "Pinned" : "A to Z"} <span>{g.items.length}</span>
                </h2>
              )}
              <div role="list" aria-label={g.pinned ? `Pinned ${KIND_NAME[g.kind].toLowerCase()}` : KIND_NAME[g.kind]}>
                {g.items.map(row)}
              </div>
            </section>
          ))}
          {!l.groups.length && !error && !reading && (looking || from !== "all" || !nothing) && (
            <Text px="3.5" py="3" color="fg.muted">
              Nothing matches.{" "}
              <button type="button" className="pv-fl__more" onClick={() => usePlace.setState({ query: "", from: "all" })}>
                Show everything
              </button>
            </Text>
          )}
          {!looking && from === "all" && nothing && !error && !reading && (
            <Flex direction="column" align="flex-start" gap="2" px="3.5" py="3" color="fg.muted" fontSize={textPx(12.5)}>
              <Text>{EMPTY[tab]}</Text>
              <Button size="xs" variant="outline" onClick={() => make(tab)}>
                New {tab}
              </Button>
            </Flex>
          )}
          {lib?.truncated && (looking || tab !== "flow") && (
            <Text px="3.5" py="2" color="fg.subtle">
              Only the first 200 of each are read
            </Text>
          )}
        </div>
        {runs.length > 0 && tab === "flow" && !looking && (
          <div className="pv-lib__runs">
            <h2 className="pv-lib__head">
              Runs <span>{runs.length}</span>
            </h2>
            <div role="listbox" aria-label="Runs">
              {runs.map((r) => (
                <RunRow key={r.id} root={root} r={r} asks={waiting.has(r.id)} picked={!page && r.id === shown} graph={graphOf(r)} />
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

const EMPTY: Record<Kind, string> = {
  flow: "No flows yet. A flow is steps an assistant and the app go through: by hand, on a schedule, or when something happens.",
  agent: "None of your own yet. An agent is a role with its own instructions, for the chat or a step of a flow.",
  skill: "None of your own yet. A skill is instructions an assistant reads when its work calls for them, or when you write / and its name.",
};

/** An agent or a skill: its name and whose it is; while looking for something, what it's for too. */
function EntryRow({ root, it, picked, says }: { root: string; it: PlaceItem; picked: boolean; says: boolean }) {
  const e = it.entry!;
  const kind = it.kind === "skill" ? "skill" : "agent";
  const off = useAgent((s) => s.skillsOff.includes(e.name));
  const running = useAgent((s) => s.running);
  const engine = usePlaceLibrary((s) => s.engine);
  const unsaved = usePlace((s) => !!s.drafts[draftKey(root, engine, { kind, at: "entry", key: it.key })]);
  const [deleting, setDeleting] = useState(false);
  if (deleting)
    return (
      <div role="listitem" aria-label={it.name} className="pv-fl-row">
        <DeleteEntry root={root} it={it} onDone={(gone) => (setDeleting(false), gone && picked && usePlace.setState({ page: undefined }))} />
      </div>
    );
  return (
    <div role="listitem" aria-label={it.name} className="pv-fl-row pv-lib__row" data-picked={picked || undefined} data-off={(kind === "skill" && off) || undefined} onContextMenu={(ev) => openMenu(ev, () => entryEntries(root, it, running, () => setDeleting(true)), it.name)}>
      <button type="button" data-row="" data-menu="" className="pv-fl-row__main" title={[it.id, it.description].filter(Boolean).join("\n")} aria-current={picked || undefined} onClick={() => usePlace.setState({ page: { kind, at: "entry", key: it.key } })}>
        <span className="pv-lib__name">{it.name}</span>
        {says && <span className="pv-lib__says">{it.description}</span>}
        {it.invalid && <span className="pv-fl__bad" title={it.invalid}>unusable name</span>}
        {unsaved && <span className="pv-fl__asks pv-lib__unsaved">Not saved</span>}
      </button>
      <SourceBadge source={it.source} />
      {/* a name the servers refuse can't be switched off: it would break every turn */}
      {kind === "skill" && <Switch size="xs" label={`Use skill ${it.name}`} checked={!off} disabled={!!it.invalid} onCheckedChange={(on) => useAgent.getState().setSkillOff(e.name, !on)} />}
    </div>
  );
}

function FlowRow({ root, it, steps, graph, scope, run, asks }: { root: string; it: PlaceItem; steps: number; graph: LoopGraph; scope: LibraryScope; run?: FlowRun; asks: ReadonlySet<string> }) {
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
    <div role="listitem" aria-label={shownName(graph)} className="pv-fl-row" data-running={run ? "" : undefined} onContextMenu={(e) => openMenu(e, () => flowEntries(root, graph, scope, () => (setErr(undefined), setDeleting(true)), pinEntry(root, it)), shownName(graph))}>
      <button type="button" data-row="" className="pv-fl-row__main" data-menu="" title={["Open in the flow editor", graph.name, ...loopRowChips(graph, steps)].join(" · ")} onClick={() => useLoopEditor.getState().openLoop(root, graph, graph, scope)}>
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
