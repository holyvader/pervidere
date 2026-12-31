import { useExplorer } from "../../store.ts";
import { ViewBar } from "../containers/ViewBar.tsx";
import { ActionIconButton, Box, FilterChoices, FilterField, FilterRow, ItemRow, Spinner, StateDot } from "@pervidere/design-system";
import { IconAgent, IconChevronDown, IconChevronRight, IconCollapseAll, IconDownload, IconFolder, IconParallel, IconPlus, IconRescan, IconStop, IconWorktree } from "@pervidere/design-system/icons";
import { type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useMemo, useRef } from "react";
import { mrMark, mrNoun } from "../../lib/mergeRequests.ts";
import { useOpenProjects } from "../../lib/openProjects.ts";
import { requestOf, useBranchRequests, useBranchRequestsOf } from "../../lib/branchRequests.ts";
import { activityWord, type Chip, chipCounts, filterModel, type PanelGroup, type PanelRow, panelModel, runningRows, type TicketGroup, ticketGroups, toggleGroup, useProjectsPanel } from "../../lib/projectsPanel.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";
import { readAgain, refreshNow } from "./projectActions.ts";
import { areaMenuEntries, badgeMenuEntries, groupMenuEntries, type RowMenuActions, rowMenuEntries, rowSummary, ticketMenuEntries } from "./projectsMenus.tsx";
import { openCloneDialog } from "../../lib/cloneRepo.ts";
import { forget, groupActions, groupTip, missingTip, newWorktree, rowActions, rowTip, ticketActions, ticketTip, usePanelContext } from "./panelRows.ts";
import { portOf, scriptLabel } from "../../lib/scripts.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { ranFor, runName, type RunningScript, runsLabel, stopRuns, useRunning } from "../../lib/runningScripts.ts";
import { ProjectTip } from "./ProjectTip.tsx";
import { RequestNumber } from "./RequestNumber.tsx";
import "./projects.css";

/*
 * The Projects panel (activity bar: Projects; design canvas boards 1, 2, 4, 6): every folder the app
 * knows, by repository, each worktree a two-line row (ItemRow): its title, with what runs there and the
 * assistant's word on the right, then ticket or branch, commits, changes, and the pull request on the right.
 * What runs is over the list too (RunningNow), always in sight. The list keeps to what tells rows
 * apart (From tickets: by ticket, each with the projects it is in): the kind (its icon says it too), the repository, the folder and a ticket's branch are in the cards. Click /
 * Enter opens, every part has a right-click menu (⇧F10 on a focused row). Read again every 15 s while shown.
 */

const REFRESH_MS = 15_000;

const CHIP_NAME: Record<Chip, string> = { all: "All", running: "Running", open: "Open", needs: "Needs you", tickets: "From tickets" };

/** What kind of checkout the row is, a ticket's too (its key and colour say the ticket): the list has no words for it. */
function OriginIcon({ row }: { row: PanelRow }) {
  const s = 14;
  if (row.kind === "thread") return <IconAgent size={s} />;
  if (row.kind === "parallel") return <IconParallel size={s} />;
  if (row.kind === "worktree") return <IconWorktree size={s} />;
  return <IconFolder size={s} />;
}

export function ProjectsPanel({ onOpenFolder }: { onOpenFolder: () => void }) {
  const list = useProjectsPanel((s) => s.list);
  const loading = useProjectsPanel((s) => s.loading);
  const error = useProjectsPanel((s) => s.error);
  const filter = useProjectsPanel((s) => s.filter);
  const chip = useProjectsPanel((s) => s.chip);
  const collapsed = useProjectsPanel((s) => s.collapsed);
  const order = useOpenProjects((s) => s.order);
  const ctx = usePanelContext();
  const model = useMemo(() => panelModel(list, ctx), [list, ctx]);
  const shown = useMemo(() => filterModel(model, filter, chip), [model, filter, chip]);
  const counts = useMemo(() => chipCounts(model), [model]);
  const listRef = useRef<HTMLDivElement>(null);

  // read when shown, when the open projects change, every 15 s and when the window comes back
  const orderKey = order.join("\n");
  useEffect(() => {
    refreshNow();
    const t = setInterval(() => document.visibilityState === "visible" && refreshNow(), REFRESH_MS);
    const onFocus = () => refreshNow();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", onFocus);
    };
  }, [orderKey]);

  const byTicket = chip === "tickets";
  const tickets = useMemo(() => (byTicket ? ticketGroups(shown) : []), [byTicket, shown]);
  // the requests of what is folded away aren't asked for
  const unfolded = new Set(byTicket ? tickets.filter((t) => !collapsed[t.key]).flatMap((t) => t.rows.map((x) => x.group.key)) : model.groups.filter((g) => !collapsed[g.key]).map((g) => g.key));
  useBranchRequestsOf(model.groups.filter((g) => g.remoteUrl && unfolded.has(g.key)).map((g) => ({ remote: g.remoteUrl!, dir: g.path })));

  const allKeys = (byTicket ? ticketGroups(model) : model.groups).map((g) => g.key);
  const foldAll = { collapseAll: () => allKeys.forEach((k) => toggleGroup(k, true)), expandAll: () => allKeys.forEach((k) => toggleGroup(k, false)) };
  const areaMenu = (e: ReactMouseEvent) =>
    openMenu(
      e,
      () =>
        areaMenuEntries(
          {
            openFolder: onOpenFolder,
            cloneRepo: () => openCloneDialog(),
            newWorktree: ctx.onScreen ? () => newWorktree(ctx.onScreen!) : undefined,
            refresh: readAgain,
            ...foldAll,
            askProgress: () => askClaudeAbout(`What's in progress across my projects:\n${model.groups.flatMap((g) => g.rows.filter((r) => r.kind !== "main").map((r) => rowSummary(r, g.title))).join("\n\n")}`),
          },
          chip,
        ),
      "Projects",
    );

  // ↑ ↓ move between rows and headers; → / ← open or fold a header
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-proj-item]") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : undefined;
    if (to !== undefined) {
      e.preventDefault();
      items[Math.max(0, Math.min(items.length - 1, to))]?.focus();
    }
  };

  const hasProject = useExplorer((st) => !!st.snapshot);
  const empty = !!list && !model.groups.length && !model.folders.length && !model.missing.length;
  return (
    <Box display="flex" flexDirection="column" h="full" minH="0" data-projects-panel="" onContextMenu={areaMenu}>
      <ViewBar title="Projects" fold={hasProject}>
        <ActionIconButton label="Open folder…" icon={<IconPlus />} size="xs" onClick={onOpenFolder} />
        <ActionIconButton label="Clone repository…" icon={<IconDownload />} size="xs" onClick={() => openCloneDialog()} />
        {ctx.onScreen && <ActionIconButton label="New worktree…" icon={<IconWorktree />} size="xs" onClick={() => newWorktree(ctx.onScreen!)} />}
        {/* reading shows in this button, so the bar keeps its width and the collapse button stays inside a narrow panel */}
        <ActionIconButton label="Read again" icon={loading ? <Spinner size="xs" /> : <IconRescan />} size="xs" onClick={readAgain} />
        <ActionIconButton label="Collapse all" icon={<IconCollapseAll />} size="xs" onClick={foldAll.collapseAll} />
      </ViewBar>
      <FilterRow>
        <FilterField
          value={filter}
          onValueChange={(v) => useProjectsPanel.setState({ filter: v })}
          placeholder="Find a project, branch, ticket or path"
          label="Filter projects"
          input={{ "data-menu": "" } as object}
          active={chip === "all" ? [] : [{ label: CHIP_NAME[chip], ...(chip === "running" ? { color: "project.running.fg" } : {}) }]}
          onClearFilters={() => useProjectsPanel.setState({ chip: "all" })}
          menu={(close) => (
            <FilterChoices
              label="Show"
              title="Show"
              choices={(Object.keys(CHIP_NAME) as Chip[]).map((c) => ({ value: c, label: CHIP_NAME[c], on: chip === c, count: c === "all" ? undefined : counts[c], color: c === "running" && counts.running ? "project.running.fg" : undefined, attrs: { "data-chip": c } }))}
              onPick={(c) => (useProjectsPanel.setState({ chip: c as Chip }), close())}
            />
          )}
        />
      </FilterRow>
      <div className="pv-proj__main" ref={listRef} onKeyDown={onKeyDown}>
      {chip === "all" && <RunningNow rows={runningRows(shown)} />}
      <div className="pv-proj__list" role="tree" aria-label="Projects and worktrees">
        {error && !list && <div className="pv-proj__note">Couldn't read the projects: {error}</div>}
        {empty && (
          <div className="pv-proj__note">
            No projects yet. <button type="button" className="pv-proj__link" onClick={onOpenFolder}>Open a folder</button> or <button type="button" className="pv-proj__link" onClick={() => openCloneDialog()}>clone a repository</button> to start.
          </div>
        )}
        {list && !empty && !shown.groups.length && !shown.folders.length && <div className="pv-proj__note">Nothing matches.</div>}
        {tickets.map((t) => {
          const isCollapsed = !!collapsed[t.key] && !filter;
          const actions = ticketActions(t);
          return (
            <div key={t.key} role="group" aria-label={`${t.issue.kicker}, ${t.issue.title}`}>
              <TicketHeader t={t} collapsed={isCollapsed} onOpen={() => actions.ticket(false)} onMenu={(e) => openMenu(e, () => ticketMenuEntries(t, isCollapsed, { ...actions, ...foldAll }), `${t.issue.kicker} · ${t.issue.title}`)} />
              {!isCollapsed && t.rows.map(({ row, group, branch }) => <Row key={row.dir} row={row} under={{ hint: group.hint, branch }} actions={rowActions(group, row)} project={group.title} remote={group.remoteUrl} />)}
            </div>
          );
        })}
        {!byTicket && shown.groups.map((g) => {
          const isCollapsed = !!collapsed[g.key] && !filter;
          return (
            <div key={g.key} role="group" aria-label={g.title}>
              <GroupHeader
                g={g}
                collapsed={isCollapsed}
                onMenu={(e) => openMenu(e, () => groupMenuEntries(g, isCollapsed, groupActions(g)), g.title)}
              />
              {!isCollapsed && g.rows.map((r) => <Row key={r.dir} row={r} nested={r.kind === "parallel"} actions={rowActions(g, r)} project={g.title} remote={g.remoteUrl} />)}
              {!isCollapsed && g.more ? <div className="pv-proj__note">{g.more} more worktrees aren't listed</div> : null}
            </div>
          );
        })}
        {shown.folders.length > 0 && (
          <div role="group" aria-label="Folders without git">
            <div className="pv-proj__section">Folders without git</div>
            {shown.folders.map((r) => (
              <Row key={r.dir} row={r} actions={rowActions(undefined, r)} />
            ))}
          </div>
        )}
        {shown.missing.length > 0 && (
          <div role="group" aria-label="Missing folders">
            <div className="pv-proj__section">Missing</div>
            {shown.missing.map((dir) => {
              const menu = (e: ReactMouseEvent) => openMenu(e, () => [{ type: "item", value: "forget", label: "Remove from list", onSelect: () => void forget([dir]) }], dir);
              return (
                <ProjectTip key={dir} tip={missingTip(dir)} onMenu={menu}>
                  <div
                    className="pv-proj__row"
                    data-state="missing"
                    data-proj-item=""
                    data-menu=""
                    tabIndex={-1}
                    role="treeitem"
                    aria-label={`${dir.split("/").pop()}, missing`}
                    onContextMenu={menu}
                  >
                    <IconFolder size={14} />
                    <div className="pv-proj__body">
                      <div className="pv-proj__l1 pv-proj__gone">{dir.split("/").pop()}</div>
                    </div>
                  </div>
                </ProjectTip>
              );
            })}
          </div>
        )}
      </div>
      </div>
    </Box>
  );
}

/** In the top bar's project list (FolderSwitcher.tsx), where the search field keeps the keys: the row ↑ ↓ are on, and the pointer moving them there. */
export interface Picked {
  id: string;
  on: boolean;
  onHover: () => void;
}
const pickedProps = (p: Picked | undefined) => (p ? { id: p.id, "data-picked": p.on ? "" : undefined, onMouseMove: () => !p.on && p.onHover() } : {});

export function GroupHeader({ g, collapsed, onMenu, picked }: { g: PanelGroup; collapsed: boolean; onMenu: (e: ReactMouseEvent) => void; picked?: Picked }) {
  // folded, its rows can't say it
  const running = collapsed ? g.rows.filter((r) => r.runs).length : 0;
  return (
    <ProjectTip tip={groupTip(g)} onMenu={onMenu}>
      <div
        className="pv-proj__repo"
        {...pickedProps(picked)}
        role="treeitem"
        aria-label={`${g.title}${g.version ? ` ${g.version}` : ""}${g.hint ? `, ${g.hint}` : ""}${g.remote ? `, ${g.remote}` : ""}${running ? `, ${running} running` : ""}`}
        data-group={g.path}
        data-label={`${g.title}${g.version ? ` ${g.version}` : ""}`}
        aria-expanded={!collapsed}
        tabIndex={picked ? -1 : 0}
        data-proj-item=""
        data-menu=""
        onClick={() => toggleGroup(g.key)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " " || (e.key === "ArrowRight" && collapsed) || (e.key === "ArrowLeft" && !collapsed)) {
            e.preventDefault();
            toggleGroup(g.key);
          }
        }}
        onContextMenu={onMenu}
      >
        {collapsed ? <IconChevronRight size={12} /> : <IconChevronDown size={12} />}
        <div className="pv-proj__body">
          <div className="pv-proj__l1">
            <span className="pv-proj__name pv-proj__trunc">{g.title}</span>
            {g.version && <span className="pv-proj__muted">{g.version}</span>}
            {running > 0 ? <span className="pv-proj__right"><RunMark text={`${running} running`} /></span> : <span className="pv-proj__right pv-proj__muted">{g.rows.length > 1 ? `${g.rows.length - 1} ${g.rows.length === 2 ? "worktree" : "worktrees"}` : ""}</span>}
          </div>
          {g.hint && (
            <div className="pv-proj__l2">
              <span className="pv-proj__mono pv-proj__trunc">{g.hint}</span>
            </div>
          )}
        </div>
      </div>
    </ProjectTip>
  );
}

/** A ticket over its projects (From tickets): its title, then its key, which opens it, and how many projects it is in. */
function TicketHeader({ t, collapsed, onOpen, onMenu }: { t: TicketGroup; collapsed: boolean; onOpen: () => void; onMenu: (e: ReactMouseEvent) => void }) {
  const { kicker, title } = t.issue;
  // folded, its rows can't say it
  const running = collapsed ? t.rows.filter((x) => x.row.runs).length : 0;
  const asks = collapsed ? t.rows.filter((x) => x.row.activity === "needs-input").length : 0;
  const projects = `${t.projects} ${t.projects === 1 ? "project" : "projects"}`;
  const needs = `${asks} ${asks === 1 ? "needs" : "need"} you`;
  return (
    <ProjectTip tip={ticketTip(t, onOpen)} onMenu={onMenu}>
      <div
        className="pv-proj__repo pv-proj__repo--ticket"
        role="treeitem"
        aria-label={`${kicker}, ${title}, ${projects}${running ? `, ${running} running` : ""}${asks ? `, ${needs}` : ""}`}
        data-ticket={kicker}
        aria-expanded={!collapsed}
        tabIndex={0}
        data-proj-item=""
        data-menu=""
        onClick={() => toggleGroup(t.key)}
        onKeyDown={(e) => {
          // the key's own button keeps its Enter
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " " || (e.key === "ArrowRight" && collapsed) || (e.key === "ArrowLeft" && !collapsed)) {
            e.preventDefault();
            toggleGroup(t.key);
          }
        }}
        onContextMenu={onMenu}
      >
        {collapsed ? <IconChevronRight size={12} /> : <IconChevronDown size={12} />}
        <div className="pv-proj__body">
          <div className="pv-proj__l1">
            <span className="pv-proj__name pv-proj__trunc">{title}</span>
          </div>
          <div className="pv-proj__l2">
            <button type="button" className="pv-link pv-proj__ticket" data-origin={t.origin} tabIndex={-1} title={`Open ticket ${kicker}`} onClick={(e) => (e.stopPropagation(), onOpen())}>
              {kicker}
            </button>
            <span className="pv-proj__sep">·</span>
            <span>{projects}</span>
            {(running > 0 || asks > 0) && (
              <span className="pv-proj__right pv-proj__sum">
                {running > 0 && <RunMark text={`${running} running`} />}
                {asks > 0 && (
                  <span className="pv-proj__activity" data-activity="needs-input">
                    <StateDot state="needs-input" size={6} />
                    {needs}
                  </span>
                )}
              </span>
            )}
          </div>
        </div>
      </div>
    </ProjectTip>
  );
}

/** What runs, on a folded repository and on a row: a green dot and its words. */
function RunMark({ text }: { text: string }) {
  return (
    <span className="pv-proj__run">
      <span className="pv-proj__dot" aria-hidden />
      <span className="pv-proj__trunc">{text}</span>
    </span>
  );
}

/** A running script's address: its port, a link to the page. */
function PortLink({ run }: { run: RunningScript }) {
  if (!run.url) return null;
  return (
    <button
      type="button"
      className="pv-link"
      tabIndex={-1}
      title={`Open ${run.url} in the browser`}
      onClick={(e) => {
        e.stopPropagation();
        openInBrowser(run.url!);
      }}
    >
      {portOf(run.url)}
    </button>
  );
}

/** A row's running scripts: the one there is by its port (its name when it has none), or how many. */
function Runs({ runs }: { runs: readonly RunningScript[] }) {
  const one = runs.length === 1 ? runs[0]! : undefined;
  return (
    <span className="pv-proj__run" title={runs.map(runName).join(", ")}>
      <span className="pv-proj__dot" aria-hidden />
      {one?.url ? <PortLink run={one} /> : <span className="pv-proj__trunc">{runsLabel(runs)}</span>}
    </span>
  );
}

/** Everything that runs, over the list and always in sight: a click shows its output, Stop ends it where it runs. */
function RunningNow({ rows }: { rows: { group?: PanelGroup; row: PanelRow }[] }) {
  const stopping = useRunning((s) => s.stopping);
  if (!rows.length) return null;
  return (
    <section className="pv-proj__now" aria-label="Running now" data-running-now="">
      <div className="pv-proj__section">Running now</div>
      <div className="pv-proj__now-list" role="list">
        {rows.flatMap(({ group, row }) => {
          const actions = rowActions(group, row);
          const where = group ? (row.issue ? row.issue.kicker : row.title) : "";
          const name = group?.title ?? row.title;
          const place = [name, where].filter(Boolean).join(", ");
          return row.runs!.map((run) => {
            const label = `${stopping[run.id] ? "Stopping" : "Stop"} ${runName(run)} in ${place}`;
            const hint = group?.hint ?? row.hint;
            const menu = (e: ReactMouseEvent) => openMenu(e, () => rowMenuEntries(row, actions, group?.title), row.title);
            return (
              <ProjectTip key={run.id} tip={rowTip(row, group?.title, undefined, actions)} onMenu={menu}>
                <ItemRow
                  className="pv-proj__row"
                  role="listitem"
                  data-run-dir={row.dir}
                  onClick={() => actions.output!(run)}
                  onContextMenu={menu}
                  icon={<span className="pv-proj__dot" aria-hidden />}
                  title={
                    <button type="button" className="pv-proj__open pv-item__cut" data-proj-item="" data-menu="" aria-label={`${runName(run)} in ${place}. Show the output`} onClick={(e) => (e.stopPropagation(), actions.output!(run))}>
                      {scriptLabel(run.script)}
                    </button>
                  }
                  now={
                    <>
                      <PortLink run={run} />
                      <button type="button" className="pv-proj__stop" aria-label={label} title={label} disabled={!!stopping[run.id]} onClick={(e) => (e.stopPropagation(), void stopRuns([run]))}>
                        {stopping[run.id] ? <Spinner size="xs" /> : <IconStop size={10} fill="currentColor" />}
                      </button>
                    </>
                  }
                  facts={[<span className="pv-item__cut">{hint ? `${name} ${hint}` : name}</span>, where && <span className="pv-item__cut">{where}</span>, ranFor(run)]}
                />
              </ProjectTip>
            );
          });
        })}
      </div>
    </section>
  );
}

export function Row({ row, nested, under, actions, project, remote, picked }: { picked?: Picked; row: PanelRow; nested?: boolean; /** Under its ticket's header: the row is its project, by name, and the ticket isn't said again. */ under?: { hint?: string; branch: boolean }; actions: RowMenuActions; project?: string; /** Its repository's remote, for the branch's pull / merge request. */ remote?: string }) {
  const requests = useBranchRequests((s) => (remote ? s.byRemote[remote]?.requests : undefined));
  const request = row.state === "missing" ? undefined : requestOf(requests, row.branch, row.head);
  const word = activityWord(row);
  const code = (text: string) => <span className="pv-proj__mono pv-item__cut">{text}</span>;
  // the ticket first; with one, the branch is in the card
  const facts: ReactNode[] = [
    row.issue && !under && (
      <button
        type="button"
        className="pv-link pv-proj__ticket"
        data-origin={row.origin}
        tabIndex={-1}
        title={`Open ticket ${row.badge}`}
        onClick={(e) => {
          e.stopPropagation();
          actions.ticket(false);
        }}
        onContextMenu={(e) => openMenu(e, () => badgeMenuEntries(row, actions), row.badge)}
      >
        {row.badge}
      </button>
    ),
    row.hint && code(row.hint),
    row.operation && <span className="pv-proj__warn">{cap(row.operation)} in progress</span>,
    (under ? under.branch : !row.issue && !row.titleIsBranch) && (row.branch ? code(row.branch) : row.head && row.kind !== "folder" && code(`detached ${row.head}`)),
    !!(row.ahead || row.behind) && (
      <>
        {!!row.ahead && <span className="pv-proj__ahead">↑{row.ahead}</span>}
        {!!row.behind && <span className="pv-proj__behind">↓{row.behind}</span>}
      </>
    ),
    row.changed !== undefined && row.kind !== "folder" && (row.changed ? `${row.changed} changed` : "clean"),
    !!row.unsaved && <span className="pv-proj__unsaved">● {row.unsaved} unsaved</span>,
  ];
  const menu = (e: ReactMouseEvent) => openMenu(e, () => rowMenuEntries(row, actions, project, request), row.badge ? `${row.badge} · ${row.title}` : row.title);
  return (
    <ProjectTip tip={rowTip(row, project, request, actions)} still={!!picked} onMenu={menu}>
      <ItemRow
        className="pv-proj__row"
        {...pickedProps(picked)}
        role="treeitem"
        aria-label={`${under ? `${project}${under.hint ? ` ${under.hint}` : ""}, ` : ""}${row.badge ? `${row.badge}, ` : ""}${row.title}${word ? `, ${word}` : row.state === "open" ? ", open" : ""}${row.runs ? `, running ${row.runs.map(runName).join(", ")}` : ""}${request ? `, ${mrNoun(request.provider)} ${mrMark(request)}` : ""}${row.unsaved ? ", unsaved changes" : ""}`}
        aria-selected={row.state === "screen"}
        aria-disabled={row.discarding}
        aria-busy={row.discarding}
        aria-current={row.state === "screen" ? "true" : undefined}
        tabIndex={row.state === "screen" && !picked ? 0 : -1}
        data-proj-item=""
        data-menu=""
        data-dir={row.dir}
        data-unsaved={row.unsaved ? "true" : undefined}
        data-claude={row.activity === "needs-input" || row.activity === "working" ? row.activity : undefined}
        data-state={row.state}
        data-origin={row.origin}
        data-nested={nested ? "" : undefined}
        onClick={row.discarding ? undefined : actions.open}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (!row.discarding) actions.open();
          }
        }}
        onContextMenu={menu}
        icon={
          <span className="pv-proj__icon" data-origin={row.origin} data-kind={row.kind}>
            <OriginIcon row={row} />
          </span>
        }
        title={
          <>
            {row.chat && (
              <span className="pv-proj__chat" role="img" aria-label="Asked for in a chat">
                <IconAgent size={12} />
              </span>
            )}
            <span className={`pv-proj__title pv-item__cut${row.titleIsBranch && !under ? " pv-proj__mono" : ""}`}>{under ? project : row.title}</span>
            {under?.hint && <span className="pv-proj__muted pv-proj__hint pv-item__cut">{under.hint}</span>}
            {row.version && <span className="pv-proj__muted">{row.version}</span>}
          </>
        }
        now={
          (word || row.runs) && (
            <>
              {row.runs && <Runs runs={row.runs} />}
              {word && (
                <span className="pv-proj__activity" data-activity={row.activity ?? row.state}>
                  {(row.activity === "needs-input" || row.activity === "working" || row.activity === "done") && <StateDot state={row.activity} size={6} spin={row.activity === "working"} />}
                  {row.discarding && <Spinner size="xs" />}
                  {word}
                </span>
              )}
            </>
          )
        }
        facts={facts}
        end={request && <RequestNumber r={request} dir={row.dir} />}
      />
    </ProjectTip>
  );
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

