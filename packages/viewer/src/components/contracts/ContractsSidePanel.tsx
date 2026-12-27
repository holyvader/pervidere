import { ActionIconButton, PanelBar, SearchInput } from "@pervidere/design-system";
import { IconAgent, IconPanelClose, IconRescan } from "@pervidere/design-system/icons";
import type { KeyboardEvent } from "react";
import { loadContracts, pickFolder, searchFor, shownFolder, useContracts, useContractViews } from "../../lib/contracts.ts";
import { type FolderView, folderName, headline } from "../../lib/contractsView.ts";
import { useAiName, useEngine } from "../../lib/agent.ts";
import { closeDraft, useContractsDraft, writeContracts } from "../../lib/contractsDraft.ts";
import { canChangeFiles } from "../../lib/fileOps.ts";
import { useExplorer } from "../../store.ts";
import { menuOn, openMenu } from "../../lib/menuHost.ts";
import { areaMenu, draftMenu, folderMenu } from "./contractsMenu.tsx";
import { StateBadge } from "./StateBadge.tsx";
import "./contracts.css";

/** The Contracts side panel: the folders that have a contract, each with its worst state. */
export function ContractsSidePanel() {
  const views = useContractViews();
  const info = useContracts((s) => s.info);
  const folder = useContracts((s) => s.folder);
  const query = useContracts((s) => s.query);
  const engine = useEngine();
  const ai = useAiName();
  const drafting = useContractsDraft((s) => s.open);
  const draft = useContractsDraft((s) => s.draft?.state);
  const shown = drafting || query?.trim() ? undefined : shownFolder(views, folder);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=option]")];
    const next = rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1)))];
    next?.focus();
    if (next?.dataset.dir !== undefined) pickFolder(next.dataset.dir);
  };
  return (
    <>
      <div style={{ display: "contents" }} data-menu="" onContextMenu={menuOn(areaMenu)}>
        <PanelBar label="Contracts">
          {engine && canChangeFiles() && <ActionIconButton label={`Write contracts with ${ai}`} icon={<IconAgent />} size="2xs" color="fg.subtle" aria-pressed={drafting} onClick={() => writeContracts()} />}
          <ActionIconButton label="Read the contracts again" icon={<IconRescan />} size="2xs" color="fg.subtle" onClick={() => void loadContracts()} />
          <ActionIconButton label="Hide the side panel" icon={<IconPanelClose />} size="2xs" color="fg.subtle" onClick={() => useExplorer.getState().setTreeOpen(false)} />
        </PanelBar>
      </div>
      <div className="pv-ct-side" onContextMenu={menuOn(areaMenu)}>
        {draft && !drafting && (
          <button type="button" className="pv-ct-side__draft" data-menu="" onClick={() => writeContracts()} onContextMenu={(e) => openMenu(e, draftMenu, "Written contracts")}>
            {draft === "working" ? "Contracts are being written…" : draft === "ready" ? "New contracts to look at" : "No contracts were written"}
          </button>
        )}
        {views.length > 0 && (
          <div className="pv-ct-side__search">
            <SearchInput size="xs" value={query ?? ""} placeholder="How, why or a ticket" aria-label="Search the contracts" onValueChange={(v) => (closeDraft(), searchFor(v))} onKeyDown={(e) => e.key === "Escape" && query && (e.stopPropagation(), searchFor(""))} />
          </div>
        )}
        <div role="listbox" aria-label="Folders with a contract" onKeyDown={onKey}>
          {views.map((v) => (
            <FolderRow key={v.folder.dir} v={v} picked={v === shown} problems={info?.problems.filter((p) => v.files.some((f) => f.file.file === p.file)).length ?? 0} />
          ))}
        </div>
        {views.length > 0 && <p className="pv-ct__hint">To give another folder a contract, right-click it in the Explorer and choose New contract.</p>}
      </div>
    </>
  );
}

function FolderRow({ v, picked, problems }: { v: FolderView; picked: boolean; problems: number }) {
  const h = headline(v.counts);
  const dir = v.folder.dir;
  return (
    <div role="option" aria-selected={picked} tabIndex={picked ? 0 : -1} data-dir={dir} data-menu="" className="pv-ct-side__row" title={dir || undefined} onClick={() => (closeDraft(), pickFolder(dir))} onContextMenu={(e) => openMenu(e, () => folderMenu(v), folderName(dir))}>
      <span className="pv-ct-side__name">{folderName(dir)}</span>
      {problems > 0 && (
        <span className="pv-ct__quiet" title={`${problems} ${problems === 1 ? "line" : "lines"} to look at in the contract`}>
          ⚠ {problems}
        </span>
      )}
      {h && <StateBadge state={h.state} text={h.text} />}
    </div>
  );
}
