/** What a slice may take: a frame is 16 ms, and the window has its own work in it. */
const SLICE_MS = 8;

type Scheduler = { postTask?: (run: () => void) => Promise<unknown> };
/**
 * Lets the window go on. A timer leaves it a few idle milliseconds, so frames aren't held back; a hidden
 * window draws none, and its timers run once a second: there it's the next task.
 */
const turn = () =>
  new Promise<void>((next) => {
    const s = (globalThis as { scheduler?: Scheduler }).scheduler;
    if (s?.postTask && typeof document !== "undefined" && document.hidden) void s.postTask(next);
    else setTimeout(next);
  });

/** Long work a bit at a time: between slices the window draws and takes keys. `undefined` when stopped before its end. */
export async function inSlices<T>(work: Iterator<unknown, T>, signal: AbortSignal, ms = SLICE_MS): Promise<T | undefined> {
  while (!signal.aborted) {
    const until = performance.now() + ms;
    do {
      const r = work.next();
      if (r.done) return r.value;
    } while (performance.now() < until);
    await turn();
  }
  return undefined;
}
