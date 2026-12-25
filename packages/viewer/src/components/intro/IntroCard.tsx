import { ActionIconButton, Button, Link, ProgressBar } from "@pervidere/design-system";
import { IconCheck, IconChevronLeft, IconClose, IconMinus, IconSkip, IconTour, IconUnavailable } from "@pervidere/design-system/icons";
import { type ReactNode, useEffect, useRef } from "react";
import { focusOrigin } from "../../lib/focusReturn.ts";
import { answerOffer, closeIntro, endIntro, foldIntro, goStep, INTRO_KEYS, nextStep, rememberIntroOrigin, showEnd, showMe, showSteps, skipStep, toggleIntro, unskipStep, useIntro } from "../../lib/intro.ts";
import { type CardNow, cardNow, type IntroStep, moreText, nextOpen, numberOf, progress, stateOf, type StepState, thingsToTry } from "../../lib/introSteps.ts";
import { keyHint } from "../../lib/keymap.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { canMovePreview } from "../../lib/previewWindow.ts";
import { showWelcome } from "../../lib/welcome.ts";
import { useTests } from "../../lib/tests.ts";
import { isAway } from "../../lib/workspace.ts";
import { useExplorer } from "../../store.ts";
import { introCardEntries, introChipEntries, introOfferEntries, introStepEntries, onwardLabel } from "./introMenus.tsx";
import { useCardPlace } from "./useCardPlace.ts";
import { useIntroSteps } from "./useIntroSteps.ts";
import "./intro.css";

/*
 * The Tour of Pervidere (lib/intro.ts): one small card in the main column that blocks nothing, and its
 * chip in the status bar. The card is the first start's question, the list, one step, or the end. It
 * moves the focus only after a press on the tour itself; a tick changes neither what it shows nor where you are.
 */

export function IntroCard({ loading }: { loading: boolean }) {
  const { state, open } = useIntro((s) => s.record);
  const offer = useIntro((s) => s.offer);
  const project = useExplorer((s) => !!s.snapshot && !isAway(s.snapshot));
  if (state === "on") return open ? <Tour loading={loading} /> : null;
  return offer && project && !loading ? <Offer loading={loading} /> : null;
}

/** The card's frame: its place, its menu, Esc, and the focus when a press asked for it. */
function Frame({ loading, page = false, done, esc, menu, title, children, ...data }: { loading: boolean; /** The step is about the live preview's page. */ page?: boolean; done?: boolean; esc: () => void; menu: (e: React.MouseEvent) => void; title: string; children: ReactNode; "data-face": string; "data-intro-offer"?: string; "data-at"?: string }) {
  const card = useRef<HTMLElement>(null);
  const { spot, style } = useCardPlace(card, { shows: `${data["data-face"]} ${data["data-at"] ?? ""}`, page, loading });
  const focus = useIntro((s) => s.focus);
  useEffect(() => {
    const el = card.current;
    // (0: on screen without a press: a reload, the first start's question; no place yet: hidden, it can't take it)
    if (!el || !spot || !focus || focus === taken) return;
    taken = focus;
    const from = focusOrigin();
    if (from && !from.closest("[data-intro]")) rememberIntroOrigin(from);
    (el.querySelector<HTMLElement>("[data-intro-main]:not(:disabled)") ?? el).focus({ preventScroll: true });
  }, [focus, spot]);
  return (
    <section
      ref={card}
      className="pv-intro pv-cut pv-cut--lg"
      role="region"
      aria-label={title}
      tabIndex={-1}
      data-intro=""
      data-menu=""
      data-place={spot}
      data-done={done || undefined}
      {...data}
      style={style}
      onContextMenu={menu}
      onFocus={(e) => {
        const from = e.relatedTarget as HTMLElement | null;
        if (from && !e.currentTarget.contains(from) && !from.closest("[role=menu]")) rememberIntroOrigin(from);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        esc();
      }}
    >
      {children}
    </section>
  );
}
/** The last press whose focus was moved: a card drawn again doesn't take it once more. */
let taken = 0;

function Offer({ loading }: { loading: boolean }) {
  const steps = useIntroSteps();
  const record = useIntro((s) => s.record);
  return (
    <Frame loading={loading} title="Tour of Pervidere" data-face="offer" data-intro-offer="" esc={() => answerOffer(false)} menu={(e) => openMenu(e, introOfferEntries)}>
      <div className="pv-intro__body pv-intro__body--offer">
        <div className="pv-intro__ask">
          <IconTour size={18} aria-hidden />
          <h2>New to Pervidere?</h2>
        </div>
        <p className="pv-intro__text">{thingsToTry(record, steps)}, about five minutes. Stop whenever you like.</p>
        <div className="pv-intro__acts">
          <Button size="xs" colorPalette="accent" data-intro-main="" onClick={() => answerOffer(true)}>
            Start the tour
          </Button>
          <Button size="xs" variant="ghost" color="fg.muted" onClick={() => answerOffer(false)}>
            Not now
          </Button>
        </div>
        <p className="pv-intro__small">Later: {canMovePreview() ? "Help › Tour of Pervidere" : `${INTRO_KEYS.commands} › Help: Tour of Pervidere`}</p>
      </div>
    </Frame>
  );
}

function Tour({ loading }: { loading: boolean }) {
  const record = useIntro((s) => s.record);
  const steps = useIntroSteps();
  const project = useExplorer((s) => !!s.snapshot);
  const p = progress(record, steps);
  const c = cardNow(record, steps);
  const { face, step, state } = c;
  return (
    <Frame loading={loading} page={step?.id === "preview"} data-at={step?.id} done={state === "done"} title="Tour of Pervidere" data-face={face} esc={foldIntro} menu={(e) => openMenu(e, () => introCardEntries(c, project), "Tour of Pervidere")}>
      <header className="pv-intro__head">
        {face === "list" ? (
          <span className="pv-intro__icon">
            <IconTour size={14} aria-hidden />
          </span>
        ) : (
          <ActionIconButton label="All steps" icon={<IconChevronLeft />} size="2xs" color="fg.muted" onClick={showSteps} />
        )}
        <span className="pv-intro__name">Tour of Pervidere</span>
        {face !== "step" && (
          <span className="pv-intro__count">
            {p.done} of {p.total} done
          </span>
        )}
        <span className="pv-intro__gap" />
        <ActionIconButton label="Hide the tour" icon={<IconMinus />} size="2xs" color="fg.muted" onClick={foldIntro} />
        <ActionIconButton label="End the tour" icon={<IconClose />} size="2xs" color="fg.muted" onClick={endIntro} />
      </header>
      <div className="pv-intro__bar">
        <ProgressBar size="xs" colorPalette="accent" label="Tour progress" value={face === "finish" || !p.total ? 100 : (100 * p.done) / p.total} />
      </div>
      {step ? <StepFace step={step} c={c} n={numberOf(record, steps, step)} total={p.total} project={project} /> : face === "finish" ? <Finish done={p.done} skipped={p.skipped} /> : <List steps={steps} c={c} project={project} />}
    </Frame>
  );
}

const OpenAProject = () => <p className="pv-intro__note">Open a project to start: each step happens in your own code.</p>;

const MARKS: Record<Exclude<StepState, "todo">, ReactNode> = { done: <IconCheck size={12} strokeWidth={3} />, skipped: <IconSkip size={11} />, na: <IconUnavailable size={11} /> };
const SAID: Record<StepState, string> = { todo: "to do", done: "done", skipped: "skipped", na: "not available here" };

function List({ steps, c, project }: { steps: IntroStep[]; c: CardNow; project: boolean }) {
  const record = useIntro((s) => s.record);
  // the step it was on, or the first one left when these assistants haven't got that one
  const at = steps.find((s) => s.id === record.at) ?? nextOpen(record, steps) ?? steps[0];
  const finish = onwardLabel(c);
  return (
    <div className="pv-intro__rows">
      {!project && <OpenAProject />}
      {steps.map((s) => {
        const state = stateOf(record, s);
        const n = numberOf(record, steps, s);
        const current = s === at;
        return (
          <button
            key={s.id}
            type="button"
            className="pv-intro__row"
            data-intro-step={s.id}
            data-state={state}
            data-menu=""
            data-intro-main={current && !finish ? "" : undefined}
            aria-current={current ? "step" : undefined}
            aria-label={`${n ? `Step ${n}, ` : ""}${s.title}, ${SAID[state]}`}
            onClick={() => goStep(s.id)}
            onContextMenu={(e) => openMenu(e, () => introStepEntries(s, state, project), s.title)}
          >
            <span className="pv-intro__mark pv-hex" aria-hidden>
              {state === "todo" ? n : <span key={state}>{MARKS[state]}</span>}
            </span>
            <span className="pv-intro__what">
              <b>{s.title}</b>
              <span>{state === "done" ? "Done" : state === "skipped" ? "Skipped" : (s.unavailable?.short ?? s.short)}</span>
            </span>
          </button>
        );
      })}
      {finish && (
        <div className="pv-intro__acts">
          <Button size="xs" colorPalette="accent" data-intro-main="" onClick={showEnd}>
            {finish}
          </Button>
        </div>
      )}
    </div>
  );
}

function StepFace({ step, c, n, total, project }: { step: IntroStep; c: CardNow; n?: number; total: number; project: boolean }) {
  const { state } = c;
  const { hint } = step;
  const onward = onwardLabel(c);
  const go = c.next ? nextStep : showEnd;
  return (
    <div className="pv-intro__body" data-intro-step={step.id} data-state={state}>
      {!project && <OpenAProject />}
      <div className="pv-intro__eyebrow">
        {n ? `Step ${n} of ${total}` : "Not in this project"}
      </div>
      <h2>{step.title}</h2>
      <p className="pv-intro__text">{step.text}</p>
      {state === "na" ? (
        <>
          <p className="pv-intro__hint">{step.unavailable!.text}</p>
          {onward && (
            <div className="pv-intro__acts">
              <Button size="xs" colorPalette="accent" data-intro-main="" onClick={go}>
                {onward}
              </Button>
            </div>
          )}
        </>
      ) : (
        <>
          {hint && state === "todo" && (
            <p className="pv-intro__hint">
              {hint.before}
              {hint.link && (
                <Link as="button" onClick={() => showWelcome()}>
                  {hint.link}
                </Link>
              )}
              {hint.after}
            </p>
          )}
          {step.tip && <p className="pv-intro__small">{step.tip}</p>}
          <div className="pv-intro__status" aria-live="polite" data-state={state}>
            {state === "done" ? <IconCheck size={14} aria-hidden /> : <i className="pv-intro__dot pv-hex" aria-hidden />}
            {state === "done" ? "Done" : state === "skipped" ? "Skipped" : "Waiting for you"}
          </div>
          <div className="pv-intro__acts">
            {state === "done" ? (
              <Button size="xs" className="pv-intro__next" colorPalette="accent" data-intro-main="" onClick={go}>
                {onward}
              </Button>
            ) : (
              <>
                <Button size="xs" colorPalette="accent" data-intro-main="" disabled={!project} onClick={() => showMe(step.id)}>
                  {step.action}
                </Button>
                {onward && (
                  <Button size="xs" variant="ghost" color="fg.muted" onClick={go}>
                    {onward}
                  </Button>
                )}
                <span className="pv-intro__gap" />
                <Button size="xs" variant="ghost" color="fg.muted" data-intro-main={project ? undefined : ""} onClick={() => (state === "skipped" ? unskipStep(step.id) : skipStep(step.id))}>
                  {state === "skipped" ? "Don't skip" : "Skip"}
                </Button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Finish({ done, skipped }: { done: number; skipped: number }) {
  const tests = useTests((s) => !!s.info?.packages.length);
  return (
    <div className="pv-intro__body">
      <h2>That's the tour.</h2>
      <p className="pv-intro__text">{moreText({ tests, panel: keyHint("panel"), commands: INTRO_KEYS.commands })}</p>
      <p className="pv-intro__small">{[done && `${done} done`, skipped && `${skipped} skipped`].filter(Boolean).join(" · ")}</p>
      <div className="pv-intro__acts">
        <Button size="xs" colorPalette="accent" data-intro-main="" onClick={closeIntro}>
          Close
        </Button>
      </div>
    </div>
  );
}

/** The status bar's item while the tour is on: how far it is. A press shows or hides the card. */
export function IntroStatusItem() {
  const on = useIntro((s) => s.record.state === "on");
  return on ? <Chip /> : null;
}
function Chip() {
  const record = useIntro((s) => s.record);
  const steps = useIntroSteps();
  const p = progress(record, steps);
  const { step, state } = cardNow(record, steps);
  const shown = step && { id: step.id, state: state! };
  const done = shown?.state === "done";
  return (
    <button
      type="button"
      className="pv-status__tour"
      data-intro-chip=""
      data-menu=""
      data-done={done || undefined}
      aria-expanded={record.open}
      aria-label={`Tour of Pervidere, ${p.done} of ${p.total} done${done ? ", step done" : ""}`}
      onClick={toggleIntro}
      onContextMenu={(e) => openMenu(e, () => introChipEntries({ open: record.open, step: shown }), "Tour of Pervidere")}
    >
      {done ? <IconCheck size={12} aria-hidden /> : <IconTour size={12} aria-hidden />} Tour {p.done}/{p.total}
    </button>
  );
}
