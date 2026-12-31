import { NOTICE_ICONS, Popover } from "@pervidere/design-system";
import { IconBell, IconClose } from "@pervidere/design-system/icons";
import { clearNotices, type FlowNotice, openNotice, removeNotice, showNotices, unseen, useFlowNotices } from "../lib/flowNotices.ts";
import { openMenu } from "../lib/menuHost.ts";
import { labelOf } from "../lib/projectLabels.ts";
import { useStatusItem } from "../lib/statusItems.ts";
import { useExplorer } from "../store.ts";
import { notificationEntries, notificationsAreaEntries } from "./menus/notificationsMenu.tsx";
import { noticeWords } from "./Notice.tsx";

/*
 * The status bar's bell (lib/flowNotices.ts, IDE-214): what flows told you, newest first, with how many
 * you haven't seen. Not there while there are none.
 */
export function NotificationsChip() {
  const list = useFlowNotices((s) => s.list);
  const open = useFlowNotices((s) => s.open);
  const ticked = useStatusItem("notifications");
  if (!list.length || (!ticked && !open)) return null;
  const n = unseen(list);
  const area = () => notificationsAreaEntries(useFlowNotices.getState().list);
  return (
    <Popover
      open={open}
      onOpenChange={showNotices}
      label="Notifications"
      placement="top-start"
      width="440px"
      trigger={
        <button type="button" className="pv-status__bell" data-menu data-new={n > 0 || undefined} aria-label={n ? `${n} new ${n === 1 ? "notification" : "notifications"}` : "Notifications"} title="What your flows told you" onContextMenu={(e) => openMenu(e, () => notificationsAreaEntries(useFlowNotices.getState().list, () => showNotices(true)), "Notifications")}>
          <IconBell size={13} aria-hidden /> {n || null}
        </button>
      }
    >
      <div className="pv-warnings" onContextMenu={(e) => openMenu(e, area, "Notifications")}>
        <div className="pv-warnings__head">
          <span>Notifications</span>
          <button type="button" className="pv-warnings__clear" onClick={clearNotices}>
            Clear all
          </button>
        </div>
        <ul className="pv-warnings__list">
          {list.map((x) => (
            <Row key={x.id} n={x} />
          ))}
        </ul>
      </div>
    </Popover>
  );
}

/** The time today, the day before that. */
const when = (at: number) => {
  const d = new Date(at);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString([], { day: "numeric", month: "short" });
};

function Row({ n }: { n: FlowNotice }) {
  const here = useExplorer((s) => s.snapshot?.rootDir);
  const Icon = NOTICE_ICONS[n.tone];
  return (
    <li
      className="pv-notes__row"
      data-kind={n.tone}
      data-menu
      tabIndex={0}
      title={n.chat ? "Open the chat it ran in" : "Open its run"}
      onClick={() => openNotice(n.id)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openNotice(n.id);
        } else if (e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          removeNotice(n.id);
        }
      }}
      onContextMenu={(e) => (e.stopPropagation(), openMenu(e, () => notificationEntries(n), "Notification"))}
    >
      <Icon size={14} className="pv-notes__icon" aria-hidden />
      <div className="pv-notes__words">
        <div className="pv-notes__head">
          <b>{n.root === here ? n.flow : `${n.flow} · ${labelOf(n.root)}`}</b>
          <span>{when(n.at)}</span>
        </div>
        <div>{noticeWords(n.text)}</div>
      </div>
      <button type="button" className="pv-warnings__x" aria-label="Remove" title="Remove" onClick={(e) => (e.stopPropagation(), removeNotice(n.id))}>
        <IconClose size={11} aria-hidden />
      </button>
    </li>
  );
}
