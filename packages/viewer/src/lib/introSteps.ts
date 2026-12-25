import type { Snapshot } from "@pervidere/schema";
import type { useExplorer } from "../store.ts";
import type { useAgent } from "./agent.ts";
import type { useCodeEditor } from "./codeEditor.ts";

/*
 * The Tour of Pervidere, its rules (lib/intro.ts keeps the state, components/intro draws it): the
 * steps and their words, what a project has for them, when each is done, what is kept and where the
 * card goes. Pure: nothing here reads a store, the page or the server.
 */

export const STEP_IDS = ["find", "diagram", "preview", "ask", "contracts", "flows"] as const;
export type IntroStepId = (typeof STEP_IDS)[number];
/** Only with an assistant on: they are about its work. */
const ASSISTANT_STEPS: readonly IntroStepId[] = ["ask", "flows"];

// ── What is kept ─────────────────────────────────────────────────────────────────────────────────

/** `idle`: never started; `ended`: put away with ✕, its progress kept; `done`: closed at the end. */
export type IntroState = "idle" | "on" | "ended" | "done";
export type IntroFace = "list" | "step" | "finish";

export interface IntroRecord {
  v: 1;
  /** This installation had never run before the tour's own first start. */
  first: boolean;
  /** The first start's question was shown: it never is again. */
  offered: boolean;
  state: IntroState;
  /** The card is open; folded, only the status bar's chip shows. */
  open: boolean;
  face: IntroFace;
  at?: IntroStepId;
  done: IntroStepId[];
  skipped: IntroStepId[];
}

const EMPTY: IntroRecord = { v: 1, first: false, offered: true, state: "idle", open: false, face: "step", done: [], skipped: [] };
const isStep = (x: unknown): x is IntroStepId => STEP_IDS.includes(x as IntroStepId);
const stepList = (x: unknown): IntroStepId[] => (Array.isArray(x) ? STEP_IDS.filter((id) => x.includes(id)) : []);

/** The stored record; none yet (`undefined`) starts one. Anything unreadable never becomes a first start. */
export function parseRecord(raw: unknown, firstStart: boolean): IntroRecord {
  if (raw === undefined) return { ...EMPTY, first: firstStart, offered: false };
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof IntroRecord, unknown>>;
  if (r.v !== 1) return { ...EMPTY };
  const done = stepList(r.done);
  const at = isStep(r.at) ? r.at : undefined;
  return {
    v: 1,
    first: r.first === true,
    offered: r.offered !== false,
    state: r.state === "on" || r.state === "ended" || r.state === "done" ? r.state : "idle",
    open: r.open === true,
    face: r.face === "finish" ? "finish" : r.face === "list" || !at ? "list" : "step",
    ...(at ? { at } : {}),
    done,
    skipped: stepList(r.skipped).filter((id) => !done.includes(id)),
  };
}

/** The question of the first start: once, for a new installation, over a project of its own. */
export const shouldOffer = (o: { first: boolean; offered: boolean; webdriver: boolean; project: boolean; away: boolean }): boolean => o.first && !o.offered && !o.webdriver && o.project && !o.away;

// ── The steps ────────────────────────────────────────────────────────────────────────────────────

export interface IntroContext {
  snapshot: Snapshot | undefined;
  assistantsOn: boolean;
  aiName: string;
  /** The desktop app, where the live preview can have a window of its own. */
  desktop: boolean;
  /** One of the project's scripts is up. */
  serverUp: boolean;
  canWelcome: boolean;
  keys: { file: string; commands: string; inspect: string };
}

export interface IntroStep {
  id: IntroStepId;
  title: string;
  /** Its line in the list. */
  short: string;
  text: string;
  /** What its button says: it takes you to the place. */
  action: string;
  /** What is missing right now; `link` in the middle opens Welcome. */
  hint?: { before: string; link?: string; after: string };
  tip?: string;
  /** Why it can't be done in this project: for the list, and in full. */
  unavailable?: { short: string; text: string };
}

const found = new WeakMap<Snapshot, { any: boolean; components: boolean }>();
function has(snapshot: Snapshot) {
  let f = found.get(snapshot);
  if (!f) {
    const nodes = Object.values(snapshot.nodes);
    found.set(snapshot, (f = { any: nodes.length > 0, components: nodes.some((n) => n.kind === "component") }));
  }
  return f;
}

export function stepsFor(c: IntroContext): IntroStep[] {
  const here = c.snapshot && has(c.snapshot);
  const all: IntroStep[] = [
    {
      id: "find",
      title: "Go to anything",
      short: "Open any file or command by typing",
      text: `Press ${c.keys.file} and type a file's name. ${c.keys.commands} lists every command, this tour too.`,
      action: "Go to File…",
    },
    {
      id: "diagram",
      title: "Draw a part of the project",
      short: "Add elements and follow their relations",
      text: "The Diagram starts empty. Add a few elements, then right-click one to show what it renders or calls.",
      action: "Add elements…",
      ...(here && !here.any ? { unavailable: { short: "Nothing here to draw", text: "Nothing was found to draw in this folder." } } : {}),
    },
    {
      id: "preview",
      title: "Pick a component on the running page",
      short: "From the page to its code",
      text: `Open the Live preview, turn on Inspect (${c.keys.inspect}) and click anything on the page: its details and its code open.`,
      action: "Open the Live preview",
      ...(c.snapshot && !c.serverUp
        ? { hint: { before: "Your app isn't running: start its dev server from ", ...(c.canWelcome ? { link: "Welcome", after: " or the Scripts tab, or type its address in the preview." } : { after: "the Scripts tab, or type its address in the preview." }) } }
        : {}),
      ...(c.desktop ? { tip: "The preview can move to a window of its own: Live preview: Move to a New Window in the palette." } : {}),
      ...(here && !here.components ? { unavailable: { short: "No React components here", text: "No React components were found here, so there is nothing to pick." } } : {}),
    },
    {
      id: "ask",
      title: `Ask ${c.aiName} about a piece of code`,
      short: "Attach code to your message",
      text: `Right-click a file, an element or selected text and choose Ask ${c.aiName}. It is attached to your message: nothing is sent until you press Send.`,
      action: `Open ${c.aiName}`,
    },
    {
      id: "contracts",
      title: "Say what the code must do",
      short: "A folder's rules, proved by tests",
      text: "A contract is a folder's rules in plain words, each line proved by a test. Look at yours, or write the first.",
      action: "Open Contracts",
    },
    {
      id: "flows",
      title: "Design a flow of your own",
      short: "Steps you draw and run",
      text: `A flow is steps you draw: what to do, in which order and when to start. You can also say what it should do and ${c.aiName} draws a draft. Nothing runs until you save it and run it or turn it on.`,
      action: "Open Flows",
    },
  ];
  return c.assistantsOn ? all : all.filter((s) => !ASSISTANT_STEPS.includes(s.id));
}

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six"];
/** "Six things to try on this project". */
export const thingsToTry = (steps: readonly IntroStep[]) => `${NUMBERS[steps.length] ?? steps.length} things to try on this project`;

// ── How far it is ────────────────────────────────────────────────────────────────────────────────

export type StepState = "todo" | "done" | "skipped" | "na";
type Marks = Pick<IntroRecord, "done" | "skipped">;

export const stateOf = (r: Marks, s: IntroStep): StepState => (r.done.includes(s.id) ? "done" : s.unavailable ? "na" : r.skipped.includes(s.id) ? "skipped" : "todo");

/** A step this project hasn't got isn't counted. */
export function progress(r: Marks, steps: readonly IntroStep[]): { done: number; skipped: number; total: number; finished: boolean } {
  const states = steps.map((s) => stateOf(r, s));
  const n = (x: StepState) => states.filter((s) => s === x).length;
  return { done: n("done"), skipped: n("skipped"), total: steps.length - n("na"), finished: !n("todo") };
}

/** The first step still to do after `at`, going round to the start; none when all are done or skipped. */
export function nextOpen(r: Marks, steps: readonly IntroStep[], at?: IntroStepId): IntroStep | undefined {
  const i = steps.findIndex((s) => s.id === at);
  return [...steps.slice(i + 1), ...steps.slice(0, i + 1)].find((s) => s.id !== at && stateOf(r, s) === "todo");
}

/** Welcome's line about it. */
export function introSummary(r: IntroRecord, steps: readonly IntroStep[]): string {
  const p = progress(r, steps);
  if (r.state === "done" || (p.finished && p.done > 0)) return "Done";
  return r.state === "idle" && !p.done ? thingsToTry(steps) : `${p.done} of ${p.total} done`;
}

/** The step the card shows, if this project and these assistants have it. */
export const shownStep = (r: Pick<IntroRecord, "face" | "at">, steps: readonly IntroStep[]): IntroStep | undefined => (r.face === "step" ? steps.find((s) => s.id === r.at) : undefined);

// ── When a step is done ──────────────────────────────────────────────────────────────────────────

type Explorer = Pick<ReturnType<typeof useExplorer.getState>, "snapshot" | "visible" | "pluginSpace">;
type Code = Pick<ReturnType<typeof useCodeEditor.getState>, "palette">;
type Agent = Pick<ReturnType<typeof useAgent.getState>, "refs" | "focusToken" | "insert">;

/*
 * Each looks at two states of a store that follow each other: what was there when a step came up
 * never counts. (`preview` has none: the pick itself says so, PreviewView.tsx.)
 */
const PICKERS: readonly unknown[] = ["files", "recent", "project", "commands"];
export const didFind = (now: Code, before: Code): boolean => before.palette === undefined && PICKERS.includes(now.palette);
export const didDraw = (now: Explorer, before: Explorer): boolean => !!now.snapshot && now.snapshot === before.snapshot && now.visible.length > before.visible.length;
export const didEnter = (view: "contracts" | "flows", now: Explorer, before: Explorer): boolean => !!now.snapshot && now.snapshot === before.snapshot && now.pluginSpace?.view === view && before.pluginSpace?.view !== view;
/** Code attached (a queued message taken back brings its code too, but not the focus), or a file or a quote put in the box. */
export const didAsk = (now: Agent, before: Agent): boolean =>
  (now.refs.length > before.refs.length && now.focusToken === before.focusToken + 1) || (!!now.insert && now.insert.n !== before.insert?.n && /^(?:@|> )/.test(now.insert.text));

// ── Where the card goes ──────────────────────────────────────────────────────────────────────────

export interface CardPlace {
  place: "corner" | "top" | "window";
  /** Above the bottom panel (corner). */
  bottom?: number;
  /** None in `window`: the stylesheet has it, from the window's height. */
  maxHeight?: number;
}
/** The least height the card is worth showing at beside something else. */
const LEAST = 240;
const MOST = 440;
/**
 * In the main column's corner, above the bottom panel. With the lite message box there and no room
 * beside it: at the column's top, under both header rows. In a column too narrow or too low: at the
 * window's top right, away from every message box.
 */
export function placeCard({ colW, colH, panelH, lite }: { colW: number; colH: number; panelH: number; lite: boolean }): CardPlace {
  const free = colH - panelH;
  const top = lite && colW < 1320;
  const room = free - (top ? 162 : 24);
  if (colW < 364 || room < LEAST) return { place: "window" };
  const maxHeight = Math.min(MOST, room);
  return top ? { place: "top", maxHeight } : { place: "corner", bottom: panelH + 12, maxHeight };
}
