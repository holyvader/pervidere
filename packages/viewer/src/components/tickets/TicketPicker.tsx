import { Alert, Button, EmptyState, HStack, Modal, SearchInput, SegmentedControl, Spinner } from "@pervidere/design-system";
import { IconTicket } from "@pervidere/design-system/icons";
import { useId, useMemo, useRef, useState } from "react";
import { runViewAction, sideViewItem } from "../../lib/pluginBridge.ts";
import { usePluginUi } from "../../lib/pluginUi.ts";
import { openPluginsPage } from "../../lib/plugins.ts";
import { RESET_FILTERS, usePluginViews } from "../../lib/pluginViews.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { useProjectsPanel } from "../../lib/projectsPanel.ts";
import { attachedBranches, closeTicketPick, issueId, knownAttached, type PickAsk, type PickRow, type PickSection, pickSections, searchTickets, trackers, useTicketPick } from "../../lib/ticketPick.ts";
import { onDialogMenu } from "../gitlog/gitLogMenus.tsx";
import { TicketBadge } from "./TicketBadge.tsx";
import { pickerMenu } from "./ticketMenus.tsx";
import "./tickets.css";

/** "Attach a ticket": the trackers' tickets under one search, one picked (lib/ticketPick.ts). Mounted once, in App. */
export function TicketPicker() {
  const ask = useTicketPick((s) => s.ask);
  return ask ? <Picker ask={ask} /> : null;
}

function Picker({ ask }: { ask: PickAsk }) {
  const { query, only } = useTicketPick();
  const states = usePluginViews((s) => s.states);
  const tabs = usePluginViews((s) => s.tabs);
  // which trackers are on is read from the plugins' state
  usePlugins((s) => s.runtime);
  usePlugins((s) => s.consents);
  usePlugins((s) => s.list);
  const list = useProjectsPanel((s) => s.list);
  const issues = usePluginUi((s) => s.git?.overview.issues);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- knownAttached reads both
  const attached = useMemo(() => attachedBranches(knownAttached()), [list, issues]);
  const all = trackers();
  const sections = pickSections({ trackers: all, states, tabs, query, only });
  const rows = sections.flatMap((s) => s.rows);
  const now = ask.current && issueId(ask.current);
  const [chosen, choose] = useState<string>();
  // the picked row while it is listed, else the first that isn't on the branch already
  const selected = rows.find((r) => r.id === chosen) ?? rows.find((r) => r.id !== now);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const listId = useId();
  const optionId = (r: PickRow) => `${listId}-${rows.indexOf(r)}`;

  const attach = async (r = selected) => {
    if (!r || busy) return;
    choose(r.id);
    setBusy(true);
    setError(undefined);
    const e = (await ask.onPick(r.issue))?.error;
    setBusy(false);
    if (e) setError(e);
    else closeTicketPick();
  };
  const move = (by: number) => {
    if (!rows.length) return;
    const at = selected ? rows.indexOf(selected) : -1;
    const next = rows[Math.min(rows.length - 1, Math.max(0, at + by))]!;
    choose(next.id);
    box.current?.querySelector(`[data-ticket="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const type = (text: string, at?: boolean) => {
    choose(undefined);
    setError(undefined);
    searchTickets(text, at);
  };
  const label = (r?: PickRow) => (r ? `Attach ${r.issue.kicker}` : "Attach");
  const menu = (target: EventTarget | null) => {
    const el = target as HTMLElement | null;
    const id = el?.closest<HTMLElement>("[data-ticket]")?.dataset.ticket;
    // from the keyboard the event is on the list: the picked row's
    const r = id ? rows.find((x) => x.id === id) : el === box.current ? selected : undefined;
    return pickerMenu({ issue: r?.issue, attach: r && (() => void attach(r)), label: label(r), query, clear: () => type(""), cancel: closeTicketPick });
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && closeTicketPick()}
      title={ask.current ? "Change the ticket" : "Attach a ticket"}
      description={
        ask.target ? (
          <>
            To the branch <code className="pv-ticket__code">{ask.target.branch}</code> in {ask.target.where}. The branch keeps its name.
          </>
        ) : (
          "To the new branch."
        )
      }
      size="lg" resizeId="ticket"
      initialFocusEl={input}
      footer={
        <HStack>
          <Button variant="outline" onClick={closeTicketPick}>
            Cancel
          </Button>
          <Button colorPalette="accent" loading={busy} disabled={!selected} onClick={() => void attach()} data-ticket-ok="">
            {label(selected)}
          </Button>
        </HStack>
      }
    >
      <div className="pv-ticket" data-ticket-picker="" onContextMenu={(e) => onDialogMenu(e, menu)}>
        {all.length === 0 ? (
          <EmptyState icon={<IconTicket size={22} />} title="Jira and Linear are off" description="Turn one on in Settings to attach its tickets.">
            <Button size="xs" variant="outline" onClick={() => (closeTicketPick(), openPluginsPage())}>
              Open plugins
            </Button>
          </EmptyState>
        ) : (
          <>
            <div className="pv-ticket__bar">
              <SearchInput
                ref={input}
                size="sm"
                value={query}
                onValueChange={(v) => type(v)}
                placeholder="Number, title or a pasted link"
                aria-label="Search tickets"
                role="combobox"
                aria-expanded
                aria-controls={listId}
                aria-activedescendant={selected ? optionId(selected) : undefined}
                spellCheck={false}
                autoComplete="off"
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "ArrowDown") move(1);
                  else if (e.key === "ArrowUp") move(-1);
                  else if (e.key === "Enter") {
                    if (selected) void attach();
                    else searchTickets(query, true);
                  } else return;
                  e.preventDefault();
                }}
              />
              {all.length > 1 && <SegmentedControl label="Tickets from" value={only} onValueChange={(v) => useTicketPick.setState({ only: v })} options={[{ value: "all", label: "All" }, ...all.map((t) => ({ value: t.key, label: t.name }))]} />}
            </div>
            <div
              ref={box}
              id={listId}
              className="pv-ticket__list"
              role="listbox"
              aria-label="Tickets"
              tabIndex={0}
              data-menu=""
              aria-activedescendant={selected ? optionId(selected) : undefined}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "ArrowDown") move(1);
                else if (e.key === "ArrowUp") move(-1);
                else if (e.key === "Enter") void attach();
                else return;
                e.preventDefault();
              }}
            >
              {sections.map((s) => (
                <div key={s.title} role="group" aria-label={s.title}>
                  <div className="pv-ticket__section">
                    {s.title}
                    {s.busy && <Spinner size="xs" aria-label={`Reading ${s.title}`} />}
                  </div>
                  {s.message && <Message m={s.message} />}
                  {s.rows.map((r) => {
                    const on = attached[r.id];
                    return (
                      <div key={r.id} id={optionId(r)} role="option" aria-selected={r === selected} className="pv-ticket__row" data-ticket={r.id} onClick={() => choose(r.id)} onDoubleClick={() => void attach(r)}>
                        <span className="pv-ticket__key">
                          <TicketBadge issue={r.issue} />
                        </span>
                        <span className="pv-ticket__what">
                          <span className="pv-ticket__name">{r.issue.title}</span>
                          <span className="pv-ticket__sub">{r.sub}</span>
                        </span>
                        {on && <span className="pv-ticket__sub">{r.id === now ? "on this branch" : `on ${on[0]}${on.length > 1 ? ` +${on.length - 1}` : ""}`}</span>}
                      </div>
                    );
                  })}
                </div>
              ))}
              {!sections.length && <div className="pv-ticket__sub pv-ticket__note">No open tickets in your lists. Search for one above.</div>}
            </div>
          </>
        )}
        {error && <Alert status="error" title={error} />}
      </div>
    </Modal>
  );
}

/** What a tracker says instead of tickets, with its button ("Connect Jira" · Set API Token). */
function Message({ m }: { m: NonNullable<PickSection["message"]> }) {
  const command = m.action && sideViewItem(m.key)?.plugin.manifest?.contributes?.commands?.find((c) => c.id === m.action)?.title;
  return (
    <div className="pv-ticket__message" role="status">
      <span className="pv-ticket__what">
        <span className="pv-ticket__name">{m.title}</span>
        {m.description && <span className="pv-ticket__sub">{m.description}</span>}
      </span>
      {m.action && (
        <Button size="xs" variant="outline" onClick={() => runViewAction(m.key, m.action!)}>
          {m.action === RESET_FILTERS ? "Reset filters" : (command ?? m.action)}
        </Button>
      )}
    </div>
  );
}
