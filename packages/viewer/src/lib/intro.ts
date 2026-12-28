import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { openAddElements } from "./addElements.ts";
import { aiName, useAgent } from "./agent.ts";
import { useAssistants } from "./assistants.ts";
import { openPalette, useCodeEditor } from "./codeEditor.ts";
import { showContracts } from "./contracts.ts";
import { showPlace } from "./libraryPlace.ts";
import { focusOrigin } from "./focusReturn.ts";
import { usePreviewDebug } from "./previewDebug.ts";
import { cardNow, didAsk, didDraw, didEnter, didFind, type IntroContext, type IntroRecord, type IntroStep, type IntroStepId, nextOpen, parseRecord, shouldOffer, shownStep, stateOf, stepsFor } from "./introSteps.ts";
import { isMac } from "./keymap.ts";
import { canMovePreview } from "./previewWindow.ts";
import { useScripts } from "./scripts.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { canWelcome } from "./welcome.ts";
import { scriptRun } from "./welcomeSteps.ts";
import { LAST_SEEN_KEY } from "./whatsNew.ts";
import { isAway } from "./workspace.ts";

/*
 * The Tour of Pervidere: a few things to try on your own project, in a small card that blocks nothing
 * (components/intro). Asked about once, at the app's first start; Help › Tour of Pervidere, the palette
 * and Welcome open it any time. Its buttons only take you to a place: it runs, saves and sends nothing.
 * A step is ticked by what you do while the card shows it (folded counts), never by what a project
 * brings back when it opens: see `watch`. One record for the app, `pervidere.intro`.
 */

export const INTRO_KEY = "pervidere.intro";

interface IntroStore {
  record: IntroRecord;
  /** The first start's question is on screen. */
  offer: boolean;
  /** Bumped when a press on the tour moves the focus into the card: to its main button, or its current row. */
  focus: number;
  /** When "Open the Live preview" was pressed: if the card can only stand over the preview then, it folds (IntroCard.tsx). */
  room?: number;
}

/** Read before What's new notes the version (App's effect): with neither, the app has never run here. */
function stored(): IntroRecord {
  const raw = readSetting<unknown>(INTRO_KEY, undefined, () => "unreadable");
  const record = parseRecord(raw, readSetting<unknown>(LAST_SEEN_KEY, undefined, () => "unreadable") === undefined);
  if (raw === undefined) writeSetting(INTRO_KEY, record);
  return record;
}
export const useIntro = create<IntroStore>(() => ({ record: stored(), offer: false, focus: 0 }));
useIntro.subscribe((s, p) => s.record !== p.record && writeSetting(INTRO_KEY, s.record));

const now = () => useIntro.getState().record;
/** `focus`: a press on the tour, so the keyboard goes to what it shows now. */
function set(patch: Partial<IntroRecord>, focus = false) {
  useIntro.setState((s) => ({ record: { ...s.record, ...patch }, ...(focus ? { focus: s.focus + 1 } : {}) }));
}

// ── The steps as they stand ──────────────────────────────────────────────────────────────────────

export const INTRO_KEYS: IntroContext["keys"] = isMac ? { file: "⌘P", commands: "⇧⌘P", inspect: "⇧⌘C" } : { file: "Ctrl+P", commands: "Ctrl+Shift+P", inspect: "Ctrl+Shift+C" };
export const anyScriptUp = (s = useScripts.getState()) => Object.values(s.runs).some((v) => scriptRun(v) === "up");
/** The app runs: a script of the project's is up, or its page is in the live preview. */
export const appRunning = () => anyScriptUp() || usePreviewDebug.getState().loaded;
export const introSteps = (): IntroStep[] =>
  stepsFor({ snapshot: useExplorer.getState().snapshot, assistantsOn: useAssistants.getState().on.length > 0, aiName: aiName(), desktop: canMovePreview(), running: appRunning(), canWelcome: canWelcome(), keys: INTRO_KEYS });
/** The step the card shows, open or folded. */
export const introStep = (): IntroStep | undefined => (now().state === "on" ? shownStep(now(), introSteps()) : undefined);

// ── What you press ───────────────────────────────────────────────────────────────────────────────

/** Where the focus was before the tour took it. */
let back: HTMLElement | null = null;
export const rememberIntroOrigin = (el: HTMLElement | null) => void (el && (back = el));
/** The card goes with the focus in it (or in its menu): back where it was, else on the chip. */
function giveBack() {
  if (!focusOrigin()?.closest("[data-intro]")) return;
  const to = back;
  requestAnimationFrame(() => {
    const a = document.activeElement;
    if (a && a !== document.body && !a.closest("[role=menu]")) return;
    (to?.isConnected && !to.closest("[inert]") ? to : document.querySelector<HTMLElement>("[data-intro-chip]"))?.focus({ preventScroll: true });
  });
}

/** Opens the tour where it was left: the step not done yet, else the first one, else the list. */
export function openIntro() {
  rememberIntroOrigin(focusOrigin());
  const r = now();
  const steps = introSteps();
  useIntro.setState({ offer: false });
  if (r.state === "on") return set({ open: true, ...(useExplorer.getState().snapshot ? {} : { face: "list" }) }, true);
  const left = steps.find((s) => s.id === r.at);
  const at = left && stateOf(r, left) === "todo" ? left : nextOpen(r, steps);
  set({ state: "on", open: true, face: at && useExplorer.getState().snapshot ? "step" : "list", at: at?.id ?? r.at }, true);
}
export function foldIntro() {
  giveBack();
  set({ open: false });
}
/** The chip: the card as it was. */
export function toggleIntro() {
  if (now().open) return foldIntro();
  rememberIntroOrigin(focusOrigin());
  set({ open: true }, true);
}
/** ✕: put away with its progress; Help brings it back. */
export function endIntro() {
  giveBack();
  set({ state: "ended", open: false });
}
/** The end's Close. */
export function closeIntro() {
  giveBack();
  set({ state: "done", open: false, face: "list" });
}
export const goStep = (id: IntroStepId) => set({ face: "step", at: id }, true);
export const showSteps = () => set({ face: "list" }, true);
/** The end, once every step is done or skipped. */
export const showEnd = () => cardNow(now(), introSteps()).finished && set({ face: "finish" }, true);
/** On to the next step still to do, or to the end. */
export function nextStep() {
  const next = nextOpen(now(), introSteps(), now().at);
  set(next ? { face: "step", at: next.id } : { face: "finish" }, now().open);
}
/** Skipped on its own face, the card goes on; in the list it stays there. */
export function skipStep(id: IntroStepId) {
  const r = now();
  if (r.done.includes(id)) return;
  set({ skipped: [...new Set([...r.skipped, id])] });
  if (r.face === "step" && r.at === id) nextStep();
}
/** On its own face the keyboard goes to the step's button, so a second Enter doesn't skip it again. */
export const unskipStep = (id: IntroStepId) => set({ skipped: now().skipped.filter((x) => x !== id) }, now().open && now().face === "step" && now().at === id);
export function markStep(id: IntroStepId, done: boolean) {
  const r = now();
  const rest = r.done.filter((x) => x !== id);
  set({ done: done ? [...rest, id] : rest, skipped: r.skipped.filter((x) => x !== id) });
}
export function startOver() {
  const first = nextOpen({ done: [], skipped: [] }, introSteps());
  set({ state: "on", open: true, done: [], skipped: [], face: first ? "step" : "list", at: first?.id }, true);
}
export function answerOffer(start: boolean) {
  if (start) return openIntro();
  giveBack();
  useIntro.setState({ offer: false });
}

const PLACES: Record<IntroStepId, () => void> = {
  find: () => openPalette("files"),
  diagram: openAddElements,
  preview: () => useExplorer.getState().setPanel("preview", true),
  ask: () => useAgent.getState().setOpen(true),
  contracts: () => showContracts(),
  flows: () => showPlace("flow"),
};
/** A step's own button: its place, nothing more. From the list, the card shows that step too, so that what you do there counts. */
export function showMe(id: IntroStepId) {
  if (!useExplorer.getState().snapshot) return;
  if (now().face !== "step" || now().at !== id) set({ face: "step", at: id });
  if (id === "preview") useIntro.setState({ room: Date.now() });
  PLACES[id]();
}

// ── The ticks ────────────────────────────────────────────────────────────────────────────────────

/** Done by you just now: ticked when it's the step shown. */
export function introDid(id: IntroStepId) {
  const s = introStep();
  if (s?.id === id && !s.unavailable && !now().done.includes(id)) markStep(id, true);
}

/**
 * Follows the stores the step shown is about, from now on. A project that opens or is read again brings
 * its diagram back in the same turn as its snapshot, in a second change (`setSnapshot`), and a comparison
 * draws its changes: whatever changes until that turn ends isn't yours.
 */
function watch(id: IntroStepId): () => void {
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const did = (yes: boolean) => yes && quiet === undefined && introDid(id);
  const stops = [
    useExplorer.subscribe((s, p) => {
      if (s.snapshot !== p.snapshot) {
        clearTimeout(quiet);
        quiet = setTimeout(() => (quiet = undefined), 0);
        return;
      }
      if (id === "diagram") did(didDraw(s, p));
      else if (id === "contracts" || id === "flows") did(didEnter(id, s, p));
    }),
  ];
  if (id === "find") stops.push(useCodeEditor.subscribe((s, p) => did(didFind(s, p))));
  if (id === "ask") stops.push(useAgent.subscribe((s, p) => did(didAsk(s, p))));
  return () => {
    clearTimeout(quiet);
    for (const stop of stops) stop();
  };
}

let watched: { id: IntroStepId; stop: () => void } | undefined;
/** Only the step shown is followed, and nothing without a tour. */
function follow() {
  const r = now();
  const id = r.state === "on" && r.face === "step" && r.at && !r.done.includes(r.at) ? r.at : undefined;
  if (watched?.id === id) return;
  watched?.stop();
  watched = id && { id, stop: watch(id) };
}
useIntro.subscribe(follow);

let started = false;
/** Called once (App): goes on with a tour left on, and asks at the first start, once the first project is on screen. */
export function startIntro() {
  if (started) return;
  started = true;
  follow();
  const look = () => {
    const { first, offered } = now();
    const { snapshot } = useExplorer.getState();
    if (!shouldOffer({ first, offered, webdriver: !!navigator.webdriver, project: !!snapshot, away: !!snapshot && isAway(snapshot) })) return;
    set({ offered: true });
    // already opened by hand: nothing to ask
    if (now().state === "idle") useIntro.setState({ offer: true });
  };
  look();
  useExplorer.subscribe((s, p) => s.snapshot !== p.snapshot && look());
}

if (typeof window !== "undefined" && import.meta.env?.DEV) (window as unknown as { __pvIntro?: typeof useIntro }).__pvIntro = useIntro;
