import { EASE, motionMs } from "@pervidere/design-system";

/*
 * What's new in the conversation fades in (Bart, 2026-12-23), as it does in dock mode. It watches what
 * lands in the page rather than the items, so whatever is there when the conversation opens stays
 * still, and a row that only changes (the streamed answer getting its next words) never fades again.
 */

/** Marks parts that fade in by themselves when they land in a row that is already there. */
export const FADES_IN = "[data-fades-in], .pv-ai-answer, .pv-ai-bubble";

/** Fades in the rows added to `list` from now on, and the marked parts added inside them. Returns the stop. */
export function fadeInNew(list: HTMLElement): () => void {
  const watch = new MutationObserver((changes) => {
    const duration = motionMs("relayout");
    if (!duration) return; // reduced motion
    const added = new Set(changes.flatMap((c) => [...c.addedNodes]).filter((n): n is HTMLElement => n instanceof HTMLElement && n.isConnected));
    for (const el of added) if (el.parentElement === list || el.matches(FADES_IN)) el.animate([{ opacity: 0, transform: "translateY(8px)" }, {}], { duration, easing: EASE });
  });
  watch.observe(list, { childList: true, subtree: true });
  return () => watch.disconnect();
}
