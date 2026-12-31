import { NoticeCard } from "@pervidere/design-system";
import { openMenu } from "../lib/menuHost.ts";
import { usePanel } from "../lib/panel.ts";
import { useExplorer } from "../store.ts";
import { noticeEntries } from "./menus/noticeMenu.tsx";
import "./notice.css";

const close = () => useExplorer.getState().notify(undefined);

/** A message's words, the names in `backticks` in the code font. */
const words = (text: string) => text.split(/`([^`\n]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));

/**
 * The app's short message (store `notice`), at the bottom of the main area whatever is in it; it goes by itself.
 * In Claude's dock mode it stands over the message box.
 */
export function Notice() {
  const notice = useExplorer((s) => s.notice);
  const kind = useExplorer((s) => s.noticeKind ?? "info");
  const action = useExplorer((s) => s.noticeAction);
  const covered = useExplorer((s) => !!s.pluginSpace);
  const panel = usePanel((s) => (s.open ? s.height : 0));
  if (!notice) return null;
  const act = action && { label: action.label, run: () => (close(), action.run()) };
  return (
    <div className="pv-noticeplace" style={{ "--under": `${covered ? 0 : panel}px` } as React.CSSProperties}>
      <NoticeCard kind={kind} action={act && { label: act.label, onClick: act.run }} onClose={close} onContextMenu={(e) => openMenu(e, noticeEntries(notice, close, act), "Message")}>
        {words(notice)}
      </NoticeCard>
    </div>
  );
}
