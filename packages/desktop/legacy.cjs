// The app was called React App Explorer up to 0.1.66. Its data folder and browser profile carry over on
// the first launch under the new name: copied, never moved or changed, so the old app still opens.
// The other old names the app still reads are in packages/schema/src/legacy.ts.
const { constants, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } = require("node:fs");
const path = require("node:path");

const APP_ID = "dev.pervidere.app";
const OLD_APP_ID = "dev.rae.explorer";
const OLD_APP_NAME = "React App Explorer";
/** Git worktrees: git knows them by their path, so they stay where they are and the new folder links to them. */
const TREES = ["threads", "worktrees"];
/** Throwaway copies of commits, made again when needed. */
const SKIPPED = new Set([...TREES, "trees", "branch-runs"]);
/** What a live preview's sign-ins are kept in. */
const PROFILE = ["Cookies", "Cookies-journal", "Local Storage", "IndexedDB"];
const PROFILE_DONE = "carried-over";

const copy = (from, to) => cpSync(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
const list = (dir) => {
  try {
    return readdirSync(dir).filter((f) => f !== ".DS_Store");
  } catch {
    return [];
  }
};
/** Whether `<root>/<repository>/` holds any worktree. */
const hasTrees = (root) => list(root).some((group) => list(path.join(root, group)).length > 0);
const isLink = (p) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/**
 * The app's data folder in `appData`, filled from the old one when it isn't there yet. When that copy
 * fails (a full disk), the old folder itself: the user's projects open either way, and the next launch
 * tries again.
 */
function dataFolder(appData, log = console.error) {
  const dir = path.join(appData, APP_ID);
  const old = path.join(appData, OLD_APP_ID);
  if (!existsSync(dir) && existsSync(old)) {
    const part = `${dir}.part`;
    try {
      rmSync(part, { recursive: true, force: true });
      mkdirSync(part, { recursive: true });
      for (const f of list(old)) if (!SKIPPED.has(f)) copy(path.join(old, f), path.join(part, f));
      for (const t of TREES) if (hasTrees(path.join(old, t))) symlinkSync(path.join(old, t), path.join(part, t), "dir");
      renameSync(part, dir);
    } catch (e) {
      log(`[pervidere] couldn't copy ${old}, using it as it is: ${e && e.message}`);
      rmSync(part, { recursive: true, force: true });
      return old;
    }
  }
  // the last old worktree finished (or the old folder deleted): new ones go into the new folder
  for (const t of TREES) {
    const link = path.join(dir, t);
    if (isLink(link) && !hasTrees(link)) unlinkSync(link);
  }
  return dir;
}

/** The sign-ins of the old app's browser profile (Electron names the folder after the app), once. Before the profile is opened. */
function carryProfile(appData, userData, log = console.error) {
  const old = path.join(appData, OLD_APP_NAME);
  const done = path.join(userData, PROFILE_DONE);
  if (path.resolve(old) === path.resolve(userData) || !existsSync(old) || existsSync(done)) return;
  try {
    mkdirSync(userData, { recursive: true });
    for (const f of PROFILE) if (existsSync(path.join(old, f))) copy(path.join(old, f), path.join(userData, f));
    writeFileSync(done, "");
  } catch (e) {
    log(`[pervidere] couldn't copy the sign-ins of ${old}: ${e && e.message}`);
  }
}

module.exports = { APP_ID, dataFolder, carryProfile };
