/**
 * The names the app used before it was called Pervidere (up to 0.1.66): what it still reads, so saved
 * settings, plugin keys, ticket links and open Claude threads carry over. Nothing writes them. The only
 * other place they stand is packages/desktop/legacy.cjs (the data folder, copied on the first launch);
 * packages/scanner/test/legacyNames.test.ts fails when one turns up anywhere else.
 * To drop the support: delete both files and follow the type errors.
 */

/** Saved settings: `rae.theme` → `pervidere.theme`. */
export const SETTING_PREFIX = "pervidere.";
export const LEGACY_SETTING_PREFIX = "rae.";

/** Settings with every old key under its new name; a key saved under both keeps the new one's value. */
export function renameSettings<T>(entries: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(entries)) if (k.startsWith(LEGACY_SETTING_PREFIX)) out[SETTING_PREFIX + k.slice(LEGACY_SETTING_PREFIX.length)] = v;
  for (const [k, v] of Object.entries(entries)) if (!k.startsWith(LEGACY_SETTING_PREFIX)) out[k] = v;
  return out;
}

/** The branches of Claude's threads and parallel steps (`par-…`): made under the first, known under both. */
export const APP_BRANCH = "pervidere/";
const APP_BRANCHES = [APP_BRANCH, "rae/"];
/** A name under one of them (or that would block one: the bare word). */
export const isAppBranchName = (name: string) => APP_BRANCHES.some((p) => name.startsWith(p) || name === p.slice(0, -1));
/** A thread's or a step's branch: something after the prefix. */
export const isAppBranch = (name: string) => APP_BRANCHES.some((p) => name.startsWith(p) && name.length > p.length);
export const isStepBranch = (name: string) => APP_BRANCHES.some((p) => name.startsWith(`${p}par-`));

/** `branch.<name>.…`: a branch's ticket. `remote.<name>.…`: a remote's provider. The first is written, both are read. */
export const ISSUE_KEYS = ["pervidereissue", "raeissue"] as const;
export const PROVIDER_KEYS = ["pervidereprovider", "raeprovider"] as const;

/** The marker beside a thread's worktree: the first is written, both are read. */
export const THREAD_MARKERS = [".pervidere-thread", ".rae-thread"] as const;

/** The desktop app's identifier: names its data folder and its keychain entries. */
export const APP_ID = "dev.pervidere.app";
export const LEGACY_APP_ID = "dev.rae.explorer";
export const LEGACY_KEYCHAIN_SERVICE = `${LEGACY_APP_ID}.plugins`;
/** Folders of the old name: `~/…` (the server run alone) and `<tmp>/…` (dev worktrees). */
export const LEGACY_HOME_DIR = ".react-app-explorer";
export const LEGACY_TMP = { threads: "rae-threads", worktrees: "rae-worktrees" } as const;

/** The plugin API's global before `pervidere`: plugins written for it keep running. */
export const LEGACY_PLUGIN_GLOBAL = "rae";
