import { useEffect } from "react";

/**
 * Runs `leave` once the component is really gone. In development React's StrictMode takes every component
 * off and puts it back as it starts, which would drop what it was opened with.
 */
export function useOnLeave(leave: () => void) {
  useEffect(() => {
    let here = true;
    waiting.get(leave)?.();
    return () => {
      here = false;
      // (put back at once: the next effect calls this off before it runs)
      waiting.set(leave, () => (here = true));
      queueMicrotask(() => {
        waiting.delete(leave);
        if (!here) leave();
      });
    };
  }, [leave]);
}
const waiting = new Map<() => void, () => void>();
