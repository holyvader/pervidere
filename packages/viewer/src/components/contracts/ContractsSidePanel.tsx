import { ActionIconButton, FilterField, FilterRow, PanelBar, SegmentedControl } from "@pervidere/design-system";
import { IconAgent, IconPanelClose, IconRescan } from "@pervidere/design-system/icons";
import { type KeyboardEvent, useMemo } from "react";
import { listBy, loadContracts, pickFolder, pickTag, searchFor, shownFolder, shownTag, useContracts, useContractViews } from "../../lib/contracts.ts";
import { type FolderView, folderName, folderProblems, headline, type TaggedContract, type TagGroup, tagGroups } from "../../lib/contractsView.ts";
import { useAiName, useEngine } from "../../lib/agent.ts";
import { closeDraft, useContractsDraft, writeContracts } from "../../lib/contractsDraft.ts";
import { canChangeFiles } from "../../lib/fileOps.ts";
import { useExplorer } from "../../store.ts";
import { menuOn, openMenu } from "../../lib/menuHost.ts";
import { areaMenu, contractMenu, draftMenu, folderMenu, tagMenu } from "./contractsMenu.tsx";
import { StateBadge } from "./StateBadge.tsx";
import "./contracts.css";

/** The Contracts side panel: the folders that have a contract, each with its worst state. */
export function ContractsSidePanel() {
  const views = useContractViews();
  const info = useContracts((s) => s.info);
  const folder = useContracts((s) => s.folder);
  const query = useContracts((s) => s.query);
  const list = useContracts((s) => s.list);
  const tag = useContracts((s) => s.tag);
  const tagFile = useContracts((s) => s.tagFile);
  const groups = useMemo(() => (list === "tags" ? tagGroups(views) : []), [views, list]);
  const engine = useEngine();
  const ai = useAiName();
  const drafting = useContractsDraft((s) => s.open);
  const draft = useContractsDraft((s) => s.draft?.state);
  const elsewhere = drafting || !!query?.trim();
  const shown = elsewhere ? undefined : shownFolder(views, folder);
  const tagged = elsewhere ? undefined : shownTag(groups, tag);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=option]")];
    const next = rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1)))];
    next?.focus();
    if (next?.dataset.tag !== undefined) pickTag(next.dataset.tag, next.dataset.file);
    else if (next?.dataset.dir !== undefined) pickFolder(next.dataset.dir);
  };
  return (
    <>
      <div style={{ display: "contents" }} data-menu="" onContextMenu={menuOn(areaMenu)}>
        <PanelBar
          label="Contracts"
          tabs={
            views.length > 0 && (
              <SegmentedControl
                look="line"
                label="List the contracts by"
                value={list}
                options={[
                  { value: "folders", label: "Folders" },
                  { value: "tags", label: "Tags" },
                ]}
                onValueChange={(v) => (closeDraft(), listBy(v as typeof list))}
              />
            )
          }
        >
          {engine && canChangeFiles() && <ActionIconButton label={`Write contracts with ${ai}`} icon={<IconAgent />} size="2xs" color="fg.subtle" aria-pressed={drafting} onClick={() => writeContracts()} />}
          <ActionIconButton label="Read the contracts again" icon={<IconRescan />} size="2xs" color="fg.subtle" onClick={() => void loadContracts()} />
          <ActionIconButton label="Hide the side panel" icon={<IconPanelClose />} size="2xs" color="fg.subtle" onClick={() => useExplorer.getState().setTreeOpen(false)} />
        </PanelBar>
      </div>
      {views.length > 0 && (
        <FilterRow>
          <FilterField value={query ?? ""} placeholder="Find how, why or a ticket" label="Search the contracts" onValueChange={(v) => (closeDraft(), searchFor(v))} onKeyDown={(e) => e.key === "Escape" && query && (e.stopPropagation(), searchFor(""))} />
        </FilterRow>
      )}
      <div className="pv-ct-side" onContextMenu={menuOn(areaMenu)}>
        {draft && !drafting && (
          <button type="button" className="pv-ct-side__draft" data-menu="" onClick={() => writeContracts()} onContextMenu={(e) => openMenu(e, draftMenu, "Written contracts")}>
            {draft === "working" ? "Contracts are being written…" : draft === "ready" ? "New contracts to look at" : "No contracts were written"}
          </button>
        )}
        {list === "tags" ? (
          <div role="listbox" aria-label="Contracts by tag" onKeyDown={onKey}>
            {groups.map((g, i) => (
              <Tag key={g.key} g={g} picked={g === tagged} file={g === tagged ? tagFile : undefined} first={!tagged && i === 0} />
            ))}
          </div>
        ) : (
          <div role="listbox" aria-label="Folders with a contract" onKeyDown={onKey}>
            {views.map((v) => (
              <FolderRow key={v.folder.dir} v={v} picked={v === shown} problems={folderProblems(info, v.folder.dir).length} />
            ))}
          </div>
        )}
        {list === "tags" && views.length > 0 && !groups.some((g) => g.key) && <p className="pv-ct__hint">Nothing has a tag yet. Right-click a contract and choose Tags, or write “tags: payments” under its title.</p>}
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
      {h && <StateBadge state={h.state} text={h.text} quiet />}
    </div>
  );
}

/** A tag and, under it, the contracts that have it or have lines with it. */
function Tag({ g, picked, file, first }: { g: TagGroup; picked: boolean; file?: string; first: boolean }) {
  const h = headline(g.counts);
  const whole = picked && !g.contracts.some((c) => c.file.file === file);
  return (
    <div role="group" aria-label={g.name} className="pv-ct-side__tag">
      <div role="option" aria-selected={whole} tabIndex={whole || first ? 0 : -1} data-tag={g.key} data-menu="" className="pv-ct-side__row" data-quiet={g.key ? undefined : ""} onClick={() => (closeDraft(), pickTag(g.key))} onContextMenu={(e) => openMenu(e, () => tagMenu(g), g.name)}>
        <span className="pv-ct-side__name">{g.name}</span>
        {h && <StateBadge state={h.state} text={h.text} quiet />}
      </div>
      {g.contracts.map((c) => (
        <TagContract key={c.file.file} c={c} tag={g.key} picked={picked && c.file.file === file} />
      ))}
    </div>
  );
}

function TagContract({ c, tag, picked }: { c: TaggedContract; tag: string; picked: boolean }) {
  return (
    <div role="option" aria-selected={picked} tabIndex={picked ? 0 : -1} data-tag={tag} data-file={c.file.file} data-menu="" className="pv-ct-side__row pv-ct-side__contract" title={c.file.file} onClick={() => (closeDraft(), pickTag(tag, c.file.file))} onContextMenu={(e) => openMenu(e, () => contractMenu(c), c.file.title)}>
      <span className="pv-ct-side__title">{c.file.title}</span>
      <span className="pv-ct__quiet">{c.lines.length}</span>
    </div>
  );
}
