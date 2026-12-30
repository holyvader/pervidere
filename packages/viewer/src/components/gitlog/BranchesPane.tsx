import { ActionIconButton, PANEL_STRIP, Panel, FilterField, FilterRow } from "@pervidere/design-system";
import { IconBranch, IconChevronDown, IconChevronLeft, IconChevronRight, IconGitGraph, IconStar, IconTag } from "@pervidere/design-system/icons";
import type { GitRefBranch } from "@pervidere/schema";
import { type KeyboardEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { FAVORITES_KEY, goToCommit, loadFlow, setFilters, useGitLog } from "../../lib/gitLog.ts";
import { showBranchChanges } from "../../lib/gitLogActions.ts";
import { dayMonth, shortSha } from "../../lib/gitLogModel.ts";
import { branchAria, branchTip, counters, flowWords, groupKeys, treeRows, type TreeRow } from "../../lib/gitBranchesTree.ts";
import { readSetting, writeSetting } from "../../lib/settings.ts";
import { useRowHeight, useWindow } from "../../lib/useWindow.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { branchesEmptyMenu, branchMenu, groupMenu, headRowMenu, panelHooks, sashMenu, shaLinkMenu, showAllRowMenu, stripMenu, tagMenu } from "./gitLogMenus.tsx";
import { RequestChip } from "./RefChips.tsx";
import { BRANCHES_DEFAULT_W, BRANCHES_MIN_W } from "./gitLogView.ts";

/*
 * The Branches pane (spec F6): HEAD, Favorites, Local, Remote, Tags as a windowed tree with a filter
 * field; counters against the upstream (↑ ↓, gone) and the base (+a −b, merged); request chips. A
 * click filters the log to the branch (HEAD: all), double-click / Enter shows what changed on it,
 * Space filters, ★ keeps it in Favorites. The selected branch's flow (where it branched, which
 * commit merged it: A20) shows under the tree.
 */

const DEFAULT_W = BRANCHES_DEFAULT_W;
const CLOSED_KEY = (dir: string) => `pervidere.gitLog.closedGroups:${dir}`;

/**
 * The pane's width, its sash's reach and whether it's open come from the panel body (GitPanel's
 * `Panes`, `fitPanes`): it and the Commit pane give way to each other so the log keeps its room.
 * < 900 px it is the strip (`forced`, not written down); 900–1099 collapsed unless opened (D3).
 */
export function BranchesPane({ width, max, setW, open, forced, setOpenSetting }: { width: number; max: number; setW: (w: number) => void; open: boolean; forced: boolean; setOpenSetting: (o: boolean) => void }) {
  const [jumpTo, setJumpTo] = useState<string>();
  // favourites and folded groups are per repository: a new tree for each
  const dir = useGitLog((s) => s.dir);
  const openAt = (group?: string) => {
    setOpenSetting(true);
    setJumpTo(group);
  };
  return (
    <div
      style={{ display: "flex", height: "100%", flexShrink: 0 }}
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest?.("[role=separator]")) openMenu(e, sashMenu({ reset: () => setW(DEFAULT_W), collapse: () => setOpenSetting(false) }));
      }}
    >
      <Panel
        resize={{ width, onWidthChange: setW, min: BRANCHES_MIN_W, max, defaultWidth: DEFAULT_W, side: "left" }}
        collapse={{
          collapsed: !open,
          width: PANEL_STRIP,
          strip: (
            <div
              className="pv-gitlog__strip"
              data-branches-strip=""
              data-openable={forced ? undefined : ""}
              // the whole strip opens the pane, as a tool window's stripe does (test report m7)
              onClick={(e) => !forced && !(e.target as HTMLElement).closest("button") && openAt()}
              onContextMenu={(e) => openMenu(e, stripMenu({ open: () => openAt(), reset: () => (setW(DEFAULT_W), openAt()) }))}>
              <ActionIconButton label="Open the Branches pane" icon={<IconChevronRight />} size="2xs" color="fg.subtle" data-menu="" disabled={forced} onClick={() => openAt()} />
              <ActionIconButton label="HEAD" icon={<IconGitGraph />} size="2xs" color="fg.subtle" disabled={forced} onClick={() => openAt("head")} />
              <ActionIconButton label="Favorites" icon={<IconStar />} size="2xs" color="fg.subtle" disabled={forced} onClick={() => openAt("favourites")} />
              <ActionIconButton label="Local branches" icon={<IconBranch />} size="2xs" color="fg.subtle" disabled={forced} onClick={() => openAt("local")} />
              <ActionIconButton label="Remote branches" icon={<IconBranch />} size="2xs" color="fg.subtle" disabled={forced} onClick={() => openAt("remote")} />
              <ActionIconButton label="Tags" icon={<IconTag />} size="2xs" color="fg.subtle" disabled={forced} onClick={() => openAt("tags")} />
            </div>
          ),
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", height: "100%", position: "relative" }}>
          <div style={{ position: "absolute", right: 4, top: 8, zIndex: 2 }}>
            <ActionIconButton label="Collapse the Branches pane" icon={<IconChevronLeft />} size="2xs" color="fg.subtle" onClick={() => setOpenSetting(false)} />
          </div>
          <BranchTree key={dir ?? ""} jumpTo={jumpTo} onJumped={() => setJumpTo(undefined)} />
        </div>
      </Panel>
    </div>
  );
}

function BranchTree({ jumpTo, onJumped }: { jumpTo?: string; onJumped: () => void }) {
  const refs = useGitLog((s) => s.refs);
  const dir = useGitLog((s) => s.dir);
  const requests = useGitLog((s) => s.requests?.requests);
  const filterRefs = useGitLog((s) => s.filters.refs);
  const flows = useGitLog((s) => s.flow);
  const [text, setText] = useState("");
  const [favourites, setFavourites] = useState<string[]>(() => (dir ? readSetting<string[]>(FAVORITES_KEY(dir), []) : []));
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set(dir ? readSetting<string[]>(CLOSED_KEY(dir), []) : []));
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(new Set());
  const [cursor, setCursor] = useState(0);
  const tree = useRef<HTMLDivElement>(null);
  const rowH = useRowHeight();
  const rows = useMemo(() => (refs ? treeRows(refs, { favourites, requests, filter: text, closed, showAll }) : []), [refs, favourites, requests, text, closed, showAll]);
  const win = useWindow(tree, rows.length, rowH, 10);
  const base = refs?.base;
  // the tree's selection is the Branch filter's single ref (they always agree, F6.3)
  const selectedRef = filterRefs.length === 1 ? filterRefs[0] : filterRefs.length === 0 ? "head" : undefined;
  const selectedBranch = rows.find((r): r is Extract<TreeRow, { kind: "branch" }> => r.kind === "branch" && r.key === selectedRef)?.branch;
  useEffect(() => {
    if (selectedBranch) void loadFlow(selectedBranch.ref);
  }, [selectedBranch]);
  // the strip's icons open the pane at a group
  useEffect(() => {
    if (!jumpTo || !tree.current) return;
    const i = rows.findIndex((r) => r.key === jumpTo);
    if (i >= 0) tree.current.scrollTop = i * rowH;
    tree.current.focus();
    onJumped();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpTo]);

  const saveClosed = (next: ReadonlySet<string>) => {
    setClosed(next);
    if (dir) writeSetting(CLOSED_KEY(dir), next.size ? [...next] : undefined);
  };
  const toggleGroup = (key: string) => saveClosed(closed.has(key) ? new Set([...closed].filter((k) => k !== key)) : new Set([...closed, key]));
  const expandAll = () => saveClosed(new Set());
  const collapseAll = () => refs && saveClosed(new Set(groupKeys(treeRows(refs, { favourites, requests }))));
  const toggleFavourite = (ref: string) => {
    const next = favourites.includes(ref) ? favourites.filter((r) => r !== ref) : [...favourites, ref];
    setFavourites(next);
    if (dir) writeSetting(FAVORITES_KEY(dir), next.length ? next : undefined);
  };
  const pickRow = (r: TreeRow) => {
    if (r.kind === "head") setFilters({ refs: [] });
    else if (r.kind === "branch") setFilters({ refs: [r.key] });
    else if (r.kind === "tag") setFilters({ refs: [r.key] });
    else if (r.kind === "group") toggleGroup(r.key);
    else if (r.kind === "more") setShowAll(new Set([...showAll, r.group]));
  };
  const flowOf = (b: GitRefBranch) => flows[b.ref];
  const menuFor = (r: TreeRow) => {
    if (r.kind === "head") return headRowMenu();
    if (r.kind === "branch") {
      const f = flowOf(r.branch);
      return branchMenu(r.branch, { favourite: { on: r.favourite, toggle: () => toggleFavourite(r.key) }, flow: { fork: f?.forkPoint?.sha, merge: f?.mergedBy?.sha } });
    }
    if (r.kind === "tag") return tagMenu(r.tag);
    if (r.kind === "group") return groupMenu({ expandAll, collapseAll });
    return showAllRowMenu({ showAll: () => setShowAll(new Set([...showAll, r.group])), collapse: () => toggleGroup(r.group) });
  };
  const onRowMenu = (e: MouseEvent, i: number) => {
    setCursor(i);
    openMenu(e, menuFor(rows[i]!));
  };
  // ⇧F10 on the tree: the cursor row's menu at its rect
  const onTreeMenu = (e: MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).hasAttribute("data-empty")) return;
    const r = rows[cursor];
    if (e.target === e.currentTarget && r) {
      const rect = document.getElementById(`pv-glb-${cursor}`)?.getBoundingClientRect();
      e.preventDefault();
      e.stopPropagation();
      return openMenu(new globalThis.MouseEvent("contextmenu", { clientX: rect ? rect.left + 24 : e.clientX, clientY: rect ? rect.top + rect.height / 2 : e.clientY }), menuFor(r));
    }
    openMenu(e, branchesEmptyMenu(text ? () => setText("") : undefined));
  };
  const reveal = (i: number) => {
    const el = tree.current;
    if (!el) return;
    if (i * rowH < el.scrollTop) el.scrollTop = i * rowH;
    else if ((i + 1) * rowH > el.scrollTop + el.clientHeight) el.scrollTop = (i + 1) * rowH - el.clientHeight;
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const r = rows[cursor];
    const stop = () => (e.preventDefault(), e.stopPropagation());
    const move = (i: number) => {
      const n = Math.max(0, Math.min(rows.length - 1, i));
      setCursor(n);
      reveal(n);
    };
    if (e.key === "ArrowDown") return stop(), move(cursor + 1);
    if (e.key === "ArrowUp") return stop(), move(cursor - 1);
    if (e.key === "Home") return stop(), move(0);
    if (e.key === "End") return stop(), move(rows.length - 1);
    if (!r) return;
    if (e.key === "ArrowRight" && r.kind === "group" && !r.open) return stop(), toggleGroup(r.key);
    if (e.key === "ArrowLeft" && r.kind === "group" && r.open) return stop(), toggleGroup(r.key);
    if (e.key === "ArrowLeft" && r.depth > 0) {
      stop();
      for (let k = cursor - 1; k >= 0; k--) if (rows[k]!.kind === "group" && rows[k]!.depth < r.depth) return move(k);
      return;
    }
    if (e.key === " ") return stop(), pickRow(r);
    if (e.key === "Enter") {
      stop();
      if (r.kind === "branch") return showBranchChanges(r.branch);
      return pickRow(r);
    }
  };

  // what the branch filter shows: revealed in the tree (a ref pill's "Reveal in the Branches pane")
  useEffect(() => {
    panelHooks.revealBranch = (ref: string) => {
      const i = rows.findIndex((r) => r.key === ref);
      if (i < 0) return;
      setCursor(i);
      reveal(i);
      tree.current?.focus();
    };
    return () => void (panelHooks.revealBranch = undefined);
  });

  const noMatch = !!text && rows.length <= 1;
  const flow = selectedBranch ? flowOf(selectedBranch) : undefined;
  return (
    <>
      <FilterRow className="pv-gitlog__bfilter">
        <FilterField value={text} placeholder="Find a branch" label="Filter branches and tags" onValueChange={setText} onKeyDown={(e) => e.key === "Escape" && text && (e.preventDefault(), e.stopPropagation(), setText(""))} />
      </FilterRow>
      <div
        ref={tree}
        className="pv-gitlog__tree"
        role="tree"
        aria-label="Branches and tags"
        tabIndex={0}
        data-menu=""
        aria-activedescendant={rows[cursor] ? `pv-glb-${cursor}` : undefined}
        style={{ ["--gl-trow" as string]: `${rowH}px` }}
        onKeyDown={onKey}
        onContextMenu={onTreeMenu}
      >
        <div data-empty="" style={{ minHeight: "100%" }}>
          <div style={{ height: win.top }} />
          {rows.slice(win.start, win.end).map((r, k) => {
            const i = win.start + k;
            const pad = 8 + r.depth * 12;
            const common = {
              id: `pv-glb-${i}`,
              role: "treeitem" as const,
              "aria-level": r.depth + 1,
              "data-cursor": i === cursor || undefined,
              className: "pv-gitlog__trow",
              style: { paddingLeft: pad, ...(i === cursor ? { boxShadow: "inset 2px 0 0 var(--chakra-colors-border-emphasized)" } : {}) },
              onContextMenu: (e: MouseEvent) => onRowMenu(e, i),
            };
            if (r.kind === "head")
              return (
                <div key="head" {...common} aria-selected={selectedRef === "head"} data-head-row="" onClick={() => (setCursor(i), pickRow(r))}>
                  <IconGitGraph size={12} />
                  <span className="pv-gitlog__tname">{r.label}</span>
                  {selectedRef !== "head" && <span className="pv-gitlog__tcount" style={{ marginLeft: "auto", color: "var(--chakra-colors-fg-subtle)" }}>All</span>}
                </div>
              );
            if (r.kind === "group")
              return (
                <div key={r.key} {...common} aria-expanded={r.open} data-group={r.prefix ? undefined : ""} data-prefix={r.prefix ? "" : undefined} data-group-key={r.key} onClick={() => (setCursor(i), toggleGroup(r.key))}>
                  {r.open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                  <span>{r.label}</span>
                  <span className="pv-gitlog__tcount" style={{ marginLeft: "auto", color: "var(--chakra-colors-fg-subtle)" }}>
                    {r.count}
                  </span>
                </div>
              );
            if (r.kind === "more")
              return (
                <div key={r.key} {...common} onClick={() => pickRow(r)} data-more="">
                  Show all {r.count.toLocaleString("en-US")}
                </div>
              );
            if (r.kind === "tag")
              return (
                <div key={r.key} {...common} aria-selected={selectedRef === r.key} data-tag={r.tag.name} title={[r.tag.name, r.tag.subject].filter(Boolean).join("\n")} onClick={() => (setCursor(i), pickRow(r))}>
                  <IconTag size={11} />
                  <span className="pv-gitlog__tname">{r.tag.name}</span>
                </div>
              );
            const b = r.branch;
            const f = flowOf(b);
            return (
              <div
                key={r.inFavourites ? `fav:${r.key}` : r.key}
                {...common}
                aria-selected={selectedRef === r.key}
                aria-label={branchAria(b, base, r.request)}
                data-branch={b.name}
                data-current={b.current || undefined}
                title={[branchTip(b, base, r.request), f ? flowWords(f, base) : ""].filter(Boolean).join("\n")}
                onClick={() => (setCursor(i), pickRow(r))}
                onDoubleClick={() => showBranchChanges(b)}
              >
                <button type="button" className="pv-gitlog__star" aria-label={r.favourite ? "Remove from favourites" : "Add to favourites"} aria-pressed={r.favourite} onClick={(e) => (e.stopPropagation(), toggleFavourite(r.key))} style={{ all: "unset", cursor: "pointer", display: "inline-flex", opacity: r.favourite ? 1 : 0.25 }}>
                  <IconStar size={11} fill={r.favourite ? "currentColor" : "none"} />
                </button>
                <span className="pv-gitlog__tname">{r.label}</span>
                {b.current && <span className="pv-gitlog__tcount" style={{ color: "var(--chakra-colors-fg-subtle)" }}>HEAD</span>}
                {r.request && <RequestChip r={r.request} differs={!!r.request.sha && r.request.sha !== b.sha} />}
                <span style={{ marginLeft: "auto", display: "inline-flex", gap: 4 }}>
                  {counters(b, base).map((c) => (
                    <span key={c.text} className="pv-gitlog__tcount" data-dir={c.dir}>
                      {c.text}
                    </span>
                  ))}
                </span>
              </div>
            );
          })}
          <div style={{ height: win.bottom }} />
          {noMatch && (
            <p className="pv-gitlog__empty" data-empty="">
              No branch or tag matches “{text}”
            </p>
          )}
        </div>
      </div>
      {selectedBranch && flow && !flow.error && (flow.forkPoint || flow.mergedBy || flow.inBase) && (
        <div className="pv-gitlog__flow" data-flow={selectedBranch.name}>
          <FlowLine f={flow} base={flow.base ?? base} />
        </div>
      )}
    </>
  );
}

function FlowLine({ f, base }: { f: { forkPoint?: { sha: string; authorDate: string }; mergedBy?: { sha: string; authorDate: string }; inBase?: true }; base?: string }) {
  const link = (sha: string) => (
    <button type="button" className="pv-gitlog__link" data-menu="" onClick={() => void goToCommit(sha)} onContextMenu={(e) => openMenu(e, shaLinkMenu(sha))}>
      {shortSha(sha)}
    </button>
  );
  if (f.inBase) return <>In {base} (fast-forward)</>;
  return (
    <>
      {f.forkPoint && (
        <>
          Branched from {base} at {link(f.forkPoint.sha)} · {dayMonth(f.forkPoint.authorDate)} ·{" "}
        </>
      )}
      {f.mergedBy ? (
        <>
          Merged into {base} by {link(f.mergedBy.sha)} · {dayMonth(f.mergedBy.authorDate)}
        </>
      ) : (
        "Not merged"
      )}
    </>
  );
}
