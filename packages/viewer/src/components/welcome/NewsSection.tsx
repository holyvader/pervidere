import { Button, Link, SegmentedControl } from "@pervidere/design-system";
import { IconList, IconRescan } from "@pervidere/design-system/icons";
import { type MouseEvent as ReactMouseEvent, useMemo } from "react";
import { APP_VERSION, RELEASE_COMMITS, RELEASES } from "../../lib/releaseNotes.ts";
import { setUpdatesSetting, useUpdatesSettings } from "../../lib/updatesSettings.ts";
import { DEFAULT_LIMIT, setAllExpanded, setWhatsNewSource, showAllItems, toggleItem, useWhatsNew, WHATS_NEW_SOURCES, whatsNewItems, type WhatsNewSource } from "../../lib/whatsNew.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { ChangeRow } from "../updates/ChangeRow.tsx";
import { whatsNewAreaEntries } from "../updates/updatesMenus.tsx";
import { openWelcomeSettings } from "./welcomeMenus.tsx";
import "./welcome.css";

/*
 * What's new (lib/whatsNew.ts): the app's changes since the version last seen, from the bundled
 * CHANGELOG.md (commits for versions it doesn't cover, or all commits with the Commits switch). The
 * main part of Welcome after an update, a `short` section under a new checkout's setup, and a section
 * of the page with no project open.
 */

const SHORT = 3;

function useNews() {
  const since = useWhatsNew((s) => s.since);
  const source = useWhatsNew((s) => s.source);
  return useMemo(() => (APP_VERSION ? whatsNewItems(RELEASES, RELEASE_COMMITS, since, APP_VERSION, source) : []), [since, source]);
}

const rangeText = (since?: string) => (since ? <><code>{since}</code> to <code>{APP_VERSION}</code></> : <>Version <code>{APP_VERSION}</code></>);

/** Which versions, and how many changes. */
export function NewsRange() {
  const since = useWhatsNew((s) => s.since);
  const n = useNews().length;
  return (
    <>
      <span className="pv-welcome__fact" data-testid="whats-new-versions"><IconRescan size={14} /><span>{rangeText(since)}</span></span>
      <span className="pv-welcome__fact"><IconList size={14} /><span>{n} {n === 1 ? "change" : "changes"}</span></span>
    </>
  );
}

export function NewsSection({ title, short, onHide }: { title: string; short?: boolean; onHide?: () => void }) {
  const since = useWhatsNew((s) => s.since);
  const source = useWhatsNew((s) => s.source);
  const all = useWhatsNew((s) => s.all);
  const expanded = useWhatsNew((s) => s.expanded);
  const afterUpdates = useUpdatesSettings((s) => s.whatsNew);
  const raw = useUpdatesSettings((s) => s.limit);
  const items = useNews();
  const most = Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_LIMIT;
  const limit = short ? Math.min(SHORT, most) : most;
  const shown = all ? items : items.slice(0, limit);
  const foldable = shown.filter((x) => x.body).map((x) => x.key);
  const allExpanded = foldable.length > 0 && foldable.every((k) => expanded[k]);
  const menu = (e: ReactMouseEvent) =>
    openMenu(
      e,
      () =>
        whatsNewAreaEntries(items, {
          allExpanded,
          setExpanded: (on) => setAllExpanded(foldable, on),
          showAll: items.length > shown.length ? () => showAllItems() : undefined,
          source,
          setSource: setWhatsNewSource,
          settings: openWelcomeSettings,
          afterUpdates,
          setAfterUpdates: (on) => setUpdatesSetting("whatsNew", on),
        }),
      "What's new",
    );
  return (
    <section className="pv-news" aria-label={title} data-testid="whats-new" data-menu="" tabIndex={-1} onContextMenu={menu}>
      <div className="pv-welcome__title">
        <h2>{title}</h2>
        <div className="pv-news__tools">
          {short || onHide ? (
            <span className="pv-welcome__sub">{rangeText(since)}</span>
          ) : (
            <>
              <SegmentedControl label="Source" value={source} onValueChange={(v) => setWhatsNewSource(v as WhatsNewSource)} options={WHATS_NEW_SOURCES} />
              <Button size="2xs" variant="ghost" disabled={!foldable.length} onClick={() => setAllExpanded(foldable, !allExpanded)}>
                {allExpanded ? "Collapse all" : "Expand all"}
              </Button>
            </>
          )}
          {onHide && <Button size="2xs" variant="ghost" onClick={onHide}>Hide</Button>}
        </div>
      </div>
      <div className="pv-welcome__card pv-cut pv-cut--lg">
        {items.length ? (
          <ul className="pv-news__list" aria-label="Changes">
            {shown.map((x) => (
              <ChangeRow key={x.key} item={x} expanded={!!expanded[x.key]} onToggle={() => toggleItem(x.key)} flush short={short} />
            ))}
          </ul>
        ) : (
          <p className="pv-welcome__note">Nothing listed for this version.</p>
        )}
        {items.length > shown.length && <Link as="button" className="pv-news__more" onClick={() => showAllItems()}>Show all {items.length}</Link>}
      </div>
    </section>
  );
}
