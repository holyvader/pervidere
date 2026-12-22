import { Button, Spinner } from "@rae/design-system";
import { IconWarning } from "@rae/design-system/icons";
import { checkServer, lastProjectName, lastServerLog, useServerLink } from "../lib/serverLink.ts";
import { serverDownEntries } from "./menus/serverDownMenu.tsx";
import { openMenu } from "./menus/menuHost.ts";
import "./serverDown.css";

/**
 * The app's server doesn't answer: said in words, with the way out. A strip over the window while a
 * project is on screen (it stays readable; nothing is saved), the main area when there's none yet.
 */
export function ServerDown({ full }: { full?: boolean }) {
  const down = useServerLink((s) => s.down);
  if (!down) return null;
  const project = lastProjectName();
  const log = lastServerLog();
  return (
    <div className="rae-serverdown" data-full={full || undefined} role="alert" tabIndex={-1} data-menu="" onContextMenu={(e) => openMenu(e, serverDownEntries(log), "The app's server")}>
      <IconWarning size={full ? 22 : 14} aria-hidden />
      <div className="rae-serverdown__text">
        <b>Can't reach the app's server</b>
        <span>
          {full ? (project ? `${project} opens again as soon as it answers.` : "Your project opens as soon as it answers.") : "Reading and saving wait until it answers; what you typed stays here."} If it doesn't come back, restart the app.
        </span>
        {full && log && <span className="rae-serverdown__log">Its log: {log}</span>}
      </div>
      <span className="rae-serverdown__trying">
        <Spinner size="xs" /> Trying again…
      </span>
      <Button size="xs" variant="outline" onClick={() => void checkServer()}>
        Try now
      </Button>
    </div>
  );
}
