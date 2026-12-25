import { useEffect, useState } from "react";
import { useAgent } from "../../lib/agent.ts";
import { useLoop } from "../../lib/agentLoop.ts";
import { needsYou, runsOf, useFlowRuns } from "../../lib/flowRuns.ts";
import { useThreads } from "../../lib/threads.ts";
import { useExplorer } from "../../store.ts";

/** The open project's runs, drawn again as they go on; which of them wait for you. */
export function useRuns() {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const runs = useFlowRuns((s) => runsOf(root, s));
  useThreads((s) => s.byProject);
  useAgent((s) => s.items);
  useLoop((s) => s.checkpoint);
  const waiting = new Set(root ? runs.filter((r) => needsYou(root, r)).map((r) => r.id) : []);
  return { root, runs, waiting };
}
/** Now, again every `ms`. */
export function useNow(ms = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
