import { IconChevronDown, IconWatch } from "@pervidere/design-system/icons";
import { toggleWatch, useTests } from "../../lib/tests.ts";
import { watchLine, watchWhy } from "../../lib/testsWatch.ts";
import { openMenu, openMenuBelow } from "../../lib/menuHost.ts";
import { watchChipMenu } from "./testsMenu.tsx";
import "./tests.css";

/**
 * The Tests toolbar's Watch button (spec test-watch F3): the toggle (`aria-pressed`), its ▾ (With
 * coverage, Retry, Stop watching, Copy) and the state line ("Watching · 3 files changed · queued").
 * Right-click / ⇧F10 on either: the chip's menu.
 */
export function WatchToggle() {
  const w = useTests((s) => s.watch);
  const loaded = useTests((s) => !!s.info);
  const why = watchWhy(w.ready, loaded);
  const menu = (e: React.MouseEvent) => openMenu(e, watchChipMenu, "Watch");
  return (
    <span className="pv-tests__watch" data-on={w.on || undefined} data-state={w.on ? (w.paused ?? w.state) : undefined}>
      <button type="button" className="pv-tests__btn pv-tests__watch-btn" data-act="watch" data-menu="" aria-label={`Watch${w.on && w.coverage ? " + coverage" : ""}`} aria-pressed={w.on} disabled={!!why && !w.on} title={why ?? (w.on ? `Watch${w.coverage ? " with coverage" : ""} is on: saved tests and the tests of saved files run again. Click to stop` : "Watch: run the tests of each file you save")} onClick={() => toggleWatch()} onContextMenu={menu}>
        <IconWatch size={14} />
      </button>
      <button type="button" className="pv-tests__btn pv-tests__watch-more" data-act="watch-more" data-menu="" aria-label="Watch options" aria-haspopup="menu" title="Watch options" onClick={(e) => openMenuBelow(e.currentTarget, watchChipMenu(), "Watch")} onContextMenu={menu}>
        <IconChevronDown size={12} />
      </button>
    </span>
  );
}

/** The state line under the tools (polite live region; empty when watch is off). */
export function WatchLine() {
  const w = useTests((s) => s.watch);
  const line = watchLine(w);
  return (
    <span className="pv-tests__watchline" data-empty={line ? undefined : ""} aria-live="polite" data-state={w.on ? (w.paused ?? w.state) : undefined} data-menu={line ? "" : undefined} tabIndex={line ? -1 : undefined} onContextMenu={(e) => openMenu(e, watchChipMenu, "Watch")} title={line || undefined}>
      {line}
    </span>
  );
}
