import { IconArrowUp } from "@pervidere/design-system/icons";
import { chipLabel, dismissSync, openSyncNews, useSyncNews } from "../../lib/syncNews.ts";
import { useUpdatesSettings } from "../../lib/updatesSettings.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { syncAreaEntries } from "./updatesMenus.tsx";
import { openSettings, showInGitLog, showSyncOnDiagram } from "./syncActions.ts";

/*
 * The status bar's "master +2" (lib/syncNews.ts): the last sync of the open project, kept until the
 * next one or until it's dismissed; a click opens What changed again. Off with Settings › Updates.
 */
export function SyncChip() {
  const record = useSyncNews((s) => s.record);
  const on = useUpdatesSettings((s) => s.chip);
  if (!record || !on) return null;
  return (
    <button
      type="button"
      className="pv-status__sync"
      data-menu
      data-testid="sync-chip"
      title={`What changed: ${record.count} ${record.count === 1 ? "commit" : "commits"} from ${record.target}`}
      onClick={() => void openSyncNews()}
      onContextMenu={(e) =>
        openMenu(
          e,
          () =>
            syncAreaEntries(record, useSyncNews.getState().result?.commits ?? [], {
              show: () => void openSyncNews(),
              diagram: () => showSyncOnDiagram(record),
              gitLog: () => showInGitLog(record.dir),
              settings: openSettings,
              dismiss: dismissSync,
            }),
          "What changed",
        )
      }
    >
      <IconArrowUp size={12} aria-hidden /> {chipLabel(record)}
    </button>
  );
}
