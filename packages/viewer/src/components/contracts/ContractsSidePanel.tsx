import { ActionIconButton, PanelBar } from "@pervidere/design-system";
import { IconPanelClose, IconRescan } from "@pervidere/design-system/icons";
import type { KeyboardEvent } from "react";
import { loadContracts, pickFolder, shownFolder, useContracts, useContractViews } from "../../lib/contracts.ts";
import { type FolderView, folderName, headline } from "../../lib/contractsView.ts";
import { useExplorer } from "../../store.ts";
import { menuOn, openMenu } from "../../lib/menuHost.ts";
import { areaMenu, folderMenu } from "./contractsMenu.tsx";
import { StateBadge } from "./StateBadge.tsx";
import "./contracts.css";

/** The Contracts side panel: the folders that have a contract, each with its worst state. */
export function ContractsSidePanel() {
  const views = useContractViews();
  const info = useContracts((s) => s.info);
  const folder = useContracts((s) => s.folder);
  const shown = shownFolder(views, folder);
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
          <ActionIconButton label="Read the contracts again" icon={<IconRescan />} size="2xs" color="fg.subtle" onClick={() => void loadContracts()} />
          <ActionIconButton label="Hide the side panel" icon={<IconPanelClose />} size="2xs" color="fg.subtle" onClick={() => useExplorer.getState().setTreeOpen(false)} />
        </PanelBar>
      </div>
      <div className="pv-ct-side" onContextMenu={menuOn(areaMenu)}>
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
    <div role="option" aria-selected={picked} tabIndex={picked ? 0 : -1} data-dir={dir} data-menu="" className="pv-ct-side__row" title={dir || undefined} onClick={() => pickFolder(dir)} onContextMenu={(e) => openMenu(e, () => folderMenu(v), folderName(dir))}>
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
