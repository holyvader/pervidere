import type { MenuEntry } from "@pervidere/design-system";
import { IconCheck, IconClose, IconList, IconMinus, IconOpen, IconPlay, IconSkip, IconTour } from "@pervidere/design-system/icons";
import { answerOffer, closeIntro, endIntro, foldIntro, goStep, markStep, nextStep, showEnd, showMe, showSteps, skipStep, startOver, toggleIntro, unskipStep } from "../../lib/intro.ts";
import type { CardNow, IntroStep, StepState } from "../../lib/introSteps.ts";
import { groups, I, later } from "../menus/elementMenu.tsx";

/* The tour's right-click menus, in the house order: navigate · own actions · closing last. */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });

const skipItem = (shown: { id: IntroStep["id"]; state: StepState } | undefined) =>
  shown?.state === "skipped"
    ? item("unskip", "Don't skip this step", () => unskipStep(shown.id))
    : item("skip", "Skip this step", later(() => shown && skipStep(shown.id)), { icon: <IconSkip size={I} />, disabled: shown?.state !== "todo" });
const endItem = () => item("end", "End the tour", endIntro, { icon: <IconClose size={I} /> });

export type ShownStep = { id: IntroStep["id"]; state: StepState } | undefined;

/** What the button that goes on says; none while the step waits for you. */
export const onwardLabel = (c: CardNow): string | undefined => {
  if (c.state === "done" && c.next) return `Next: ${c.next.title}`;
  if (c.state === "na" && c.next) return "Skip to the next";
  return c.finished && c.face !== "finish" ? "Finish" : undefined;
};

/** The card, on whichever face: what its buttons do, then its own. */
export function introCardEntries(c: CardNow, project: boolean): MenuEntry[] {
  const { step, state } = c;
  const onward = onwardLabel(c);
  return groups(
    [
      item("steps", "Show all steps", later(showSteps), { icon: <IconList size={I} />, disabled: c.face === "list" }),
      ...(step && (state === "todo" || state === "skipped") ? [item("show", step.action, later(() => showMe(step.id)), { icon: <IconOpen size={I} />, disabled: !project })] : []),
      ...(onward ? [item("onward", onward, later(c.next ? nextStep : showEnd), { icon: <IconPlay size={I} /> })] : []),
    ],
    [...(step ? [skipItem({ id: step.id, state: state! })] : []), item("hide", "Hide the tour", foldIntro, { icon: <IconMinus size={I} /> }), item("over", "Start over", later(startOver))],
    [...(c.face === "finish" ? [item("close", "Close", closeIntro, { icon: <IconCheck size={I} /> })] : []), endItem()],
  );
}

/** A step in the list. */
export const introStepEntries = (s: IntroStep, state: StepState, project: boolean): MenuEntry[] =>
  groups(
    [item("open", "Open this step", later(() => goStep(s.id)), { icon: <IconOpen size={I} /> }), item("show", s.action, later(() => showMe(s.id)), { disabled: state === "na" || !project })],
    [
      state === "done" ? item("undone", "Mark as not done", () => markStep(s.id, false)) : item("done", "Mark as done", () => markStep(s.id, true), { icon: <IconCheck size={I} />, disabled: state === "na" }),
      skipItem({ id: s.id, state }),
    ],
  );

/** The status bar's chip. */
export const introChipEntries = (o: { open: boolean; step: ShownStep }): MenuEntry[] =>
  groups([item("toggle", o.open ? "Hide the tour" : "Show the tour", o.open ? foldIntro : later(toggleIntro), { icon: o.open ? <IconMinus size={I} /> : <IconTour size={I} /> })], [skipItem(o.step)], [endItem()]);

/** The question of the first start. */
export const introOfferEntries = (): MenuEntry[] => [item("start", "Start the tour", later(() => answerOffer(true)), { icon: <IconTour size={I} /> }), item("later", "Not now", () => answerOffer(false), { icon: <IconClose size={I} /> })];
