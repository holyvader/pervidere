import { IconAgent, IconChevronDown, IconChevronRight, IconFolder, IconParallel, IconWorktree } from "@pervidere/design-system/icons";
import { Button, Spinner, StateDot } from "@pervidere/design-system";
import type { NodeProps, Node } from "@xyflow/react";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { requestOf, useBranchRequests } from "../../lib/branchRequests.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { chatDetail, foldTicket, type OverviewCard, type OverviewUnit, pickUnit, useOverview } from "../../lib/overview.ts";
import { type Counts, countsOf, sumCounts, useOverviewChanges } from "../../lib/overviewChanges.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { usePluginViews } from "../../lib/pluginViews.ts";
import type { PanelRow } from "../../lib/projectsPanel.ts";
import { portOf, scriptLabel } from "../../lib/scripts.ts";
import { ticketRows, trackers } from "../../lib/ticketPick.ts";
import { rowActions, ticketActions } from "../projects/panelRows.ts";
import { openRow } from "../projects/projectActions.ts";
import { badgeMenuEntries } from "../projects/projectsMenus.tsx";
import { RequestNumber } from "../projects/RequestNumber.tsx";
import { chatAiName, chatKeyOf, useChat } from "./overviewChats.ts";
import { projectMenu, runMenu, ticketMenu } from "./overviewMenus.tsx";

/* What the Overview's map draws: a ticket's frame with its projects in it, and one project's card. Plain HTML; the map only places them. */

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function KindIcon({ row }: { row: PanelRow }) {
  const Icon = row.kind === "thread" ? IconAgent : row.kind === "parallel" ? IconParallel : row.kind === "worktree" ? IconWorktree : IconFolder;
  return (
    <span className="pv-ov__kind" title={row.kind === "worktree" || row.kind === "thread" ? "Worktree" : undefined}>
      <Icon size={14} />
    </span>
  );
}

/** "4 files +23 −1" */
export function CountsText({ counts }: { counts: Counts | undefined }) {
  if (!counts?.files) return null;
  return (
    <span className="pv-ov__counts">
      {plural(counts.files, "file")}
      {counts.additions > 0 && <span className="pv-ov__add">+{counts.additions}</span>}
      {counts.deletions > 0 && <span className="pv-ov__del">−{counts.deletions}</span>}
    </span>
  );
}
export function useCounts(rows: readonly PanelRow[]): Counts | undefined {
  const byDir = useOverviewChanges((s) => s.byDir);
  // (a folder never opened here can't be read: how many files is what the list says)
  return sumCounts(rows.map((r) => countsOf(byDir[r.dir]?.status) ?? (r.changed ? { files: r.changed, additions: 0, deletions: 0 } : undefined)));
}

export const useRequest = (card: OverviewCard) => useBranchRequests((s) => (card.group?.remoteUrl ? requestOf(s.byRemote[card.group.remoteUrl]?.requests, card.row.branch, card.row.head) : undefined));

/** "In progress", where the ticket's tracker has it in a list. */
export function useTicketStatus(issue: PanelRow["issue"]): string | undefined {
  const states = usePluginViews((s) => s.states);
  if (!issue) return undefined;
  const t = trackers().find((x) => x.key === `${issue.plugin}/${issue.view}`);
  const sub = t && ticketRows(t, states[t.key]?.rows ?? []).find((r) => r.issue.row === issue.row)?.sub;
  return sub?.includes(" · ") ? sub.slice(0, sub.lastIndexOf(" · ")) : undefined;
}

/** The ticket's key, a link to it. */
export function TicketKey({ row, open, menu }: { row: PanelRow; open: () => void; menu: (e: MouseEvent) => void }) {
  return (
    <button type="button" className="pv-link pv-proj__ticket nodrag" data-origin={row.origin} data-menu="" title={`Open ticket ${row.issue!.kicker}`} onClick={(e) => (e.stopPropagation(), open())} onDoubleClick={(e) => e.stopPropagation()} onContextMenu={menu}>
      {row.issue!.kicker}
    </button>
  );
}

function Line({ tone, icon, what, children, end }: { tone: "asks" | "works" | "done" | "runs"; icon: ReactNode; what: string; children?: ReactNode; end?: ReactNode }) {
  return (
    <div className="pv-ov__line" data-tone={tone}>
      {icon}
      <span className="pv-ov__what">{what}</span>
      <span className="pv-ov__said">{children}</span>
      {end}
    </div>
  );
}

const RUNS_SHOWN = 2;
/** What goes on in a project: its assistant, then what runs. */
export function StatusLines({ card, onAnswer }: { card: OverviewCard; onAnswer?: () => void }) {
  const { row } = card;
  const key = chatKeyOf(row);
  const chat = useChat(key);
  const ai = chatAiName(key) ?? "An assistant";
  const said = chatDetail(chat?.items ?? [], row.activity);
  const runs = row.runs ?? [];
  return (
    <>
      {row.discarding && (
        <Line tone="done" icon={<Spinner size="xs" />} what="Discarding…" />
      )}
      {row.activity === "needs-input" && (
        <Line
          tone="asks"
          icon={<StateDot state="needs-input" />}
          what={`${row.asks ?? ai} asks`}
          end={
            onAnswer && (
              <Button size="xs" variant="outline" className="nodrag" h="22px" minH="22px" data-answer="" onClick={(e) => (e.stopPropagation(), onAnswer())} onDoubleClick={(e) => e.stopPropagation()}>
                Answer
              </Button>
            )
          }
        >
          {said}
        </Line>
      )}
      {row.activity === "working" && (
        <Line tone="works" icon={<Spinner size="xs" />} what={`${ai} is working`}>
          {said}
        </Line>
      )}
      {row.activity === "done" && (
        <Line tone="done" icon={<StateDot state="done" />} what={`${ai} finished`}>
          You haven't looked yet
        </Line>
      )}
      {runs.slice(0, RUNS_SHOWN).map((run) => (
        <Line key={run.id} tone="runs" icon={<StateDot state="script" />} what="Running">
          {run.url ? (
            <a className="pv-link nodrag" href={run.url} data-run-url={run.url} data-menu="" title={`${scriptLabel(run.script)}: open in the browser`} onClick={(e) => (e.preventDefault(), e.stopPropagation(), openInBrowser(run.url!))} onKeyDown={(e) => e.key === "Enter" && e.stopPropagation()} onContextMenu={(e) => openMenu(e, () => runMenu(card, run), scriptLabel(run.script))}>
              {hostOf(run.url)}
            </a>
          ) : (
            scriptLabel(run.script)
          )}
        </Line>
      ))}
      {runs.length > RUNS_SHOWN && <Line tone="runs" icon={<StateDot state="script" />} what={`${runs.length - RUNS_SHOWN} more running`} />}
    </>
  );
}
function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return portOf(url);
  }
}

/** The branch, how far it is from the one it follows, and what changed. */
export function CheckoutLine({ row }: { row: PanelRow }) {
  const counts = useCounts([row]);
  if (row.kind === "folder") return <span className="pv-ov__dim">{row.version ? `${row.version} · not in git` : "Not in git"}</span>;
  return (
    <>
      <span className="pv-ov__branch" title={row.branch ?? row.head}>
        {row.branch ?? `detached at ${row.head}`}
      </span>
      {row.ahead ? <span title={`${plural(row.ahead, "commit")} to push`}>↑{row.ahead}</span> : null}
      {row.behind ? <span title={`${plural(row.behind, "commit")} to pull`}>↓{row.behind}</span> : null}
      <CountsText counts={counts} />
    </>
  );
}

const keys = (o: { pick: () => void; open?: () => void }) => (e: KeyboardEvent<HTMLElement>) => {
  if (e.target !== e.currentTarget) return;
  if (e.key === "Enter" && o.open) o.open();
  else if (e.key === "Enter" || e.key === " ") o.pick();
  else return;
  e.preventDefault();
};

/** What a screen reader says of a card. */
export function cardLabel({ name, row }: OverviewCard): string {
  return [name, row.issue?.kicker, row.branch, row.activity === "needs-input" ? "needs you" : row.activity === "working" ? "an assistant is working" : row.activity === "done" ? "an assistant finished" : "", row.runs ? `${row.runs.length} running` : "", row.state === "screen" ? "the open project" : ""].filter(Boolean).join(", ");
}

export function ProjectCard({ card }: { card: OverviewCard }) {
  const { row } = card;
  const picked = useOverview((s) => s.picked === card.key);
  const request = useRequest(card);
  const pick = () => pickUnit(card.key);
  const open = () => void openRow(row);
  return (
    <div
      className="pv-ov__card"
      role="group"
      aria-roledescription="project"
      aria-label={cardLabel(card)}
      aria-current={row.state === "screen" || undefined}
      tabIndex={0}
      data-card={card.key}
      data-picked={picked || undefined}
      data-busy={row.discarding}
      data-menu=""
      onClick={(e) => (e.stopPropagation(), pick())}
      onDoubleClick={(e) => (e.stopPropagation(), open())}
      onKeyDown={keys({ pick, open })}
      onContextMenu={(e) => openMenu(e, () => projectMenu(card, request), card.name)}
    >
      <div className="pv-ov__l1">
        <KindIcon row={row} />
        <span className="pv-ov__name">{card.name}</span>
        {card.hint && <span className="pv-ov__dim pv-ov__hint">{card.hint}</span>}
        {row.state === "screen" && <span className="pv-ov__dim">open</span>}
        {request && (
          <span className="pv-ov__end nodrag" onDoubleClick={(e) => e.stopPropagation()}>
            <RequestNumber r={request} dir={row.dir} />
          </span>
        )}
      </div>
      <div className="pv-ov__l2">
        <CheckoutLine row={row} />
      </div>
      <StatusLines card={card} onAnswer={() => pickUnit(card.key, "chat")} />
    </div>
  );
}

function TicketFrame({ unit }: { unit: OverviewUnit }) {
  const t = unit.ticket!;
  const picked = useOverview((s) => s.picked === unit.key);
  const folded = useOverview((s) => !!s.folded[unit.key]);
  const rows = unit.cards.map((c) => c.row);
  const counts = useCounts(rows);
  const status = useTicketStatus(t.issue);
  const pick = () => pickUnit(unit.key);
  const needs = rows.filter((r) => r.activity === "needs-input").length;
  const works = rows.filter((r) => r.activity === "working").length;
  const runs = rows.filter((r) => r.runs).length;
  const { ticket } = ticketActions(t);
  return (
    <section className="pv-ov__ticket" aria-label={`${t.issue.kicker}, ${t.issue.title}`} data-picked={picked || undefined} data-ticket={t.issue.kicker} data-unit={unit.key} onContextMenu={(e) => openMenu(e, () => ticketMenu(unit, folded), `${t.issue.kicker} · ${t.issue.title}`)}>
      <div className="pv-ov__thead" tabIndex={0} role="group" aria-label={`Ticket ${t.issue.kicker}, ${t.issue.title}, ${plural(t.projects, "project")}`} data-ticket-head={t.issue.kicker} data-menu="" onClick={(e) => (e.stopPropagation(), pick())} onKeyDown={keys({ pick })}>
        <div className="pv-ov__l1">
          <button type="button" className="pv-ov__fold nodrag" aria-label={folded ? "Expand" : "Collapse"} aria-expanded={!folded} onClick={(e) => (e.stopPropagation(), foldTicket(unit.key, !folded))}>
            {folded ? <IconChevronRight size={12} /> : <IconChevronDown size={12} />}
          </button>
          <span className="pv-ov__title" title={t.issue.title}>
            {t.issue.title}
          </span>
        </div>
        <div className="pv-ov__l2">
          <TicketKey row={rows[0]!} open={() => ticket(false)} menu={(e) => openMenu(e, () => badgeMenuEntries(rows[0]!, rowActions(unit.cards[0]!.group, rows[0]!)), t.issue.kicker)} />
          {status && <span>· {status}</span>}
          <span>· {plural(t.projects, "project")}</span>
          {folded && needs > 0 && <span className="pv-ov__asks">· {needs} {needs === 1 ? "needs" : "need"} you</span>}
          {folded && works > 0 && <span>· {works} working</span>}
          {folded && runs > 0 && <span className="pv-ov__runs">· {runs} running</span>}
          <span className="pv-ov__end">
            <CountsText counts={counts} />
          </span>
        </div>
      </div>
      {!folded && unit.cards.map((c) => <ProjectCard key={c.key} card={c} />)}
    </section>
  );
}

export type UnitNode = Node<{ unit: OverviewUnit }, "unit">;
/** A node of the map: a ticket's frame, or one project's card. */
export function Unit({ data: { unit } }: NodeProps<UnitNode>) {
  return unit.ticket ? <TicketFrame unit={unit} /> : <ProjectCard card={unit.cards[0]!} />;
}
