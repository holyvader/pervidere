import { NoticeCard } from "@pervidere/design-system";
import { useEffect, useReducer } from "react";
import { lookedAt, openNotice, passAll, passNotice, useFlowNotices } from "../lib/flowNotices.ts";
import { runInView } from "../lib/flowPill.ts";
import { openMenu } from "../lib/menuHost.ts";
import { labelOf } from "../lib/projectLabels.ts";
import { usePanel } from "../lib/panel.ts";
import { useExplorer } from "../store.ts";
import { flowNoticeEntries } from "./menus/notificationsMenu.tsx";
import { noticeEntries } from "./menus/noticeMenu.tsx";
import "./notice.css";

const close = () => useExplorer.getState().notify(undefined);

/** A message's words, the names in `backticks` in the code font. */
export const noticeWords = (text: string) => text.split(/`([^`\n]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));

/**
 * The app's short message (store `notice`), at the bottom of the main area whatever is in it; it goes by itself.
 * In Claude's dock mode it stands over the message box. A flow's notification waits while one is shown.
 */
export function Notice() {
  const notice = useExplorer((s) => s.notice);
  const kind = useExplorer((s) => s.noticeKind ?? "info");
  const action = useExplorer((s) => s.noticeAction);
  const covered = useExplorer((s) => !!s.pluginSpace);
  const panel = usePanel((s) => (s.open ? s.height : 0));
  if (!notice) return <FlowNoticeCard under={covered ? 0 : panel} />;
  const act = action && { label: action.label, run: () => (close(), action.run()) };
  return (
    <div className="pv-noticeplace" style={{ "--under": `${covered ? 0 : panel}px` } as React.CSSProperties}>
      <NoticeCard kind={kind} action={act && { label: act.label, onClick: act.run }} onClose={close} onContextMenu={(e) => openMenu(e, noticeEntries(notice, close, act), "Message")}>
        {noticeWords(notice)}
      </NoticeCard>
    </div>
  );
}

const LOOK = 250;
/** What a flow told you (lib/flowNotices.ts), the oldest first, under the flow's name so it can't pass for the app's own words. */
function FlowNoticeCard({ under }: { under: number }) {
  const n = useFlowNotices((s) => s.list.find((x) => x.id === s.line[0]));
  const waiting = useFlowNotices((s) => s.line.length);
  const here = useExplorer((s) => s.snapshot?.rootDir);
  // looked at again as time goes: what is on screen beside it may change
  const [, again] = useReducer((x: number) => x + 1, 0);
  const id = n?.id;
  useEffect(() => {
    if (!id) return;
    const t = setInterval(() => (lookedAt(id, LOOK), again()), LOOK);
    return () => clearInterval(t);
  }, [id]);
  if (!n) return null;
  const open = runInView(n) ? undefined : { label: n.chat ? "Open chat" : "Open run", run: () => openNotice(n.id) };
  const shut = () => passNotice(n.id, true);
  return (
    <div className="pv-noticeplace" data-flow-notice="" style={{ "--under": `${under}px` } as React.CSSProperties}>
      <NoticeCard
        key={n.id}
        kind={n.tone}
        title={n.root === here ? n.flow : `${n.flow} · ${labelOf(n.root)}`}
        aside={waiting > 1 ? `1 of ${waiting}` : undefined}
        action={open && { label: open.label, onClick: open.run }}
        onClose={shut}
        onContextMenu={(e) => openMenu(e, () => flowNoticeEntries(n, { open: open?.run, close: shut, closeAll: waiting > 1 ? passAll : undefined }), "Notification")}
      >
        {noticeWords(n.text)}
      </NoticeCard>
    </div>
  );
}
