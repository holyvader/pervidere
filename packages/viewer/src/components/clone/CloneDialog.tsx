import { Box, Button, Flex, HStack, Input, Modal, ProgressBar, SearchInput, SegmentedControl, Select, Spinner, Stack, Text, textPx } from "@pervidere/design-system";
import { IconChevronRight, IconDownload, IconFolder, IconLock, IconParentDir, IconServer } from "@pervidere/design-system/icons";
import type { CloneRepo } from "@pervidere/schema";
import { type KeyboardEvent, type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { type FsListing, listDir } from "../../lib/api.ts";
import { cancelClone, privateCloneAddress, closeCloneDialog, cloneSource, cloneUrlOf, loadCloneRepos, repoKey, selectRepo, setPastedUrl, startCloneNow, updatedLabel, useClone, visibleRepos } from "../../lib/cloneRepo.ts";
import { openRequestPage } from "../../lib/openPage.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { cloneAreaMenuEntries, hostMenuEntries, repoMenuEntries } from "./cloneMenus.tsx";
import "./clone.css";

const tilde = (p: string) => p.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|\/root)(?=\/|$)/, "~");
const joinPath = (dir: string, name: string) => (dir.endsWith("/") || dir.endsWith("\\") ? dir + name : `${dir}${dir.includes("\\") && !dir.includes("/") ? "\\" : "/"}${name}`);
const openOnHost = (url: string) => void openRequestPage(url).catch(() => {});
const MISSING_HINT: Record<string, string> = { gh: "GitHub CLI (gh) isn't installed: brew install gh, then gh auth login", glab: "GitLab CLI (glab) isn't installed: brew install glab, then glab auth login" };

/**
 * Clone repository… (G2): pick one of your repositories on every host your gh / glab are logged in to
 * (or paste an address), choose where it goes, and clone it with progress; it then opens as a project.
 */
export function CloneDialog() {
  const open = useClone((s) => s.open);
  return open ? <CloneDialogBody /> : null;
}

function CloneDialogBody() {
  const listing = useClone((s) => s.listing);
  const loading = useClone((s) => s.loading);
  const error = useClone((s) => s.error);
  const query = useClone((s) => s.query);
  const host = useClone((s) => s.host);
  const selected = useClone((s) => s.selected);
  const source = useClone((s) => s.source);
  const url = useClone((s) => s.url);
  const parent = useClone((s) => s.parent);
  const folderName = useClone((s) => s.folderName);
  const protocol = useClone((s) => s.protocol);
  const job = useClone((s) => s.job);
  const [browsing, setBrowsing] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const repos = useMemo(() => visibleRepos(listing?.repos ?? [], host, query), [listing, host, query]);
  // signed-in hosts first (GitHub's, then GitLab's), the ones that need a sign-in after them
  const hosts = useMemo(() => [...(listing?.hosts ?? [])].sort((a, b) => Number(a.state !== "ok") - Number(b.state !== "ok")), [listing]);
  const running = job?.state === "running";
  const state = useClone.getState();
  const target = cloneSource({ ...state, source, url, selected, protocol, listing });
  const dest = parent.trim() && folderName.trim() ? joinPath(parent.trim(), folderName.trim()) : "";

  // what Clone would refuse (a folder that exists, a bad address): asked as you type, shown under the fields
  const [problem, setProblem] = useState<{ key: string; error?: string }>();
  const checkKey = `${source === "url" ? url.trim() : ""}\n${parent.trim()}\n${folderName.trim()}`;
  useEffect(() => {
    if (!parent.trim() || !folderName.trim() || (source === "url" && privateCloneAddress(url))) return;
    const t = setTimeout(() => {
      const q = new URLSearchParams({ parentDir: parent.trim(), folderName: folderName.trim(), ...(source === "url" && url.trim() ? { url: url.trim() } : {}) });
      fetch(`/api/clone/check?${q}`)
        .then((r) => r.json() as Promise<{ ok: boolean; error?: string }>)
        .then((r) => setProblem({ key: checkKey, error: r.ok ? undefined : r.error }))
        .catch(() => {});
    }, 250);
    return () => clearTimeout(t);
  }, [checkKey, parent, folderName, source, url]);
  const shownProblem = source === "url" && privateCloneAddress(url) ? "Remove credentials, query and fragment. Use SSH or your Git credential manager." : problem?.key === checkKey ? problem.error : undefined;
  const canClone = !!target && !!dest && !shownProblem && !running;

  // ↑ ↓ from the search box or a row move the selection; Enter clones it
  const move = (by: number | "first" | "last") => {
    if (!repos.length) return;
    const i = repos.findIndex((r) => repoKey(r) === selected);
    const to = by === "first" ? 0 : by === "last" ? repos.length - 1 : Math.max(0, Math.min(repos.length - 1, (i < 0 ? -1 : i) + by));
    selectRepo(repos[to]!);
    listRef.current?.querySelector<HTMLElement>(`[data-repo="${CSS.escape(repoKey(repos[to]!))}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const onListKeys = (e: KeyboardEvent) => {
    const k = e.key;
    if (k === "ArrowDown" || k === "ArrowUp" || k === "PageDown" || k === "PageUp") {
      e.preventDefault();
      move(k === "ArrowDown" ? 1 : k === "ArrowUp" ? -1 : k === "PageDown" ? 8 : -8);
    } else if ((k === "Home" || k === "End") && e.currentTarget !== searchRef.current) {
      e.preventDefault();
      move(k === "Home" ? "first" : "last");
    } else if (k === "Enter" && canClone) {
      e.preventDefault();
      void startCloneNow();
    }
  };

  const otherProtocol = (r: CloneRepo) => {
    const now = cloneUrlOf(r, hosts, protocol) === r.sshUrl ? "ssh" : "https";
    const other = now === "ssh" ? "https" : "ssh";
    if (other === "ssh" && !r.sshUrl) return undefined;
    return {
      label: `Clone with ${other === "ssh" ? "SSH" : "HTTPS"}`,
      run: () => {
        selectRepo(r);
        useClone.setState({ protocol: other });
        void startCloneNow();
      },
    };
  };
  const rowMenu = (e: ReactMouseEvent, r: CloneRepo) => {
    selectRepo(r);
    openMenu(e, () => repoMenuEntries(r, { clone: () => (selectRepo(r), void startCloneNow()), openOnHost, cloneWith: otherProtocol(r) }), r.fullPath);
  };
  const hostActions = (h?: string) => ({ showOnly: () => h && useClone.setState({ host: h }), showAll: () => useClone.setState({ host: "all" }), refresh: () => void loadCloneRepos(true), openOnHost });
  const areaMenu = (e: ReactMouseEvent | MouseEvent) =>
    openMenu(
      e,
      () =>
        cloneAreaMenuEntries(source, {
          refresh: () => void loadCloneRepos(true),
          pasteUrl: () => (useClone.setState({ source: "url" }), setTimeout(() => urlRef.current?.focus(), 0)),
          pickList: () => (useClone.setState({ source: "list" }), setTimeout(() => searchRef.current?.focus(), 0)),
          browse: () => setBrowsing(true),
          clone: canClone ? () => void startCloneNow() : undefined,
          destination: dest || undefined,
        }),
      "Clone repository",
    );

  const total = listing?.repos.length ?? 0;
  const notes = [...hosts.filter((h) => h.state !== "ok").map((h) => ({ key: h.host, text: `${h.host}: ${h.error ?? "not available"}` })), ...(listing?.missing ?? []).map((t) => ({ key: t, text: MISSING_HINT[t] ?? `${t} isn't installed` }))];
  const pickedProtocol = protocol ?? (selected ? hosts.find((h) => selected.startsWith(`${h.host}/`))?.protocol : undefined) ?? "https";

  return (
    <Modal
      open
      onOpenChange={(o) => !o && closeCloneDialog()}
      title="Clone repository"
      description={listing?.fake ? "Test data (fake gh / glab)" : "From your GitHub and GitLab sign-ins, or any address"}
      size="lg"
      initialFocusEl={source === "url" ? urlRef : searchRef}
      onContextMenu={areaMenu}
      footer={
        <Stack w="full" gap="2">
          {job && (
            <Box data-clone-progress="" data-state={job.state} onContextMenu={areaMenu}>
              <Flex justify="space-between" fontSize={textPx(12)} color={job.state === "error" ? "red.fg" : "fg.muted"} mb="1" gap="3">
                <Text truncate>{job.state === "error" ? job.error : job.state === "cancelled" ? "Cancelled: nothing was left behind" : `${job.phase}${job.percent !== undefined ? ` ${job.percent}%` : "…"}${job.detail ? ` · ${job.detail}` : ""}`}</Text>
                {job.state === "running" && <Text flexShrink={0}>{job.overall}%</Text>}
              </Flex>
              {job.state === "running" && <ProgressBar value={job.overall || null} label="Clone progress" />}
            </Box>
          )}
          <HStack w="full" gap="3">
            <Box flex="1" minW="0" fontSize={textPx(12)} color="fg.muted">
              {dest && (
                <>
                  Will clone into{" "}
                  <Text as="span" fontFamily="mono" color="fg" title={dest}>
                    {tilde(dest)}
                  </Text>
                </>
              )}
            </Box>
            {running ? (
              <Button variant="outline" onClick={cancelClone}>
                Cancel
              </Button>
            ) : (
              <Button variant="outline" onClick={closeCloneDialog}>
                Close
              </Button>
            )}
            <Button colorPalette="accent" onClick={() => void startCloneNow()} disabled={!canClone} data-clone-go="">
              {running ? <Spinner size="xs" mono /> : <IconDownload size={16} />}
              {running ? "Cloning…" : "Clone"}
            </Button>
          </HStack>
        </Stack>
      }
    >
      <Stack gap="3" className="pv-clone" onContextMenu={(e) => !(e.target as HTMLElement).closest("[data-menu], input") && areaMenu(e)}>
        <SegmentedControl
          value={source}
          label="Clone from"
          options={[
            { value: "list", label: `My repositories${total ? ` (${total})` : ""}` },
            { value: "url", label: "Paste URL" },
          ]}
          onValueChange={(v) => {
            useClone.setState({ source: v as "list" | "url" });
            setTimeout(() => (v === "url" ? urlRef : searchRef).current?.focus(), 0);
          }}
        />
        {source === "list" ? (
          <>
            <div className="pv-clone__hosts" role="radiogroup" aria-label="Host">
              <button type="button" role="radio" aria-checked={host === "all"} className="pv-clone__host" data-menu="" onClick={() => useClone.setState({ host: "all" })} onContextMenu={(e) => openMenu(e, () => hostMenuEntries(undefined, host, hostActions()), "All hosts")}>
                All <span className="pv-clone__count">{total}</span>
              </button>
              {hosts.map((h) => (
                <button
                  key={`${h.tool}:${h.host}`}
                  type="button"
                  role="radio"
                  aria-checked={host === h.host}
                  className="pv-clone__host"
                  data-state={h.state}
                  data-host={h.host}
                  data-menu=""
                  title={h.state === "ok" ? `${h.provider === "github" ? "GitHub" : "GitLab"} · ${h.account ? `signed in as ${h.account}` : "signed in"} · clones over ${h.protocol.toUpperCase()}${h.truncated ? " · the first 1,000 (search asks the host)" : ""}` : h.error}
                  onClick={() => useClone.setState({ host: h.host })}
                  onContextMenu={(e) => openMenu(e, () => hostMenuEntries(h, host, hostActions(h.host)), h.host)}
                >
                  {h.state === "ok" ? <IconServer size={12} /> : <IconLock size={12} />}
                  {h.host}
                  {h.state === "ok" ? <span className="pv-clone__count">{h.count ?? 0}</span> : <span className="pv-clone__count">{h.state === "signed-out" ? "signed out" : "error"}</span>}
                </button>
              ))}
              {loading && <Spinner size="xs" />}
            </div>
            {notes.length > 0 && (
              <div className="pv-clone__notes">
                {notes.map((n) => (
                  <div key={n.key} className="pv-clone__note" data-menu="" tabIndex={0} onContextMenu={(e) => openMenu(e, () => hostMenuEntries(hosts.find((h) => h.host === n.key), host, hostActions(n.key)), n.key)}>
                    {n.text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={i} className="pv-clone__cmd">{part}</code> : part))}
                  </div>
                ))}
              </div>
            )}
            <SearchInput ref={searchRef} size="sm" value={query} onValueChange={(v) => useClone.setState({ query: v })} placeholder="Search by name, path or description" aria-label="Search repositories" onKeyDown={onListKeys} data-clone-search="" />
            <div className="pv-clone__list" ref={listRef} role="listbox" aria-label="Repositories" onKeyDown={onListKeys}>
              {error && <div className="pv-clone__empty">Couldn&apos;t list repositories: {error}</div>}
              {!error && listing && !repos.length && <div className="pv-clone__empty">{total ? "Nothing matches." : "No repositories: sign in with gh or glab, or paste a URL."}</div>}
              {!listing && loading && <div className="pv-clone__empty">Asking your hosts…</div>}
              {repos.map((r) => {
                const key = repoKey(r);
                const on = key === selected;
                return (
                  <div
                    key={key}
                    role="option"
                    aria-selected={on}
                    tabIndex={on || (!selected && r === repos[0]) ? 0 : -1}
                    className="pv-clone__row"
                    data-repo={key}
                    data-menu=""
                    onClick={() => selectRepo(r)}
                    onDoubleClick={() => (selectRepo(r), void startCloneNow())}
                    onContextMenu={(e) => rowMenu(e, r)}
                  >
                    <div className="pv-clone__l1">
                      <span className="pv-clone__name">{r.name}</span>
                      <span className="pv-clone__path">{r.fullPath}</span>
                      {r.visibility !== "public" && <span className="pv-clone__badge">{r.visibility === "private" ? "Private" : "Internal"}</span>}
                      {r.archived && <span className="pv-clone__badge">Archived</span>}
                      {r.fork && <span className="pv-clone__badge">Fork</span>}
                      <span className="pv-clone__when">{updatedLabel(r.updatedAt)}</span>
                    </div>
                    <div className="pv-clone__l2">
                      {host === "all" && <span className="pv-clone__on">{r.host}</span>}
                      {r.description && <span className="pv-clone__desc">{r.description}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <Box>
            <Text fontSize={textPx(12)} fontWeight="medium" color="fg.muted" mb="1">
              Repository URL
            </Text>
            <Input ref={urlRef} size="sm" fontFamily="mono" value={url} onChange={(e) => setPastedUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && canClone && void startCloneNow()} placeholder="https://github.com/owner/repo.git  or  git@gitlab.example.com:group/repo.git" aria-label="Repository URL" data-clone-url="" />
            {/^(http|git):\/\//i.test(url.trim()) && <div role="alert">This connection is unencrypted. Prefer HTTPS or SSH.</div>}
          </Box>
        )}

        <Flex gap="3" align="flex-end">
          <Box flex="2" minW="0">
            <Text fontSize={textPx(12)} fontWeight="medium" color="fg.muted" mb="1">
              Clone into
            </Text>
            <HStack gap="2">
              <Input size="sm" fontFamily="mono" value={parent} onChange={(e) => useClone.setState({ parent: e.target.value })} aria-label="Clone into folder" data-clone-parent="" />
              <Button size="sm" variant="outline" onClick={() => setBrowsing((b) => !b)} data-clone-browse="">
                Browse…
              </Button>
            </HStack>
          </Box>
          <Box flex="1" minW="0">
            <Text fontSize={textPx(12)} fontWeight="medium" color="fg.muted" mb="1">
              Folder name
            </Text>
            <Input size="sm" fontFamily="mono" value={folderName} onChange={(e) => useClone.setState({ folderName: e.target.value, nameTouched: true })} aria-label="Folder name" data-clone-name="" />
          </Box>
          {source === "list" && (
            <Box flexShrink={0}>
              <Select size="sm" width="96px" label="Protocol" value={pickedProtocol} onValueChange={(v) => useClone.setState({ protocol: v as "https" | "ssh" })} options={[{ value: "https", label: "HTTPS" }, { value: "ssh", label: "SSH" }]} />
            </Box>
          )}
        </Flex>
        {browsing && (
          <FolderChooser
            start={parent}
            onPick={(dir) => {
              useClone.setState({ parent: dir });
              setBrowsing(false);
            }}
            onClose={() => setBrowsing(false)}
          />
        )}
        {shownProblem && (
          <Text fontSize={textPx(12)} color="red.fg" data-clone-problem="">
            {shownProblem}
          </Text>
        )}
      </Stack>
    </Modal>
  );
}

/** The folder picker's listing (GET /api/fs, as Open folder uses) in the dialog: folders only, then "Use this folder". */
export function FolderChooser({ start, onPick, onClose, use = "Clone into this folder" }: { start: string; onPick: (dir: string) => void; onClose: () => void; use?: string }) {
  const [listing, setListing] = useState<FsListing>();
  const [err, setErr] = useState<string>();
  const go = (dir?: string) =>
    listDir(dir)
      .then((l) => (setListing(l), setErr(undefined)))
      .catch((e: Error) => setErr(e.message));
  useEffect(() => {
    listDir(start || undefined)
      .catch(() => listDir())
      .then(setListing)
      .catch((e: Error) => setErr(e.message));
  }, [start]);
  const folderMenu = (e: ReactMouseEvent, dir: string) =>
    openMenu(
      e,
      [
        { type: "item", value: "open", label: "Open", onSelect: () => void go(dir) },
        { type: "item", value: "use", label: use, onSelect: () => onPick(dir) },
      ],
      tilde(dir),
    );
  return (
    <div className="pv-clone__chooser" data-clone-chooser="">
      <Flex align="center" gap="2" px="2" py="1.5" borderBottomWidth="1px" borderColor="border" bg="bg.subtle">
        <Text flex="1" minW="0" truncate fontFamily="mono" fontSize={textPx(12)} title={listing?.path}>
          {listing ? tilde(listing.path) : "…"}
        </Text>
        <Button size="2xs" colorPalette="accent" disabled={!listing} onClick={() => listing && onPick(listing.path)}>
          Use this folder
        </Button>
        <Button size="2xs" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </Flex>
      <div className="pv-clone__dirs">
        {err && <div className="pv-clone__empty">{err}</div>}
        {listing?.parent && (
          <button type="button" className="pv-clone__dir" data-menu="" onClick={() => void go(listing.parent!)} onContextMenu={(e) => folderMenu(e, listing.parent!)}>
            <IconParentDir size={13} /> ..
          </button>
        )}
        {listing?.entries
          .filter((x) => x.kind === "dir")
          .map((x) => (
            <button key={x.path} type="button" className="pv-clone__dir" data-menu="" onClick={() => void go(x.path)} onContextMenu={(e) => folderMenu(e, x.path)}>
              <IconFolder size={13} /> {x.name}
              <IconChevronRight size={12} />
            </button>
          ))}
      </div>
    </div>
  );
}
