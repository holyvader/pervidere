/** What a slice may take: a frame is 16 ms, and the window has its own work in it. */
const SLICE_MS = 8;

/** Long work a bit at a time: between slices the window draws and takes keys. `undefined` when stopped before its end. */
export async function inSlices<T>(work: Iterator<unknown, T>, signal: AbortSignal, ms = SLICE_MS): Promise<T | undefined> {
  while (!signal.aborted) {
    const until = performance.now() + ms;
    do {
      const r = work.next();
      if (r.done) return r.value;
    } while (performance.now() < until);
    await new Promise((next) => setTimeout(next));
  }
  return undefined;
}
