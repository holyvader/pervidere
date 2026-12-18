import { useEffect, useState } from "react";
import { notePackage } from "./projectLabels.ts";

/**
 * Open projects with a script running (A7: one GET per open project every 5 s). The same answer carries
 * each one's package.json name and version: the Projects panel's names follow it.
 */
export function useRunningScripts(order: readonly string[]): Set<string> {
  const [running, setRunning] = useState<Set<string>>(() => new Set());
  const key = order.join("\n");
  useEffect(() => {
    if (!order.length) return;
    let stop = false;
    const poll = async () => {
      const on = new Set<string>();
      await Promise.all(
        order.map(async (root) => {
          const r = await fetch(`/api/scripts?path=${encodeURIComponent(root)}`).then((x) => x.json() as Promise<{ runs?: { status: string }[]; name?: string; version?: string; error?: string }>).catch(() => undefined);
          if (!r) return;
          if (!stop) notePackage(root, r);
          if (r.runs?.some((x) => x.status === "running")) on.add(root);
        }),
      );
      if (!stop) setRunning((prev) => (prev.size === on.size && [...on].every((r) => prev.has(r)) ? prev : on));
    };
    void poll();
    const t = setInterval(() => void poll(), 5000);
    return () => {
      stop = true;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return running;
}
