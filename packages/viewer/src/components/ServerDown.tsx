import { ActionIconButton, Button, Spinner } from "@pervidere/design-system";
import { IconClose, IconWarning } from "@pervidere/design-system/icons";
import { checkServer, hideServerNotice, lastProjectName, lastServerLog, useServerLink } from "../lib/serverLink.ts";
import { serverDownEntries } from "./menus/serverDownMenu.tsx";
import { openMenu } from "../lib/menuHost.ts";
import "./serverDown.css";

/**
 * The app's server doesn't answer: said in words, with the way out. A strip over the window while a
 * project is on screen (everything stays usable, saves go to disk once it answers; it can be hidden, the
 * status bar says it then), the main area when there's none yet.
 */
export function ServerDown({ full }: { full?: boolean }) {
  const down = useServerLink((s) => s.down);
  const hidden = useServerLink((s) => s.hidden);
  if (!down || (hidden && !full)) return null;
  const project = lastProjectName();
  const log = lastServerLog();
  return (
    <div className="pv-serverdown" data-full={full || undefined} role="alert" tabIndex={-1} data-menu="" onContextMenu={(e) => openMenu(e, serverDownEntries(log, full ? undefined : "strip"), "The app's server")}>
      <IconWarning size={full ? 22 : 14} aria-hidden />
      <div className="pv-serverdown__text">
        <b>Can't reach the app's server</b>
        <span>
          {full ? (project ? `${project} opens again as soon as it answers.` : "Your project opens as soon as it answers.") : "Keep working: what you save goes to disk as soon as it answers."} If it doesn't come back, restart the app.
        </span>
        {full && log && <span className="pv-serverdown__log">Its log: {log}</span>}
      </div>
      <span className="pv-serverdown__trying">
        <Spinner size="xs" /> Trying again…
      </span>
      <Button size="xs" variant="outline" onClick={() => void checkServer()}>
        Try now
      </Button>
      {!full && <ActionIconButton label="Hide" icon={<IconClose />} size="xs" onClick={() => hideServerNotice()} />}
    </div>
  );
}

/** The status bar while the strip is hidden and the server still doesn't answer: a press shows the strip again. */
export function ServerDownStatusItem() {
  const shown = useServerLink((s) => s.down && s.hidden);
  if (!shown) return null;
  return (
    <button type="button" className="pv-status__warnings" data-menu="" data-new="" data-server-down="" title="Can't reach the app's server. What you save goes to disk as soon as it answers." onClick={() => hideServerNotice(false)} onContextMenu={(e) => openMenu(e, () => serverDownEntries(lastServerLog(), "status"), "The app's server")}>
      <IconWarning size={13} aria-hidden /> No server
    </button>
  );
}
