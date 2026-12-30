import { ActionIconButton, Button, EmptyState, ProgressBar, SwitchField } from "@pervidere/design-system";
import { IconMore, IconRescan } from "@pervidere/design-system/icons";
import { type PanelBlock, type PanelCount, type PanelButtons, type PanelList, type PanelSwitches, type PanelTable, panelGroups, panelRows, panelSource } from "@pervidere/schema/panels";
import { type KeyboardEvent, type MouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { openMenu, openMenuBelow } from "../../lib/menuHost.ts";
import { useCatalogue } from "../../lib/panelCatalogue.ts";
import { cellText, columnsOf, type LiveRow, rowLook, tableStacks } from "../../lib/panelRows.ts";
import { openPanelDialog, type PanelKey, usePanels, panelKey } from "../../lib/panels.ts";
import { AUTO_MS, loadPanelData, panelReads, usePanelData, useSourceRows } from "../../lib/panelSources.ts";
import { type LiveButton, liveButtons } from "../../lib/panelCommands.ts";
import { type LiveSwitch, liveSwitch } from "../../lib/panelSwitches.ts";
import { useTrust } from "../../lib/workspaceTrust.ts";
import { stateOf, usePlugins } from "../../lib/pluginsStore.ts";
import { ViewBar } from "../containers/ViewBar.tsx";
import { PluginIcon } from "../plugins/pluginIcon.tsx";
import { TONE_COLOR } from "../plugins/toneColor.ts";
import { blockMenu, openRow, panelMenu, rowMenu, rowTitle, buttonMenu, switchMenu } from "./panelMenus.tsx";
import "../plugins/pluginView.css";
import "./panels.css";

/*
 * A custom panel on screen (Bart, 2026-12-30): its bar (Refresh, the panel's menu) and its blocks, top to
 * bottom, each drawn by the app from the rows its source has now. Nothing a recipe holds is drawn as
 * anything but text, and a row is drawn, opened and right-clicked by what it is (lib/panelRows.ts,
 * panelMenus.tsx), never by what the recipe says.
 */

export function PanelView({ viewKey }: { viewKey: PanelKey }) {
  const entry = usePanels((s) => s.list?.find((e) => panelKey(e) === viewKey));
  const root = usePanels((s) => s.root);
  const panel = entry && "panel" in entry ? entry.panel : undefined;
  const sources = useCatalogue();
  const busy = usePanelData((s) => !!panel && panelReads(panel).some((r) => s.got[r.key]?.loading));
  // its plugins, and whether each is on and running: a plugin turned on (or started) fills its blocks at once
  const plugins = usePlugins((s) => (panel ? [...new Set(panelReads(panel).flatMap((r) => panelSource(r.source, sources)?.plugin?.id ?? []))].map((id) => `${id}:${stateName(s, id)}`).join(" ") : ""));
  // read when it comes on screen, and again while it stays there
  useEffect(() => {
    if (!panel) return;
    loadPanelData(panel, root, plugins !== seenPlugins.get(viewKey) && seenPlugins.has(viewKey));
    seenPlugins.set(viewKey, plugins);
    const t = setInterval(() => document.visibilityState === "visible" && loadPanelData(panel, root), AUTO_MS);
    return () => clearInterval(t);
  }, [panel, root, plugins, viewKey]);
  const menu = (e: MouseEvent) => openMenu(e, () => panelMenu(viewKey), panel?.title);
  if (!panel)
    return (
      <>
        <ViewBar title="Panel" />
        <div className="pv-cpanel__message" role="status" onContextMenu={menu}>
          <EmptyState title={entry ? "This panel can't be shown" : "This panel is gone"} description={entry && "invalid" in entry ? entry.invalid : "Its file was removed. Make a new one from Agents & flows."}>
            <Button size="xs" variant="outline" onClick={() => openPanelDialog({ mode: "new" })}>
              New panel
            </Button>
          </EmptyState>
        </div>
      </>
    );
  return (
    <>
      <ViewBar title={panel.title}>
        <ActionIconButton label="Refresh" icon={<IconRescan />} size="2xs" color="fg.subtle" disabled={busy} onClick={() => loadPanelData(panel, root, true)} />
        <ActionIconButton label="Panel menu" icon={<IconMore />} size="2xs" color="fg.subtle" onClick={(e) => openMenuBelow(e.currentTarget, panelMenu(viewKey), panel.title)} />
      </ViewBar>
      <div className="pv-cpanel" data-panel={viewKey} aria-busy={busy || undefined}>
        {busy && <ProgressBar value={null} size="xs" label={`Loading ${panel.title}`} />}
        <div className="pv-cpanel__body" role="region" aria-label={panel.title} tabIndex={-1} onContextMenu={menu}>
          {panel.description && <div className="pv-cpanel__quiet">{panel.description}</div>}
          {panel.blocks.map((b, i) => (
            <Block key={i} viewKey={viewKey} block={b} />
          ))}
        </div>
      </div>
    </>
  );
}

const stateName = (s: ReturnType<typeof usePlugins.getState>, id: string) => {
  const info = s.list?.plugins.find((p) => p.id === id);
  return info ? stateOf(info, s).state : "missing";
};
/** Each shown panel's plugins as last read: a change reads the panel again even when its rows are fresh. */
const seenPlugins = new Map<string, string>();

function Block({ viewKey, block }: { viewKey: PanelKey; block: PanelBlock }) {
  if (block.type === "heading")
    return (
      <div className="pv-cpanel__heading" data-block="heading" onContextMenu={stopAnd((e) => openMenu(e, () => blockMenu(viewKey, undefined), block.text))}>
        <div className="pv-cpanel__heading-text" role="heading" aria-level={2}>
          {block.text}
        </div>
        {block.note && <div className="pv-cpanel__note">{block.note}</div>}
      </div>
    );
  if (block.type === "count") return <Counts viewKey={viewKey} block={block} />;
  if (block.type === "switches") return <Switches viewKey={viewKey} block={block} />;
  if (block.type === "buttons") return <Buttons viewKey={viewKey} block={block} />;
  return block.type === "list" ? <List viewKey={viewKey} block={block} /> : <Table viewKey={viewKey} block={block} />;
}

/** A right-click taken here never reaches the panel's own menu too. */
const stopAnd = (f: (e: MouseEvent) => void) => (e: MouseEvent) => {
  e.stopPropagation();
  f(e);
};
const onEnter = (f: () => void) => (e: KeyboardEvent) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  f();
};
const rowProps = (source: string, r: LiveRow) => ({
  tabIndex: 0,
  "data-menu": "",
  "data-row": r.id,
  "data-kind": r.kind,
  onClick: () => openRow(r),
  onKeyDown: onEnter(() => openRow(r)),
  onContextMenu: stopAnd((e: MouseEvent) => openMenu(e, () => rowMenu(source, r), rowTitle(r))),
});

/** What a block reads and shows: its source's rows, narrowed and ordered as it asks. */
function useBlockRows(block: PanelList | PanelTable) {
  const { rows, note, loading } = useSourceRows(block.source, block.where);
  const sources = useCatalogue();
  const shown = useMemo(() => panelRows(rows, block, undefined, sources), [rows, block, sources]);
  return { rows: shown.rows as LiveRow[], more: shown.more, note, loading };
}

function BlockTitle({ viewKey, block, count }: { viewKey: PanelKey; block: PanelList | PanelTable; count: number }) {
  const sources = useCatalogue();
  const title = block.title ?? panelSource(block.source, sources)?.title ?? block.source;
  return (
    <div className="pv-cpanel__title" role="heading" aria-level={3} onContextMenu={stopAnd((e) => openMenu(e, () => blockMenu(viewKey, block.source), title))}>
      <span>{title}</span>
      <span className="pv-cpanel__title-count">{count}</span>
    </div>
  );
}

/** Under a block with no rows: why (the source's own words), else what the recipe says, else the plain fact. */
function Quiet({ block, note, loading, more }: { block: PanelList | PanelTable; note?: string; loading: boolean; more: number }) {
  if (more) return <div className="pv-cpanel__quiet">and {more} more</div>;
  return <div className="pv-cpanel__quiet" role="status">{loading ? "Reading…" : (note ?? block.empty ?? "Nothing here now")}</div>;
}

function List({ viewKey, block }: { viewKey: PanelKey; block: PanelList }) {
  const { rows, more, note, loading } = useBlockRows(block);
  const groups = useMemo(() => panelGroups(rows, block.group), [rows, block.group]);
  const sources = useCatalogue();
  return (
    <div data-block="list" data-source={block.source}>
      <BlockTitle viewKey={viewKey} block={block} count={rows.length + more} />
      <div role="list" aria-label={block.title ?? panelSource(block.source, sources)?.title}>
        {groups.map((g, i) => (
          <div key={g.label ?? i} role="presentation">
            {g.label !== undefined && (
              <div className="pv-pview__row" data-section="" role="listitem" onContextMenu={stopAnd((e) => openMenu(e, () => blockMenu(viewKey, block.source), g.label))}>
                <span className="pv-pview__label">{g.label}</span>
                <span className="pv-pview__desc">{g.rows.length}</span>
              </div>
            )}
            {(g.rows as LiveRow[]).map((r) => (
              <Row key={r.id} source={block.source} row={r} />
            ))}
          </div>
        ))}
      </div>
      {(!rows.length || more > 0) && <Quiet block={block} note={note} loading={loading} more={rows.length ? more : 0} />}
    </div>
  );
}

function Row({ source, row }: { source: string; row: LiveRow }) {
  const look = rowLook(row);
  const two = !!look.kicker;
  return (
    <div className="pv-pview__row" data-two={two || undefined} role="listitem" aria-label={[look.kicker, look.label, look.status].filter(Boolean).join(", ")} title={look.label} {...rowProps(source, row)}>
      {two ? (
        <>
          <span className="pv-cpanel__line">
            <PluginIcon name={look.icon} tone={look.tone} size={12} />
            <span className="pv-cpanel__kicker">{look.kicker}</span>
            {look.status && (
              <span className="pv-cpanel__status" style={{ color: TONE_COLOR[look.tone] }}>
                · {look.status}
              </span>
            )}
            <span className="pv-pview__spacer" />
            {look.tail && <span className="pv-pview__desc">{look.tail}</span>}
          </span>
          <span className="pv-cpanel__title2">{look.label}</span>
        </>
      ) : (
        <>
          <PluginIcon name={look.icon} tone={look.tone} />
          <span className="pv-pview__label">{look.label}</span>
          {look.status && (
            <span className="pv-cpanel__status" style={{ color: TONE_COLOR[look.tone] }}>
              {look.status}
            </span>
          )}
          <span className="pv-pview__spacer" />
          {look.tail && <span className="pv-pview__desc">{look.tail}</span>}
        </>
      )}
    </div>
  );
}

/**
 * A table never gets wider than its panel (LOOK-R30, Bart 2026-12-30): when the columns don't fit, each
 * row is stacked, its first column over the others with their names. `what` is all that changes the
 * columns' width; when it changes the table is measured as columns again.
 */
function useStacked(what: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState({ stacked: false, need: 0, what });
  const now = state.what === what ? state : { stacked: false, need: 0, what };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => {
      const next = tableStacks(now, { width: el.clientWidth, content: el.scrollWidth });
      if (next !== now) setState({ ...next, what });
    };
    check();
    const seen = new ResizeObserver(check);
    seen.observe(el);
    return () => seen.disconnect();
  });
  return { ref, stacked: now.stacked };
}

function Table({ viewKey, block }: { viewKey: PanelKey; block: PanelTable }) {
  const { rows, more, note, loading } = useBlockRows(block);
  const columns = columnsOf(block.source, block.columns, useCatalogue());
  const { ref, stacked } = useStacked(`${columns.map((c) => c.id).join()}|${rows.map((r) => r.id).join()}`);
  const [first, second, ...rest] = columns;
  return (
    <div data-block="table" data-source={block.source}>
      <BlockTitle viewKey={viewKey} block={block} count={rows.length + more} />
      {rows.length > 0 && (
        <div className="pv-cpanel__tablewrap" ref={ref}>
          <table className="pv-cpanel__table" data-stacked={stacked || undefined}>
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.id} scope="col" data-num={c.type === "number" || undefined}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) =>
                stacked && first ? (
                  <tr key={r.id} {...rowProps(block.source, r)}>
                    <td colSpan={columns.length} title={columns.map((c) => `${c.label}: ${cellText(c, r.values[c.id])}`).join("\n")}>
                      <div className="pv-cpanel__stack-top">
                        <span className="pv-cpanel__stack-first">{cellText(first, r.values[first.id])}</span>
                        {second && <span className="pv-cpanel__stack-second">{cellText(second, r.values[second.id])}</span>}
                      </div>
                      {rest.some((c) => cellText(c, r.values[c.id])) && (
                        <div className="pv-cpanel__stack-rest">
                          {rest.map((c) =>
                            cellText(c, r.values[c.id]) ? (
                              <span key={c.id} data-col={c.id}>
                                <span className="pv-cpanel__stack-label">{c.label}</span> {cellText(c, r.values[c.id])}
                              </span>
                            ) : null,
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ) : (
                  <tr key={r.id} {...rowProps(block.source, r)}>
                    {columns.map((c) => (
                      <td key={c.id} data-num={c.type === "number" || undefined} title={cellText(c, r.values[c.id])}>
                        {cellText(c, r.values[c.id])}
                      </td>
                    ))}
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
      {(!rows.length || more > 0) && <Quiet block={block} note={note} loading={loading} more={rows.length ? more : 0} />}
    </div>
  );
}

/**
 * Some of the app's switches (IDE-190, IDE-191): each is the setting itself, under the name Settings has
 * for it, so the panel and Settings always agree. The recipe only chose which; one the app doesn't offer
 * in panels was refused when the panel was read, and isn't drawn here either.
 */
function Switches({ viewKey, block }: { viewKey: PanelKey; block: PanelSwitches }) {
  const items = block.items.flatMap((id) => liveSwitch(id) ?? []);
  const title = block.title ?? "Settings";
  return (
    <div data-block="switches" role="group" aria-label={title}>
      <div className="pv-cpanel__title" role="heading" aria-level={3} onContextMenu={stopAnd((e) => openMenu(e, () => blockMenu(viewKey, undefined), title))}>
        <span>{title}</span>
      </div>
      {items.map((s) => (
        <SwitchRow key={s.id} viewKey={viewKey} item={s} />
      ))}
    </div>
  );
}

function SwitchRow({ viewKey, item }: { viewKey: PanelKey; item: LiveSwitch }) {
  const on = item.use();
  return (
    <div className="pv-cpanel__switch" data-switch={item.id} data-on={on || undefined} data-menu="" tabIndex={-1} onContextMenu={stopAnd((e) => openMenu(e, () => switchMenu(viewKey, item, on), item.label))}>
      <SwitchField size="xs" px="12px" minH="var(--pv-row-h)" ariaLabel={item.label} label={item.label} hint={`Settings › ${item.section}`} checked={on} onCheckedChange={item.set} />
    </div>
  );
}

/** How often a block of buttons looks again at what the palette offers (a test run ends, a file opens). */
const BUTTONS_MS = 1500;
/**
 * Buttons for some of the app's commands (IDE-192 to IDE-194): each runs what the command palette runs,
 * under the palette's own name. One the palette doesn't offer now, or that runs something in a project you
 * haven't trusted, is dimmed and says why. Nothing runs but by your click.
 */
function Buttons({ viewKey, block }: { viewKey: PanelKey; block: PanelButtons }) {
  const [, look] = useState(0);
  useTrust((s) => s.trusted);
  useEffect(() => {
    const t = setInterval(() => look((n) => n + 1), BUTTONS_MS);
    return () => clearInterval(t);
  }, []);
  const items = liveButtons(block.items);
  const title = block.title ?? "Commands";
  return (
    <div data-block="buttons" role="group" aria-label={title}>
      <div className="pv-cpanel__title" role="heading" aria-level={3} onContextMenu={stopAnd((e) => openMenu(e, () => blockMenu(viewKey, undefined), title))}>
        <span>{title}</span>
      </div>
      <div className="pv-cpanel__buttons">
        {items.map((b) => (
          <PanelButton key={b.decl.id} viewKey={viewKey} item={b} />
        ))}
      </div>
    </div>
  );
}

function PanelButton({ viewKey, item }: { viewKey: PanelKey; item: LiveButton }) {
  return (
    <div className="pv-cpanel__button-row" data-button={item.decl.id} data-blocked={item.blocked ? "" : undefined} onContextMenu={stopAnd((e) => openMenu(e, () => buttonMenu(viewKey, item), item.label))}>
      <button type="button" className="pv-cut pv-cut--sm pv-cpanel__button" data-menu="" aria-disabled={item.blocked ? true : undefined} title={item.blocked ?? item.label} onClick={() => !item.blocked && item.run()}>
        <span className="pv-cpanel__button-label">{item.label}</span>
        {item.keys && <span className="pv-cpanel__button-keys">{item.keys}</span>}
      </button>
      {item.blocked && <div className="pv-cpanel__button-why">{item.blocked}</div>}
    </div>
  );
}

function Counts({ viewKey, block }: { viewKey: PanelKey; block: PanelCount }) {
  return (
    <div className="pv-cpanel__counts" data-block="count" role="group" aria-label="Counts">
      {block.items.map((it, i) => (
        <Count key={i} viewKey={viewKey} item={it} />
      ))}
    </div>
  );
}
function Count({ viewKey, item }: { viewKey: PanelKey; item: PanelCount["items"][number] }) {
  const { rows, note, loading } = useSourceRows(item.source, item.where);
  const sources = useCatalogue();
  // every row that passes: a count has no limit of its own
  const n = useMemo(() => panelRows(rows, { ...item, limit: Number.MAX_SAFE_INTEGER }, undefined, sources), [rows, item, sources]);
  const total = n.rows.length + n.more;
  return (
    <div className="pv-cpanel__count" tabIndex={0} data-menu="" role="group" aria-label={`${item.label}: ${loading ? "reading" : total}`} title={note} onContextMenu={stopAnd((e) => openMenu(e, () => blockMenu(viewKey, item.source), item.label))}>
      <span className="pv-cpanel__count-n">{loading ? "…" : total}</span>
      <span className="pv-cpanel__count-label">{item.label}</span>
    </div>
  );
}

