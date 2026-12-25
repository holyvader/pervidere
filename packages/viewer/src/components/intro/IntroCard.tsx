import { ActionIconButton, Button, Link, ProgressBar } from "@pervidere/design-system";
import { IconCheck, IconChevronLeft, IconClose, IconMinus, IconSkip, IconTour, IconUnavailable } from "@pervidere/design-system/icons";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useAssistants } from "../../lib/assistants.ts";
import { useLite } from "../../lib/claudeLite.ts";
import { focusOrigin } from "../../lib/focusReturn.ts";
import { answerOffer, closeIntro, endIntro, foldIntro, goStep, INTRO_KEYS, nextStep, rememberIntroOrigin, showMe, showSteps, skipStep, toggleIntro, unskipStep, useIntro } from "../../lib/intro.ts";
import { type IntroStep, nextOpen, placeCard, progress, shownStep, stateOf, type StepState, thingsToTry } from "../../lib/introSteps.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { usePanel } from "../../lib/panel.ts";
import { canMovePreview } from "../../lib/previewWindow.ts";
import { showWelcome } from "../../lib/welcome.ts";
import { isAway } from "../../lib/workspace.ts";
import { useExplorer } from "../../store.ts";
import { introCardEntries, introChipEntries, introOfferEntries, introStepEntries } from "./introMenus.tsx";
import { useIntroSteps } from "./useIntroSteps.ts";
import "./intro.css";

/*
 * The Tour of Pervidere (lib/intro.ts): one small card in the main column that blocks nothing, and its
 * chip in the status bar. The card is the first start's question, the list, one step, or the end. It
 * moves the focus only after a press on the tour itself; a tick changes neither what it shows nor where you are.
 */

/** Where the card goes in the column it stands in, whose size it follows. */
function usePlace(loading: boolean) {
  const [size, setSize] = useState<{ colW: number; colH: number }>();
  const ref = useCallback((el: HTMLElement | null) => {
    const column = el?.parentElement;
    if (!column) return;
    const read = () => setSize((s) => (s?.colW === column.clientWidth && s.colH === column.clientHeight ? s : { colW: column.clientWidth, colH: column.clientHeight }));
    read();
    const seen = new ResizeObserver(read);
    seen.observe(column);
    return () => seen.disconnect();
  }, []);
  const project = useExplorer((s) => !!s.snapshot);
  // a workspace covers the bottom panel
  const space = useExplorer((s) => !!s.pluginSpace);
  const panel = usePanel((s) => (s.open ? s.height : 0));
  const lite = useLite((s) => s.on && !s.panel);
  const aiOn = useAssistants((s) => s.on.length > 0);
  const place = size && placeCard({ ...size, panelH: space || !project || loading ? 0 : panel, lite: lite && aiOn && project && !loading });
  return { ref, place: place?.place, style: place ? { bottom: place.bottom, maxHeight: place.maxHeight } : { visibility: "hidden" as const } };
}

export function IntroCard({ loading }: { loading: boolean }) {
  const { state, open } = useIntro((s) => s.record);
  const offer = useIntro((s) => s.offer);
  const project = useExplorer((s) => !!s.snapshot && !isAway(s.snapshot));
  if (state === "on") return open ? <Tour loading={loading} /> : null;
  return offer && project && !loading ? <Offer loading={loading} /> : null;
}

/** The card's frame: its place, its menu, Esc, and the focus when a press asked for it. */
function Frame({ loading, done, esc, menu, title, children, ...data }: { loading: boolean; done?: boolean; esc: () => void; menu: (e: React.MouseEvent) => void; title: string; children: ReactNode; "data-face": string; "data-intro-offer"?: string }) {
  const { ref: placeRef, place, style } = usePlace(loading);
  const focus = useIntro((s) => s.focus);
  const card = useRef<HTMLElement>(null);
  const ref = useCallback(
    (el: HTMLElement | null) => {
      card.current = el;
      return placeRef(el);
    },
    [placeRef],
  );
  useEffect(() => {
    const el = card.current;
    // (0: on screen without a press: a reload, the first start's question; no place yet: hidden, it can't take it)
    if (!el || !place || !focus || focus === taken) return;
    taken = focus;
    const from = focusOrigin();
    if (from && !from.closest("[data-intro]")) rememberIntroOrigin(from);
    (el.querySelector<HTMLElement>("[data-intro-main]:not(:disabled)") ?? el).focus({ preventScroll: true });
  }, [focus, place]);
  return (
    <section
      ref={ref}
      className="pv-intro pv-cut pv-cut--lg"
      role="region"
      aria-label={title}
      tabIndex={-1}
      data-intro=""
      data-menu=""
      data-place={place}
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
  return (
    <Frame loading={loading} title="Tour of Pervidere" data-face="offer" data-intro-offer="" esc={() => answerOffer(false)} menu={(e) => openMenu(e, introOfferEntries)}>
      <div className="pv-intro__body pv-intro__body--offer">
        <div className="pv-intro__ask">
          <IconTour size={18} aria-hidden />
          <h2>New to Pervidere?</h2>
        </div>
        <p className="pv-intro__text">{thingsToTry(steps)}, about five minutes. Stop whenever you like.</p>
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
  const step = shownStep(record, steps);
  // a step these assistants haven't got: the list
  const face = step ? "step" : record.face === "finish" ? "finish" : "list";
  const state = step && stateOf(record, step);
  return (
    <Frame loading={loading} done={state === "done"} title="Tour of Pervidere" data-face={face} esc={foldIntro} menu={(e) => openMenu(e, () => introCardEntries({ face, step: step && { id: step.id, state: state! } }), "Tour of Pervidere")}>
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
      {step ? <StepFace step={step} state={state!} steps={steps} project={project} /> : face === "finish" ? <Finish done={p.done} skipped={p.skipped} /> : <List steps={steps} project={project} />}
    </Frame>
  );
}

const OpenAProject = () => <p className="pv-intro__note">Open a project to start: each step happens in your own code.</p>;

const MARKS: Record<Exclude<StepState, "todo">, ReactNode> = { done: <IconCheck size={12} strokeWidth={3} />, skipped: <IconSkip size={11} />, na: <IconUnavailable size={11} /> };
const SAID: Record<StepState, string> = { todo: "to do", done: "done", skipped: "skipped", na: "not available here" };

function List({ steps, project }: { steps: IntroStep[]; project: boolean }) {
  const record = useIntro((s) => s.record);
  // the step it was on, or the first one left when these assistants haven't got that one
  const at = steps.find((s) => s.id === record.at) ?? nextOpen(record, steps) ?? steps[0];
  return (
    <div className="pv-intro__rows">
      {!project && <OpenAProject />}
      {steps.map((s, i) => {
        const state = stateOf(record, s);
        const current = s === at;
        return (
          <button
            key={s.id}
            type="button"
            className="pv-intro__row"
            data-intro-step={s.id}
            data-state={state}
            data-menu=""
            data-intro-main={current ? "" : undefined}
            aria-current={current ? "step" : undefined}
            aria-label={`Step ${i + 1}, ${s.title}, ${SAID[state]}`}
            onClick={() => goStep(s.id)}
            onContextMenu={(e) => openMenu(e, () => introStepEntries(s, state, project), s.title)}
          >
            <span className="pv-intro__mark pv-hex" aria-hidden>
              {state === "todo" ? i + 1 : <span key={state}>{MARKS[state]}</span>}
            </span>
            <span className="pv-intro__what">
              <b>{s.title}</b>
              <span>{state === "done" ? "Done" : state === "skipped" ? "Skipped" : (s.unavailable?.short ?? s.short)}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function StepFace({ step, state, steps, project }: { step: IntroStep; state: StepState; steps: IntroStep[]; project: boolean }) {
  const record = useIntro((s) => s.record);
  const next = nextOpen(record, steps, step.id);
  const { hint } = step;
  return (
    <div className="pv-intro__body" data-intro-step={step.id} data-state={state}>
      {!project && <OpenAProject />}
      <div className="pv-intro__eyebrow">
        Step {steps.indexOf(step) + 1} of {steps.length}
      </div>
      <h2>{step.title}</h2>
      <p className="pv-intro__text">{step.text}</p>
      {state === "na" ? (
        <>
          <p className="pv-intro__hint">{step.unavailable!.text}</p>
          {next && (
            <div className="pv-intro__acts">
              <Button size="xs" colorPalette="accent" data-intro-main="" onClick={nextStep}>
                Skip to the next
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
              <Button size="xs" className="pv-intro__next" colorPalette="accent" data-intro-main="" onClick={nextStep}>
                {next ? `Next: ${next.title}` : "Finish"}
              </Button>
            ) : (
              <>
                <Button size="xs" colorPalette="accent" data-intro-main="" disabled={!project} onClick={() => showMe(step.id)}>
                  {step.action}
                </Button>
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
  return (
    <div className="pv-intro__body">
      <h2>That's the tour.</h2>
      <p className="pv-intro__text">More when you need it: Git, Tests, the Terminal and Debug are in the activity bar and in the Command Palette ({INTRO_KEYS.commands}).</p>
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
  const step = shownStep(record, steps);
  const shown = step && { id: step.id, state: stateOf(record, step) };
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
