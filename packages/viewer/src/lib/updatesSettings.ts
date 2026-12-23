import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";
import { UPDATE_CHECK_KEY } from "./appUpdate.ts";
import { DEFAULT_LIMIT, WHATS_NEW_KEY, WHATS_NEW_LIMIT_KEY } from "./whatsNew.ts";
import { WHAT_CHANGED_CHIP_KEY, WHAT_CHANGED_KEY, WHAT_CHANGED_OUTSIDE_KEY, WHAT_CHANGED_TARGET_KEY } from "./syncKeys.ts";

/*
 * Settings › Updates and What's new's part of Settings › Welcome, shared live by the sections, the
 * Welcome tab, What changed's "Show after…" box and the status bar chip (each write goes to its `pervidere.*` key at once).
 */

export interface UpdatesSettings {
  /** The desktop app checks for a new version at start and daily. */
  updateCheck: boolean;
  whatsNew: boolean;
  limit: number;
  whatChanged: boolean;
  outside: boolean;
  chip: boolean;
  /** Empty: the repository's default branch. */
  target: string;
}

const KEYS: Record<keyof UpdatesSettings, string> = {
  updateCheck: UPDATE_CHECK_KEY,
  whatsNew: WHATS_NEW_KEY,
  limit: WHATS_NEW_LIMIT_KEY,
  whatChanged: WHAT_CHANGED_KEY,
  outside: WHAT_CHANGED_OUTSIDE_KEY,
  chip: WHAT_CHANGED_CHIP_KEY,
  target: WHAT_CHANGED_TARGET_KEY,
};

const read = (): UpdatesSettings => ({
  updateCheck: readSetting(UPDATE_CHECK_KEY, true),
  whatsNew: readSetting(WHATS_NEW_KEY, true),
  limit: readSetting(WHATS_NEW_LIMIT_KEY, DEFAULT_LIMIT),
  whatChanged: readSetting(WHAT_CHANGED_KEY, true),
  outside: readSetting(WHAT_CHANGED_OUTSIDE_KEY, true),
  chip: readSetting(WHAT_CHANGED_CHIP_KEY, true),
  target: readSetting(WHAT_CHANGED_TARGET_KEY, ""),
});

export const useUpdatesSettings = create<UpdatesSettings>(read);

export function setUpdatesSetting<K extends keyof UpdatesSettings>(key: K, value: UpdatesSettings[K]) {
  writeSetting(KEYS[key], value);
  useUpdatesSettings.setState({ [key]: value } as Partial<UpdatesSettings>);
}
