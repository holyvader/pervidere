import { Box, Button, Flex, Modal, ProgressBar, Text, textPx } from "@pervidere/design-system";
import { IconDownload } from "@pervidere/design-system/icons";
import { type MouseEvent as ReactMouseEvent, useMemo, useState } from "react";
import { cancelAppUpdate, checkForUpdate, closeAppUpdate, installAppUpdate, openAppUpdate, percentOf, restartToUpdate, skipAppUpdate, updateChipLabel, updateItems, useAppUpdate } from "../../lib/appUpdate.ts";
import { useExplorer } from "../../store.ts";
import { openMenu } from "../menus/menuHost.ts";
import { appUpdateEntries } from "./updatesMenus.tsx";
import { ChangeRow } from "./WhatsNewDialog.tsx";

/*
 * The desktop app's update (lib/appUpdate.ts): the status bar chip and the dialog with what the new
 * version changes, its download and the restart.
 */

const openSettings = () => {
  closeAppUpdate();
  useExplorer.getState().setSettingsOpen(true, "Updates");
};
const openPage = (url: string) => window.open(url, "_blank", "noopener");
const mb = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

const menuOf = (e: ReactMouseEvent | MouseEvent, chip: boolean) =>
  openMenu(
    e,
    () => {
      const { state } = useAppUpdate.getState();
      return appUpdateEntries(state, updateItems(state), { ...(chip ? { show: () => openAppUpdate(false) } : {}), check: () => openAppUpdate(), page: openPage, settings: openSettings, skip: skipAppUpdate });
    },
    "Update",
  );

export function AppUpdateChip() {
  const label = useAppUpdate((s) => updateChipLabel(s.state, s.skipped));
  if (!label) return null;
  return (
    <button type="button" className="pv-status__sync" data-menu data-testid="update-chip" title="A new version of Pervidere" onClick={() => openAppUpdate(false)} onContextMenu={(e) => menuOf(e, true)}>
      <IconDownload size={12} aria-hidden /> {label}
    </button>
  );
}

export function AppUpdateDialog() {
  const open = useAppUpdate((s) => s.open);
  const s = useAppUpdate((x) => x.state);
  const items = useMemo(() => updateItems(s), [s]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const r = s.release;
  const busy = s.phase === "downloading" || s.phase === "verifying";
  const title = r ? `Pervidere ${r.version} is available` : s.phase === "checking" ? "Checking for updates…" : s.error ? "Couldn't check for updates" : "Pervidere is up to date";
  const area = (e: ReactMouseEvent | MouseEvent) => menuOf(e, false);

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && closeAppUpdate()}
      size="md"
      title={title}
      description={`You have ${s.version ?? "this version"}${r ? ` · ${mb(r.size)} to download` : ""}`}
      onContextMenu={area}
      footer={
        <Flex align="center" gap="2" w="full">
          {r && !busy && s.phase !== "ready" && (
            <Button size="sm" variant="ghost" onClick={skipAppUpdate}>
              Skip this version
            </Button>
          )}
          <Box ms="auto" />
          {s.phase === "downloading" && (
            <Button size="sm" variant="outline" onClick={() => void cancelAppUpdate()}>
              Cancel download
            </Button>
          )}
          <Button size="sm" variant={r ? "outline" : "solid"} onClick={closeAppUpdate}>
            {busy ? "Continue in background" : r ? "Later" : "Close"}
          </Button>
          {!r && s.error && (
            <Button size="sm" colorPalette="accent" onClick={() => void checkForUpdate()}>
              Try again
            </Button>
          )}
          {r && s.blocked && s.phase !== "ready" ? (
            <Button size="sm" colorPalette="accent" onClick={() => openPage(r.page)}>
              Open download page
            </Button>
          ) : s.phase === "ready" ? (
            <Button size="sm" colorPalette="accent" onClick={() => void restartToUpdate()}>
              Restart now
            </Button>
          ) : (
            r &&
            !busy && (
              <Button size="sm" colorPalette="accent" disabled={s.phase === "checking"} onClick={() => void installAppUpdate()}>
                Install and restart
              </Button>
            )
          )}
        </Flex>
      }
    >
      <Box fontSize={textPx(13)} data-testid="app-update" onContextMenu={(e) => e.target === e.currentTarget && area(e)}>
        {s.phase === "checking" && !r && <ProgressBar value={null} label="Checking for updates" />}
        {busy && (
          <Box mb="3" onContextMenu={area}>
            <Text mb="1.5" color="fg.muted">
              {s.phase === "verifying" ? "Checking the download…" : `Downloading ${mb(s.received ?? 0)} of ${mb(r?.size ?? 0)}. Pervidere restarts when it's done.`}
            </Text>
            <ProgressBar value={s.phase === "verifying" ? null : percentOf(s)} label="Downloading the update" />
          </Box>
        )}
        {(s.error || (r && s.blocked)) && (
          <Text mb="3" color="fg.error" whiteSpace="pre-line" onContextMenu={area}>
            {[s.error, r && s.blocked].filter(Boolean).join("\n")}
          </Text>
        )}
        {items.length > 0 ? (
          <Box as="ul" listStyleType="none" m="0" p="0" maxH="45vh" overflowY="auto" aria-label="Changes">
            {items.map((x) => (
              <ChangeRow key={x.key} item={x} expanded={!!expanded[x.key]} onToggle={() => setExpanded((e) => ({ ...e, [x.key]: !e[x.key] }))} onSettings={openSettings} />
            ))}
          </Box>
        ) : (
          r && (
            <Text color="fg.muted" onContextMenu={area}>
              The list of changes couldn't be loaded.
            </Text>
          )
        )}
      </Box>
    </Modal>
  );
}
