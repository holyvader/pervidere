import { StateDot } from "@pervidere/design-system";
import { IconLocate } from "@pervidere/design-system/icons";
import { useEffect, useRef, useState } from "react";
import { loopHere, onlyBackground, useAgent, useAiName } from "../../lib/agent.ts";
import { openFromSummary, screenKey, summarySegments, threadsWithState, useThreads } from "../../lib/threads.ts";
import { PILL_DWELL_MS } from "../../lib/followClaude.ts";
import { StatusIcon } from "../StatusIcon.tsx";

/** What Claude is doing, in a few words: nothing when it isn't. */
function useActivityText(): { text: string; waiting: boolean } {
  useThreads((s) => s.shown); // a thread switch re-renders (the loop's step is its thread's only)
  return useAgent((s) => {
    const waiting = s.running && (s.items.some((it) => it.kind === "permission" && it.state === "waiting") || Object.values(s.lanes ?? {}).some((l) => l.items.some((it) => it.kind === "permission" && it.state === "waiting")));
    if (waiting) return WAITING;
    // the loop's step only in the loop's own thread (S1)
    const run = loopHere(s) ? s.loopRun : undefined;
    // a parallel group: how many of its steps work now (the only live count, D13)
    const block = s.running ? s.items.findLast((it) => it.kind === "parallel") : undefined;
    if (run && block?.kind === "parallel" && block.state === "running") {
      const k = block.lanes.filter((b) => s.lanes?.[`${block.id}/${b}`]?.state === "working").length;
      return memo(`${block.step} · ${k} of ${block.lanes.length} working`);
    }
    if (run?.step) return memo(run.phase === "wait" ? `${run.step} · waiting for you` : `${run.step} · round ${run.iteration}/${run.max}`);
    if (run) return loopText(run.iteration, run.max, run.phase === "check" ? "checking" : "working");
    if (s.running && s.checking) return CHECKING;
    if (onlyBackground(s)) return memo(`in the background: ${s.background!.join(", ")}`);
    if (s.running) return s.activeFile ? editing(s.activeFile) : WORKING;
    return IDLE;
  });
}
// stable values for the selector (a fresh object each call would re-render forever)
const WAITING = { text: "Waiting for you", waiting: true };
const WORKING = { text: "Claude is working", waiting: false };
const CHECKING = { text: "checking the contracts", waiting: false };
const IDLE = { text: "", waiting: false };
const cache = new Map<string, { text: string; waiting: boolean }>();
const memo = (text: string) => {
  let v = cache.get(text);
  if (!v) cache.set(text, (v = { text, waiting: false }));
  return v;
};
const editing = (file: string) => memo(`Claude is editing ${file.split("/").pop()}`);
const loopText = (i: number, max: number, phase: string) => memo(`Flow ${i}/${max} · ${phase}`);

/** Keeps each value on screen at least `ms` (a quick edit after another doesn't flicker). */
function useDwell<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const since = useRef(0);
  useEffect(() => {
    if (value === shown) return;
    const t = setTimeout(
      () => {
        since.current = Date.now();
        setShown(value);
      },
      Math.max(0, since.current + ms - Date.now()),
    );
    return () => clearTimeout(t);
  }, [value, shown, ms]);
  return shown;
}

/** The summary's segments for the project on screen (D11): Main alone and idle reads "Claude · idle". */
function useSegments(): ReturnType<typeof summarySegments> | undefined {
  useThreads((s) => s.byProject);
  useAgent((s) => s.running);
  useAgent(onlyBackground);
  useAgent((s) => s.items);
  const key = screenKey();
  if (!key) return undefined;
  return summarySegments(threadsWithState(key.root));
}

/**
 * The status bar's Claude summary (D11), in every view with a project open: one button, "Claude"
 * and the non-zero counts by state ("Claude · 1 needs you · 2 working · 3 idle", "Claude · idle"),
 * with the one spinner on the working count (D2) and, while a turn runs, what Claude is doing. A
 * click opens the Claude tab on the longest-waiting needs-you thread and focuses the thread strip.
 * Then the Follow Claude toggle (D5). It isn't a live region.
 */
export function ClaudeActivity() {
  const segments = useSegments();
  const follow = useAgent((s) => s.follow);
  const now = useActivityText();
  const shown = useDwell(now, PILL_DWELL_MS);
  const ai = useAiName();
  if (!segments) return null;
  // what Claude is doing, when it says more than the working count does
  const detail = shown.text && shown !== WORKING ? shown.text.replace(/^Claude\b/, ai) : "";
  const summary = [ai, ...segments.map((x) => x.text)].join(" · ");
  const name = `${summary}${detail ? ` — ${detail}` : ""}`;
  return (
    <div role="group" aria-label={`${ai} activity`} className="pv-status__ai">
      <button type="button" className="pv-status__ai-text" data-summary="" data-waiting={shown.waiting || undefined} aria-label={name} title={`${name}\nShow ${ai}'s threads`} onClick={openFromSummary}>
        <span className="pv-status__ai-word">{ai}</span>
        {segments.map((x) => (
          <span key={x.state} className="pv-status__ai-seg" data-state={x.state}>
            <span aria-hidden>·</span>
            <StateDot state={x.state} size={6} spin={x.state === "working"} />
            {x.text}
          </span>
        ))}
        {detail && <span className="pv-status__clip">— {detail}</span>}
      </button>
      <StatusIcon label={`Follow ${ai}`} icon={<IconLocate />} pressed={follow} onClick={() => useAgent.getState().setFollow(!follow)} />
    </div>
  );
}
