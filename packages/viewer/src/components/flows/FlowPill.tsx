import { ActionIconButton, Button, Spinner } from "@pervidere/design-system";
import { IconCheck, IconClose, IconFlows } from "@pervidere/design-system/icons";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAgent } from "../../lib/agent.ts";
import { useLite } from "../../lib/claudeLite.ts";
import { stopLoop, useLoop } from "../../lib/agentLoop.ts";
import { barWidth, CARD_MS, closeCard, goToFlow, listed, onScreen, pillAsks, type PillFlow, pillFlow, pillKey, type PillStep, type PillView, pillView, putAway, stepWords, useFlowPill } from "../../lib/flowPill.ts";
import { askedInChat, useAskLater } from "../../lib/flowAsk.ts";
import { finishRun, needsYou, runNow, useFlowRuns } from "../../lib/flowRuns.ts";
import { usePlace } from "../../lib/libraryPlace.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { labelOf } from "../../lib/projectLabels.ts";
import { plural } from "../../lib/text.ts";
import { convOf, useThreads } from "../../lib/threads.ts";
import { useExplorer } from "../../store.ts";
import { PermissionCard } from "../agent/AgentPanel.tsx";
import { CheckpointCard } from "../agent/CheckpointCard.tsx";
import { pillEntries } from "./flowsMenu.tsx";
import "./flows.css";

/** The flow in the top bar, in every view (lib/flowPill.ts): what runs now, or what the last one left you, with a card of its steps under it. */
export function FlowPill() {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const runs = useFlowRuns((s) => s.runs);
  const chat = useFlowPill((s) => s.chat);
  const news = useFlowPill((s) => s.news);
  const now = pillFlow({ runs, chat, news, root });
  return now ? <Pill key={pillKey(now.flow)} f={now.flow} rest={now.rest} here={now.flow.root === root} /> : null;
}

function Pill({ f, rest, here }: { f: PillFlow; rest: number; here: boolean }) {
  // drawn again as it goes on, and when its own place comes on screen or goes
  useThreads((s) => s.byProject);
  useAgent((s) => s.items);
  useAgent((s) => s.open && !s.historyOpen);
  useExplorer((s) => s.pluginSpace);
  useLoopEditor((s) => s.open);
  useFlowRuns((s) => s.shown);
  usePlace((s) => `${s.tab}${s.page?.kind}`);
  useLoop((s) => s.checkpoint);
  useAskLater((s) => s.id);
  useLite((s) => s.on);
  const fresh = useFlowPill((s) => pillKey(f) in s.news);
  const card = useFlowPill((s) => (s.card?.key === pillKey(f) ? s.card.by : undefined));
  const c = convOf(f.root, f.id);
  const questions = pillAsks(f, c);
  const asks = questions.length > 0 || (!!f.run && needsYou(f.root, f.run));
  const v = pillView(f, c, { asks, fresh, ...(here ? {} : { away: labelOf(f.root) }) });
  const box = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const [held, setHeld] = useState(false);
  // by itself only where the flow isn't on screen already
  const open = !!card && (card === "you" || (!onScreen(f) && !listed(f) && !askedInChat(f)));
  useEffect(() => {
    if (card !== "start" || held) return;
    const t = setTimeout(closeCard, CARD_MS);
    return () => clearTimeout(t);
  }, [card, held]);
  // one you opened goes with a press elsewhere; one that asks stays until it's answered or closed
  useEffect(() => {
    if (card !== "you") return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && !(e.target as Element).closest?.("[role=menu]") && closeCard();
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [card]);
  const graph = useLoopFiles((s) => {
    const l = f.run && s.root === f.root ? s.loops?.find((x) => x.name === f.run!.flow && (x.scope ?? "project") === f.run!.scope) : undefined;
    return l && "graph" in l ? l.graph : undefined;
  });
  const esc = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !open) return;
    e.stopPropagation();
    closeCard();
    pill.current?.focus();
  };
  return (
    <div className="pv-pill" ref={box} data-look={v.look} onKeyDown={esc} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onContextMenu={(e) => openMenu(e, () => pillEntries(f, graph), f.name)}>
      <button
        ref={pill}
        type="button"
        className="pv-pill__btn pv-cut"
        data-flow-pill=""
        data-menu=""
        aria-expanded={here ? open : undefined}
        aria-label={`Flow ${f.name}: ${v.detail}`}
        title={here ? `${f.name}\n${v.detail}` : `${f.name}\n${v.detail}\nClick to open that project`}
        onClick={() => (!here ? goToFlow(f) : open ? closeCard() : useFlowPill.setState({ card: { key: pillKey(f), by: "you" } }))}
      >
        <LookIcon look={v.look} />
        <b>{f.name}</b>
        <span className="pv-pill__detail">{v.detail}</span>
        {v.steps.length > 0 && (
          <span aria-hidden className="pv-pill__bars" data-tight={v.steps.length > 5 || undefined}>
            {v.steps.map((s) => (
              <i key={s.name} data-state={s.state} style={{ width: barWidth(v.steps.length) }} />
            ))}
          </span>
        )}
      </button>
      {/* said to a screen reader as it changes, without the focus going anywhere */}
      <span className="pv-pill__said" role="status">{`${f.name}: ${v.detail}`}</span>
      {open && <Card f={f} v={v} rest={rest} here={here} questions={questions} again={graph && f.state !== "running" ? () => (putAway(f), void runNow(f.root, graph, f.run!.scope, graph)) : undefined} />}
    </div>
  );
}

function LookIcon({ look }: { look: PillView["look"] }) {
  if (look === "started" || look === "running") return <Spinner size="xs" />;
  if (look === "asks") return <span className="pv-pill__ask" aria-hidden>?</span>;
  if (look === "done") return <IconCheck size={14} aria-hidden />;
  if (look === "failed") return <IconClose size={14} aria-hidden />;
  return <IconFlows size={14} aria-hidden />;
}

function Card({ f, v, rest, here, questions, again }: { f: PillFlow; v: PillView; rest: number; here: boolean; questions: ReturnType<typeof pillAsks>; again?: () => void }) {
  const el = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  const live = f.state === "running";
  // under the pill, moved left when the window ends before it does
  useLayoutEffect(() => {
    const fit = () => {
      const at = el.current?.parentElement?.getBoundingClientRect().left ?? 0;
      setLeft(Math.min(0, window.innerWidth - 12 - (el.current?.offsetWidth ?? 0) - at));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  const take = () => {
    setBusy(true);
    void finishRun(f.root, f.run!, "apply").then(closeCard).finally(() => setBusy(false));
  };
  return (
    <div ref={el} className="pv-pill__card pv-cut" role="group" aria-label={v.headline} style={{ left }}>
      <div className="pv-pill__head">
        <div>
          <strong>{v.headline}</strong>
          {v.says && <p>{v.says}</p>}
        </div>
        <ActionIconButton label="Close" icon={<IconClose />} size="2xs" color="fg.subtle" onClick={() => (live ? closeCard() : putAway(f))} />
      </div>
      {v.steps.length > 0 && (
        <ol aria-label="Steps">
          {v.steps.map((s, i) => (
            <CardStep key={s.name} s={s} n={i + 1} />
          ))}
        </ol>
      )}
      {questions.map(({ item, who }) => (item.kind === "checkpoint" ? <CheckpointCard key={item.id} item={item} still /> : <PermissionCard key={item.id} item={item} {...(who ? { who } : {})} />))}
      <div className="pv-pill__acts">
        {!live && f.run?.changes === "waiting" && (
          <Button size="xs" colorPalette="accent" disabled={busy} onClick={take}>
            Take the changes
          </Button>
        )}
        <Button size="xs" variant="outline" onClick={() => goToFlow(f)}>
          {f.run ? "Show the run" : "Show the chat"}
        </Button>
        {live && (
          <Button size="xs" variant="outline" color="diff.removed.fg" onClick={() => void stopLoop()}>
            Stop
          </Button>
        )}
        {again && here && (
          <Button size="xs" variant="outline" onClick={again}>
            Run again
          </Button>
        )}
      </div>
      {rest > 0 && <p className="pv-pill__rest">{plural(rest, "more run")} {rest === 1 ? "has" : "have"} changes to take, in Agents & flows.</p>}
    </div>
  );
}

function CardStep({ s, n }: { s: PillStep; n: number }) {
  return (
    <li data-state={s.state}>
      <span className="pv-pill__n" aria-hidden>
        {n}
      </span>
      <span className="pv-pill__name">{s.name}</span>
      <span className="pv-pill__state">{stepWords(s)}</span>
    </li>
  );
}
