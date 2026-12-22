import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  selectMatches,
  setSearchQuery,
} from "@codemirror/search";
import type { EditorState, Extension } from "@codemirror/state";
import { type EditorView, keymap, type Panel, runScopeHandlers, type ViewUpdate } from "@codemirror/view";
import type { MenuEntry } from "@rae/design-system";
import { openMenu } from "../components/menus/menuHost.ts";
import { isMac, keyHint } from "./keymap.ts";
import { session } from "./codeEditorSession.ts";
import "./findPanel.css";

/*
 * The editor's find bar (⌘F), instead of CodeMirror's form of labelled buttons and checkboxes: one row
 * with the query, "3 of 7", the three switches (Aa, ab, .*) and the arrows, and a second one for
 * replacing (⌥⌘F / Ctrl+H, or the chevron). ↵ / ⇧↵ step through the matches, Esc closes it.
 */

/** Counted up to this many (a one-letter query in a long file); "1000+" from there. */
export const COUNT_MAX = 1000;

/** The matches in the text, and which one the selection is on (1-based, 0 = none). */
export function countMatches(state: EditorState, query: SearchQuery): { total: number; at: number; more: boolean } {
  if (!query.search || !query.valid) return { total: 0, at: 0, more: false };
  const sel = state.selection.main;
  let total = 0;
  let at = 0;
  const cursor = query.getCursor(state);
  for (let m = cursor.next(); !m.done; m = cursor.next()) {
    if (++total > COUNT_MAX) return { total: COUNT_MAX, at, more: true };
    if (m.value.from === sel.from && m.value.to === sel.to) at = total;
  }
  return { total, at, more: false };
}

/** "3 of 7", "7 results", "No results", or what's wrong with the regular expression. */
export function countLabel(c: { total: number; at: number; more: boolean }, query: SearchQuery): string {
  if (!query.search) return "";
  if (!query.valid) return "Not a valid expression";
  if (!c.total) return "No results";
  const total = `${c.total}${c.more ? "+" : ""}`;
  return c.at ? `${c.at} of ${total}` : `${total} ${c.total === 1 ? "result" : "results"}`;
}

const wantsReplace = new WeakMap<EditorView, boolean>();
const panels = new WeakMap<EditorView, { showReplace: (on: boolean) => void }>();

/** ⌥⌘F / Ctrl+H: the find bar with its replace row open. */
function replaceIn(view: EditorView): boolean {
  if (view.state.readOnly) return openSearchPanel(view);
  wantsReplace.set(view, true);
  openSearchPanel(view);
  panels.get(view)?.showReplace(true);
  return true;
}
/** Replace in the file shown (the palette's command). */
export function openReplace(): boolean {
  const view = session.current?.view;
  return !!view && (view.focus(), replaceIn(view));
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, props: Record<string, unknown> = {}, attrs: Record<string, string> = {}) => {
  const e = document.createElement(tag);
  Object.assign(e as object, { className, ...props });
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};

function findPanel(view: EditorView): Panel {
  let query = getSearchQuery(view.state);
  const button = (text: string, label: string, run: () => void, className = "rae-edfind__btn") => {
    const b = el("button", className, { type: "button", textContent: text, title: label }, { "aria-label": label.replace(/ \(.*\)$/, "") });
    // (a press keeps the focus in the field)
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", run);
    return b;
  };
  const field = (name: string, placeholder: string, value: string) => el("input", "rae-edfind__input", { value, placeholder, name, autocomplete: "off", spellcheck: false }, { "aria-label": placeholder });
  const find = field("search", "Find", query.search);
  find.setAttribute("main-field", "true");
  const replace = field("replace", "Replace", query.replace);
  const count = el("span", "rae-edfind__count", {}, { role: "status" });

  const flags: Record<"caseSensitive" | "wholeWord" | "regexp", boolean> = { caseSensitive: query.caseSensitive, wholeWord: query.wholeWord, regexp: query.regexp };
  const commit = () => {
    const next = new SearchQuery({ search: find.value, replace: replace.value, ...flags });
    if (!next.eq(query)) view.dispatch({ effects: setSearchQuery.of(next) });
  };
  const toggle = (key: keyof typeof flags, text: string, label: string) => {
    const b = button(text, label, () => {
      flags[key] = !flags[key];
      commit();
    }, "rae-edfind__opt");
    return { key, b, label };
  };
  const toggles = [toggle("caseSensitive", "Aa", "Match case"), toggle("wholeWord", "ab", "Match whole word"), toggle("regexp", ".*", "Use regular expression")];

  const row1 = el("div", "rae-edfind__row");
  const row2 = el("div", "rae-edfind__row");
  const canReplace = !view.state.readOnly;
  const chevron = button("›", `Replace (${keyHint("replace")})`, () => showReplace(!!row2.hidden), "rae-edfind__btn rae-edfind__chevron");
  chevron.hidden = !canReplace;
  const showReplace = (on: boolean) => {
    row2.hidden = !on || !canReplace;
    chevron.setAttribute("aria-expanded", String(!row2.hidden));
    wantsReplace.set(view, !row2.hidden);
  };
  const box = el("span", "rae-edfind__field");
  box.append(find, ...toggles.map((t) => t.b));
  const prev = button("↑", "Previous match (⇧↵)", () => findPrevious(view));
  const next = button("↓", "Next match (↵)", () => findNext(view));
  const all = button("All", `Select every match (${isMac ? "⌥↵" : "Alt+Enter"})`, () => (selectMatches(view), view.focus()), "rae-edfind__btn rae-edfind__text");
  const close = button("✕", "Close (Esc)", () => closeSearchPanel(view));
  row1.append(chevron, box, count, prev, next, all, close);
  row2.append(el("span", "rae-edfind__gap"), replace, button("Replace", "Replace this match (↵)", () => replaceNext(view), "rae-edfind__btn rae-edfind__text"), button("Replace all", "Replace every match", () => replaceAll(view), "rae-edfind__btn rae-edfind__text"));
  const dom = el("div", "cm-search rae-edfind", {}, { role: "search", "aria-label": "Find in this file" });
  dom.append(row1, row2);
  showReplace(!!wantsReplace.get(view));

  find.addEventListener("input", commit);
  replace.addEventListener("input", commit);
  dom.addEventListener("keydown", (e) => {
    if (runScopeHandlers(view, e, "search-panel")) return e.preventDefault();
    if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    if (e.altKey) {
      selectMatches(view);
      view.focus();
    } else if (e.target === replace) replaceNext(view);
    else (e.shiftKey ? findPrevious : findNext)(view);
  });
  // the bar's own menu (its fields keep the system's: cut, copy, paste)
  dom.addEventListener("contextmenu", (e) => {
    if (e.target instanceof HTMLInputElement) return;
    openMenu(e, findPanelEntries({ view, canReplace, replaceShown: !row2.hidden, showReplace, toggles: toggles.map((t) => ({ value: t.key, label: t.label, on: flags[t.key], toggle: () => t.b.click() })) }));
  });

  const paint = (state: EditorState) => {
    for (const t of toggles) t.b.setAttribute("aria-pressed", String(flags[t.key]));
    const c = countMatches(state, query);
    count.textContent = countLabel(c, query);
    count.dataset.none = String(!!query.search && !c.total);
    for (const b of [prev, next, all]) b.disabled = !c.total;
  };
  paint(view.state);
  panels.set(view, { showReplace });
  return {
    dom,
    top: true,
    mount: () => find.select(),
    update(u: ViewUpdate) {
      const now = getSearchQuery(u.state);
      const changed = !now.eq(query);
      if (changed) {
        query = now;
        if (find.value !== now.search) find.value = now.search;
        if (replace.value !== now.replace) replace.value = now.replace;
        Object.assign(flags, { caseSensitive: now.caseSensitive, wholeWord: now.wholeWord, regexp: now.regexp });
      }
      if (changed || u.docChanged || u.selectionSet) paint(u.state);
    },
    destroy: () => void panels.delete(view),
  };
}

/** The find bar's right-click menu. */
export function findPanelEntries(o: { view: EditorView; canReplace: boolean; replaceShown: boolean; showReplace: (on: boolean) => void; toggles: { value: string; label: string; on: boolean; toggle: () => void }[] }): MenuEntry[] {
  return [
    { type: "item", value: "next", label: "Next match", hint: "↵", onSelect: () => void findNext(o.view) },
    { type: "item", value: "previous", label: "Previous match", hint: "⇧↵", onSelect: () => void findPrevious(o.view) },
    { type: "separator" },
    ...o.toggles.map((t): MenuEntry => ({ type: "item", value: t.value, label: t.label, hint: t.on ? "on" : "off", onSelect: t.toggle })),
    ...(o.canReplace ? [{ type: "item" as const, value: "replace", label: o.replaceShown ? "Hide replace" : "Replace…", hint: keyHint("replace"), onSelect: () => o.showReplace(!o.replaceShown) }] : []),
    { type: "separator" },
    { type: "item", value: "close", label: "Close", hint: "Esc", onSelect: () => void closeSearchPanel(o.view) },
  ];
}

export function findBar(): Extension {
  return [
    search({ top: true, createPanel: findPanel }),
    keymap.of([{ key: "Ctrl-h", mac: "Mod-Alt-f", run: replaceIn, scope: "editor search-panel" }]),
  ];
}
