import { Button, Popover, Spinner } from "@pervidere/design-system";
import { IconChevronRight, IconClose, IconWarning } from "@pervidere/design-system/icons";
import type { PackageFolder } from "@pervidere/schema";
import { useState } from "react";
import { openPlainFile } from "../lib/codeEditor.ts";
import { type AppWarning, clearWarnings, dropWarnings, markWarningsSeen, useWarnings } from "../lib/warnings.ts";
import { clearDone, dismissPackages, installPackages, isDismissed, outdatedOf, usePackages } from "../lib/packages.ts";
import { causeText, chipText, differText } from "../lib/packagesText.ts";
import { useScripts } from "../lib/scripts.ts";
import { isAway } from "../lib/workspace.ts";
import { useExplorer } from "../store.ts";
import { openMenu } from "./menus/menuHost.ts";
import { PackagesList } from "./packages/PackagesList.tsx";
import { packagesActions, packagesEntries } from "./packages/packagesMenus.tsx";
import { warningEntries, warningsAreaEntries } from "./menus/warningsMenu.tsx";

/*
 * The status bar's ⚠ chip (lib/warnings.ts): how many warnings there are (the formatter or linter
 * failing on a file), amber while some are new; a click drops the list down, each with its details.
 * Outdated packages (lib/packages.ts) come first, in words: "3 packages to install". Hidden when there are none.
 */
export function WarningsChip() {
  const list = useWarnings((s) => s.list);
  const unseen = useWarnings((s) => s.unseen);
  const [open, setOpen] = useState(false);
  const root = useExplorer((s) => (s.snapshot && !isAway(s.snapshot) ? s.snapshot.rootDir : ""));
  const info = usePackages((s) => s.info[root]);
  const ignored = usePackages((s) => s.ignored);
  const dismissed = usePackages((s) => s.dismissed[root]);
  const busy = usePackages((s) => !!s.busy[root]);
  // "up to date" is said where the install was followed
  const done = usePackages((s) => open && !!s.done[root]);
  const outdated = outdatedOf(info, ignored);
  const folders = !busy && isDismissed(outdated, dismissed) ? [] : outdated;
  if (!list.length && !folders.length && !done) return null;
  const show = (o: boolean) => {
    setOpen(o);
    clearDone(root);
    if (o) markWarningsSeen();
  };
  const text = busy && folders.length ? "Installing" : folders.length ? chipText(folders) : "";
  const warnings = list.length ? `${list.length} ${list.length === 1 ? "warning" : "warnings"}` : "";
  return (
    <Popover
      open={open}
      onOpenChange={show}
      label="Warnings"
      placement="top-start"
      width="480px"
      trigger={
        <button
          type="button"
          className="pv-status__warnings"
          data-menu
          data-new={unseen > 0 || !!folders.length || undefined}
          aria-label={[text, warnings].filter(Boolean).join(", ") || "Warnings"}
          title={folders.length ? differText(folders) : list[0]?.title}
          onContextMenu={(e) => openMenu(e, () => (folders.length ? packagesEntries(packagesActions(root, folders), () => show(true)) : warningsAreaEntries(useWarnings.getState().list, () => show(true))), "Warnings")}
        >
          {busy && folders.length ? <Spinner size="xs" /> : <IconWarning size={13} aria-hidden />} {[text, list.length || (text ? "" : "0")].filter(Boolean).join(" · ")}
        </button>
      }
    >
      <WarningsList list={list} root={root} folders={folders} done={done} close={() => show(false)} />
    </Popover>
  );
}

function WarningsList({ list, root, folders, done, close }: { list: AppWarning[]; root: string; folders: PackageFolder[]; done: boolean; close: () => void }) {
  return (
    <div className="pv-warnings" onContextMenu={(e) => e.target === e.currentTarget && openMenu(e, () => warningsAreaEntries(useWarnings.getState().list), "Warnings")}>
      <div className="pv-warnings__head" onContextMenu={(e) => openMenu(e, () => warningsAreaEntries(useWarnings.getState().list), "Warnings")}>
        <span>Warnings</span>
        <button type="button" className="pv-warnings__clear" onClick={() => (clearWarnings(), folders.length && dismissPackages(root), close())}>
          Clear all
        </button>
      </div>
      {folders.length ? <Packages root={root} folders={folders} close={close} /> : done && <UpToDate root={root} close={close} />}
      {!!list.length && (
        <ul className="pv-warnings__list">
          {list.map((w) => (
            <WarningRow key={w.key} w={w} close={close} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** What is installed against what the project asks for: Install all, or folder by folder. */
function Packages({ root, folders, close }: { root: string; folders: PackageFolder[]; close: () => void }) {
  const busy = usePackages((s) => !!s.busy[root]);
  return (
    <div className="pv-warnings__packages" data-menu="" tabIndex={-1} aria-label="Outdated packages" role="group" onContextMenu={(e) => (e.stopPropagation(), openMenu(e, () => packagesEntries(packagesActions(root, folders)), "Packages"))}>
      <div className="pv-warnings__sum">
        <div>
          <b>{differText(folders)}</b>
          <span>{causeText(folders)}</span>
        </div>
        <Button size="xs" colorPalette="accent" disabled={busy} onClick={() => void installPackages(root)}>
          {busy ? "Installing" : folders.length > 1 ? "Install all" : "Install"}
        </Button>
      </div>
      <PackagesList root={root} folders={folders} onOpen={close} />
    </div>
  );
}

/** Installed; a script running since before still has the old ones. */
function UpToDate({ root, close }: { root: string; close: () => void }) {
  const at = usePackages((s) => s.done[root] ?? 0);
  const runs = useScripts((s) => (s.dir === root ? s.runs : undefined));
  const stale = Object.values(runs ?? {}).filter((r) => r.summary.status === "running" && r.summary.startedAt < at).map((r) => r.summary.script);
  const restart = () => {
    for (const s of stale) void useScripts.getState().restart(s, { reveal: false, noAsk: true });
    close();
  };
  return (
    <div className="pv-warnings__packages" role="status">
      <div className="pv-warnings__sum">
        <div>
          <b>Packages are up to date</b>
          {!!stale.length && <span>{stale.join(", ")} still {stale.length === 1 ? "runs" : "run"} with the old ones</span>}
        </div>
        {!!stale.length && <Button size="xs" variant="outline" onClick={restart}>Restart {stale.length === 1 ? stale[0] : "them"}</Button>}
      </div>
    </div>
  );
}

const timeOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function WarningRow({ w, close }: { w: AppWarning; close: () => void }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <li
      className="pv-warnings__row"
      data-menu
      tabIndex={0}
      aria-expanded={w.detail ? expanded : undefined}
      onClick={() => setExpanded((x) => !x)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setExpanded((x) => !x);
        } else if (e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          dropWarnings(w.key);
        }
      }}
      onContextMenu={(e) => (e.stopPropagation(), openMenu(e, () => warningEntries(w), w.title))}
    >
      <div className="pv-warnings__top">
        {w.detail ? <IconChevronRight size={12} className="pv-warnings__caret" data-open={expanded || undefined} aria-hidden /> : <span className="pv-warnings__caret" />}
        <IconWarning size={13} className="pv-warnings__icon" aria-hidden />
        <span className="pv-warnings__title">{w.title}</span>
        {w.count > 1 && <span className="pv-warnings__count">×{w.count}</span>}
        <span className="pv-warnings__time">{timeOf(w.at)}</span>
        {w.file && (
          <button type="button" className="pv-warnings__act" title={`Open ${w.file}`} onClick={(e) => (e.stopPropagation(), close(), openPlainFile(w.file!))}>
            Open
          </button>
        )}
        <button type="button" className="pv-warnings__x" aria-label="Dismiss" title="Dismiss" onClick={(e) => (e.stopPropagation(), dropWarnings(w.key))}>
          <IconClose size={11} aria-hidden />
        </button>
      </div>
      {w.detail && <pre className="pv-warnings__detail" data-open={expanded || undefined} onClick={(e) => expanded && e.stopPropagation()}>{w.detail}</pre>}
    </li>
  );
}
