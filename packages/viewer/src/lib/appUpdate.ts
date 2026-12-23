import type { AppUpdateState } from "@pervidere/schema";
import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";
import { parseChangelog, whatsNewItems, type WhatsNewItem } from "./whatsNew.ts";

/*
 * The desktop app's updates (the sidecar's /api/app-update, scanner/src/appUpdate.ts): checked at start
 * and once a day while `pervidere.updateCheck` is on (default), shown as a status bar chip, installed from
 * the update dialog. The server owns the state; this polls it while something runs. In the web version
 * the server answers `supported: false` and none of it shows.
 */

export const UPDATE_CHECK_KEY = "pervidere.updateCheck";
/** A version the user skipped: no chip until a newer one. */
export const UPDATE_SKIPPED_KEY = "pervidere.updateSkipped";
const DAY = 24 * 3600_000;
const HOUR = 3600_000;

interface AppUpdateStore {
  state: AppUpdateState;
  open: boolean;
  skipped?: string;
}

export const useAppUpdate = create<AppUpdateStore>(() => ({ state: { supported: false, phase: "idle" }, open: false, skipped: readSetting<string | undefined>(UPDATE_SKIPPED_KEY, undefined) }));

async function call(op?: "check" | "download" | "cancel" | "install"): Promise<AppUpdateState> {
  const res = await fetch(op ? `/api/app-update/${op}` : "/api/app-update", op ? { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" } : undefined);
  if (!res.ok) throw new Error(`The local server answered ${res.status}`);
  const state = (await res.json()) as AppUpdateState;
  useAppUpdate.setState({ state });
  return state;
}

/** A call whose failure (the local server gone) is shown in the dialog, like the server's own errors. */
const tryCall = (op?: Parameters<typeof call>[0]) =>
  call(op).catch((e: Error) => {
    useAppUpdate.setState((s) => ({ state: { ...s.state, error: e.message } }));
    return undefined;
  });

export function checkForUpdate() {
  useAppUpdate.setState((s) => (s.state.phase === "idle" || s.state.phase === "available" ? { state: { ...s.state, phase: "checking", error: undefined } } : s));
  return tryCall("check");
}

/** Check for Updates… (the menu bar, the palette, Settings): the dialog, with a fresh check. */
export function openAppUpdate(check = true) {
  useAppUpdate.setState({ open: true });
  if (check) void checkForUpdate();
}
export const closeAppUpdate = () => useAppUpdate.setState({ open: false });

const running = (s: AppUpdateState | undefined) => s?.phase === "downloading" || s?.phase === "verifying";

/** Downloads, then restarts into the new version if the dialog is still open; closed, the chip offers the restart. */
export async function installAppUpdate() {
  let s = await tryCall("download");
  while (running(s)) {
    await new Promise((r) => setTimeout(r, 400));
    s = await tryCall();
  }
  if (s?.phase === "ready" && useAppUpdate.getState().open) await restartToUpdate();
}

export const cancelAppUpdate = () => tryCall("cancel");
/** The app quits (asking about unsaved files first), swaps itself and opens again. */
export const restartToUpdate = () => tryCall("install");

export function skipAppUpdate() {
  const skipped = useAppUpdate.getState().state.release?.version;
  if (!skipped) return;
  writeSetting(UPDATE_SKIPPED_KEY, skipped);
  useAppUpdate.setState({ skipped, open: false });
}

/** The chip's words, or undefined when there's nothing to say. */
export function updateChipLabel(s: AppUpdateState, skipped: string | undefined): string | undefined {
  if (!s.supported || !s.release) return undefined;
  if (s.phase === "ready") return "Restart to update";
  if (s.phase === "verifying") return "Checking the update…";
  if (s.phase === "downloading") return `Updating ${percentOf(s)}%`;
  return s.release.version === skipped ? undefined : `Update to ${s.release.version}`;
}

export const percentOf = (s: AppUpdateState) => (s.release?.size ? Math.min(100, Math.floor(((s.received ?? 0) / s.release.size) * 100)) : 0);

/** What changed between the running version and the release, newest first. */
export function updateItems(s: AppUpdateState): WhatsNewItem[] {
  if (!s.release?.changelog || !s.version) return [];
  return whatsNewItems(parseChangelog(s.release.changelog), [], s.version, s.release.version, "changelog");
}

/** Whether the daily check is due. */
export const checkDue = (s: AppUpdateState, on: boolean, now: number) => s.supported && on && s.phase !== "checking" && !running(s) && s.phase !== "ready" && now - (s.checkedAt ?? 0) >= DAY;

/** At start (App.tsx, once): the server's state (`notify`: an update that failed on the last quit), then the daily check. */
export function startAppUpdates(notify: (m: string) => void): () => void {
  const tick = () => {
    if (checkDue(useAppUpdate.getState().state, readSetting(UPDATE_CHECK_KEY, true), Date.now())) void call("check").catch(() => {});
  };
  void call()
    .then((s) => {
      if (s.error) notify(s.error);
      tick();
    })
    .catch(() => {});
  const timer = setInterval(tick, HOUR);
  return () => clearInterval(timer);
}
