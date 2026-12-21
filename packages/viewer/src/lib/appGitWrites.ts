/*
 * When the app itself last changed the repository's HEAD (Update project's pull, a switch): What
 * changed (lib/syncNews.ts) tells the app's own syncs from ones made outside it.
 */

let last = 0;

export const noteAppGitWrite = () => void (last = Date.now());

/** Whether the app wrote within the last `ms`. */
export const appGitWriteSince = (ms: number) => Date.now() - last <= ms;
