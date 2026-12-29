import { Alert, Button, EmptyState, Spinner, Text } from "@pervidere/design-system";
import { IconCheck, IconClose } from "@pervidere/design-system/icons";
import { useEffect, useState } from "react";
import type { Lane } from "../../lib/agent.ts";
import { engineOf, ensureHistory, useAgent } from "../../lib/agent.ts";
import { nameOf } from "../../lib/assistants.ts";
import { stopLoop } from "../../lib/agentLoop.ts";
import { openAllChanges } from "../../lib/compareDialog.ts";
import { columnRuns, finishRun, flowId, type FlowRun, LIMIT_DEFAULT, runName, runNow, talkAbout, useFlowRuns } from "../../lib/flowRuns.ts";
import { type RunStep, runSteps, STATE_WORDS } from "../../lib/flowRunView.ts";
import { capital, timeWords } from "../../lib/flowSchedule.ts";
import { useFlowTriggers } from "../../lib/flowTriggers.ts";
import { useAssistants } from "../../lib/assistants.ts";
import { pageKey, usePlace } from "../../lib/libraryPlace.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { shownName } from "../../lib/shownName.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { openPlainFile } from "../../lib/codeEditor.ts";
import { convOf, openWorkspace } from "../../lib/threads.ts";
import { plural } from "../../lib/text.ts";
import { StepItems } from "../agent/AgentPanel.tsx";
import { CheckpointCard } from "../agent/CheckpointCard.tsx";
import { ContractsCard } from "../agent/ContractsCard.tsx";
import { DiscardConfirm } from "../agent/DiscardConfirm.tsx";
import { Markdown } from "../agent/Markdown.tsx";
import { PermissionCard } from "../agent/AgentPanel.tsx";
import { ParallelBlock } from "../agent/ParallelBlock.tsx";
import { copyText } from "../menus/menuParts.ts";
import { editFlow, runEntries } from "./flowsMenu.tsx";
import { EntryPage } from "./EntryPage.tsx";
import { RunsColumn } from "./RunsColumn.tsx";
import { useNow, useRuns } from "./useFlows.ts";
import "./flows.css";

/**
 * The middle of Agents & flows: the agent or skill opened from the list (EntryPage); for the flows, their
 * runs (RunsColumn) and beside them one run, its steps as they go on, and what it asks you, answered here with a press.
 * Nothing in it needs the chat; "Ask Claude about it" goes there when you want to talk.
 */
export function FlowsWorkspace() {
  const { root, runs: every, waiting } = useRuns();
  const picked = useFlowRuns((s) => s.shown);
  const of = useFlowRuns((s) => s.of);
  const aiOn = useAssistants((s) => s.on.length > 0);
  // with every assistant off only the flows are left
  const page = usePlace((s) => (aiOn || s.page?.kind === "flow" ? s.page : undefined));
  const flows = usePlace((s) => !aiOn || s.tab === "flow");
  const loops = useLoopFiles((s) => (s.root === root ? s.loops : undefined));
  const runs = root ? columnRuns(every, of, root) : every;
  const r = runs.find((x) => x.id === picked) ?? runs[0];
  useEffect(() => {
    if (root && r) void ensureHistory(root, r.id);
  }, [root, r?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (root && page) return <EntryPage key={pageKey(page)} root={root} page={page} />;
  if (!root || !flows)
    return (
      <div className="pv-fl pv-fl--empty">
        <EmptyState title="Nothing open" description="Open an agent or a skill from the list to read or change it." />
      </div>
    );
  const entry = of?.startsWith(`${root}\n`) ? loops?.find((l) => flowId(root, l.scope, l.name) === of) : undefined;
  const graph = entry && "graph" in entry ? entry.graph : undefined;
  // a flow deleted meanwhile keeps its runs, and its name there
  const name = graph ? shownName(graph) : of?.startsWith(`${root}\n`) ? (runs[0] ? runName(runs[0]) : of.slice(of.lastIndexOf(":") + 1)) : undefined;
  return (
    <div className="pv-flw">
      <RunsColumn root={root} runs={runs} waiting={waiting} shown={r?.id} name={name} graph={graph} scope={entry?.scope ?? "project"} loops={loops} />
      <div className="pv-flw__run">
        {r ? (
          <Run key={r.id} root={root} r={r} />
        ) : (
          <div className="pv-fl pv-fl--empty">
            <EmptyState title={name ? `${name} hasn't run yet` : "Nothing has run yet"} description={name ? "What it does, and what it asks you, shows here once it runs." : "Run a flow, or turn one on to have it run on its schedule or when something happens. What it does, and what it asks you, shows here."}>
              {graph && (
                <div className="pv-fl__acts">
                  <Button size="xs" colorPalette="accent" onClick={() => void runNow(root, graph, entry?.scope ?? "project", graph)}>
                    Run now
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => editFlow(root, graph, entry?.scope ?? "project")}>
                    Open flow
                  </Button>
                </div>
              )}
            </EmptyState>
          </div>
        )}
      </div>
    </div>
  );
}

function Run({ root, r }: { root: string; r: FlowRun }) {
  const now = useNow(10_000);
  const c = convOf(root, r.id);
  const ai = nameOf(engineOf(c ?? {}));
  const loops = useLoopFiles((s) => s.loops);
  const loop = loops?.find((x) => x.name === r.flow && (x.scope ?? "project") === r.scope);
  const graph = loop && "graph" in loop ? loop.graph : undefined;
  const queued = useFlowTriggers((s) => s.waiting).filter((k) => k.startsWith(`${root}\n`)).map((k) => {
    const id = k.slice(k.lastIndexOf("\n") + 1);
    const l = loops?.find((x) => `${x.scope ?? "project"}:${x.name}` === id);
    return l && "graph" in l ? shownName(l.graph) : id.slice(id.indexOf(":") + 1);
  });
  const live = r.state === "running";
  const items = c?.items;
  const { steps, before, after } = runSteps(items ?? [], live);
  const [discarding, setDiscarding] = useState(false);
  const [busy, setBusy] = useState(false);
  const act = (action: "apply" | "keep" | "discard") => {
    setBusy(true);
    void finishRun(root, r, action).finally(() => setBusy(false));
  };
  const took = Math.floor(((r.endedAt ?? now.getTime()) - r.at) / 60_000);
  const changed = c?.changed ?? [];
  const link = r.where === "project";
  const undecided = !live && r.changes === "waiting";
  return (
    <div className="pv-fl" onContextMenu={(e) => openMenu(e, () => runEntries(root, r, graph, () => setDiscarding(true)), runName(r))}>
      <header className="pv-fl__head">
        <div className="pv-fl__title" tabIndex={0} data-menu="">
          <h1>Run of {runName(r)}</h1>
          <p>
            <span data-state={r.state} className="pv-fl__state">
              {STATE_WORDS[r.state]}
            </span>{" "}
            · {r.why} · {timeWords(new Date(r.at), now)} · {took < 1 ? "under a minute" : `${took} min`}
          </p>
        </div>
        {graph && (
          <Button size="xs" variant="outline" onClick={() => editFlow(root, graph, r.scope)}>
            Open flow
          </Button>
        )}
        {!live && (
          <Button size="xs" variant="outline" onClick={() => talkAbout(root, r)}>
            Ask {ai} about it
          </Button>
        )}
        {live && (
          <Button size="xs" variant="outline" color="diff.removed.fg" onClick={() => void stopLoop()}>
            Stop
          </Button>
        )}
      </header>
      <div className="pv-fl__cols">
        <div className="pv-fl__steps">
          {before.map((it, i) => (it.kind === "note" ? <p key={i} className="pv-fl__note">{it.text}</p> : null))}
          <ol aria-label="Steps" aria-live="polite">
            {steps.map((s) => (
              <Step key={s.key} s={s} ai={ai} last={s === steps.at(-1)} lanes={c?.lanes} link={link} draft={live && s === steps.at(-1) ? c?.draft : undefined} checking={live && s === steps.at(-1) ? c?.checking : undefined} />
            ))}
          </ol>
          {live && !steps.length && (
            <p className="pv-fl__note">
              <Spinner size="xs" /> Getting ready…
            </p>
          )}
          {!live && r.detail && (
            <p className="pv-fl__end" data-state={r.state}>
              {r.detail}
            </p>
          )}
          {after.map((it, i) => (it.kind === "note" ? <p key={i} className="pv-fl__note pv-fl__after">{it.text}</p> : null))}
          {undecided && (
            <div className="pv-fl__take" role="group" aria-label="Its changes">
              <Text fontWeight="semibold">Take what it changed?</Text>
              <Text color="fg.muted">It worked in its own copy{r.branch ? <>, on the branch <span className="pv-fl__name">{r.branch}</span></> : null}. Your files are as they were.</Text>
              
              <div className="pv-fl__acts">
                <Button size="xs" colorPalette="accent" disabled={busy} onClick={() => act("apply")}>
                  Take the changes
                </Button>
                <Button size="xs" variant="outline" disabled={busy} onClick={() => void openWorkspace(root, r.id)}>
                  Look at the copy
                </Button>
                <Button size="xs" variant="outline" disabled={busy} onClick={() => act("keep")}>
                  Keep as a branch
                </Button>
                <Button size="xs" variant="ghost" color="diff.removed.fg" disabled={busy} onClick={() => setDiscarding(true)}>
                  Discard…
                </Button>
              </div>
            </div>
          )}
        </div>
        <aside aria-label="About this run" className="pv-fl__aside">
          <section>
            <h2>Works in</h2>
            <p>{r.where === "copy" ? "Its own copy of the project" : "The project folder"}</p>
            <p className="pv-fl__quiet">{r.changes && r.changes !== "waiting" ? { applied: "You took its changes.", kept: `Kept as ${r.branch}.`, discarded: "You discarded its changes." }[r.changes] : r.where === "copy" ? (!live && !r.changes ? "It changed nothing, so the copy is gone." : "Your files stay as they are.") : "It changes your files."}</p>
          </section>
          {changed.length > 0 && (
            <section>
              <h2>Changed files</h2>
              <ul>
                {changed.slice(0, 20).map((f) => (
                  <li key={f}>
                    {link ? (
                      <button type="button" data-menu="" className="pv-fl__file" title={f} onClick={() => void openPlainFile(f)} onContextMenu={(e) => openMenu(e, () => [{ type: "item", value: "open", label: "Open", onSelect: () => void openPlainFile(f) }, { type: "item", value: "copy", label: "Copy path", onSelect: () => copyText(f, "the path") }], f)}>
                        {f}
                      </button>
                    ) : (
                      <span className="pv-fl__file" title={f}>
                        {f}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {changed.length > 20 && <p className="pv-fl__quiet">and {changed.length - 20} more</p>}
              {link && (
                <Button size="xs" variant="outline" mt="2" onClick={openAllChanges}>
                  Review changes
                </Button>
              )}
            </section>
          )}
          {live && (
            <section>
              <h2>Time</h2>
              <p>Stops after {plural(graph?.limit ?? LIMIT_DEFAULT, "minute")} of work</p>
              <p className="pv-fl__quiet">Waiting for you or for something to happen doesn't count.</p>
            </section>
          )}
          {queued.length > 0 && (
            <section>
              <h2>Waiting after this run</h2>
              {queued.map((q) => (
                <p key={q}>
                  {q}
                </p>
              ))}
              <p className="pv-fl__quiet">One flow runs at a time.</p>
            </section>
          )}
        </aside>
      </div>
      <DiscardConfirm open={discarding} title={`Discard what ${runName(r)} changed?`} body="Its copy of the project goes, with its branch. This can't be undone." onCancel={() => setDiscarding(false)} onConfirm={() => (setDiscarding(false), act("discard"))} />
    </div>
  );
}

function Step({ s, ai, last, lanes, link, draft, checking }: { s: RunStep; ai: string; last: boolean; lanes?: Record<string, Lane>; link: boolean; draft?: string; checking?: string }) {
  const [open, setOpen] = useState(false);
  const activity = useAgent((a) => a.loopRun?.step === s.name && a.loopRun.phase === "wait");
  const said = s.items.findLast((it) => it.kind === "text");
  // asked or told, always on screen; the rest is one press away
  const cards = s.items.filter((it) => (it.kind === "permission" && it.state === "waiting") || (it.kind === "checkpoint" && (it.state === "waiting" || !!it.reply)) || it.kind === "contracts" || it.kind === "parallel" || it.kind === "error" || it.kind === "note" || (it.kind === "end" && !it.ok && !it.stopped));
  const worked = s.items.some((it) => it.kind === "tool" || it.kind === "text" || it.kind === "user");
  const waits = s.state === "waiting" || (s.state === "working" && activity);
  const words = waits ? "Needs you" : s.state === "working" ? (checking ?? s.detail ?? "Working") : s.detail;
  return (
    <li className="pv-fl-step" data-state={waits ? "waiting" : s.state} data-step={s.name}>
      <span className="pv-fl-step__mark" aria-hidden>
        {waits ? "?" : s.state === "working" ? <Spinner size="xs" /> : s.state === "done" ? <IconCheck size={13} /> : <IconClose size={13} />}
      </span>
      {!last && <span className="pv-fl-step__line" aria-hidden />}
      <div className="pv-fl-step__body" data-path-room="">
        <p className="pv-fl-step__name">
          <b>{s.name}</b> {s.round > 1 && <span className="pv-fl__quiet">round {s.round} of {s.max}</span>} {words && <span className="pv-fl-step__words">{capital(words)}</span>}
        </p>
        {!open && (draft || said?.kind === "text") && (
          <div className="pv-fl-step__said">
            <Markdown text={draft || (said?.kind === "text" ? said.text : "")} />
          </div>
        )}
        {cards.map((it, i) =>
          it.kind === "checkpoint" ? (
            <CheckpointCard key={it.id} item={it} />
          ) : it.kind === "permission" ? (
            <PermissionCard key={it.id} item={it} />
          ) : it.kind === "contracts" ? (
            <ContractsCard key={it.id} item={it} />
          ) : it.kind === "parallel" ? (
            <ParallelBlock key={it.id} item={it} lanes={lanes} renderItems={(xs) => <StepItems items={xs} link={link} />} />
          ) : it.kind === "error" ? (
            <Alert key={i} status="error">{it.text}</Alert>
          ) : it.kind === "end" ? (
            <Alert key={i} status="error">{`${ai}'s turn didn't finish: ${it.text ?? "unknown error"}`}</Alert>
          ) : it.kind === "note" ? (
            <p key={i} className="pv-fl__note">{it.text}</p>
          ) : null,
        )}
        {open && (
          <div className="pv-fl-step__all">
            <StepItems items={s.items.filter((it) => !cards.includes(it))} link={link} />
          </div>
        )}
        {worked && (
          <button type="button" className="pv-fl__more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "Show less" : `Show everything ${ai} did`}
          </button>
        )}
      </div>
    </li>
  );
}
