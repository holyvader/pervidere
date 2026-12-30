import { ActionIconButton, Alert, Box, Button, FilterChoices, FilterField, FilterRow, Flex, ItemRow, PanelBar, SegmentedControl, Spinner, Switch, Text } from "@pervidere/design-system";
import { IconAgent, IconFlows, IconHistory, IconPanelClose, IconPlay, IconPlus, IconTextFile } from "@pervidere/design-system/icons";
import { type AgentEngine, ENGINE_NAME, type LibraryScope, type LoopGraph } from "@pervidere/schema";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useAgent, useEngine } from "../../lib/agent.ts";
import { scopeFolder, usePlaceLibrary } from "../../lib/agentLibrary.ts";
import { useAssistants } from "../../lib/assistants.ts";
import { flowId, type FlowRun, runNow, showRunsOf, useFlowRuns } from "../../lib/flowRuns.ts";
import { startsWords } from "../../lib/flowRunView.ts";
import { timeWords } from "../../lib/flowSchedule.ts";
import { nextOf, startEvent, turnFlowOff, useFlowTriggers } from "../../lib/flowTriggers.ts";
import { draftKey, isPinned, type Kind, KIND_NAME, KINDS, pageKey, type PlaceItem, placeItems, placeList, readPlace, SOURCES, unsavedNew, usePlace } from "../../lib/libraryPlace.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { loopRowChips } from "../../lib/loopGraph.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { menuOn, openMenu } from "../../lib/menuHost.ts";
import { SOURCE_NAME, shownName } from "../../lib/shownName.ts";
import { useExplorer } from "../../store.ts";
import { PanelsSection } from "../panels/PanelsSection.tsx";
import { DeleteEntry } from "./DeleteEntry.tsx";
import { entryEntries, pinEntry } from "./entryMenu.tsx";
import { editFlow, flipFlow, flowEntries } from "./flowsMenu.tsx";
import { useNow, useRuns } from "./useFlows.ts";
import "./flows.css";

/**
 * The Agents & flows side panel (Bart, 2026-12-28: dozens of skills, agents and flows, easy to find, each saying
 * whose it is): one search over all three, one kind at a time, what's pinned first. A press on a flow lists its runs beside it (RunsColumn).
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
  const of = useFlowRuns((s) => s.of);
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
    if (it.entry) return <EntryRow key={it.key} root={root} it={it} picked={page?.at === "entry" && page.key === it.key}/>;
    const f = it.flow!;
    if (!("graph" in f))
      return (
        <div key={it.key} role="listitem" className="pv-fl-row" onContextMenu={menuOn(area)}>
          <div className="pv-fl-row__main">
            <ItemRow icon={<IconFlows size={15} />} title={<span className="pv-item__cut">{f.name}</span>} now={<span className="pv-fl-word" data-state="failed">Can't be read</span>} facts={[<span key="why" className="pv-item__cut" title={f.invalid}>{f.invalid}</span>]} />
          </div>
        </div>
      );
    return <FlowRow key={it.key} root={root} it={it} steps={f.steps} graph={f.graph} scope={f.scope ?? "project"} run={runs.find((r) => r.state === "running" && r.flow === f.name && r.scope === (f.scope ?? "project"))} asks={waiting} picked={!page && of === flowId(root, f.scope ?? "project", f.name)} />;
  };
  return (
    <>
      <div style={{ display: "contents" }} data-menu="" onContextMenu={menuOn(area)}>
        <PanelBar
          label={aiOn ? "Agents & flows" : "Flows"}
          tabs={
            aiOn && (
              <SegmentedControl
                // none is picked while every kind is looked through (it keeps the last one unless it starts so)
                key={String(looking)}
                look="line"
                label="Show"
                value={looking ? "" : tab}
                options={kinds.map((k) => ({ value: k, label: `${KIND_NAME[k]} ${l.counts[k]}` }))}
                onValueChange={(v) => (usePlace.setState({ tab: v as Kind, query: "" }), again())}
              />
            )
          }
        >
          <ActionIconButton label={`New ${tab}`} icon={<IconPlus />} size="2xs" color="fg.subtle" onClick={() => make(tab)} />
          <ActionIconButton label="Hide the side panel" icon={<IconPanelClose />} size="2xs" color="fg.subtle" onClick={() => useExplorer.getState().setTreeOpen(false)} />
        </PanelBar>
      </div>
      <div className="pv-fl-side" role="region" aria-label={aiOn ? "Agents and flows" : "Flows"} onContextMenu={menuOn(area)}>
        <FilterRow>
          <FilterField
            value={query}
            onValueChange={(v) => usePlace.setState({ query: v })}
            placeholder={aiOn ? "Find a flow, agent or skill" : "Find a flow"}
            label={aiOn ? "Find a flow, agent or skill" : "Find a flow"}
            onKeyDown={(e) => (e.key === "Escape" && query ? (e.stopPropagation(), usePlace.setState({ query: "" })) : e.key === "ArrowDown" && step(e, 1))}
            active={from === "all" ? [] : [{ label: SOURCE_NAME[from] }]}
            onClearFilters={() => usePlace.setState({ from: "all" })}
            menuWidth="270px"
            menu={(close) => (
              <>
                <FilterChoices
                  label="Where it comes from"
                  title="Where it comes from"
                  choices={(["all", ...(aiOn ? SOURCES : SOURCES.filter((s) => s !== "builtin"))] as const).map((s) => ({ value: s, label: s === "all" ? "All" : SOURCE_NAME[s], on: from === s, count: l.from[s] }))}
                  onPick={(s) => (usePlace.setState({ from: s as typeof from }), close())}
                />
                {several && (looking || tab !== "flow") && (
                  <FilterChoices
                    label="Whose agents and skills"
                    title="Whose agents and skills"
                    choices={all.map((e) => ({ value: e, label: ENGINE_NAME[e], on: engine === e }))}
                    onPick={(e) => (usePlace.setState({ engine: e as AgentEngine, page: undefined }), close())}
                  />
                )}
              </>
            )}
          />
        </FilterRow>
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
                      <span className="pv-item"><span className="pv-item__title">{d.form.title.trim() || `New ${d.page.kind}`}</span></span>
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
          {tab === "flow" && !looking && !!loops?.length && (
            <div className="pv-fl-row" data-picked={(!page && !of?.startsWith(`${root}\n`)) || undefined} data-all="">
              <button type="button" data-row="" data-menu="" className="pv-fl-row__main" aria-pressed={!page && !of?.startsWith(`${root}\n`)} onClick={() => showRunsOf(undefined)}>
                <ItemRow icon={<IconHistory size={15} />} title="All flows" facts={["Every run, the newest first"]} />
              </button>
            </div>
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
            <Flex direction="column" align="flex-start" gap="2" px="3.5" py="3" color="fg.muted" fontSize="body">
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
        <PanelsSection />
      </div>
    </>
  );
}

const EMPTY: Record<Kind, string> = {
  flow: "No flows yet. A flow is steps an assistant and the app go through: by hand, on a schedule, or when something happens.",
  agent: "None of your own yet. An agent is a role with its own instructions, for the chat or a step of a flow.",
  skill: "None of your own yet. A skill is instructions an assistant reads when its work calls for them, or when you write / and its name.",
};

/** An agent or a skill: its name; whose it is and what it's for. */
function EntryRow({ root, it, picked }: { root: string; it: PlaceItem; picked: boolean }) {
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
        <ItemRow
          icon={kind === "skill" ? <IconTextFile size={15} /> : <IconAgent size={15} />}
          title={<span className="pv-lib__name pv-item__cut">{it.name}</span>}
          now={unsaved ? <span className="pv-fl-word" data-state="asks">Not saved</span> : it.invalid && <span className="pv-fl-word" data-state="failed" title={it.invalid}>Unusable name</span>}
          facts={[SOURCE_NAME[it.source], <span key="says" className="pv-lib__says pv-item__cut">{it.description}</span>]}
        />
      </button>
      {/* a name the servers refuse can't be switched off: it would break every turn */}
      {kind === "skill" && <Switch size="xs" label={`Use skill ${it.name}`} checked={!off} disabled={!!it.invalid} onCheckedChange={(on) => useAgent.getState().setSkillOff(e.name, !on)} />}
    </div>
  );
}

function FlowRow({ root, it, steps, graph, scope, run, asks, picked }: { root: string; picked: boolean; it: PlaceItem; steps: number; graph: LoopGraph; scope: LibraryScope; run?: FlowRun; asks: ReadonlySet<string> }) {
  const id = flowId(root, scope, graph.name);
  const on = useFlowTriggers((s) => !!s.on[id]);
  const queued = useFlowTriggers((s) => s.waiting.includes(id));
  const now = useNow();
  const [deleting, setDeleting] = useState(false);
  const [err, setErr] = useState<string>();
  const starts = startEvent(graph) ? startsWords(graph) : undefined;
  const next = on ? nextOf(graph, now) : undefined;
  const words = run ? `Running since ${timeWords(new Date(run.at), now).replace("today ", "")}` : queued ? "Its turn is next, once the flow running now ends" : !starts ? undefined : !on ? "Off" : next ? `Next: ${timeWords(next, now)}` : "On";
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
    <div role="listitem" aria-label={shownName(graph)} className="pv-fl-row" data-running={run ? "" : undefined} data-picked={picked || undefined} onContextMenu={(e) => openMenu(e, () => flowEntries(root, graph, scope, () => (setErr(undefined), setDeleting(true)), pinEntry(root, it)), shownName(graph))}>
      <button type="button" data-row="" className="pv-fl-row__main" data-menu="" aria-pressed={picked} title={[graph.name, graph.description, ...loopRowChips(graph, steps), "double-click opens the flow editor"].filter(Boolean).join(" · ")} onClick={() => showRunsOf(id)} onDoubleClick={() => editFlow(root, graph, scope)}>
        <ItemRow
          icon={<IconFlows size={15} />}
          title={<span className="pv-item__cut">{shownName(graph)}</span>}
          now={run && <span className="pv-fl-word" data-state={asks.has(run.id) ? "asks" : "running"}>{asks.has(run.id) ? "Needs you" : "Running"}</span>}
          facts={[starts ?? "You run it", SOURCE_NAME[scope], words && <span key="now" className="pv-item__cut">{words}</span>]}
        />
      </button>
      <ActionIconButton label={`Run ${shownName(graph)} now`} icon={<IconPlay />} size="2xs" color="fg.subtle" onClick={() => void runNow(root, graph, scope, graph)} />
      {starts && <Switch size="sm" label={`Run ${shownName(graph)} by itself`} checked={on} onCheckedChange={() => flipFlow(root, graph, scope)} />}
    </div>
  );
}
