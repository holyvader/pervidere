import { ActionIconButton, Button, Panel, PanelBar, SegmentedControl } from "@pervidere/design-system";
import { IconClose } from "@pervidere/design-system/icons";
import { aiName, currentEngine } from "../../lib/agent.ts";
import { useAssistants } from "../../lib/assistants.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { type OverviewCard, type OverviewTab, type OverviewUnit, SIDE_W, unpick, useOverview } from "../../lib/overview.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { rowActions, ticketActions } from "../projects/panelRows.ts";
import { badgeMenuEntries } from "../projects/projectsMenus.tsx";
import { RequestNumber } from "../projects/RequestNumber.tsx";
import { goTo } from "./overviewActions.ts";
import { CheckoutLine, plural, StatusLines, TicketKey, useCounts, useRequest, useTicketStatus } from "./OverviewCards.tsx";
import { Changes } from "./OverviewChanges.tsx";
import { ProjectChat, TicketChats } from "./OverviewChat.tsx";
import { projectMenu, ticketMenu } from "./overviewMenus.tsx";

/* The Overview's side panel, about the card or the ticket that is picked: what it is, then Changes or Chat. */

export function OverviewSide({ unit, card }: { unit: OverviewUnit; /** One project; without it the panel is about the ticket. */ card?: OverviewCard }) {
  const [width, setWidth] = usePersistentState("pervidere.overview.width", SIDE_W);
  const cards = card ? [card] : unit.cards;
  const issue = unit.ticket?.issue;
  const request = useRequest(card ?? unit.cards[0]!);
  const folded = useOverview((s) => !!s.folded[unit.key]);
  const name = card?.name ?? issue!.title;
  const menu = () => (card ? projectMenu(card, request, true) : ticketMenu(unit, folded));
  const ticketRow = unit.cards[0]!;
  const status = useTicketStatus(issue);
  const ticket = issue && (
    <>
      <TicketKey row={ticketRow.row} open={() => ticketActions(unit.ticket!).ticket(false)} menu={(e) => openMenu(e, () => badgeMenuEntries(ticketRow.row, rowActions(ticketRow.group, ticketRow.row)), issue.kicker)} />
      {card ? <span className="pv-ov__said">{issue.title}</span> : <span>{[status, plural(unit.ticket!.projects, "project")].filter(Boolean).join(" · ")}</span>}
    </>
  );
  return (
    <Panel resize={{ width, onWidthChange: setWidth, min: 340, max: 900, defaultWidth: SIDE_W }}>
      <div className="pv-ov__side" role="region" aria-label={card ? `Project ${name}` : `Ticket ${issue!.kicker}`} data-overview-side={card?.key ?? unit.key} onContextMenu={(e) => openMenu(e, menu, name)}>
        <PanelBar label={<span className="pv-ov__side-name" title={name}>{name}</span>}>
          {card && (
            <Button size="xs" variant="outline" flexShrink={0} onClick={() => void goTo(card.row)}>
              Open project
            </Button>
          )}
          <ActionIconButton label="Close (Esc)" icon={<IconClose />} size="xs" onClick={unpick} />
        </PanelBar>
        <div className="pv-ov__facts">
          {card ? (
            <>
              <div className="pv-ov__l2">
                <CheckoutLine row={card.row} />
                {request && (
                  <span className="pv-ov__end">
                    <RequestNumber r={request} dir={card.row.dir} />
                  </span>
                )}
              </div>
              {ticket && <div className="pv-ov__l2">{ticket}</div>}
              <StatusLines card={card} onAnswer={() => useOverview.setState({ tab: "chat" })} />
            </>
          ) : (
            <div className="pv-ov__l2">{ticket}</div>
          )}
        </div>
        <Tabs cards={cards} />
        <Body unit={unit} card={card} cards={cards} />
      </div>
    </Panel>
  );
}

const useTab = (): OverviewTab => {
  const tab = useOverview((s) => s.tab);
  useAssistants((s) => s.on);
  return currentEngine() ? tab : "changes";
};
function Tabs({ cards }: { cards: readonly OverviewCard[] }) {
  const tab = useTab();
  const files = useCounts(cards.map((c) => c.row))?.files;
  const asks = cards.filter((c) => c.row.activity === "needs-input").length;
  const works = cards.some((c) => c.row.activity === "working");
  if (!currentEngine()) return null;
  return (
    <PanelBar
      label="View"
      tabs={
        <SegmentedControl
          look="line"
          label={`Changes or the chat with ${aiName()}`}
          value={tab}
          onValueChange={(v) => useOverview.setState({ tab: v as OverviewTab })}
          options={[
            { value: "changes", label: files ? `Changes ${files}` : "Changes" },
            { value: "chat", label: asks ? "Chat · asks you" : works ? "Chat · working" : "Chat", marked: asks > 0 },
          ]}
        />
      }
    />
  );
}
function Body({ unit, card, cards }: { unit: OverviewUnit; card?: OverviewCard; cards: readonly OverviewCard[] }) {
  const tab = useTab();
  if (tab === "changes") return <Changes key={card?.key ?? unit.key} cards={cards} />;
  return card ? <ProjectChat key={card.key} card={card} /> : <TicketChats key={unit.key} unit={unit} />;
}
