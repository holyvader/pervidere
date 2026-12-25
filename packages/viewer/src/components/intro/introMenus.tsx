import type { MenuEntry } from "@pervidere/design-system";
import { IconCheck, IconClose, IconList, IconMinus, IconOpen, IconSkip, IconTour } from "@pervidere/design-system/icons";
import { answerOffer, endIntro, foldIntro, goStep, markStep, showMe, showSteps, skipStep, startOver, toggleIntro, unskipStep } from "../../lib/intro.ts";
import type { IntroFace, IntroStep, StepState } from "../../lib/introSteps.ts";
import { groups, I, later } from "../menus/elementMenu.tsx";

/* The tour's right-click menus, in the house order: navigate · own actions · closing last. */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });

const skipItem = (shown: { id: IntroStep["id"]; state: StepState } | undefined) =>
  shown?.state === "skipped"
    ? item("unskip", "Don't skip this step", () => unskipStep(shown.id))
    : item("skip", "Skip this step", later(() => shown && skipStep(shown.id)), { icon: <IconSkip size={I} />, disabled: shown?.state !== "todo" });
const endItem = () => item("end", "End the tour", endIntro, { icon: <IconClose size={I} /> });

export type ShownStep = { id: IntroStep["id"]; state: StepState } | undefined;

/** The card, on whichever face. */
export const introCardEntries = (o: { face: IntroFace; step: ShownStep }): MenuEntry[] =>
  groups(
    [item("steps", "Show all steps", later(showSteps), { icon: <IconList size={I} />, disabled: o.face === "list" })],
    [...(o.face === "step" ? [skipItem(o.step)] : []), item("hide", "Hide the tour", foldIntro, { icon: <IconMinus size={I} /> }), item("over", "Start over", later(startOver))],
    [endItem()],
  );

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
