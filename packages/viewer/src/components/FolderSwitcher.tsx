import { Box, chakra, Flex, Kbd, type MenuEntry, Popover, Text } from "@pervidere/design-system";
import { menuHooks } from "../lib/menuHooks.ts";
import { IconChevronDown, IconBranch, IconDownload, IconFolder, IconFolderOpen, IconRescan, IconSearch, IconSettings, IconWorktree } from "@pervidere/design-system/icons";
import { diffRequestOf, read } from "../lib/projects.ts";
import { useOpenProjects, workspaceLabels } from "../lib/openProjects.ts";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import type { SnapshotList } from "../lib/api.ts";
import { expandHome, looksLikePath, scannedFolders } from "../lib/folders.ts";
import { projectName } from "../lib/paths.ts";
import { useLabels } from "../lib/projectLabels.ts";
import { filterModel, knownFolders, type PanelGroup, panelModel, type PanelRow, reachable, startOf, toggleGroup, useProjectsPanel } from "../lib/projectsPanel.ts";
import { openCloneDialog } from "../lib/cloneRepo.ts";
import { useBranchRequestsOf } from "../lib/branchRequests.ts";
import { useExplorer } from "../store.ts";
import { isComparison } from "../lib/diff.ts";
import { pathCopySubmenu, revealEntries } from "./menus/fileMenu.tsx";
import { openMenu } from "../lib/menuHost.ts";
import { countNodes } from "../graph/packages.ts";
import { askTrust, useTrust } from "../lib/workspaceTrust.ts";
import { groups as menuGroups, later } from "./menus/menuParts.ts";
import { projectMenuEntries } from "./menus/projectMenu.tsx";
import { groupActions, newWorktree, rowActions, usePanelContext } from "./projects/panelRows.ts";
import { readAgain, refreshNow } from "./projects/projectActions.ts";
import { GroupHeader, type Picked, Row } from "./projects/ProjectsPanel.tsx";
import { groupMenuEntries, type RowMenuActions, switcherMenuEntries } from "./projects/projectsMenus.tsx";

const MOD = typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.platform) ? "⌘" : "Ctrl+";

export interface FolderSwitcherProps {
  list?: SnapshotList;
  /** Opens a folder or file right away, with the remembered settings (a pasted path). */
  onScanPath: (path: string) => void;
  /** The open dialog: browse for a folder. */
  onBrowse: () => void;
  /** Manage projects: remove the ones no longer needed. */
  onManage: () => void;
}

/**
 * The project on screen, in the top bar, like an editor's project switcher. Opens (click or ⌘O) the
 * Projects panel's list with a search over it (SwitcherList): pick a project or a worktree to switch
 * to it, paste a path and press Enter to open it, read the current one again, browse, or manage projects.
 */
export function FolderSwitcher({ list, onScanPath, onBrowse, onManage }: FolderSwitcherProps) {
  const snapshot = useExplorer((s) => s.snapshot);
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // ⌘O / Ctrl+O from anywhere (instead of the browser's "open file")
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    // the menu bar's File → Switch Project… (lib/appMenu.ts)
    menuHooks.folderSwitcher = () => setOpen(true);
    return () => {
      window.removeEventListener("keydown", onKey);
      menuHooks.folderSwitcher = undefined;
    };
  }, []);

  const close = () => setOpen(false);
  // what opens a dialog waits until the list is gone: giving the focus back would close the dialog again
  const next = useRef<() => void>(undefined);
  const leave = (then: () => void) => {
    next.current = then;
    close();
  };
  const onClosed = () => {
    const then = next.current;
    next.current = undefined;
    then?.();
  };
  const labelFor = useLabels();
  const currentDir = snapshot?.rootDir;

  // a thread's copy shows its project and title (the Projects panel lists every open one)
  const ws = currentDir ? workspaceLabels.of(currentDir) : undefined;
  const name = currentDir ? (ws ? ws.title : labelFor(currentDir)) : undefined;
  const refresh = () => {
    if (!currentDir) return;
    close();
    // the view on screen, read again in the background: a comparison compared again
    if (isComparison(snapshot) && snapshot?.diff) void read(currentDir, { diff: diffRequestOf(snapshot.diff) }, true);
    else void read(currentDir, { latest: snapshot?.commit?.ref }, true);
  };
  const trigger = (
    <Flex
      as="button"
      align="center"
      gap="1.5"
      h="26px"
      maxW="240px"
      minW="0"
      flexShrink={0}
      px="2"
      rounded="l2"
      cursor="pointer"
      fontSize="body"
      _hover={{ bg: "bg.muted" }}
      aria-haspopup="dialog"
      onContextMenu={(e) =>
        openMenu(
          e,
          currentDir
            ? projectMenuEntries(currentDir, { navigate: [{ type: "item", value: "switch", label: "Switch folder…", hint: `${MOD}O`, onSelect: () => setOpen(true) }], own: projectFacts(currentDir) })
            : menuGroups([{ type: "item", value: "switch", label: "Switch folder…", hint: `${MOD}O`, onSelect: () => setOpen(true) }]),
          name,
        )
      }
      aria-label={currentDir ? `Folder: ${currentDir}. Switch folder (${MOD}O)` : `Open a folder (${MOD}O)`}
      title={currentDir ? `${currentDir}\nSwitch folder (${MOD}O)` : `Open a folder (${MOD}O)`}
    >
      <Box color="fg.subtle" display="inline-flex" flexShrink={0}>
        {ws ? <IconBranch size={15} /> : <IconFolder size={15} />}
      </Box>
      {name ? (
        <>
          {ws && (
            <Text as="span" color="fg.subtle" truncate minW="0" flexShrink={1000}>
              {ws.project} ›
            </Text>
          )}
          <Text as="span" fontWeight="semibold" truncate minW="0">
            {name}
          </Text>
        </>
      ) : (
        <Text as="span" flex="1" minW="0" truncate textAlign="start" color="fg.subtle">
          Open a folder to explore…
        </Text>
      )}
      <Box color="fg.subtle" display="inline-flex" flexShrink={0}>
        <IconChevronDown size={13} />
      </Box>
    </Flex>
  );

  return (
    <Popover open={open} onOpenChange={setOpen} onClosed={onClosed} trigger={trigger} label="Switch folder" placement="bottom-start" gutter={6} width="520px" initialFocusEl={inputRef}>
      <SwitcherList list={list} inputRef={inputRef} close={close} leave={leave} onRefresh={currentDir ? refresh : undefined} onScanPath={onScanPath} onBrowse={onBrowse} onManage={onManage} />
    </Popover>
  );
}

/** What the status bar no longer repeats (LOOK-R33): whether the project is trusted, and what was read of it. */
export function projectFacts(root: string): MenuEntry[] {
  const { snapshot } = useExplorer.getState();
  if (!snapshot || snapshot.rootDir !== root) return [];
  const { stats } = snapshot;
  return [
    { type: "item", value: "trust", label: "Project trust…", hint: useTrust.getState().trusted[root] ? "trusted" : "restricted", onSelect: later(() => void askTrust(root, "review")) },
    ...(stats ? [{ type: "item" as const, value: "read", label: `${stats.files.toLocaleString()} files, ${countNodes(snapshot.nodes).toLocaleString()} elements`, disabled: true, onSelect: () => {} }] : []),
  ];
}

type Item = { key: string; run: () => void };
const itemId = (key: string) => `pv-switch-${key}`;

/**
 * What the switcher shows: the Projects panel's own rows (repositories with their worktrees, folders
 * without git), folded as they are there; a search looks into the folded ones too. ↑ ↓ and Enter
 * work from the search field, starting at the project shown before this one.
 */
function SwitcherList({ list, inputRef, close, leave, onRefresh, onScanPath, onBrowse, onManage }: FolderSwitcherProps & { inputRef: RefObject<HTMLInputElement | null>; close: () => void; /** Closes the list, then does it. */ leave: (then: () => void) => void; onRefresh?: () => void }) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string>();
  const read = useProjectsPanel((s) => s.list);
  const collapsed = useProjectsPanel((s) => s.collapsed);
  const mru = useOpenProjects((s) => s.mru);
  const order = useOpenProjects((s) => s.order);
  const ctx = usePanelContext();
  const folders = useMemo(() => scannedFolders(list), [list]);
  // not read yet, or git can't be asked: the folders alone
  const model = useMemo(() => panelModel(read ?? { repos: [], folders: knownFolders(list, order).map((path) => ({ path })) }, ctx), [read, list, order, ctx]);
  useEffect(() => refreshNow(), []);

  const q = query.trim();
  const asPath = looksLikePath(query) ? expandHome(query, folders.map((f) => f.dir)) : undefined;
  const shown = useMemo(() => filterModel(model, asPath ?? q, "all"), [model, asPath, q]);
  const isFolded = (g: PanelGroup) => !!collapsed[g.key] && !q;
  useBranchRequestsOf(model.groups.filter((g) => g.remoteUrl && !collapsed[g.key]).map((g) => ({ remote: g.remoteUrl!, dir: g.path })));

  // what opens a place or a dialog leaves the list first
  const actionsOf = (g: PanelGroup | undefined, r: PanelRow): RowMenuActions => {
    const a = rowActions(g, r);
    const leaving = <A extends unknown[]>(f: (...args: A) => void) => (...args: A) => leave(() => f(...args));
    return { ...a, open: () => (close(), a.open()), close: leaving(a.close), ticket: leaving(a.ticket), thread: leaving(a.thread), newWorktree: leaving(a.newWorktree), remove: leaving(a.remove), attach: leaving(a.attach), output: leaving(a.output!), terminal: leaving(a.terminal!) };
  };

  // a new worktree is of the repository on screen; a folder without git has none
  const repo = model.groups.find((g) => g.rows.some((r) => r.state === "screen"));

  // everything ↑ / ↓ / Enter reach, in order (a repository's header only while folded: Enter unfolds it)
  const foot: Item[] = [
    ...(onRefresh ? [{ key: "refresh", run: onRefresh }] : []),
    ...(repo ? [{ key: "worktree", run: () => leave(() => newWorktree(repo.path)) }] : []),
    { key: "clone", run: () => leave(() => openCloneDialog()) },
    { key: "browse", run: () => leave(onBrowse) },
    { key: "manage", run: () => leave(onManage) },
  ];
  const items: Item[] = [
    ...(asPath ? [{ key: "path", run: () => (close(), onScanPath(asPath)) }] : []),
    ...reachable(shown, isFolded).map(({ key, group, row }) => ({ key, run: () => (row ? actionsOf(group, row).open() : toggleGroup(key, false)) })),
    ...foot,
  ];
  const has = (key: string | undefined) => !!key && items.some((i) => i.key === key);
  const first = startOf(items.map((i) => i.key), !!q, mru, ctx.onScreen);
  const activeKey = has(picked) ? picked! : first;
  const run = (key: string) => items.find((i) => i.key === key)?.run();
  const at = (key: string): Picked => ({ id: itemId(key), on: key === activeKey, onHover: () => setPicked(key) });
  const step = (by: number) => {
    const to = items[(items.findIndex((i) => i.key === activeKey) + by + items.length) % items.length]!.key;
    setPicked(to);
    document.getElementById(itemId(to))?.scrollIntoView({ block: "nearest" });
  };

  const keys = model.groups.map((g) => g.key);
  const areaMenu = (e: React.MouseEvent) =>
    openMenu(
      e,
      switcherMenuEntries({ newWorktree: repo && (() => run("worktree")), cloneRepo: () => run("clone"), browse: () => run("browse"), manage: () => run("manage"), refresh: readAgain, collapseAll: () => keys.forEach((k) => toggleGroup(k, true)), expandAll: () => keys.forEach((k) => toggleGroup(k, false)) }),
      "Projects",
    );
  const none = !shown.groups.length && !shown.folders.length;
  return (
    <>
      <Flex align="center" gap="2" px="3" h="44px" flexShrink={0} borderBottomWidth="1px" borderColor="border" color="fg.subtle">
        <IconSearch size={15} />
        <chakra.input
          ref={inputRef}
          flex="1"
          minW="0"
          bg="transparent"
          outline="none"
          color="fg"
          fontSize="body"
          placeholder={folders.length ? "Find a project, branch or ticket, or paste a path…" : "Paste a folder path…"}
          aria-label="Find a project, or paste a path"
          aria-activedescendant={itemId(activeKey)}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPicked(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              step(e.key === "ArrowDown" ? 1 : -1);
            } else if (e.key === "Enter") {
              e.preventDefault();
              run(activeKey);
            }
          }}
        />
      </Flex>
      {asPath && (
        <Section>
          <ActionRow at={at("path")} run={() => run("path")} icon={<IconRescan size={14} />} name={`Open ${projectName(asPath)}`} path={asPath} meta={<Kbd size="sm">Enter</Kbd>} />
        </Section>
      )}
      <Box overflowY="auto" maxH="min(56vh, 480px)" py="1" fontSize="body" role="tree" aria-label="Projects and worktrees" data-switcher-list="" onContextMenu={areaMenu} /* the search field keeps the keys */ onMouseDown={(e) => e.preventDefault()} _notFirst={{ borderTopWidth: "1px", borderColor: "border" }}>
        {shown.groups.map((g) => (
          <div key={g.key} role="group" aria-label={g.title}>
            <GroupHeader g={g} collapsed={isFolded(g)} picked={isFolded(g) ? at(g.key) : { ...at(g.key), on: false, onHover: () => {} }} onMenu={(e) => openMenu(e, () => switcherGroupMenu(g, isFolded(g), close, leave), g.title)} />
            {!isFolded(g) && g.rows.map((r) => <Row key={r.dir} row={r} nested={r.kind === "parallel"} actions={actionsOf(g, r)} project={g.title} remote={g.remoteUrl} picked={at(r.dir)} />)}
            {!isFolded(g) && g.more ? <div className="pv-proj__note">{g.more} more worktrees aren't listed</div> : null}
          </div>
        ))}
        {shown.folders.length > 0 && (
          <div role="group" aria-label={read ? "Folders without git" : "Folders"}>
            {read && <div className="pv-proj__section">Folders without git</div>}
            {shown.folders.map((r) => (
              <Row key={r.dir} row={r} actions={actionsOf(undefined, r)} picked={at(r.dir)} />
            ))}
          </div>
        )}
        {none && !asPath && <div className="pv-proj__note">{q ? `Nothing matches “${q}”. Paste a full path to open another folder.` : "No projects yet."}</div>}
      </Box>
      <Section>
        {onRefresh && ctx.onScreen && <ActionRow at={at("refresh")} run={() => run("refresh")} icon={<IconRescan size={14} />} name="Refresh" hint="read the project on screen again" />}
        {repo && <ActionRow at={at("worktree")} run={() => run("worktree")} icon={<IconWorktree size={14} />} name="New worktree…" hint={`of ${repo.title}`} />}
        <ActionRow at={at("clone")} run={() => run("clone")} icon={<IconDownload size={14} />} name="Clone repository…" />
        <ActionRow at={at("browse")} run={() => run("browse")} icon={<IconFolderOpen size={14} />} name="Browse for a folder…" />
        <ActionRow at={at("manage")} run={() => run("manage")} icon={<IconSettings size={14} />} name="Manage projects…" hint="remove the ones you no longer need" />
      </Section>
    </>
  );
}

/** A repository header's menu here: what opens a place or a dialog leaves the list first. */
function switcherGroupMenu(g: PanelGroup, folded: boolean, close: () => void, leave: (then: () => void) => void): MenuEntry[] {
  const a = groupActions(g);
  return groupMenuEntries(g, folded, { ...a, open: () => (close(), a.open()), newWorktree: () => leave(a.newWorktree) });
}

function Section({ children }: { children: ReactNode }) {
  return (
    <Box p="1.5" flexShrink={0} fontSize="body" _notFirst={{ borderTopWidth: "1px", borderColor: "border" }}>
      {children}
    </Box>
  );
}

/** A row that isn't a project: open the pasted path, refresh, new worktree, clone, browse, manage. */
function ActionRow({ at, run, icon, name, path, hint, meta }: { at: Picked; run: () => void; icon: ReactNode; name: string; path?: string; hint?: string; meta?: ReactNode }) {
  return (
    <Flex
      as="button"
      id={at.id}
      w="full"
      align="center"
      gap="2.5"
      px="2"
      py="1"
      rounded="l2"
      cursor="pointer"
      bg={at.on ? "bg.muted" : undefined}
      tabIndex={-1}
      onMouseMove={() => !at.on && at.onHover()}
      onClick={run}
      title={path}
      onContextMenu={(e: React.MouseEvent) => openMenu(e, menuGroups([{ type: "item", value: "open", label: name, onSelect: run }], path ? [pathCopySubmenu(path, { root: path }), ...revealEntries(path, path)] : []), path ? name : undefined)}
    >
      <Box as="span" display="inline-flex" color="fg.subtle" flexShrink={0}>
        {icon}
      </Box>
      <Box flex="1" minW="0" textAlign="start">
        <Flex gap="1.5" whiteSpace="nowrap">
          <Text as="span" truncate>
            {name}
          </Text>
          {hint && (
            <Text as="span" color="fg.subtle" truncate>
              {hint}
            </Text>
          )}
        </Flex>
        {path && (
          <Text fontFamily="mono" fontSize="note" color="fg.subtle" truncate>
            {path}
          </Text>
        )}
      </Box>
      {meta}
    </Flex>
  );
}
