import type { EditorState } from "@codemirror/state";
import type { MenuEntry } from "@pervidere/design-system";
import type { LiveValue } from "@pervidere/schema";
import { addWatch, hoverValue, loadRef } from "../../lib/debugger.ts";
import { hoverExpression, hoverShows } from "../../lib/debugHover.ts";
import { childrenOf, copyText, hiddenCount, preview } from "../../lib/liveValues.ts";
import { openMenu } from "../../lib/menuHost.ts";
import "./debug.css";

/*
 * A paused frame's value in the Code view's hover (D1), as the Debug tab's Scope shows one (the
 * same rows and colours as ValueTree, in plain DOM: the hover is CodeMirror's, not React's). A
 * caret opens objects (a cut branch fetched by its ref); right-click: Add to Watch, Copy value,
 * Copy expression.
 */

const KIND: Partial<Record<LiveValue["t"], string>> = { string: "str", number: "num", bigint: "num", boolean: "kw", null: "kw", undefined: "kw", function: "fn", element: "el", dom: "el" };

const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => undefined);

/** The hover's right-click entries for a value at `expr`. */
export function hoverValueMenu(expr: string, value: LiveValue): MenuEntry[] {
  return [
    { type: "item", value: "watch", label: "Add to Watch", onSelect: () => addWatch(expr) },
    { type: "separator" },
    { type: "item", value: "copy", label: "Copy value", onSelect: () => copy(copyText(value)) },
    { type: "item", value: "copy-expr", label: "Copy expression", hint: expr.length > 40 ? undefined : expr, onSelect: () => copy(expr) },
  ];
}

const childExpr = (expr: string, key: string | number) => (typeof key === "number" ? `${expr}[${key}]` : /^[A-Za-z_$][\w$]*$/.test(key) ? `${expr}.${key}` : `${expr}[${JSON.stringify(key)}]`);

function row(label: string, expr: string, given: LiveValue, depth: number): HTMLElement[] {
  const el = document.createElement("div");
  el.className = "pv-live__row";
  el.setAttribute("role", "treeitem");
  el.setAttribute("aria-level", String(depth + 1));
  el.tabIndex = 0;
  el.dataset.menu = "";
  el.dataset.depth = String(depth);
  el.style.paddingLeft = `${4 + depth * 12}px`;
  let value = given;
  const kids = () => childrenOf(value);
  const opens = value.t === "more" || ((kids()?.length ?? 0) > 0 || hiddenCount(value) > 0);
  const caret = document.createElement("span");
  caret.className = "pv-live__caret";
  caret.textContent = opens ? "›" : "";
  const k = document.createElement("span");
  k.className = "pv-live__k";
  k.textContent = label;
  const colon = document.createElement("span");
  colon.className = "pv-live__colon";
  colon.textContent = ":";
  const v = document.createElement("span");
  const paint = () => {
    v.className = `pv-live__v pv-live__v--${KIND[value.t] ?? "obj"}`;
    v.textContent = preview(value);
  };
  paint();
  el.append(caret, k, colon, v);
  let open = false;
  // what's under it (its children and theirs): the rows after it at a deeper level
  const close = () => {
    for (let n = el.nextElementSibling as HTMLElement | null; n && Number(n.dataset.depth) > depth; n = el.nextElementSibling as HTMLElement | null) n.remove();
  };
  const toggle = async () => {
    if (!opens) return;
    open = !open;
    el.setAttribute("aria-expanded", String(open));
    caret.textContent = open ? "⌄" : "›";
    if (!open) return close();
    if (value.t === "more") {
      const loaded = await loadRef(value);
      if (!loaded) return;
      value = loaded;
      paint();
    }
    if (!open) return;
    close();
    const below = (kids() ?? []).flatMap((c) => row(c.label, childExpr(expr, c.key), c.value, depth + 1));
    const hidden = hiddenCount(value);
    if (hidden > 0) {
      const more = document.createElement("div");
      more.className = "pv-live__row pv-live__row--note";
      more.dataset.depth = String(depth + 1);
      more.style.paddingLeft = `${20 + depth * 12}px`;
      more.textContent = `… ${hidden} more not shown`;
      below.push(more);
    }
    el.after(...below);
  };
  if (opens) el.setAttribute("aria-expanded", "false");
  el.addEventListener("click", () => void toggle());
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " " || (e.key === "ArrowRight" && !open) || (e.key === "ArrowLeft" && open)) {
      e.preventDefault();
      void toggle();
    }
  });
  el.addEventListener("contextmenu", (e) => openMenu(e, hoverValueMenu(expr, value)));
  return [el];
}

/** The value block for the hover: a head ("value · paused"), then the expression's row. */
export function valueHoverDom(expr: string, shows: { value: LiveValue } | { note: string }): HTMLElement {
  const box = document.createElement("div");
  box.className = "pv-codev__hover-value";
  const head = document.createElement("div");
  head.className = "pv-codev__hover-kind";
  head.textContent = "value · paused";
  box.append(head);
  if ("note" in shows) {
    const n = document.createElement("div");
    n.className = "pv-live__row pv-live__row--note";
    n.textContent = shows.note;
    box.append(n);
    return box;
  }
  const tree = document.createElement("div");
  tree.className = "pv-live";
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", `Value of ${expr}`);
  tree.append(...row(expr, expr, shows.value, 0));
  box.append(tree);
  return box;
}

/** The editor's `debugHover` hook: paused in this file, the hovered expression's value card. */
export function debugHover(file: string, state: EditorState, pos: number): { from: number; to: number; dom: Promise<HTMLElement | undefined> } | undefined {
  const at = hoverExpression(state, pos);
  if (!at) return undefined;
  const answer = hoverValue(file, at.expr);
  if (!answer) return undefined;
  return {
    from: at.from,
    to: at.to,
    dom: answer.then((a) => {
      const shows = hoverShows(a);
      return shows ? valueHoverDom(at.expr, shows) : undefined;
    }),
  };
}
