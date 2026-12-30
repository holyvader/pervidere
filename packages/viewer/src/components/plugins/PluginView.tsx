import { ActionIconButton, Button, ContextMenu, EmptyState, Eyebrow, FilterButton, type FilterButtonProps, FilterField, FilterRow, type MenuEntry, Popover, ProgressBar } from "@pervidere/design-system";
import { ViewBar } from "../containers/ViewBar.tsx";
import { IconCheck, IconChevronDown, IconChevronRight, IconOpen, IconSearch } from "@pervidere/design-system/icons";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { openPluginsPage } from "../../lib/plugins.ts";
import { openTicket, pickFilter, runViewAction, setSearch, type SideViewItem } from "../../lib/pluginBridge.ts";
import { focusTicketTitle, openInBrowser } from "../../lib/pluginLinks.ts";
import { filterValues, RESET_FILTERS, usePluginViews, type ViewFilter, type ViewRow, type ViewState, walkRows } from "../../lib/pluginViews.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups } from "../menus/menuParts.ts";
import { CommandIcon, PluginIcon } from "./pluginIcon.tsx";
import { ListSkeleton } from "./PluginSkeleton.tsx";
import { TONE_COLOR } from "./toneColor.ts";
import "./pluginView.css";

/*
 * A plugin's side view (design §1, §14): the bar (title, toolbar commands, fold), the filter row,
 * the busy bar, and the rows as a tree drawn by the app; or a message. Rows of a `tabs` view open
 * their ticket in the plugin workspace (click: focus stays; Enter: focus to the ticket's title).
 */

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function PluginSidePanel({ item }: { item: SideViewItem }) {
  const { key, decl, plugin } = item;
  const m = plugin.manifest!;
  const state = usePluginViews((s) => s.states[key]);
  const chosen = usePluginViews((s) => s.chosen[key]);
  const search = usePluginViews((s) => s.search[key]) ?? "";
  const body = useRef<HTMLDivElement>(null);
  const shown = usePluginViews((s) => s.tabs[key]?.shown);
  const inSpace = useExplorer((s) => s.pluginSpace?.view === `plugin:${key}`);
  const commands = m.contributes?.commands ?? [];
  const title = (id: string) => commands.find((c) => c.id === id)?.title ?? id;
  const busy = item.running && (!state || state.busy);
  // a first load (nothing to show yet) gets the skeleton; a refresh of rows on screen keeps the thin bar
  const firstLoad = busy && (!state || (!state.rows.length && !state.message));
  return (
    <>
      <ViewBar title={decl.title}>
        {(decl.toolbar ?? []).map((c) => (
          <ActionIconButton key={c} label={title(c)} icon={<CommandIcon name={commands.find((x) => x.id === c)?.icon} fallback={<span>{title(c).slice(0, 1)}</span>} />} size="2xs" color="fg.subtle" disabled={!item.running || !!state?.busy} onClick={() => runViewAction(key, c)} />
        ))}
      </ViewBar>
      <div className="pv-pview" aria-busy={busy || undefined}>
        {/* not before the view has a list to search (Connect …): the search box comes with the filters */}
        {item.running && decl.search && (search || state?.filters) ? (
          <FilterRow>
            <SearchBox viewKey={key} title={decl.title} placeholder={decl.search} value={search} state={state} filters={state?.filters && filterButton(key, decl.title, state.filters, chosen)} onDown={() => body.current?.querySelector<HTMLElement>("[role=tree]")?.focus()} />
          </FilterRow>
        ) : (
          item.running &&
          state?.filters && (
            <FilterRow>
              <FilterButton {...filterButton(key, decl.title, state.filters, chosen)} />
            </FilterRow>
          )
        )}
        {busy && !firstLoad && <ProgressBar value={null} size="xs" label={`Loading ${decl.title}`} />}
        <div ref={body} className="pv-pview__body">
          {!item.running ? (
            <div className="pv-pview__message" role="status">
              <EmptyState icon={<PluginIcon name={decl.icon} size={22} />} title={`${m.name} isn't running`} description={item.reason}>
                <Button size="xs" variant="outline" onClick={openPluginsPage}>
                  Open plugins
                </Button>
              </EmptyState>
            </div>
          ) : state?.message ? (
            <div className="pv-pview__message" role="status">
              <EmptyState icon={<PluginIcon name={decl.icon} size={22} />} title={state.message.title} description={state.message.description}>
                {state.message.action && (
                  <Button size="xs" variant="outline" onClick={() => runViewAction(key, state.message!.action!)}>
                    {state.message.action === RESET_FILTERS ? "Reset filters" : title(state.message.action)}
                  </Button>
                )}
              </EmptyState>
            </div>
          ) : firstLoad ? (
            <ListSkeleton label={decl.title} />
          ) : state ? (
            <RowTree viewKey={key} label={decl.title} rows={state.rows} tabs={!!decl.tabs} title={title} icons={Object.fromEntries(commands.map((c) => [c.id, c.icon]))} shown={inSpace ? shown : undefined} />
          ) : null}
        </div>
      </div>
    </>
  );
}

// ── Search ───────────────────────────────────────────────────────────────────────────────────────

/** The first row a search found that opens a ticket. */
const firstTicket = (rows: readonly ViewRow[]) => [...walkRows(rows)].filter((r) => !r.children?.length && (r.url || r.command || r.actions.length > 0));

/**
 * The search box (Bart 2026-12-23): a ticket number, its link or words. Enter opens the first ticket
 * found (pressed before the answer: the only one found, so a pasted number + Enter opens it),
 * ↓ goes to the results, Escape clears. Right-click is the field's own menu, as in every text field.
 */
function SearchBox({ viewKey, title, placeholder, value, state, filters, onDown }: { viewKey: string; title: string; placeholder: string; value: string; state?: ViewState; filters?: FilterButtonProps; onDown: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  /** Enter pressed for this text while its answer was on the way. */
  const waiting = useRef<string>(undefined);
  const query = value.trim();
  const answered = !!state && !state.busy && state.search === query;
  const open = (r: ViewRow) => (openRow(viewKey, r), focusTicketTitle());
  useEffect(() => {
    if (!answered || waiting.current !== query) return;
    waiting.current = undefined;
    const found = firstTicket(state!.rows);
    if (found.length === 1) open(found[0]!);
  });
  const set = (v: string) => {
    waiting.current = undefined;
    setSearch(viewKey, v);
  };
  return (
    <FilterField
      className="pv-pview__search"
      inputRef={input}
      value={value}
      onValueChange={set}
      placeholder={placeholder}
      label={`Search ${title} tickets`}
      input={{ spellCheck: false, autoComplete: "off" }}
      // a search looks through every ticket, so the filters are off meanwhile
      {...(query ? { extra: <span className="pv-pview__every" title="Searching every ticket. Filters are off.">Every ticket</span> } : filters)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter" && query) {
          const first = answered ? firstTicket(state!.rows)[0] : undefined;
          if (first) open(first);
          else if (!answered) {
            waiting.current = query;
            setSearch(viewKey, value, true);
          }
        } else if (e.key === "ArrowDown") onDown();
        else if (e.key === "Escape" && value) {
          set("");
          e.stopPropagation();
        } else return;
        e.preventDefault();
      }}
    />
  );
}

/** Opens a row's ticket in the workspace; a two-line row's tab names it as the list did: key and title. */
function openRow(viewKey: string, r: ViewRow) {
  const label = r.kicker ? `${r.kicker} ${r.label}` : r.label;
  openTicket(viewKey, { row: r.id, title: label, ...(r.icon ? { icon: r.icon } : {}), ...(r.tone ? { tone: r.tone } : {}), ...(r.url ? { url: r.url } : {}) });
}

// ── Filters ──────────────────────────────────────────────────────────────────────────────────────

/** The view's own filters, one under the other in the Filter menu; those not at their default are what's on. */
function filterButton(viewKey: string, title: string, filters: ViewFilter[], chosen?: Record<string, string>): FilterButtonProps {
  const values = filterValues(filters, chosen);
  const changed = filters.filter((f) => values[f.id] !== f.default);
  return {
    active: changed.map((f) => ({ label: f.options.find((o) => o.id === values[f.id])?.label ?? values[f.id]! })),
    onClearFilters: () => changed.forEach((f) => pickFilter(viewKey, f.id, f.default)),
    menuWidth: "280px",
    menu: () => (
      <div className="pv-pview__filters" role="group" aria-label={`${title} filters`}>
        {filters.map((f) => (
          <FilterChip key={f.id} filter={f} value={values[f.id]!} onPick={(o) => o !== values[f.id] && pickFilter(viewKey, f.id, o)} />
        ))}
      </div>
    ),
  };
}

function FilterChip({ filter, value, onPick }: { filter: ViewFilter; value: string; onPick: (option: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const chip = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ buf: "", at: 0 });
  const label = filter.options.find((o) => o.id === value)?.label ?? value;
  const changed = value !== filter.default;
  const searchable = filter.options.length > 8;
  // ungrouped first, then groups in order of first appearance
  const shownOptions = useMemo(() => {
    const q = fold(query.trim());
    const hits = filter.options.filter((o) => !q || fold(o.label).includes(q));
    const groups = [...new Set(hits.map((o) => o.group ?? ""))].sort((a, b) => (a === "" ? -1 : b === "" ? 1 : 0));
    return groups.flatMap((g) => hits.filter((o) => (o.group ?? "") === g));
  }, [filter.options, query]);
  const openPicker = (o: boolean) => {
    if (o) {
      setQuery("");
      setActive(Math.max(0, filter.options.findIndex((x) => x.id === value)));
    }
    setOpen(o);
  };
  useEffect(() => {
    list.current?.querySelector('[data-active]')?.scrollIntoView({ block: "nearest" });
  }, [active, open]);
  const pick = (id: string) => {
    setOpen(false);
    onPick(id);
    requestAnimationFrame(() => chip.current?.focus());
  };
  const onKey = (e: KeyboardEvent) => {
    const n = shownOptions.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (n) setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
    } else if (e.key === "Home" || e.key === "End") {
      if (e.target === input.current) return;
      e.preventDefault();
      setActive(e.key === "Home" ? 0 : n - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const o = shownOptions[active];
      if (o) pick(o.id);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      requestAnimationFrame(() => chip.current?.focus());
    } else if (!searchable && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // type-ahead in a short list (listbox pattern): the first option starting with what was typed
      const t = typed.current;
      t.buf = e.timeStamp - t.at > 700 ? e.key : t.buf + e.key;
      t.at = e.timeStamp;
      const i = shownOptions.findIndex((o) => fold(o.label).startsWith(fold(t.buf)));
      if (i >= 0) setActive(i);
    }
  };
  const listId = `pv-pfilter-${filter.id}`;
  const heads = shownOptions.map((o, i) => (o.group && o.group !== (shownOptions[i - 1]?.group ?? "") ? o.group : undefined));
  return (
    <Popover
      open={open}
      onOpenChange={openPicker}
      placement="bottom-start"
      width="280px"
      label={`${filter.label} filter`}
      initialFocusEl={searchable ? input : list}
      trigger={
        <button
          ref={chip}
          type="button"
          className="pv-pview__chip"
          data-changed={changed || undefined}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={`${filter.label}: ${label}${changed ? ", changed" : ""}`}
          title={`${filter.label}: ${label}`}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              openPicker(true);
            }
          }}
        >
          <span className="pv-pview__chip-label">{filter.label}</span>
          <span className="pv-pview__chip-value">{label}</span>
          <IconChevronDown size={12} />
        </button>
      }
    >
      <div onKeyDown={onKey}>
        {searchable && (
          <div className="pv-pfilter__input">
            <IconSearch size={13} />
            <input
              ref={input}
              value={query}
              placeholder={filter.options.some((o) => o.group === "People") ? "Filter people…" : "Filter…"}
              aria-controls={listId}
              aria-activedescendant={shownOptions[active] ? `${listId}-${active}` : undefined}
              role="combobox"
              aria-expanded
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
            />
          </div>
        )}
        <div ref={list} id={listId} className="pv-pfilter__list" role="listbox" aria-label={filter.label} tabIndex={searchable ? -1 : 0} aria-activedescendant={!searchable && shownOptions[active] ? `${listId}-${active}` : undefined}>
          {shownOptions.length === 0 && <div className="pv-pfilter__none">Nothing matches</div>}
          {shownOptions.map((o, i) => {
            const head = heads[i];
            return (
              <div key={o.id}>
                {head && (
                  <div className="pv-pfilter__group" role="presentation">
                    <Eyebrow>{head}</Eyebrow>
                  </div>
                )}
                <div id={`${listId}-${i}`} className="pv-pfilter__opt" role="option" aria-selected={o.id === value} data-active={i === active || undefined} onMouseEnter={() => setActive(i)} onClick={() => pick(o.id)}>
                  <span style={{ width: 13, flex: "none", display: "inline-flex" }}>{o.id === value && <IconCheck size={13} />}</span>
                  <span className="pv-pfilter__label" title={o.label}>
                    {o.label}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </Popover>
  );
}

// ── Rows ─────────────────────────────────────────────────────────────────────────────────────────

interface Flat {
  row: ViewRow;
  level: number;
  pos: number;
  size: number;
  parent?: string;
}

function RowTree({ viewKey, label, rows, tabs, title, icons, shown }: { viewKey: string; label: string; rows: ViewRow[]; tabs: boolean; title: (id: string) => string; icons: Record<string, string | undefined>; shown?: string }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [focus, setFocus] = useState<{ id: string; index: number }>();
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; row: ViewRow }>();
  const tree = useRef<HTMLDivElement>(null);
  const isOpen = (r: ViewRow) => open[r.id] ?? r.expanded ?? false;
  const flat = useMemo(() => {
    const out: Flat[] = [];
    const walk = (list: ViewRow[], level: number, parent?: string) =>
      list.forEach((r, i) => {
        out.push({ row: r, level, pos: i + 1, size: list.length, parent });
        if (r.children?.length && (open[r.id] ?? r.expanded)) walk(r.children, level + 1, r.id);
      });
    walk(rows, 1);
    return out;
  }, [rows, open]);
  // the focused row is kept by id across updates; gone → the row now at its index
  const fi = focus ? flat.findIndex((f) => f.row.id === focus.id) : 0;
  const focusIndex = fi >= 0 ? fi : Math.min(focus?.index ?? 0, flat.length - 1);
  const current = flat[focusIndex];
  const setFocused = (id: string) => setFocus({ id, index: Math.max(0, flat.findIndex((f) => f.row.id === id)) });
  useEffect(() => {
    tree.current?.querySelector("[data-focused]")?.scrollIntoView({ block: "nearest" });
  }, [focusIndex]);

  const opens = (r: ViewRow) => !r.children?.length && (!!r.url || !!r.command || r.actions.length > 0);
  const activate = (r: ViewRow, how: "click" | "enter") => {
    if (r.children?.length) return setOpen((o) => ({ ...o, [r.id]: !isOpen(r) }));
    if (tabs) {
      if (!opens(r)) return;
      openRow(viewKey, r);
      if (how === "enter") focusTicketTitle();
      return;
    }
    if (r.command) runViewAction(viewKey, r.command, r.id);
    else if (r.url) openInBrowser(r.url);
  };
  const entries = (r: ViewRow): MenuEntry[] => {
    const ticket = tabs && opens(r);
    const out = groups(
      [
        ...(ticket ? [{ type: "item" as const, value: "@ticket", label: "Open", onSelect: () => activate(r, "enter") }] : []),
        ...(r.url ? [{ type: "item" as const, value: "@open", label: "Open in browser", icon: <IconOpen size={13} />, onSelect: () => openInBrowser(r.url!) }] : []),
      ],
      r.actions.map((a) => ({ type: "item" as const, value: a, label: title(a), icon: <CommandIcon name={icons[a]} />, onSelect: () => runViewAction(viewKey, a, r.id) })),
      [
        ...(ticket ? [{ type: "item" as const, value: "@copy-key", label: "Copy key", onSelect: () => copyText(r.id, "the key") }] : []),
        ...(r.url ? [{ type: "item" as const, value: "@copy-link", label: "Copy link", onSelect: () => copyText(r.url!, "the link") }] : []),
      ],
    );
    return out.length ? out : [{ type: "item", value: "none", label: "No actions", disabled: true, onSelect: () => {} }];
  };
  const onKey = (e: KeyboardEvent) => {
    if (!current) return;
    const r = current.row;
    const to = (i: number) => {
      const f = flat[Math.max(0, Math.min(flat.length - 1, i))];
      if (f) setFocused(f.row.id);
    };
    if (e.key === "ArrowDown") to(focusIndex + 1);
    else if (e.key === "ArrowUp") to(focusIndex - 1);
    else if (e.key === "Home") to(0);
    else if (e.key === "End") to(flat.length - 1);
    else if (e.key === "ArrowRight") {
      if (r.children?.length && !isOpen(r)) setOpen((o) => ({ ...o, [r.id]: true }));
      else if (r.children?.length) to(focusIndex + 1);
      else return;
    } else if (e.key === "ArrowLeft") {
      if (r.children?.length && isOpen(r)) setOpen((o) => ({ ...o, [r.id]: false }));
      else if (current.parent) setFocused(current.parent);
      else return;
    } else if (e.key === "Enter") activate(r, "enter");
    else if ((e.key === "F10" && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) || e.key === "ContextMenu") {
      const el = tree.current?.querySelector<HTMLElement>("[data-focused]")?.getBoundingClientRect();
      setMenu({ at: { x: (el?.left ?? 0) + 24, y: el?.bottom ?? 0 }, row: r });
    } else return;
    e.preventDefault();
  };
  /** A row's hover actions and its badge (a section's count). */
  const rowTail = (r: ViewRow) => (
    <>
      {r.actions.length > 0 && (
        <span className="pv-pview__actions">
          {r.actions.map((a) => (
            <ActionIconButton
              key={a}
              label={title(a)}
              icon={<CommandIcon name={icons[a]} size={12} fallback={<span>{title(a).slice(0, 1)}</span>} />}
              size="2xs"
              color="fg.subtle"
              tabIndex={-1}
              tooltip="native"
              onClick={(e) => {
                e.stopPropagation();
                runViewAction(viewKey, a, r.id);
              }}
            />
          ))}
        </span>
      )}
      {r.badge && <span className="pv-pview__desc pv-pview__badge">{r.badge}</span>}
    </>
  );
  if (!rows.length) return null;
  return (
    <div ref={tree} className="pv-pview__tree" role="tree" aria-label={label} tabIndex={0} onKeyDown={onKey} aria-activedescendant={current ? `pv-prow-${current.row.id}` : undefined}>
      {flat.map((f, i) => {
        const r = f.row;
        return (
          <div
            key={r.id}
            id={`pv-prow-${r.id}`}
            className="pv-pview__row"
            data-section={r.section || undefined}
            data-two={(!!r.kicker && !r.section) || undefined}
            role="treeitem"
            aria-level={f.level}
            aria-setsize={f.size}
            aria-posinset={f.pos}
            aria-expanded={r.children?.length ? isOpen(r) : undefined}
            aria-selected={i === focusIndex}
            aria-label={[r.kicker, r.label].filter(Boolean).join(" ") + (r.description ? `, ${r.description}` : "") + (r.section && r.badge ? `, ${r.badge}` : "")}
            data-focused={i === focusIndex || undefined}
            data-shown={(tabs && shown === r.id) || undefined}
            data-row={r.id}
            style={{ paddingLeft: r.section ? 6 : 6 + (f.level - (f.parent && rows.some((x) => x.id === f.parent && x.section) ? 2 : 1)) * 12 + (r.kicker ? 6 : 0) }}
            onClick={() => {
              setFocused(r.id);
              activate(r, "click");
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setFocused(r.id);
              setMenu({ at: { x: e.clientX, y: e.clientY }, row: r });
            }}
          >
            {r.kicker && !r.section ? (
              // two lines: the key and the status (in the icon's colour), then the title (design B, Bart 2026-12-15)
              <>
                <span className="pv-pview__line">
                  <PluginIcon name={r.icon} tone={r.tone} size={12} />
                  <span className="pv-pview__kicker">{r.kicker}</span>
                  {r.description && (
                    <span className="pv-pview__status" style={{ color: TONE_COLOR[r.tone ?? "default"] }}>
                      · {r.description}
                    </span>
                  )}
                  <span className="pv-pview__spacer" />
                  {rowTail(r)}
                </span>
                <span className="pv-pview__title2">{r.label}</span>
              </>
            ) : (
              <>
                <span className="pv-pview__chev" data-open={(r.children?.length && isOpen(r)) || undefined}>
                  {r.children?.length ? <IconChevronRight size={12} /> : null}
                </span>
                {!r.section && <PluginIcon name={r.icon} tone={r.tone} />}
                <span className="pv-pview__label">{r.label}</span>
                {r.description && <span className="pv-pview__desc">{r.description}</span>}
                <span className="pv-pview__spacer" />
                {rowTail(r)}
              </>
            )}
          </div>
        );
      })}
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu ? entries(menu.row) : []} title={menu?.row.label} />
    </div>
  );
}
