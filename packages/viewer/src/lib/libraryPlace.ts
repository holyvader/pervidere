import type { AgentDef, AgentEngine, AgentLibrary, LibraryScope, SkillDef } from "@pervidere/schema";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { type FormState, formOf, libraryHooks, usePlaceLibrary } from "./agentLibrary.ts";
import { useAssistants } from "./assistants.ts";
import type { LoopEntry } from "./loopFiles.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { plain, shownName } from "./shownName.ts";

/**
 * Agents & flows (the left bar), the one place for flows, agents and skills, apart from any chat (Bart,
 * 2026-12-28): what its side panel lists, finds and pins, and the page open in the middle. A form's text is
 * kept per entry until it's saved or cancelled, so looking at another one never loses it.
 */

export type Kind = "flow" | "agent" | "skill";
export type Source = AgentDef["source"];
export const KINDS: readonly Kind[] = ["flow", "agent", "skill"];
export const KIND_NAME: Record<Kind, string> = { flow: "Flows", agent: "Agents", skill: "Skills" };
export const SOURCES: readonly Source[] = ["project", "user", "builtin"];

/** One row: a flow, an agent or a skill. */
export interface PlaceItem {
  kind: Kind;
  /** `kind:source:id`, the same in every project for what isn't the project's. */
  key: string;
  id: string;
  name: string;
  description: string;
  source: Source;
  invalid?: string;
  flow?: LoopEntry;
  entry?: AgentDef | SkillDef;
}

const keyOf = (kind: Kind, source: Source, id: string) => `${kind}:${source}:${id}`;

/** Everything there is, whatever kind: the project's, the user's and the app's own. */
export function placeItems(lib: AgentLibrary | undefined, loops: readonly LoopEntry[] | undefined): PlaceItem[] {
  const entry = (kind: "agent" | "skill") => (e: AgentDef | SkillDef): PlaceItem => ({ kind, key: keyOf(kind, e.source, e.id ?? e.name), id: e.name, name: shownName(e), description: e.description, source: e.source, ...(e.invalid ? { invalid: e.invalid } : {}), entry: e });
  return [
    ...(loops ?? []).map((l): PlaceItem => {
      const source = l.scope ?? "project";
      return { kind: "flow", key: keyOf("flow", source, l.name), id: l.name, name: "graph" in l ? shownName(l.graph) : l.name, description: ("graph" in l && l.graph.description) || "", source, ...("invalid" in l ? { invalid: l.invalid } : {}), flow: l };
    }),
    ...(lib?.agents ?? []).map(entry("agent")),
    ...(lib?.skills ?? []).map(entry("skill")),
  ];
}

/** How well a row answers what's looked for: 0 its name starts with it … 3 only its description has it; -1 not at all. Every word counts. */
export function rank(it: PlaceItem, query: string): number {
  const q = plain(query).trim();
  if (!q) return 0;
  const name = plain(it.name);
  const called = `${name} ${it.id}`;
  if (name.startsWith(q) || it.id.startsWith(q)) return 0;
  const words = q.split(/\s+/);
  const starts = (text: string, w: string) => ` ${text.replace(/[^\p{L}\p{N}]+/gu, " ")}`.includes(` ${w}`);
  if (words.every((w) => starts(called, w))) return 1;
  if (words.every((w) => called.includes(w))) return 2;
  // in a description only a word's start: "review" isn't "preview"
  const all = `${called} ${plain(it.description)}`;
  return words.every((w) => called.includes(w) || starts(all, w)) ? 3 : -1;
}

export interface PlaceList {
  /** What each kind has of what's looked for and where from. */
  counts: Record<Kind, number>;
  /** What each source has of the kinds shown. */
  from: Record<Source | "all", number>;
  groups: { kind: Kind; pinned: boolean; items: PlaceItem[] }[];
}

/** The panel's list: one kind, what's pinned first and the rest A to Z; while looking for something, every kind, the closest first. */
export function placeList(items: readonly PlaceItem[], o: { tab: Kind; query: string; from: Source | "all"; pinned: (it: PlaceItem) => boolean }): PlaceList {
  const looking = !!o.query.trim();
  const found = items.flatMap((it) => {
    const r = rank(it, o.query);
    return r < 0 ? [] : [{ it, r }];
  });
  const here = found.filter((f) => o.from === "all" || f.it.source === o.from);
  const count = (list: typeof found, ok: (it: PlaceItem) => boolean) => list.filter((f) => ok(f.it)).length;
  const shown = found.filter((f) => looking || f.it.kind === o.tab);
  const sorted = (list: typeof found) => list.sort((a, b) => a.r - b.r || a.it.name.localeCompare(b.it.name, undefined, { sensitivity: "base", numeric: true }) || a.it.key.localeCompare(b.it.key)).map((f) => f.it);
  const of = (k: Kind) => here.filter((f) => f.it.kind === k);
  const groups = looking
    ? KINDS.map((kind) => ({ kind, pinned: false, items: sorted(of(kind)) }))
    : [true, false].map((pinned) => ({ kind: o.tab, pinned, items: sorted(of(o.tab).filter((f) => o.pinned(f.it) === pinned)) }));
  return {
    counts: Object.fromEntries(KINDS.map((k) => [k, count(here, (it) => it.kind === k)])) as Record<Kind, number>,
    from: { all: shown.length, ...(Object.fromEntries(SOURCES.map((s) => [s, count(shown, (it) => it.source === s)])) as Record<Source, number>) },
    groups: groups.filter((g) => g.items.length),
  };
}

// ── The state ────────────────────────────────────────────────────────────────────────────────────

/** What the middle shows when it isn't a run: an entry, a new one, or your copy of one. */
export type Page = { kind: "agent" | "skill"; at: "entry" | "copy"; key: string } | { kind: Kind; at: "new" };

interface PlaceState {
  tab: Kind;
  query: string;
  from: Source | "all";
  /** Whose agents and skills are listed, once picked; else the assistant's in use. */
  engine?: AgentEngine;
  page?: Page;
  /** Forms with something typed, by `draftKey`. */
  drafts: Record<string, FormState>;
  pins: readonly string[];
}

const PINS = "pervidere.libraryPins";
export const usePlace = create<PlaceState>(() => ({ tab: "flow", query: "", from: "all", drafts: {}, pins: readSetting<string[]>(PINS, []).filter((p) => typeof p === "string") }));

const placeEngine = (): AgentEngine => {
  const { engine } = usePlace.getState();
  return engine && useAssistants.getState().on.includes(engine) ? engine : libraryHooks.engine();
};
libraryHooks.place = placeEngine;

// what's the project's is pinned in it alone
const pinOf = (root: string, it: PlaceItem) => (it.source === "project" ? `${root}\n${it.key}` : it.key);
export const isPinned = (pins: readonly string[], root: string, it: PlaceItem) => pins.includes(pinOf(root, it));
export function togglePin(root: string, it: PlaceItem) {
  const p = pinOf(root, it);
  usePlace.setState((s) => {
    const pins = s.pins.includes(p) ? s.pins.filter((x) => x !== p) : [...s.pins, p];
    writeSetting(PINS, pins.length ? pins : undefined);
    return { pins };
  });
}

/** Shows the place, on a kind's list. */
export function showPlace(tab?: Kind) {
  const ex = useExplorer.getState();
  if (!ex.snapshot) return;
  if (tab) usePlace.setState({ tab, query: "", from: "all" });
  if (ex.pluginSpace?.view !== "flows") ex.enterPluginSpace("flows");
  else if (!ex.treeOpen) ex.setTreeOpen(true);
}

/** Shows an agent's or a skill's page, its row in the list. */
export function showEntry(kind: "agent" | "skill", e: { source: Source; id?: string; name: string }) {
  showPlace(kind);
  // the chat's own: its assistant's list
  usePlace.setState({ engine: undefined, page: { kind, at: "entry", key: keyOf(kind, e.source, e.id ?? e.name) } });
}

export const pageKey = (p: Page) => (p.at === "new" ? `new:${p.kind}` : `${p.at}:${p.key}`);
export const draftKey = (root: string, engine: AgentEngine, p: Page) => `${root}\n${engine}\n${pageKey(p)}`;

export const emptyForm = (kind: "agent" | "skill"): FormState => ({ kind, create: true, scope: "project", title: "", name: "", description: "", prompt: "", model: "", toolsText: "", locked: [] });

/** A page's form as it was opened; none when its entry is gone. */
export function pageForm(p: Page, items: readonly PlaceItem[]): FormState | undefined {
  if (p.at === "new") return p.kind === "flow" ? undefined : emptyForm(p.kind);
  const e = items.find((it) => it.key === p.key)?.entry;
  return e && formOf(e, p.at === "copy");
}

export function setDraft(key: string, form: FormState | undefined) {
  usePlace.setState((s) => {
    const { [key]: _, ...rest } = s.drafts;
    return { drafts: form ? { ...rest, [key]: form } : rest };
  });
}

/** A saved form's page: the entry it became. */
export const savedPage = (f: FormState): Page => {
  const scope: LibraryScope = f.scope ?? "project";
  return { kind: f.kind, at: "entry", key: keyOf(f.kind, scope, f.create ? f.name : (f.id ?? f.name)) };
};

/** New and copied ones not saved yet: their pages and what they're called, to go back to. */
export function unsavedNew(drafts: Record<string, FormState>, root: string, engine: AgentEngine): { page: Page; form: FormState }[] {
  const mine = `${root}\n${engine}\n`;
  return Object.entries(drafts).flatMap(([key, form]) => {
    if (!key.startsWith(mine) || !form.create) return [];
    const at = key.slice(mine.length);
    return [{ form, page: at.startsWith("copy:") ? { kind: form.kind, at: "copy" as const, key: at.slice("copy:".length) } : { kind: form.kind, at: "new" as const } }];
  });
}

/** Reads the agents and skills of whoever is picked. */
export const readPlace = (root: string, again = true) => usePlaceLibrary.getState().load(root, again);
