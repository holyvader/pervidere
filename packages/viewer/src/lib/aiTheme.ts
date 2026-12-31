import { type AppTheme, changeTheme, DEFAULT_SHAPE, duplicateTheme, readThemeAnswer, themeColourList, themePatch, undoPatch } from "@pervidere/design-system";
import type { AgentEngine } from "@pervidere/schema";
import { panelAnswer } from "@pervidere/schema/panels";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { readUserAi } from "./aiSettings.ts";
import { currentEngine } from "./agent.ts";
import { nameOf, useAssistants } from "./assistants.ts";
import { editTheme, startTheme, themeOnScreen } from "./themeDraft.ts";

/*
 * Custom themes made with an assistant (Bart, 2026-12-31; contracts IDE-210, IDE-211): it is asked for colours
 * (scanner/src/themeDraft.ts), its answer is read and checked by the design system, sent back once with what
 * is wrong, and shown in the theme editor, unsaved. Another ask changes the theme being edited.
 */

export const THEME_ASK_MAX = 2000;

interface AiThemeState {
  /** The New theme dialog: the theme it starts from (`from`), and who was picked in the menu. */
  dialog?: { from?: AppTheme; engine?: AgentEngine };
  making?: { ask: string; by: string };
  /** Why the last ask came to nothing. */
  failed?: string;
  /** The last change an assistant made to the theme in the editor. */
  last?: { id: string; before?: AppTheme; after: AppTheme; says: string };
}
export const useAiTheme = create<AiThemeState>(() => ({}));
const set = useAiTheme.setState;
const get = useAiTheme.getState;

let asking: AbortController | undefined;
/** Stops the assistant; the theme stays as it is. */
export const stopTheme = () => asking?.abort();

/** The New theme dialog, over Settings › Appearance. */
export function openAiTheme(from?: AppTheme, engine = currentEngine()) {
  if (!engine) return;
  const s = useExplorer.getState();
  const open = () => set({ dialog: { engine, ...(from ? { from } : {}) }, failed: undefined });
  if (s.settingsOpen) return open();
  s.setSettingsOpen(true, "Appearance");
  // (over Settings: a dialog opened in the same moment as the one under it, from the closing palette, closes with that)
  setTimeout(open, 100);
}
export function closeAiTheme() {
  stopTheme();
  set({ dialog: undefined, failed: undefined });
}
/** The editor is left: nothing of its asks stays. */
export function forgetAiTheme() {
  stopTheme();
  set({ last: undefined, failed: undefined });
}

async function post(body: unknown, signal: AbortSignal): Promise<string> {
  let res: Response;
  try {
    res = await fetch("/api/themes/draft", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new Error("The app's server can't be reached. Check that the app is still running, then try again.");
  }
  const data = (await res.json().catch(() => ({}))) as { text?: unknown; error?: unknown };
  if (!res.ok || typeof data.text !== "string") throw new Error(typeof data.error === "string" ? data.error : `The app's server answered ${res.status}. Try again.`);
  return data.text;
}

/** A theme as asked, checked. An answer with something wrong goes back once; what still can't be read is moved. */
async function draw(ask: string, engine: AgentEngine, signal: AbortSignal, from?: AppTheme) {
  const model = (engine === "claude" ? readUserAi().model : useAssistants.getState().model[engine]) || undefined;
  const base = { ask, engine, colours: themeColourList(), ...(model ? { model } : {}), ...(from ? { theme: { label: from.label, shape: from.shape ?? DEFAULT_SHAPE, colors: from.colors } } : {}) };
  const text = await post(base, signal);
  const first = readThemeAnswer(panelAnswer(text), from);
  if (first.theme && !first.problems.length) return { theme: first.theme, moved: first.moved };
  const second = await post({ ...base, again: { text, problems: first.problems } }, signal).then(
    (t) => readThemeAnswer(panelAnswer(t), from),
    (e: Error) => {
      if (e.name === "AbortError" || !first.theme) throw e;
      return first;
    },
  );
  const best = second.theme ? second : first;
  if (!best.theme) throw new Error(`${nameOf(engine)}'s answer can't be used as a theme. Ask again in other words.`);
  return { theme: best.theme, moved: best.moved };
}

async function run(words: string, engine: AgentEngine, work: (ask: string, signal: AbortSignal) => Promise<void>): Promise<boolean> {
  const ask = words.trim().slice(0, THEME_ASK_MAX);
  if (!ask || get().making) return false;
  const mine = (asking = new AbortController());
  set({ making: { ask, by: nameOf(engine) }, failed: undefined });
  try {
    await work(ask, mine.signal);
    return true;
  } catch (e) {
    if (!mine.signal.aborted) set({ failed: (e as Error).message });
    return false;
  } finally {
    set({ making: undefined });
  }
}

const movedWords = (moved: readonly string[]) => (moved.length ? ` Made easier to read by the app: ${moved.join(", ")}.` : "");

/** A new theme, shown at once and not stored; its id for the editor. */
export async function makeTheme(words: string, engine: AgentEngine, from?: AppTheme): Promise<string | undefined> {
  let id: string | undefined;
  await run(words, engine, async (ask, signal) => {
    const { theme, moved } = await draw(ask, engine, signal, from && duplicateTheme(from));
    if (signal.aborted) return;
    startTheme(theme);
    id = theme.id;
    set({ dialog: undefined, last: { id, after: theme, says: `Made by ${nameOf(engine)}.${movedWords(moved)}` } });
  });
  return id;
}

/** The theme in the editor changed as asked, unsaved like any edit there. */
export const changeThemeAs = (id: string, words: string, engine: AgentEngine): Promise<boolean> =>
  run(words, engine, async (ask, signal) => {
    const asked = themeOnScreen(id);
    if (!asked) return;
    const { theme, moved } = await draw(ask, engine, signal, asked);
    // a colour picked by hand meanwhile stays, unless it was asked about too
    const before = themeOnScreen(id);
    if (signal.aborted || !before) return;
    const patch = themePatch(asked, theme);
    const n = Object.keys(patch.colors).length;
    const after = changeTheme(before, patch);
    editTheme(after);
    const what = [...(n ? [n === 1 ? "1 colour" : `${n} colours`] : []), ...(patch.shape ? ["the shape"] : []), ...(patch.label !== undefined ? ["the name"] : [])];
    set({ last: { id, ...(what.length ? { before } : {}), after, says: what.length ? `${nameOf(engine)} changed ${what.join(" and ")}.${movedWords(moved)}` : `${nameOf(engine)} changed nothing.` } });
  });

/** Takes the last change back; what was picked by hand since stays. */
export function undoThemeChange() {
  const { last } = get();
  const now = last && themeOnScreen(last.id);
  if (!last?.before || !now) return;
  editTheme(changeTheme(now, undoPatch(now, last.before, last.after)));
  set({ last: undefined });
}
