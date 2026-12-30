import { ActionIconButton, Box, Button, chakra, ContextMenu, FilterField, FilterRow, Flex, Kbd, type MenuEntry, Popover, SearchSelect, Select, Spinner, Switch, Text, textPx } from "@pervidere/design-system";
import { IconArrowDown, IconBranch, IconChevronDown, IconClose, IconDiff, IconRescan, IconSearch, IconTicket } from "@pervidere/design-system/icons";
import type { BranchIssue } from "@pervidere/schema/plugins";
import { branchIssue, issueUrl, openTicket, setGitOverview, sideViewItem } from "../../lib/pluginBridge.ts";
import { usePluginUi } from "../../lib/pluginUi.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import type { GitBranch, GitOverview, GitRepo, GitRequest, GitRequestList, RequestSource } from "@pervidere/schema";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { compareLink } from "../../lib/compareLink.ts";
import { useAgent } from "../../lib/agent.ts";
import { loadBranchRequests, requestOf, useBranchRequests, useBranchRequestsOf } from "../../lib/branchRequests.ts";
import { menuHooks } from "../../lib/menuHooks.ts";
import { fetchGit, fetchGitRequests, gitAction, type ScanSettings } from "../../lib/api.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { copyText, groups as menuGroups } from "../menus/menuParts.ts";
import { RevertDialog } from "./RevertDialog.tsx";
import { dropComparison, OPEN_COMPARE_EVENT, openCompare, openKeptComparison, useCompareDialog } from "../../lib/compareDialog.ts";
import { leaveWorkspace } from "../../lib/leaveWorkspace.ts";
import { canExit } from "../../lib/workspace.ts";
import { baseBranchOf, branchOptions, checkoutMoved, groupByPrefix, remoteLabel } from "../../lib/branches.ts";
import { useGitStatus } from "../../lib/gitStatus.ts";
import { openView, read, type View } from "../../lib/projects.ts";
import { readSetting, writeSetting } from "../../lib/settings.ts";
import { useExplorer } from "../../store.ts";
import { RequestNumber } from "../projects/RequestNumber.tsx";
import "./git.css";
import { isComparison } from "../../lib/diff.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { compareBranchMenu, compareLinkMenu } from "./compareMenus.tsx";
import { localTwin, pickerAreaMenu, pickerChipMenu, pickerRowMenu } from "./branchPickerMenus.tsx";
import { askAttach, detachTicket } from "../../lib/ticketPick.ts";
import { attachEntries } from "../tickets/ticketMenus.tsx";
import { askCheckout } from "../../lib/gitWrite.ts";
import { showRefHistory } from "../../lib/gitLog.ts";

/*
 * Git, in the top bar after the project's name (the open dialog has none of it):
 * - the branch chip: what's checked out (● uncommitted changes), or the branch whose newest commit is
 *   shown; its panel: Fetch, Update project, the working tree and every branch. Picking a branch
 *   checks it out (git switch, behind the confirm dialog of lib/gitWrite.ts; a remote one as its
 *   local tracking branch; uncommitted changes stashed only when asked). Viewing its newest commit
 *   read only (a temporary copy, the checkout untouched) is in the row's right-click menu;
 * Compare (pull / merge requests and branches) is in the Changes side view: CompareSideView.
 */

type Diff = NonNullable<ScanSettings["diff"]>;
const SOURCE_KEY = (root: string) => `pervidere.requestSource:${root}`;
const SOURCES: { value: RequestSource; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "gh", label: "GitHub CLI" },
  { value: "glab", label: "GitLab CLI" },
  { value: "git", label: "git (no titles)" },
];

/** "2h ago", "3d ago": when a request was last updated. */
function ago(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (!Number.isFinite(mins) || mins < 0) return undefined;
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / 60 / 24)}d ago`;
}

const numberOf = (r: GitRequest) => `${r.provider === "github" ? "#" : "!"}${r.number}`;

/** The branch to compare with by default (lib/branches.ts). */
const defaultBase = (git: GitOverview): string => baseBranchOf(git.branches.map((b) => b.name), git.repo);

export function GitControls() {
  const snapshot = useExplorer((s) => s.snapshot);
  const snapshotName = useExplorer((s) => s.snapshotName);
  const dir = snapshot?.rootDir;
  const [loaded, setLoaded] = useState<{ dir: string; git: GitOverview }>();
  const git = loaded?.dir === dir ? loaded?.git : undefined;
  const gitTick = usePluginUi((s) => s.gitTick);
  // git status of this project (refreshed on focus and every few seconds): a checkout made outside
  // the app shows there first, and the chips follow it (fix round 1)
  const statusRepo = useGitStatus((s) => (dir && s.dir === dir && s.status ? s.status.repo : undefined));
  const [moved, setMoved] = useState(0);
  useEffect(() => {
    if (git && checkoutMoved(git.repo, statusRepo)) setMoved((n) => n + 1);
    // only a new status asks again (an overview that still disagrees waits for the next one)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusRepo?.branch, statusRepo?.head, statusRepo === null]);

  // the open project's repo, asked again with each snapshot (the branch may have changed), after
  // the app changed the branch (a plugin's Create branch, an attached ticket) and after git status
  // showed another checkout
  useEffect(() => {
    if (!dir) return;
    let live = true;
    fetchGit(dir)
      .then((g) => live && setLoaded({ dir, git: g }))
      .catch(() => live && setLoaded({ dir, git: { repo: null, branches: [] } }));
    return () => {
      live = false;
    };
  }, [dir, snapshotName, gitTick, moved]);
  useEffect(() => {
    if (loaded) setGitOverview(loaded.dir, loaded.git);
  }, [loaded]);

  if (!dir || !git?.repo) return null;
  // what's on screen: a comparison, a branch's newest commit, or the working tree
  const shown: View | undefined = isComparison(snapshot) ? undefined : snapshot?.commit ? { kind: "branch", branch: snapshot.commit.ref } : { kind: "worktree" };
  return (
    <>
      <BranchChip dir={dir} git={git} shown={shown} onRepo={(g) => setLoaded({ dir, git: g })} />
      {shown?.kind === "worktree" && git.repo.branch && branchIssue(git, git.repo.branch) && <TicketChip dir={dir} branch={git.repo.branch} issue={branchIssue(git, git.repo.branch)!} />}
      {shown?.kind === "worktree" && git.repo.branch && git.repo.remote && <RequestChip dir={dir} branch={git.repo.branch} head={git.repo.head} remote={git.repo.remote.url} />}
    </>
  );
}

/** The checked-out branch's pull / merge request; asked for again when Claude finishes a turn (it may have opened one). */
function RequestChip({ dir, branch, head, remote }: { dir: string; branch: string; head: string; remote: string }) {
  useBranchRequestsOf([{ remote, dir }]);
  const running = useAgent((s) => s.running);
  useEffect(() => {
    if (!running) loadBranchRequests(remote, dir, 10_000);
  }, [running, remote, dir]);
  const request = requestOf(useBranchRequests((s) => s.byRemote[remote]?.requests), branch, head);
  return request ? <RequestNumber r={request} dir={dir} chip /> : null;
}

/**
 * The ticket of the checked-out branch (design §17): click opens it in the plugin
 * workspace, ⌥-click in the browser; its menu also copies the link, changes or detaches it.
 */
function TicketChip({ dir, branch, issue }: { dir: string; branch: string; issue: BranchIssue }) {
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  usePlugins((s) => s.runtime);
  usePlugins((s) => s.list);
  // a slot plugin's saved site arrives after the list (A4): the URL is checked again then
  usePluginUi((s) => s.secrets[issue.plugin]);
  const key = `${issue.plugin}/${issue.view}`;
  const item = sideViewItem(key);
  const name = item?.plugin.manifest?.name ?? issue.plugin;
  const on = !!item?.decl.tabs;
  // read back from git config (other tools can write it): opened only to the plugin's own hosts (A1)
  const url = issueUrl(issue);
  const host = url ? new URL(url).hostname : undefined;
  const open = () => (on ? openTicket(key, { row: issue.row, kicker: issue.kicker, title: issue.title, ...(url ? { url } : {}) }) : url && openInBrowser(url));
  const at = { via: dir, branch, issue };
  const entries: MenuEntry[] = [
    ...(on ? [{ type: "item" as const, value: "open", label: "Open ticket", onSelect: open }] : []),
    ...(url
      ? [
          { type: "item" as const, value: "browser", label: `Open in browser (${host})`, onSelect: () => openInBrowser(url) },
          { type: "item" as const, value: "copy", label: "Copy link", onSelect: () => void navigator.clipboard?.writeText(url) },
        ]
      : []),
    { type: "separator" },
    ...attachEntries(issue, { attach: () => askAttach(at), detach: () => void detachTicket(at) }),
  ];
  return (
    <>
      <button
        type="button"
        className="pv-req pv-req--chip"
        data-off={on ? undefined : ""}
        data-ticket-chip=""
        aria-label={`Ticket for this branch: ${issue.kicker} ${issue.title} (${name})`}
        title={`${issue.kicker} ${issue.title} · ${name}\nThe ticket of this branch. Click to open${url ? `; ⌥-click opens ${host}` : ""}.${on ? "" : ` ${name} is off.`}`}
        onClick={(e) => (e.altKey && url ? openInBrowser(url) : open())}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        onKeyDown={(e) => {
          if ((e.key === "F10" && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) || e.key === "ContextMenu") {
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.left, y: r.bottom });
          }
        }}
      >
        <IconTicket size={13} aria-hidden />
        {issue.kicker}
      </button>
      <ContextMenu at={menu ?? null} onClose={() => setMenu(undefined)} entries={entries} title={`${issue.kicker} ${issue.title}`} />
    </>
  );
}

/** A branch a search finds: by its full name (`feat/login`, `origin/feat/login` too), its last commit's author or message. */
const matches = (b: GitBranch, q: string) => {
  if (!q) return true;
  const name = b.name.toLowerCase();
  return name.includes(q) || (!b.remote && `origin/${name}`.includes(q)) || b.subject.toLowerCase().includes(q) || !!b.author?.toLowerCase().includes(q);
};

const sameBranch = (a: string, b: string) => a.replace(/^origin\//, "") === b.replace(/^origin\//, "");

/**
 * The branch chip: what the diagram shows (the checkout's branch, or another branch's newest commit),
 * and its panel — Fetch, Update project (pull, fast-forward only), the working tree, and every branch
 * under a search; picking one checks it out (Bart, 2026-12-17: "I want to checkout it not to compare"),
 * its menu also views its newest commit read only (its cache at once, refreshed behind it).
 */
function BranchChip({ dir, git, shown, onRepo }: { dir: string; git: GitOverview; shown?: View; onRepo: (g: GitOverview) => void }) {
  const repo = git.repo!;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<"fetch" | "pull">();
  const [note, setNote] = useState<{ text: string; bad?: boolean }>();
  const [reverting, setReverting] = useState(false);
  /** Each opening of the revert dialog is a fresh one (its list read again). */
  const [revertKey, setRevertKey] = useState(0);
  const viewing = shown?.kind === "branch" ? shown.branch : undefined;
  const name = viewing ?? repo.branch ?? repo.head.slice(0, 7);

  // branches: the default one first, then local ones, then origin's not checked out here (one row each)
  const q = query.trim().toLowerCase();
  // one row per branch (a local one stands for its origin twin), grouped by prefix under sticky headers
  const groups = useMemo(() => {
    const seen = new Set<string>();
    const rows: GitBranch[] = [];
    for (const b of [...git.branches.filter((b) => !b.remote), ...git.branches.filter((b) => b.remote)]) {
      const short = b.name.replace(/^origin\//, "");
      if (seen.has(short)) continue;
      seen.add(short);
      if (matches(b, q)) rows.push(b);
    }
    return groupByPrefix(rows.slice(0, 200), (b) => b.name, (b) => b.remote, (remote) => (remote ? "origin" : "local"));
  }, [git.branches, q]);

  const act = async (action: "fetch" | "pull") => {
    setBusy(action);
    setNote(undefined);
    try {
      const g = await gitAction(action, dir);
      // another project opened meanwhile (a pull can take a while): its chip and diagram aren't touched
      if (useExplorer.getState().snapshot?.rootDir !== dir) return;
      onRepo(g);
      if (g.error) setNote({ text: g.error, bad: true });
      else if (action === "fetch") setNote({ text: "Fetched: branches are up to date with origin" });
      else {
        const moved = g.repo && g.repo.head !== repo.head;
        setNote({ text: moved ? `Updated ${repo.branch} to ${g.repo!.head.slice(0, 7)}` : `${repo.branch} is already up to date` });
        // the working tree changed: read it again (quietly, the diagram stays)
        if (moved && shown?.kind === "worktree") void read(dir, {}, true);
      }
    } catch (e) {
      setNote({ text: (e as Error).message, bad: true });
    } finally {
      setBusy(undefined);
    }
  };
  const pick = (view: View) => {
    setOpen(false);
    // the working tree while a branch or comparison is shown over the project: back to it as it was
    if (view.kind === "worktree" && canExit()) return leaveWorkspace();
    void openView(dir, view);
  };
  const canPull = !!repo.remote && !!repo.branch && !repo.dirty;
  const askRevert = () => {
    setOpen(false);
    setRevertKey((k) => k + 1);
    // after the popover has closed (140 ms): its focus going back to the chip would
    // otherwise count as a click outside the dialog and close it at once
    setTimeout(() => setReverting(true), 180);
  };
  /** Check out a listed branch (the checked-out one: back to the working tree). */
  const checkout = (b: string, remote: boolean) => {
    setOpen(false);
    if (repo.branch && localTwin(b, remote) === repo.branch) return pick({ kind: "worktree" });
    // after the popover has closed: its focus going back to the chip would close the dialog at once
    setTimeout(() => askCheckout(dir, b, repo.branch ?? repo.head.slice(0, 7)), 180);
  };
  const history = (ref: string) => {
    setOpen(false);
    showRefHistory(ref, dir);
  };
  const actions = { canFetch: !!repo.remote && !busy, canPull: canPull && !busy, fetch: () => void act("fetch"), pull: () => void act("pull"), worktree: () => pick({ kind: "worktree" }) };
  // the menu bar's Git → Switch Branch… / Fetch / Update Project (lib/appMenu.ts): this chip's own
  const actRef = useRef(act);
  useEffect(() => {
    actRef.current = act;
  });
  useEffect(() => {
    // (Fetch / Update open the panel too: its note says how it went)
    menuHooks.gitChip = { openBranches: () => setOpen(true), fetch: () => (setOpen(true), void actRef.current("fetch")), pull: () => (setOpen(true), void actRef.current("pull")) };
    menuHooks.changed();
    return () => {
      menuHooks.gitChip = undefined;
      menuHooks.changed();
    };
  }, []);
  const chipMenu = () =>
    pickerChipMenu({
      ...actions,
      name,
      viewing: !!viewing,
      open: () => setOpen(true),
      checkoutViewed: () => viewing && checkout(viewing, !!git.branches.find((b) => b.name === viewing)?.remote || /^origin\//.test(viewing)),
      history: () => history(viewing ?? "HEAD"),
    });
  const rowMenu = (b: GitBranch) =>
    pickerRowMenu({
      name: b.name,
      remote: b.remote,
      current: repo.branch ?? null,
      viewing: !!viewing && sameBranch(viewing, b.name),
      subject: b.subject,
      checkout: () => checkout(b.name, b.remote),
      view: () => pick({ kind: "branch", branch: b.name }),
      history: () => history(b.ref),
      worktree: actions.worktree,
    });

  return (
    <>
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setQuery("");
          setNote(undefined);
        }
      }}
      label="Branches"
      placement="bottom-start"
      gutter={6}
      width="440px"
      trigger={
        <chakra.button
          type="button"
          className="pv-git-chip"
          aria-haspopup="dialog"
          aria-label={`Branch ${name}${repo.dirty && !viewing ? ", uncommitted changes" : ""}: branches, fetch, update`}
          data-menu=""
          onContextMenu={(e) => openMenu(e, chipMenu, name)}
          title={viewing ? `The newest commit of ${viewing}` : `${repo.branch ?? "Detached HEAD"}${repo.dirty ? " · uncommitted changes" : ""}`}
        >
          <IconBranch size={14} />
          <span className="pv-git-chip__name">{name}</span>
          {viewing && <span className="pv-git-chip__tag">latest</span>}
          {repo.dirty && !viewing && <span className="pv-git-chip__dirty" aria-hidden />}
          <IconChevronDown size={13} />
        </chakra.button>
      }
    >
      <Flex align="center" gap="2" px="3.5" py="2.5" borderBottomWidth="1px" borderColor="border" fontSize={textPx(12.5)}>
        <Text flex="1" minW="0" truncate color="fg.muted">
          {repo.branch ? (
            <>
              On{" "}
              <Text as="span" fontFamily="mono" color="fg">
                {repo.branch}
              </Text>
            </>
          ) : (
            `Detached at ${repo.head.slice(0, 7)}`
          )}
          {repo.dirty ? " · uncommitted changes" : ""}
        </Text>
        <Button size="xs" variant="outline" rounded="l2" onClick={() => void act("fetch")} disabled={!!busy || !repo.remote} title={repo.remote ? `git fetch: origin's branches and their newest commits (${remoteLabel(repo.remote.url)})` : "No origin remote"}>
          {busy === "fetch" ? <Spinner size="xs" /> : <IconRescan size={13} />} Fetch
        </Button>
        <Button
          size="xs"
          variant="outline"
          rounded="l2"
          onClick={() => void act("pull")}
          disabled={!!busy || !canPull}
          title={!repo.remote ? "No origin remote" : !repo.branch ? "Not on a branch" : repo.dirty ? "Uncommitted changes: commit or stash them first" : `Pull ${repo.branch} from origin (fast-forward only: nothing is merged)`}
        >
          {busy === "pull" ? <Spinner size="xs" /> : <IconArrowDown size={13} />} Update project
        </Button>
      </Flex>
      {note && (
        <Text px="3.5" py="2" fontSize={textPx(12)} color={note.bad ? "diff.removed.fg" : "diff.added.fg"} borderBottomWidth="1px" borderColor="border" role="status">
          {note.text}
        </Text>
      )}
      <Box p="2" pb="1">
        <chakra.button
          type="button"
          className="pv-git-branch pv-git-branch--row"
          aria-current={shown?.kind === "worktree" || undefined}
          onClick={() => pick({ kind: "worktree" })}
          data-menu=""
          onContextMenu={(e) => openMenu(e, () => pickerAreaMenu(actions), "Working tree")}
        >
          <span className="pv-git-branch__name" style={{ fontFamily: "inherit", fontWeight: 500 }}>
            Working tree
          </span>
          <span className="pv-git-branch__note">what's on disk{repo.dirty ? ", uncommitted changes included" : ""}</span>
        </chakra.button>
      </Box>
      <Flex align="center" gap="2" mx="3" my="1.5" h="30px" px="2.5" rounded="l2" borderWidth="1px" borderColor="border.emphasized" bg="bg.subtle" color="fg.subtle">
        <IconSearch size={13} />
        <chakra.input flex="1" minW="0" bg="transparent" outline="none" color="fg" fontSize={textPx(12.5)} placeholder="Search branches…" aria-label="Search branches" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
      </Flex>
      <Box
        overflowY="auto"
        maxH="min(50vh, 380px)"
        px="2"
        pb="2"
        onContextMenu={(e) => {
          // the list's headers and gaps (a row opens its own menu first)
          if ((e.target as HTMLElement).closest(".pv-git-branch")) return;
          openMenu(e, () => pickerAreaMenu(actions), "Branches");
        }}
      >
        <Text textStyle="panelLabel" color="fg.subtle" px="2.5" pt="1.5" pb="1">
          Branches · click to check out
        </Text>
        {!groups.length && <Note>{q ? "No branch matches." : "No branches."}</Note>}
        {groups.map((g) => (
          <Box key={g.label} role="group" aria-label={g.label}>
            <div className="pv-git-group">{g.label}</div>
            {g.rows.map(({ item: b, rest }) => (
              <chakra.button
                key={b.ref}
                type="button"
                className="pv-git-branch"
                aria-current={(viewing && sameBranch(viewing, b.name)) || undefined}
                data-branch-row={b.name}
                data-menu=""
                onClick={() => checkout(b.name, b.remote)}
                onContextMenu={(e) => openMenu(e, () => rowMenu(b), b.name)}
                title={`${b.name}: ${b.subject}\nClick to check out${b.remote ? ` (as ${localTwin(b.name, true)})` : ""}; right-click to view it read only`}
              >
                <span className="pv-git-branch__name">
                  {rest}
                  {repo.defaultBranch && sameBranch(b.name, repo.defaultBranch) ? <span className="pv-git-branch__tag">default</span> : null}
                  {repo.branch && sameBranch(b.name, repo.branch) ? <span className="pv-git-branch__tag">checked out</span> : null}
                </span>
                <span className="pv-git-branch__note">
                  <Author name={b.author} />
                  {b.subject}
                </span>
              </chakra.button>
            ))}
          </Box>
        ))}
      </Box>
      {/* last, behind a line: it throws work away (a backup is kept), and is not a branch */}
      {shown?.kind === "worktree" && repo.dirty && (
        <Box p="2" borderTopWidth="1px" borderColor="border" data-revert-all="">
          <chakra.button
            type="button"
            className="pv-git-branch pv-git-branch--row"
            title="Put the project folder back to its last commit (a backup is saved first)"
            data-menu=""
            onContextMenu={(e) => openMenu(e, [{ type: "item", value: "revert", label: "Revert all changes…", onSelect: askRevert }], "Revert all changes")}
            onClick={askRevert}
          >
            <span className="pv-git-branch__name" style={{ fontFamily: "inherit", fontWeight: 500, color: "var(--chakra-colors-diff-removed-fg)" }}>
              Revert all changes…
            </span>
            <span className="pv-git-branch__note">back to the last commit</span>
          </chakra.button>
        </Box>
      )}
    </Popover>
    <RevertDialog
      key={revertKey}
      dir={dir}
      open={reverting}
      onOpenChange={setReverting}
      onReverted={() => {
        // the files changed on disk: the project read again (quietly), the branch chip told
        void read(dir, {}, true);
        void fetchGit(dir).then(onRepo).catch(() => {});
      }}
    />
    </>
  );
}

/**
 * Compare, in the Changes side view: the open pull / merge requests and the branches; picking one
 * reads what it changes against the base and shows it in the All changes window (the main window
 * keeps the project as it is). The comparison read last can be opened again from the top.
 */
export function CompareSideView() {
  const snapshot = useExplorer((s) => s.snapshot);
  const dir = snapshot?.rootDir;
  const [loaded, setLoaded] = useState<{ dir: string; git: GitOverview }>();
  const git = loaded?.dir === dir ? loaded?.git : undefined;
  useEffect(() => {
    if (!dir) return;
    let live = true;
    fetchGit(dir)
      .then((g) => live && setLoaded({ dir, git: g }))
      .catch(() => live && setLoaded({ dir, git: { repo: null, branches: [] } }));
    return () => {
      live = false;
    };
  }, [dir]);
  if (!dir || !git) return <Flex flex="1" align="center" justify="center"><Spinner size="sm" /></Flex>;
  if (!git.repo) return <Note>Not a git repository: there is nothing to compare with.</Note>;
  return (
    <>
      <KeptComparison dir={dir} />
      <CompareChoices dir={dir} git={git} repo={git.repo} active stacked onCompare={(diff) => void openCompare(dir, diff)} />
    </>
  );
}

/**
 * The top bar's Compare (on the right): the same pull / merge requests and branches as the Changes
 * view's Compare section; a pick opens it in the All changes window (nothing switches in the folder).
 * The comparison open last is on top, to open again.
 */
export function CompareButton() {
  const dir = useExplorer((s) => s.snapshot?.rootDir);
  const open = useCompareDialog((s) => s.open);
  const [show, setShow] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const [loaded, setLoaded] = useState<{ dir: string; git: GitOverview }>();
  const git = loaded?.dir === dir ? loaded?.git : undefined;
  useEffect(() => {
    if (!show || !dir) return;
    let live = true;
    fetchGit(dir)
      .then((g) => live && setLoaded({ dir, git: g }))
      .catch(() => live && setLoaded({ dir, git: { repo: null, branches: [] } }));
    return () => {
      live = false;
    };
  }, [dir, show]);
  // the palette's "Compare with branch or pull request…"
  useEffect(() => {
    const onOpen = () => setShow(true);
    window.addEventListener(OPEN_COMPARE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_COMPARE_EVENT, onOpen);
  }, []);
  if (!dir) return null;
  const close = () => setShow(false);
  return (
    <Popover
      open={show}
      onOpenChange={setShow}
      label="Compare"
      placement="bottom-end"
      gutter={6}
      width="780px"
      initialFocusEl={field}
      trigger={
        <button type="button" className="pv-topicon" data-compare-button="" data-on={open || undefined} aria-label="Compare" title="Compare a link, a pull request or a branch: opens what it changes in All changes">
          <IconDiff size={16} />
        </button>
      }
    >
      {!git ? (
        <Flex py="6" justify="center"><Spinner size="sm" /></Flex>
      ) : !git.repo ? (
        <Note>Not a git repository: there is nothing to compare with.</Note>
      ) : (
        <>
          <Box onClick={(e) => (e.target as HTMLElement).closest("button") && close()}>
            <KeptComparison dir={dir} />
          </Box>
          <CompareChoices dir={dir} git={git} repo={git.repo} active={show} field={field} onCompare={(diff) => (close(), void openCompare(dir, diff))} />
        </>
      )}
    </Popover>
  );
}

/** The comparison read last (closed, kept): open it again, or drop it. */
function KeptComparison({ dir }: { dir: string }) {
  const c = useCompareDialog((s) => s.comparison);
  if (!c || c.dir !== dir) return null;
  return (
    <Flex align="center" gap="1.5" mx="2" mt="2" mb="1" px="2.5" py="1.5" rounded="l2" borderWidth="1px" borderColor="border" bg="bg.subtle" fontSize={textPx(12)}>
      <IconDiff size={13} />
      <chakra.button type="button" flex="1" minW="0" textAlign="start" truncate color="fg" onClick={openKeptComparison} title={`Open ${c.label} again, as you left it`}>
        {c.label}
      </chakra.button>
      <Button size="2xs" variant="ghost" onClick={openKeptComparison}>
        Open
      </Button>
      <ActionIconButton label="Close this comparison" icon={<IconClose size={12} />} size="2xs" onClick={dropComparison} />
    </Flex>
  );
}

function CompareChoices({ dir, git, repo, active, stacked, field, onCompare }: { dir: string; git: GitOverview; repo: GitRepo; active: boolean; stacked?: boolean; field?: RefObject<HTMLInputElement | null>; onCompare: (d: Diff) => void }) {
  const [base, setBase] = useState(() => defaultBase(git));
  const [mergeBase, setMergeBase] = useState(true);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<RequestSource>(() => readSetting<RequestSource>(SOURCE_KEY(repo.root), "auto"));
  const [requests, setRequests] = useState<{ key: string; list?: GitRequestList; error?: string }>();
  const key = `${repo.root}\n${source}`;
  const listed = requests?.key === key ? requests : undefined;

  // the dropdown shows it once git has answered, after its own first focus
  useEffect(() => field?.current?.focus(), [field]);

  // the base follows the repo (another project opened)
  const [baseFor, setBaseFor] = useState(repo.root);
  if (baseFor !== repo.root) {
    setBaseFor(repo.root);
    setBase(defaultBase(git));
  }

  // requests are listed when the panel opens (a network call), once per repo and source
  const loading = active && !!repo.remote && !listed;
  useEffect(() => {
    if (!loading) return;
    let live = true;
    fetchGitRequests(dir, source)
      .then((list) => live && setRequests({ key, list, error: list.error }))
      .catch((e: Error) => live && setRequests({ key, error: e.message }));
    return () => {
      live = false;
    };
  }, [loading, key, dir, source]);

  // a link in the field: compared with the newest default branch, whatever is picked under it
  const linkOf = (text: string) => compareLink(text, { remote: repo.remote, defaultBranch: repo.defaultBranch, branches: git.branches.map((b) => b.name), requests: listed?.list?.requests });
  const link = linkOf(query);
  const go = (l: typeof link) => !!l && "diff" in l && (setQuery(""), onCompare(l.diff), true);

  const q = link ? "" : query.trim().toLowerCase();
  const prs = useMemo(
    () => (listed?.list?.requests ?? []).filter((r) => !q || [numberOf(r), r.title, r.author, r.headBranch].some((s) => s?.toLowerCase().includes(q))),
    [listed, q],
  );
  const branchGroups = useMemo(() => {
    const seen = new Set<string>();
    const out: GitBranch[] = [];
    // local ones first, then remote ones not checked out locally
    for (const b of [...git.branches.filter((b) => !b.remote), ...git.branches.filter((b) => b.remote)]) {
      const short = b.remote ? b.name.replace(/^[^/]+\//, "") : b.name;
      if (seen.has(short) || b.name === base || short === base || b.name === repo.branch) continue;
      seen.add(short);
      if (matches(b, q)) out.push(b);
    }
    return groupByPrefix(out.slice(0, 200), (b) => b.name, (b) => b.remote, (remote) => (remote ? "origin" : "local"));
  }, [git.branches, base, repo.branch, q]);
  // requests by their branch's prefix (`renovate`, `feat`…); the card shows the rest of the branch
  const prGroups = useMemo(() => groupByPrefix(prs, (r) => r.headBranch, () => false, () => "other branches"), [prs]);

  const against = mergeBase ? "merge-base" : "base";
  const pick = (d: Diff) => onCompare(d);
  const pickRequest = (r: GitRequest) => {
    // compared with the branch it merges into, when that branch is here
    const names = new Set(git.branches.map((b) => b.name));
    const into = r.baseBranch && [r.baseBranch, `origin/${r.baseBranch}`].find((n) => names.has(n));
    pick({ base: into || base, request: r.ref, against, ...(r.title || r.url ? { requestInfo: { title: r.title, author: r.author, url: r.url } } : {}) });
  };
  const sourceName = listed?.list ? { gh: "GitHub CLI", glab: "GitLab CLI", git: "git" }[listed.list.source] : undefined;

  return (
    <>
      <FilterRow>
        <FilterField
          value={query}
          onValueChange={setQuery}
          inputRef={field}
          placeholder="Paste a link, or find a request or branch"
          label="Paste a link, or find a pull request or branch"
          input={{
            // a link that can be compared is, at once
            onPaste: (e) => go(linkOf(e.clipboardData.getData("text"))) && e.preventDefault(),
          }}
          onKeyDown={(e) => e.key === "Enter" && go(link) && e.preventDefault()}
        />
      </FilterRow>
      {link && "diff" in link && (
        <button type="button" className="pv-cmplink" data-menu="" onClick={() => go(link)} onContextMenu={(e) => openMenu(e, compareLinkMenu(link.url, repo.defaultBranch, () => go(link)), link.label)}>
          <IconDiff size={14} />
          <span>
            Compare <b>{link.label}</b> with the latest {repo.defaultBranch}
          </span>
          <Kbd size="sm">Enter</Kbd>
        </button>
      )}
      {link && "problem" in link && (
        <div className="pv-cmplink" role="alert" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, compareLinkMenu(link.url, undefined), "Link")}>
          <span>{link.problem}</span>
        </div>
      )}
      <Flex align="center" gap="3" px="3.5" py="1.5" borderBottomWidth="1px" borderColor="border" fontSize={textPx(12.5)} color="fg.muted" wrap="wrap">
        <Text>
          Compare with
        </Text>
        <Box w={stacked ? "full" : "200px"}>
          <SearchSelect label="Base branch" value={base} onValueChange={setBase} options={branchOptions(git.branches, (n) => n)} width="full" size="xs" placeholder="Search branches…" emptyText="No branch matches" />
        </Box>
        <Switch size="xs" checked={mergeBase} onCheckedChange={setMergeBase}>
          <Text as="span" fontSize={textPx(12)} title="What a pull request shows: later commits on the base left out">
            from the merge-base
          </Text>
        </Switch>
      </Flex>

      <Box display={stacked ? "block" : "grid"} gridTemplateColumns={stacked ? undefined : "minmax(0, 1.3fr) minmax(0, 1fr)"} h={stacked ? undefined : "min(56vh, 440px)"} flex={stacked ? "1" : undefined} overflowY={stacked ? "auto" : undefined} minH="0">
        <Box overflowY={stacked ? undefined : "auto"} minH={stacked ? undefined : "0"} p="2" borderRightWidth={stacked ? undefined : "1px"} borderBottomWidth={stacked ? "1px" : undefined} borderColor="border">
          <Flex align="center" gap="2" px="2.5" pt="1" pb="1.5">
            <Text textStyle="panelLabel" color="fg.subtle" flex="1">
              {(repo.remote?.provider ?? listed?.list?.requests[0]?.provider) === "gitlab" ? "Open merge requests" : "Open pull requests"}
              {sourceName ? ` · ${sourceName}` : ""}
            </Text>
            <Box w="130px" title="Where they're listed from: Auto uses the host's CLI (gh / glab) when logged in, else git">
              <Select label="List them from" value={source} onValueChange={(v) => (writeSetting(SOURCE_KEY(repo.root), v), setSource(v as RequestSource))} options={SOURCES} width="full" size="xs" />
            </Box>
          </Flex>
          {!repo.remote && <Note>No origin remote: there are no pull requests to list.</Note>}
          {loading && (
            <Flex align="center" gap="2" px="2.5" py="2" color="fg.muted" fontSize={textPx(12)}>
              <Spinner size="xs" /> Listing them…
            </Flex>
          )}
          {listed?.error && <Note>{listed.error}</Note>}
          {listed?.list && !prs.length && !listed.error && <Note>{q ? "None matches." : "None open."}</Note>}
          {listed?.list?.fallback && <Note>{listed.list.fallback}</Note>}
          {prGroups.map((g) => (
            <Box key={g.label} role="group" aria-label={g.label}>
              <div className="pv-git-group">{g.label}</div>
              {g.rows.map(({ item: r, rest }) => (
                <chakra.button
                  key={r.ref}
                  type="button"
                  className="pv-git-pr"
                  onClick={() => pickRequest(r)}
                  title={r.headBranch}
                  onContextMenu={(e) =>
                    openMenu(
                      e,
                      menuGroups(
                        [{ type: "item", value: "compare", label: "Compare", onSelect: () => pickRequest(r) }],
                        r.url ? [{ type: "item", value: "host", label: "Open in browser", onSelect: () => openInBrowser(r.url!) }] : [],
                        [
                          { type: "item", value: "copy-num", label: "Copy number", onSelect: () => copyText(numberOf(r), "the number") },
                          ...(r.title ? [{ type: "item" as const, value: "copy-title", label: "Copy title", onSelect: () => copyText(r.title!, "the title") }] : []),
                          ...(r.headBranch ? [{ type: "item" as const, value: "copy-branch", label: "Copy branch name", onSelect: () => copyText(r.headBranch!, "the branch") }] : []),
                          ...(r.url ? [{ type: "item" as const, value: "copy-link", label: "Copy link", onSelect: () => copyText(r.url!, "the link") }] : []),
                        ],
                      ),
                      numberOf(r),
                    )
                  }
                >
                  <span className="pv-git-pr__num">{numberOf(r)}</span>
                  <span className="pv-git-pr__title">{r.title ?? r.headBranch ?? r.sha.slice(0, 7)}</span>
                  <span className="pv-git-pr__meta">
                    <Author name={r.author} />
                    {[r.headBranch ? rest : undefined, r.draft ? "draft" : undefined, r.baseBranch ? `→ ${r.baseBranch}` : undefined, ago(r.updatedAt) && `updated ${ago(r.updatedAt)}`].filter(Boolean).join(" · ")}
                  </span>
                </chakra.button>
              ))}
            </Box>
          ))}
        </Box>
        <Box overflowY={stacked ? undefined : "auto"} minH={stacked ? undefined : "0"} p="2">
          <Text textStyle="panelLabel" color="fg.subtle" px="2.5" pt="1" pb="1.5">
            Your checkout
          </Text>
          <BranchRow name={repo.branch ?? repo.head.slice(0, 7)} gitRef="HEAD" note={repo.dirty ? "its last commit" : "checked out"} onPick={() => pick({ base, head: "HEAD", against })} />
          <Text textStyle="panelLabel" color="fg.subtle" px="2.5" pt="3" pb="1.5">
            Branches
          </Text>
          {!branchGroups.length && <Note>{q ? "None matches." : "No other branch."}</Note>}
          {branchGroups.map((g) => (
            <Box key={g.label} role="group" aria-label={g.label}>
              <div className="pv-git-group">{g.label}</div>
              {g.rows.map(({ item: b, rest }) => (
                <BranchRow key={b.ref} name={rest} gitRef={b.ref} author={b.author} note={b.subject} title={b.name} onPick={() => pick({ base, head: b.name, against })} />
              ))}
            </Box>
          ))}
        </Box>
      </Box>

      <Flex align="center" gap="2" px="3.5" py="2.5" borderTopWidth="1px" borderColor="border" fontSize={textPx(12)} color="fg.muted">
        <Text flex="1">
          Pick one: All changes opens on what it changes, against{" "}
          <Text as="span" fontFamily="mono" color="fg">
            {base}
          </Text>
          .
        </Text>
      </Flex>
    </>
  );
}

function BranchRow({ name, author, note, title, gitRef, onPick }: { name: string; author?: string; note?: string; title?: string; gitRef: string; onPick: () => void }) {
  return (
    <chakra.button
      type="button"
      className="pv-git-branch"
      onClick={onPick}
      onContextMenu={(e) => openMenu(e, compareBranchMenu({ name, title, gitRef, onPick }), name)}
      title={title ? `${title}${note ? `: ${author ? `${author} · ` : ""}${note}` : ""}` : note}>
      <span className="pv-git-branch__name">{name}</span>
      {(note || author) && (
        <span className="pv-git-branch__note">
          <Author name={author} />
          {note}
        </span>
      )}
    </chakra.button>
  );
}

/** Who: bold, before the rest of the line (`ann · fix the footer`). */
const Author = ({ name }: { name?: string }) =>
  name ? (
    <>
      <b className="pv-git-author">{name}</b>
      {" · "}
    </>
  ) : null;

const Note = ({ children }: { children: React.ReactNode }) => (
  <Text px="2.5" py="1.5" fontSize={textPx(12)} color="fg.muted">
    {children}
  </Text>
);
