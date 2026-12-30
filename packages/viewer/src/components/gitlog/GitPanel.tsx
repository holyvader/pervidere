import { ActionIconButton, Alert, Button, EmptyState, Flex, type MenuEntry, PANEL_STRIP, SegmentedControl, Select, TagChip, Tooltip } from "@pervidere/design-system";
import { InitRepoButton, NoRepoState } from "../git/NoRepoState.tsx";
import type { ProviderSetting } from "@pervidere/schema";
import { IconClose, IconDownload, IconGitGraph, IconRescan } from "@pervidere/design-system/icons";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { checkoutMoved, remoteLabel } from "../../lib/branches.ts";
import { cancelRefresh, clearFilters, fetchRepo, markUserInput, openGitLog, panelProvider, refresh, requestRefresh, setProvider, showHistoryOf, useGitLog } from "../../lib/gitLog.ts";
import { filterChips, shortSha } from "../../lib/gitLogModel.ts";
import { useGitStatus } from "../../lib/gitStatus.ts";
import { type GitTab, leaveGitSpace, setGitTab, useGitTab } from "../../lib/gitSpace.ts";
import { useMergeRequests } from "../../lib/mergeRequests.ts";
import { MergeRequestsPane } from "./MergeRequestsPane.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { BranchesPane } from "./BranchesPane.tsx";
import { CommitPane } from "./CommitPane.tsx";
import { clearAndGo, errorStateMenu, headerMenu, hostChipMenu, providerEntries, LARGE_REPO_COMMAND, largeRepoMenu, noticeMenu, panelHooks, TEST_DATA_TEXT, testChipMenu, workspaceTabMenu } from "./gitLogMenus.tsx";
import { LogTable } from "./LogTable.tsx";
import { LogFilters } from "./LogFilters.tsx";
import { askNewBranch, askSwitch, closeGitWrite, useGitWrite } from "../../lib/gitWrite.ts";
import { BRANCHES_DEFAULT_W, COMMIT_DEFAULT_W, fitPanes, GIT_LOG_KEYS, hostChip, paneLayout, providerOptions, providerValue, SIDE_MIN_W, usePanelDir } from "./gitLogView.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { StatusKeys } from "../StatusBar.tsx";
import "./gitlog.css";

/*
 * The Git workspace's content (spec F3, GT1: its own view over the main area, lib/gitSpace.ts): a
 * header strip (the repository, Log · Merge requests, the host's CLI, the quiet status, Refresh,
 * Fetch), then Branches · Log · Commit, or the Merge requests tab (GT3). It shows the home project's
 * repository even while a comparison is open (F3.8). Refreshes follow the calm budget
 * (lib/gitLog.ts): the workspace becoming visible, window focus, a checkout moved under the status
 * poll, Fetch, the Refresh button; nothing while it's hidden (`active` false: it stays mounted then).
 */

export function GitPanel({ active = true }: { active?: boolean }) {
  const { dir, away } = usePanelDir();
  const phase = useGitLog((s) => s.phase);
  const error = useGitLog((s) => s.error);
  const root = useRef<HTMLDivElement>(null);

  const tab = useGitTab((s) => s.tab);
  // the workspace shown for a folder: its repository, or a refresh of the one already read
  useEffect(() => {
    if (active) openGitLog(dir);
  }, [dir, active]);
  // window focus (debounced), the tab coming back, a checkout made elsewhere (the status poll)
  useEffect(() => {
    if (!active) return;
    const onFocus = () => requestRefresh("focus");
    const onVisible = () => document.visibilityState === "visible" && requestRefresh("visible");
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    let last = useGitStatus.getState().status?.repo;
    const off = useGitStatus.subscribe((s) => {
      const repo = s.dir === useGitLog.getState().dir ? s.status?.repo : undefined;
      if (repo && last && checkoutMoved(last, repo)) requestRefresh("moved");
      if (repo) last = repo;
    });
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      off();
      // the workspace hidden: a throttled refresh still waiting doesn't run (F3.11, code review N10)
      cancelRefresh();
    };
  }, [active]);

  // the safe writes (F11): offered only for the home project, never while a comparison is shown (F11.12)
  useEffect(() => {
    if (away) return;
    panelHooks.newBranch = askNewBranch;
    panelHooks.switchTo = askSwitch;
    return () => {
      panelHooks.newBranch = undefined;
      panelHooks.switchTo = undefined;
    };
  }, [away]);
  // (the panel's own dialogs: the top bar's checkout stays open without the panel)
  useEffect(() => () => void (useGitWrite.getState().ask && !(useGitWrite.getState().ask?.kind === "switch" && (useGitWrite.getState().ask as { leave?: boolean }).leave) && closeGitWrite()), []);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    markUserInput();
    const t = e.target as HTMLElement;
    // a dialog the panel opened (a portal: React still bubbles its keys here) keeps its own keys
    if (!root.current?.contains(t)) return;
    const inField = !!t.closest("input, textarea, select, [contenteditable=true]");
    // ⌘F and / focus Go to, before the Code view's search or the window's Find (A14)
    if (((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") || (e.key === "/" && !inField && !e.metaKey && !e.ctrlKey)) {
      const go = root.current?.querySelector<HTMLInputElement>("[data-goto] input");
      if (go) {
        e.preventDefault();
        e.stopPropagation();
        go.focus();
        go.select();
      }
      return;
    }
    if (e.key === "Escape" && !e.defaultPrevented) {
      if (t.closest("[role=menu], [role=dialog], [role=listbox]")) return;
      e.stopPropagation();
      if (inField) return void root.current?.querySelector<HTMLElement>(".pv-gitlog__grid")?.focus();
      // Esc leaves the Git workspace (GT1), back to the view as it was
      leaveGitSpace();
    }
  };

  return (
    <div
      ref={root}
      className="pv-gitlog"
      role="region"
      aria-label="Git"
      data-own-keys=""
      onKeyDown={onKey}
      onPointerDown={markUserInput}
      // whatever no place inside took: the panel's own menu (never the browser's)
      onContextMenu={(e) => openMenu(e, headerMenu())}
    >
      <Header away={away} tab={tab} />
      {tab === "requests" && phase !== "norepo" && phase !== "nogit" && phase !== "unreachable" ? (
        <MergeRequestsPane dir={dir} active={active} />
      ) : phase === "idle" || phase === "loading" ? (
        <Skeleton />
      ) : phase === "norepo" ? (
        <NoRepoState className="pv-gitlog__state" place="gitlog" state="No git repository" refresh={() => void refresh("button")}>
          <EmptyState icon={<IconGitGraph />} title="No git repository" description="This folder isn't in a git repository: there is no history to show.">
            <Flex gap="2" wrap="wrap" justify="center">
              <Button size="xs" variant="outline" onClick={() => void refresh("button")}>
                Refresh
              </Button>
              <InitRepoButton />
            </Flex>
          </EmptyState>
        </NoRepoState>
      ) : phase === "nogit" ? (
        <State title="Git isn't installed" text={error ?? "Git isn't installed."} action="Check again" />
      ) : phase === "nocommit" ? (
        <State title="No commits yet" text="This repository has no commits. Its history shows here after the first one." action="Refresh" />
      ) : phase === "unreachable" ? (
        <State title="Can't reach the app's server" text="The Git panel needs it to read the history." action="Retry" />
      ) : phase === "error" ? (
        <ErrorState error={error ?? "unknown error"} />
      ) : (
        <Panes />
      )}
    </div>
  );
}

/** The history couldn't be read: Retry, and Clear filters when a filter is on (it may be what fails, code review B3). */
function ErrorState({ error }: { error: string }) {
  const filtered = useGitLog((s) => filterChips(s.filters).length > 0);
  return (
    <div
      className="pv-gitlog__alert"
      data-state="error"
      tabIndex={0}
      data-menu=""
      onContextMenu={(e) => {
        e.stopPropagation();
        openMenu(e, errorStateMenu(error));
      }}
    >
      <Alert status="error" title={`Couldn't read the history: ${error}`}>
        <Button size="xs" variant="outline" mt="2" onClick={() => void refresh("button")}>
          Retry
        </Button>
        {filtered && (
          <Button size="xs" variant="outline" mt="2" ml="2" onClick={clearFilters}>
            Clear filters
          </Button>
        )}
      </Alert>
    </div>
  );
}

function State({ title, text, action }: { title: string; text: string; action: string }) {
  return (
    <div className="pv-gitlog__state" data-state={title}>
      <EmptyState icon={<IconGitGraph />} title={title} description={text}>
        <Button size="xs" variant="outline" onClick={() => void refresh("button")}>
          {action}
        </Button>
      </EmptyState>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="pv-gitlog__skel" aria-busy="true">
      <span className="pv-gitlog__live" role="status" aria-live="polite">
        Loading the history…
      </span>
      {Array.from({ length: 12 }, (_, i) => (
        <div key={i}>
          <span style={{ width: 10, height: 10, borderRadius: 5 }} />
          <span style={{ width: `${30 + ((i * 37) % 45)}%` }} />
          <span style={{ width: 80, marginLeft: "auto" }} />
        </div>
      ))}
    </div>
  );
}

// ── header strip ────────────────────────────────────────────────────────────────────────────────

/** A button's menu, opened under it (Set provider…): from the keyboard too, where a click has no point. */
function openBelow(el: HTMLElement, entries: MenuEntry[]) {
  const r = el.getBoundingClientRect();
  openMenu({ preventDefault() {}, stopPropagation() {}, clientX: r.left, clientY: r.bottom + 2, target: el } as unknown as MouseEvent, entries);
}

const TABS: { value: GitTab; label: string }[] = [
  { value: "log", label: "Log" },
  { value: "requests", label: "Merge requests" },
];
/** The host's word for them: GitHub's pull requests, GitLab's merge requests. */
const tabLabel = (t: (typeof TABS)[number], provider: "github" | "gitlab" | undefined) => (t.value === "requests" && provider === "github" ? "Pull requests" : t.label);

function Header({ away, tab }: { away: boolean; tab: GitTab }) {
  const refs = useGitLog((s) => s.refs);
  const tools = useGitLog((s) => s.tools);
  const requests = useGitLog((s) => s.requests);
  const status = useGitLog((s) => s.status);
  const dir = useGitLog((s) => s.dir);
  const repo = refs?.repo;
  const provider = panelProvider(refs, tools);
  const label = repo?.remote ? remoteLabel(repo.remote.url) : (repo?.root ?? dir ?? "").split("/").filter(Boolean).pop();
  const chip = hostChip(refs, tools, requests);
  const fetching = status?.text === "Fetching…";
  const mrCount = useMergeRequests((s) => (s.dir === dir ? s.list?.requests.length : undefined));
  return (
    <div className="pv-gitlog__head" tabIndex={0} data-menu="" aria-label="Git panel header" onContextMenu={(e) => openMenu(e, headerMenu())}>
      <span className="pv-gitlog__repo" title={repo?.root ?? dir}>
        <IconGitGraph size={13} />
        {label}
      </span>
      {/* Log · Merge requests (GT3), the count of open requests on the second */}
      <span className="pv-gitlog__tabs" data-menu="">
        <SegmentedControl
          look="line"
          label="Git view"
          value={tab}
          onValueChange={(v) => setGitTab(v as GitTab)}
          options={TABS.map((t) => ({ value: t.value, label: t.value === "requests" && mrCount ? `${tabLabel(t, provider)} ${mrCount}` : tabLabel(t, provider) }))}
          onSegmentContextMenu={(v, e) => {
            e.stopPropagation();
            const t = TABS.find((x) => x.value === v)!;
            openMenu(e, workspaceTabMenu({ label: tabLabel(t, provider), shown: v === tab, show: () => setGitTab(t.value), leave: leaveGitSpace }));
          }}
        />
      </span>
      {away && <span className="pv-gitlog__note">· your project's history (a comparison is open)</span>}
      {chip && chip.state !== "unknown" && (
        <Tooltip content={chip.tip}>
          <span data-host-chip="" data-host-state={chip.state} tabIndex={0} data-menu="" aria-label={`${chip.label}: ${chip.tip}`} onContextMenu={(e) => openMenu(e, hostChipMenu(chip.ok ? undefined : chip.tip, tools))}>
            <TagChip color={chip.ok ? "diff.added.solid" : "fg.subtle"}>{chip.label}</TagChip>
          </span>
        </Tooltip>
      )}
      {chip?.state === "unknown" && (
        // an honest line, never "Couldn't ask GitLab: No GitHub or GitLab remote" (Bart, 2026-12-16)
        <span className="pv-gitlog__hostmsg" data-host-unknown="" tabIndex={0} data-menu="" title={chip.tip} onContextMenu={(e) => openMenu(e, hostChipMenu(chip.tip, tools))}>
          <span className="pv-gitlog__hostmsg-text">{chip.tip}</span>
          <button type="button" className="pv-gitlog__textbtn" data-set-provider="" onClick={(e) => openBelow(e.currentTarget, providerEntries(tools))}>
            Set provider…
          </button>
        </span>
      )}
      {tools?.remote && (chip?.state === "unknown" || tools.setting || (tools.provider && tools.providerFrom !== "url")) && (
        <span className="pv-gitlog__provider" data-provider-pick="" data-menu="" title="Which kind of host this remote is on: saved in the repository's git config (remote.origin.pervidereprovider)" onContextMenu={(e) => openMenu(e, hostChipMenu(chip && !chip.ok ? chip.tip : undefined, tools))}>
          <Select size="xs" label="Provider" value={providerValue(tools)} onValueChange={(v) => void setProvider(v as ProviderSetting | "auto")} options={providerOptions(tools).map((o) => ({ value: o.value, label: `Provider: ${o.label}` }))} />
        </span>
      )}
      {tools?.fake && (
        <Tooltip content={TEST_DATA_TEXT}>
          <span data-test-chip="" onContextMenu={(e) => openMenu(e, testChipMenu())}>
            <TagChip color="diff.changed.solid">Test data</TagChip>
          </span>
        </Tooltip>
      )}
      <span className="pv-gitlog__status" data-tone={status?.tone} role="status" aria-live="polite">
        {status && (
          <>
            {status.text}
            {status.retry && (
              <button type="button" className="pv-gitlog__textbtn" onClick={() => void (status.retry === "fetch" ? fetchRepo() : refresh("button"))}>
                Retry
              </button>
            )}
            {status.tone === "error" && <ActionIconButton label="Dismiss" icon={<IconClose />} size="2xs" color="fg.subtle" onClick={() => useGitLog.setState({ status: undefined })} />}
          </>
        )}
      </span>
      {!status && <span className="pv-gitlog__spacer" />}
      {/* the log's keys (D10): in the strip, the workspace hides the status bar's slots */}
      <StatusKeys title="Git log keys" shortcuts={GIT_LOG_KEYS} />
      <ActionIconButton label="Refresh" icon={<IconRescan />} size="2xs" color="fg.subtle" onClick={() => void refresh("button")} />
      <ActionIconButton label={repo?.remote ? "Fetch" : "Fetch (no remote)"} icon={<IconDownload />} size="2xs" color="fg.subtle" disabled={!repo?.remote || fetching} onClick={() => void fetchRepo()} />
    </div>
  );
}

// ── panes ───────────────────────────────────────────────────────────────────────────────────────

function Panes() {
  const body = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1200, height: 800 });
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ width: Math.round(e!.contentRect.width), height: Math.round(e!.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { width } = size;
  // D3 by width and height (test report M2): a short docked panel folds the Commit pane, never stacks it
  const { layout, short } = paneLayout(size.width, size.height);
  const stacked = layout === "stacked";
  const folded = layout === "folded";
  // the panes' widths and open states live here, so they give way to each other (fitPanes)
  const [branchesW, setBranchesW] = usePersistentState("pervidere.gitLog.branchesWidth", BRANCHES_DEFAULT_W);
  const [branchesSetting, setBranchesOpen] = usePersistentState<boolean | null>("pervidere.gitLog.branchesOpen", null);
  const forced = width < SIDE_MIN_W;
  const branchesOpen = forced ? false : (branchesSetting ?? width >= 1100);
  const [commitW, setCommitW] = usePersistentState("pervidere.gitLog.detailsWidth", COMMIT_DEFAULT_W);
  const [commitSetting, setCommitSetting] = usePersistentState("pervidere.gitLog.detailsOpen", true);
  // folded (a short, narrow panel: D3, test report M2): the strip until opened, for the session only
  const [fold, setFold] = useState({ folded, open: false });
  // folded again later: the strip again (derived from the layout while rendering, not in an effect)
  if (fold.folded !== folded) setFold({ folded, open: false });
  const commitOpen = folded ? fold.open : commitSetting;
  const setCommitOpen = folded ? (o: boolean) => setFold({ folded: true, open: o }) : setCommitSetting;
  const fit = fitPanes(width, { open: branchesOpen, width: branchesW }, { open: commitOpen, width: commitW, beside: !stacked }, PANEL_STRIP);
  useEffect(() => {
    panelHooks.focusDetails = () => body.current?.querySelector<HTMLElement>(".pv-gitlog__details")?.focus();
    return () => void (panelHooks.focusDetails = undefined);
  }, []);
  return (
    <div ref={body} className="pv-gitlog__body" data-stacked={stacked || undefined} data-layout={layout} data-short={short || undefined}>
      <BranchesPane width={fit.branches} max={fit.branchesMax} setW={setBranchesW} open={branchesOpen} forced={forced} setOpenSetting={setBranchesOpen} />
      <div className="pv-gitlog__mid">
        <div className="pv-gitlog__log">
          <LogFilters />
          <LargeRepoHint />
          <NoticeRow />
          <LogTable />
        </div>
        <CommitPane stacked={stacked} width={fit.commit} max={fit.commitMax} setW={setCommitW} open={commitOpen} setOpen={setCommitOpen} />
      </div>
    </div>
  );
}

/** "This repository is large: …" after a first page slower than 3 s (design §3). */
function LargeRepoHint() {
  const slow = useGitLog((s) => s.slow);
  const [hidden, setHidden] = useState(false);
  if (!slow || hidden) return null;
  return (
    <div className="pv-gitlog__hint" tabIndex={0} data-menu="" data-large-hint="" onContextMenu={(e) => openMenu(e, largeRepoMenu(() => setHidden(true)))}>
      <span>
        This repository is large: <code>{LARGE_REPO_COMMAND}</code> makes the log faster.
      </span>
      <ActionIconButton label="Hide" icon={<IconClose />} size="2xs" color="fg.subtle" onClick={() => setHidden(true)} />
    </div>
  );
}

/** "1a2b3c4 isn't in the list shown" with its two ways out (F5). */
function NoticeRow() {
  const notice = useGitLog((s) => s.notice);
  if (!notice) return null;
  return (
    <div className="pv-gitlog__notice" tabIndex={0} data-menu="" data-notice={notice} onContextMenu={(e) => openMenu(e, noticeMenu(notice))}>
      <span>
        <span className="pv-gitlog__mono">{shortSha(notice)}</span> isn't in the list shown.
      </span>
      <Button size="2xs" variant="outline" onClick={() => showHistoryOf(notice)}>
        Show its history
      </Button>
      <Button size="2xs" variant="ghost" onClick={() => void clearAndGo(notice)}>
        Clear filters and try again
      </Button>
    </div>
  );
}
