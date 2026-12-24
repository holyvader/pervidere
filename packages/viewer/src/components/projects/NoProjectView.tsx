import { BrandMark, Button, type MenuEntry } from "@pervidere/design-system";
import { IconDownload, IconFolderOpen, IconHistory } from "@pervidere/design-system/icons";
import { openCloneDialog } from "../../lib/cloneRepo.ts";
import { type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useMemo } from "react";
import { type SnapshotList } from "../../lib/api.ts";
import { scannedFolders } from "../../lib/folders.ts";
import { type PanelGroup, type PanelRow, panelModel, useProjectsPanel } from "../../lib/projectsPanel.ts";
import { useLabels } from "../../lib/projectLabels.ts";
import { read } from "../../lib/projects.ts";
import { readWhatsNew, useWhatsNew } from "../../lib/whatsNew.ts";
import { copyText, groups } from "../menus/elementMenu.tsx";
import { revealEntries } from "../menus/fileMenu.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { NewsSection } from "../welcome/NewsSection.tsx";
import { rowActions, tilde, usePanelContext } from "./panelRows.ts";
import { Row } from "./ProjectsPanel.tsx";
import { noProjectMenuEntries } from "./projectsMenus.tsx";
import "./projects.css";

/** The last folder's menu: reopen, copy its path, reveal it. */
function lastMenuEntries(dir: string, label: string, run: () => void): MenuEntry[] {
  return groups([{ type: "item", value: "reopen", label: `Reopen ${label}`, onSelect: run }], [{ type: "item", value: "copy-path", label: "Copy path", onSelect: () => copyText(dir, "path") }, ...revealEntries(dir)]);
}

/**
 * The main area with no project open (design board 6): open a folder or the last one, then What's new
 * after an update (or Help › What's New), what is
 * waiting for you (Claude threads that asked something) and your ticket worktrees, each a row like
 * the Projects panel's (same click, keys and menu).
 */
export function NoProjectView({ list, onOpenFolder }: { list?: SnapshotList; onOpenFolder: () => void }) {
  const wt = useProjectsPanel((s) => s.list);
  const ctx = usePanelContext();
  const labelFor = useLabels();
  const news = useWhatsNew((s) => s.fresh || s.asked === "");
  // seen here: the first project opened doesn't bring it up again (this page also flashes by at a start that opens one)
  useEffect(() => {
    if (!news) return;
    const t = setTimeout(() => useWhatsNew.setState({ offered: true }), 3000);
    return () => clearTimeout(t);
  }, [news]);
  const model = useMemo(() => panelModel(wt, ctx), [wt, ctx]);
  const withGroup = (pick: (r: PanelRow) => boolean): (readonly [PanelGroup | undefined, PanelRow])[] => model.groups.flatMap((g) => g.rows.filter(pick).map((r) => [g as PanelGroup | undefined, r] as const)).concat(model.folders.filter(pick).map((r) => [undefined, r] as const));
  const waiting = withGroup((r) => r.activity === "needs-input");
  const tickets = withGroup((r) => !!r.issue && r.kind !== "main" && r.activity !== "needs-input");
  // the newest scanned folder the Projects list found on disk (a removed worktree is gone from both)
  const there = new Set(wt?.folders.filter((f) => !f.missing).map((f) => f.path) ?? []);
  const last = scannedFolders(list).find((f) => there.has(f.dir));
  const lastLabel = last ? labelFor(last.dir) : "";
  const reopen = last ? () => void read(last.dir, {}) : undefined;
  const showProjects = () => document.querySelector<HTMLElement>("[data-projects-panel] [data-proj-item]")?.focus();
  const areaMenu = (e: ReactMouseEvent) => {
    if ((e.target as HTMLElement).closest("[data-proj-item], [data-menu]")) return;
    openMenu(e, () => noProjectMenuEntries({ openFolder: onOpenFolder, cloneRepo: () => openCloneDialog(), reopen: reopen && { label: lastLabel, run: reopen }, showProjects }), "No project open");
  };

  return (
    <div className="pv-noproj" data-no-project="" onContextMenu={areaMenu}>
      <div className="pv-noproj__col">
        <div className="pv-noproj__head">
          <BrandMark size={48} />
          <div>
            <h2 className="pv-noproj__title">No project open</h2>
            <p className="pv-noproj__sub">Pick one in Projects on the left, open a folder, or clone one of your repositories.</p>
          </div>
        </div>
        <div className="pv-noproj__actions">
          <Button colorPalette="accent" size="sm" onClick={onOpenFolder}>
            <IconFolderOpen size={15} /> Open folder…
          </Button>
          <Button size="sm" variant="outline" onClick={() => openCloneDialog()} data-clone-open="">
            <IconDownload size={15} /> Clone repository…
          </Button>
          {last && reopen && (
            <Button size="sm" variant="outline" onClick={reopen} data-menu="" title={last.dir} onContextMenu={(e) => openMenu(e, lastMenuEntries(last.dir, lastLabel, reopen), lastLabel)}>
              <IconHistory size={15} /> Reopen {lastLabel}
              <span className="pv-noproj__path">{tilde(last.dir)}</span>
            </Button>
          )}
        </div>
        {news && <NewsSection title="What's new in Pervidere" onHide={readWhatsNew} />}
        <Section title="Waiting for you" count={waiting.length} empty="No Claude thread is waiting for an answer.">
          {waiting.map(([g, r]) => (
            <Row key={r.dir} row={r} actions={rowActions(g, r)} project={g?.title} remote={g?.remoteUrl} />
          ))}
        </Section>
        <Section title="Your ticket worktrees" count={tickets.length} empty="Start work on a Jira or Linear ticket to get a worktree for it here.">
          {tickets.map(([g, r]) => (
            <Row key={r.dir} row={r} actions={rowActions(g, r)} project={g?.title} remote={g?.remoteUrl} />
          ))}
        </Section>
      </div>
    </div>
  );
}

function Section({ title, count, empty, children }: { title: string; count: number; empty: string; children: ReactNode }) {
  return (
    <section className="pv-noproj__section" aria-label={title}>
      <div className="pv-proj__section">
        {title} {count > 0 && <span className="pv-proj__count">{count}</span>}
      </div>
      {count ? (
        <div role="tree" aria-label={title} className="pv-noproj__rows">
          {children}
        </div>
      ) : (
        <p className="pv-proj__note">{empty}</p>
      )}
    </section>
  );
}
