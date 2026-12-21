import { type ChangeDesc, Compartment, type Extension, Facet, MapMode, StateEffect, StateField, type Text } from "@codemirror/state";
import { EditorView, GutterMarker, gutter, ViewPlugin } from "@codemirror/view";
import type { GitBlame, GitBlameCommit } from "@rae/schema";
import { ageSteps, blameLabel, blameOn, blameOf, blameTooltip, useBlame } from "./blameCore.ts";
import { isComparison } from "./diff.ts";
import { useExplorer } from "../store.ts";

// the menus and actions load on first use: they reach dialogs, the Git log and Claude, which import the editor's modules
const actions = () => import("./blame.ts");
const menus = () => Promise.all([import("../components/blame/blameMenus.tsx"), import("../components/menus/menuHost.ts")]);
/** Opens a menu after its builders have loaded (the event's point and target are kept). */
function lazyMenu(e: MouseEvent, build: (m: typeof import("../components/blame/blameMenus.tsx")) => import("@rae/design-system").MenuEntry[], title?: string) {
  e.preventDefault();
  e.stopPropagation();
  void menus().then(([m, host]) => host.openMenu(e, () => build(m), title));
}

/*
 * The blame annotations' gutter (GT2), left of the line numbers: per block of lines from the same
 * commit the short author and the relative date on its first line, every line a strip in its age's
 * colour (theme keys blameAgeNew / Mid / Old, Git log group), hover = sha, author, date and message.
 * A click opens the commit popover, a right-click its menu. Lines move with the edits (typed lines
 * read as not committed yet) until the blame is read again after a save. Shown only while the file
 * is annotated (a compartment: no width otherwise). Also here: the line numbers' right-click menu.
 */

interface Shown {
  commits: GitBlameCommit[];
  steps: number[];
  /** A commit index per line (0-based by line); -1 = typed since the blame (not committed yet). */
  lines: number[];
  now: number;
}

const fileOf = Facet.define<string, string>({ combine: (v) => v[0] ?? "" });
export const setBlame = StateEffect.define<Shown | null>();

/**
 * The lines' commits after an edit: each old line goes where its start went (an insertion at a line's
 * start keeps it below the new text); lines the edit made are -1, deleted ones go.
 */
export function mapBlameLines(lines: readonly number[], changes: ChangeDesc, oldDoc: Text, newDoc: Text): number[] {
  const out = new Array<number>(newDoc.lines).fill(-1);
  const n = Math.min(lines.length, oldDoc.lines);
  for (let i = 0; i < n; i++) {
    const from = oldDoc.line(i + 1).from;
    const to = changes.mapPos(from, 1, MapMode.TrackDel);
    if (to === null) continue;
    const nl = newDoc.lineAt(to);
    const at = nl.number - 1;
    // two old lines on one new line: a line deleted from its start leaves the next one's text there
    // (both land on the line's start: the later wins); a joined line keeps the first's
    if (out[at] === -1 || to === nl.from) out[at] = lines[i]!;
  }
  // a line whose text changed in place keeps its commit until the next blame (as IntelliJ's)
  return out;
}

export const blameField = StateField.define<Shown | null>({
  create: () => null,
  update(v, tr) {
    let next = v;
    if (next && tr.docChanged) next = { ...next, lines: mapBlameLines(next.lines, tr.changes, tr.startState.doc, tr.state.doc) };
    for (const e of tr.effects) if (e.is(setBlame)) next = e.value;
    return next;
  },
});

class BlameMarker extends GutterMarker {
  constructor(
    readonly c: GitBlameCommit | undefined,
    readonly step: number,
    readonly first: boolean,
    readonly now: number,
  ) {
    super();
  }
  eq(o: BlameMarker) {
    return o.c === this.c && o.step === this.step && o.first === this.first && o.now === this.now;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-raeBlame";
    el.dataset.age = String(this.step);
    if (this.c) el.dataset.sha = this.c.sha;
    if (this.first) {
      el.dataset.first = "";
      const { who, when } = blameLabel(this.c, this.now);
      const w = document.createElement("span");
      w.className = "cm-raeBlame__who";
      w.textContent = who;
      el.append(w);
      if (when) {
        const t = document.createElement("span");
        t.className = "cm-raeBlame__when";
        t.textContent = when;
        el.append(t);
      }
    }
    el.title = blameTooltip(this.c);
    return el;
  }
}

const markers = new WeakMap<Shown, Map<string, BlameMarker>>();
function markerFor(s: Shown, idx: number, first: boolean): BlameMarker {
  let m = markers.get(s);
  if (!m) markers.set(s, (m = new Map()));
  const key = `${idx}:${first ? 1 : 0}`;
  let mk = m.get(key);
  if (!mk) m.set(key, (mk = new BlameMarker(idx < 0 ? undefined : s.commits[idx], idx < 0 ? -1 : (s.steps[idx] ?? 0), first, s.now)));
  return mk;
}

/** The commit index of a line (1-based) as shown now. */
const lineCommit = (s: Shown, line: number) => s.lines[line - 1] ?? -1;

const blameGutterExt = gutter({
  class: "cm-raeBlameGutter",
  lineMarker(view, line) {
    const s = view.state.field(blameField, false);
    if (!s) return null;
    const n = view.state.doc.lineAt(line.from).number;
    const idx = lineCommit(s, n);
    return markerFor(s, idx, n === 1 || lineCommit(s, n - 1) !== idx);
  },
  lineMarkerChange: (u) => u.docChanged || u.transactions.some((t) => t.effects.some((e) => e.is(setBlame))),
  initialSpacer: () => new BlameMarker({ sha: "", author: "Alexandra Example", email: "", date: "", summary: "" }, 0, true, 0),
  domEventHandlers: {
    mousedown(view, line, event) {
      const e = event as MouseEvent;
      if (e.button !== 0) return false;
      const hit = blockAt(view, line.from);
      if (!hit) return false;
      e.preventDefault();
      const el = (e.target as HTMLElement).closest<HTMLElement>(".cm-gutterElement");
      const r = el?.getBoundingClientRect();
      const file = view.state.facet(fileOf);
      void actions().then((a) => a.openCommitPopover(file, hit.line, hit.sha, r ? { x: r.left + 12, y: r.bottom } : { x: e.clientX, y: e.clientY }));
      return true;
    },
    contextmenu(view, line, event) {
      const hit = blockAt(view, line.from);
      if (!hit) return false;
      const e = event as MouseEvent;
      const file = view.state.facet(fileOf);
      lazyMenu(e, (m) => m.blockMenu({ file, line: hit.line, commit: hit.commit, at: { x: e.clientX, y: e.clientY } }), !hit.commit || hit.commit.uncommitted ? "Not committed yet" : hit.commit.summary);
      return true;
    },
    mouseover(view, line, event) {
      const hit = blockAt(view, line.from);
      const root = useExplorer.getState().snapshot?.rootDir;
      if (!hit?.commit || hit.commit.uncommitted || !root) return false;
      // the full message in the hover once read (asked once per commit)
      const el = (event.target as HTMLElement).closest<HTMLElement>(".cm-raeBlame");
      const d = useBlame.getState().details[`${root}|${hit.sha}`];
      if (d && "commit" in d && d.commit && el) el.title = blameTooltip(hit.commit, d.commit.body);
      else if (!d) void actions().then((a) => a.loadCommitDetails(root, hit.sha));
      return false;
    },
  },
});

function blockAt(view: EditorView, from: number): { line: number; sha: string; commit: GitBlameCommit | undefined } | undefined {
  const s = view.state.field(blameField, false);
  if (!s) return undefined;
  const line = view.state.doc.lineAt(from).number;
  const idx = lineCommit(s, line);
  const commit = idx < 0 ? undefined : s.commits[idx];
  return { line, sha: commit?.sha ?? "0".repeat(40), commit };
}

const shownConf = new Compartment();

/** Keeps the editor's annotations in step with the store: on / off, a new blame. */
const sync = ViewPlugin.fromClass(
  class {
    unsub: () => void;
    applied: GitBlame | null = null;
    queued = false;
    gone = false;
    constructor(readonly view: EditorView) {
      this.unsub = useBlame.subscribe((s, p) => {
        if (s.on !== p.on || s.data !== p.data) this.push();
      });
      this.push();
    }
    push() {
      if (this.queued) return;
      this.queued = true;
      queueMicrotask(() => {
        this.queued = false;
        if (this.gone) return;
        const file = this.view.state.facet(fileOf);
        const snap = useExplorer.getState().snapshot;
        const on = blameOn(file) && !!snap && !isComparison(snap);
        const load = blameOf(file);
        const blame = on ? (load?.phase === "ready" ? load.blame : load?.phase === "loading" ? load.blame : undefined) : null;
        if (blame === this.applied || (on && blame === undefined)) return;
        const wasShown = this.applied !== null;
        this.applied = blame ?? null;
        const effects: StateEffect<unknown>[] = [];
        if (blame) {
          const doc = this.view.state.doc;
          const lines = Array.from({ length: doc.lines }, (_, i) => blame.lines[i] ?? -1);
          effects.push(setBlame.of({ commits: blame.commits, steps: ageSteps(blame.commits), lines, now: Date.now() }));
          if (!wasShown) effects.push(shownConf.reconfigure(blameGutterExt));
        } else {
          effects.push(setBlame.of(null), shownConf.reconfigure([]));
        }
        this.view.dispatch({ effects });
      });
    }
    destroy() {
      this.gone = true;
      this.unsub();
    }
  },
);

/** The annotations of a working-tree file's editor (read-only copies and comparisons have none). */
export function blameGutter(file: string): Extension {
  return [fileOf.of(file), blameField, sync, shownConf.of([]), blameTheme];
}

/** The line numbers' right-click (GT2): annotate, the line's commit, copy, Ask Claude. */
export function lineNumberContextMenu(view: EditorView, from: number, event: Event, file: string, readOnly: boolean): boolean {
  const e = event as MouseEvent;
  const line = view.state.doc.lineAt(from).number;
  lazyMenu(e, (m) => m.lineNumberMenu({ file, line, writable: !readOnly, at: { x: e.clientX, y: e.clientY } }), `Line ${line}`);
  return true;
}

const AGE = [
  "var(--chakra-colors-blame-new)",
  "color-mix(in oklab, var(--chakra-colors-blame-new) 50%, var(--chakra-colors-blame-mid))",
  "var(--chakra-colors-blame-mid)",
  "color-mix(in oklab, var(--chakra-colors-blame-mid) 50%, var(--chakra-colors-blame-old))",
  "var(--chakra-colors-blame-old)",
];
const blameTheme = EditorView.baseTheme({
  ".cm-raeBlameGutter .cm-gutterElement": { padding: "0", cursor: "pointer" },
  ".cm-raeBlame": {
    "--age": "transparent",
    boxSizing: "border-box",
    width: "calc(190px * var(--rae-text-scale, 1))",
    height: "100%",
    display: "flex",
    alignItems: "center",
    gap: "6px",
    padding: "0 8px 0 7px",
    borderLeft: "3px solid var(--age)",
    background: "color-mix(in oklab, var(--age) 14%, transparent)",
    fontFamily: "var(--chakra-fonts-body)",
    fontSize: "calc(11px * var(--rae-text-scale, 1))",
    color: "var(--chakra-colors-fg-muted)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    transition: "background var(--rae-dur-hover, 100ms)",
  },
  ".cm-raeBlame[data-first]": { boxShadow: "inset 0 1px 0 var(--chakra-colors-border-muted)" },
  ".cm-raeBlame:hover": { background: "color-mix(in oklab, var(--age) 28%, transparent)", color: "var(--chakra-colors-fg)" },
  ".cm-raeBlame__who": { flex: "1 1 auto", minWidth: "0", overflow: "hidden", textOverflow: "ellipsis" },
  ".cm-raeBlame__when": { flex: "none", color: "var(--chakra-colors-fg-subtle)", fontVariantNumeric: "tabular-nums" },
  ".cm-raeBlame[data-age='-1']": { fontStyle: "italic", color: "var(--chakra-colors-fg-subtle)" },
  ...Object.fromEntries(AGE.map((c, i) => [`.cm-raeBlame[data-age='${i}']`, { "--age": c }])),
});
