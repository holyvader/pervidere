import { syntaxTree } from "@codemirror/language";
import { forEachDiagnostic } from "@codemirror/lint";
import { type ChangeSpec, type EditorState, type Extension, Prec, StateEffect, StateField } from "@codemirror/state";
import { EditorView, keymap, showTooltip, type Tooltip } from "@codemirror/view";

/*
 * ⌥↵ (⌘.): IntelliJ's context actions — the fixes for the problem at the caret and the intentions for
 * the code there, in a list at the caret; always answers (“No context actions here”).
 * The actions are worked out from the editor's own state (its syntax tree and the problems the
 * linter holds), so the list opens at once; one that needs the checker asks when it runs.
 */

export interface ContextAction {
  label: string;
  /** Kind: a fix of a problem, or an intention (a rewrite). */
  kind: "fix" | "intention";
  run: (view: EditorView) => void;
}

type Node = { from: number; to: number; name: string; parent: Node | null; firstChild: Node | null; lastChild: Node | null; nextSibling: Node | null };
const nodeAt = (state: EditorState, pos: number, side: -1 | 1 = 1) => syntaxTree(state).resolveInner(pos, side) as unknown as Node;
const up = (n: Node | null, name: string | ((n: Node) => boolean)): Node | null => {
  for (; n; n = n.parent) if (typeof name === "string" ? n.name === name : name(n)) return n;
  return null;
};
const children = (n: Node) => {
  const out: Node[] = [];
  for (let c = n.firstChild; c; c = c.nextSibling) out.push(c);
  return out;
};
/** Whole lines from `from` to `to`, with the line break after them. */
function lines(state: EditorState, from: number, to: number): { from: number; to: number } {
  const a = state.doc.lineAt(from);
  const b = state.doc.lineAt(to);
  return { from: a.from, to: Math.min(state.doc.length, b.to + 1) };
}

/** A range the linter marks as unused (TypeScript's “declared but never read”). */
export interface Span {
  from: number;
  to: number;
}

export function unusedSpans(state: EditorState): Span[] {
  const out: Span[] = [];
  forEachDiagnostic(state, (d, from, to) => {
    if (d.severity === "hint" && d.markClass === "cm-pvUnused") out.push({ from, to });
  });
  return out;
}

/**
 * The changes that drop unused imports: a name (`{ a, b }` → `{ b }`), the default (`R, { a }`
 * → `{ a }`), or the whole declaration once nothing of it is left.
 */
export function removeImports(state: EditorState, spans: Span[]): ChangeSpec[] {
  const byDecl = new Map<Node, Span[]>();
  for (const s of spans) {
    const decl = up(nodeAt(state, s.from), "ImportDeclaration");
    if (!decl) continue;
    const key = [...byDecl.keys()].find((k) => k.from === decl.from) ?? decl;
    byDecl.set(key, [...(byDecl.get(key) ?? []), s]);
  }
  const changes: ChangeSpec[] = [];
  for (const [decl, gone] of byDecl) {
    const kids = children(decl);
    const group = kids.find((k) => k.name === "ImportGroup");
    // the default (`React`) or a namespace (`* as R`): a definition directly in the declaration
    const lone = kids.filter((k) => k.name === "VariableDefinition");
    const entries: Span[] = [];
    if (group) {
      let start: number | undefined;
      for (const c of children(group)) {
        if (c.name === "VariableName" || (c.name === "type" && start === undefined)) start ??= c.from;
        else if (c.name === "VariableDefinition") {
          entries.push({ from: start ?? c.from, to: c.to });
          start = undefined;
        }
      }
    }
    const isGone = (e: Span) => gone.some((g) => (g.from <= e.from && g.to >= e.to) || (e.from <= g.from && g.to <= e.to));
    const keepLone = lone.filter((l) => !isGone(l));
    const keepEntries = entries.filter((e) => !isGone(e));
    if (!keepLone.length && !keepEntries.length) {
      changes.push(lines(state, decl.from, decl.to));
      continue;
    }
    if (group) {
      if (!keepEntries.length) {
        // `R, { a }` → `R`
        const before = keepLone[keepLone.length - 1];
        if (before) changes.push({ from: before.to, to: group.to });
      } else {
        // runs of removed names: with the comma after them, the last with the comma before it
        for (let i = 0; i < entries.length; i++) {
          if (!isGone(entries[i]!)) continue;
          let j = i;
          while (j + 1 < entries.length && isGone(entries[j + 1]!)) j++;
          if (j + 1 < entries.length) changes.push({ from: entries[i]!.from, to: entries[j + 1]!.from });
          else changes.push({ from: entries[i - 1]!.to, to: entries[j]!.to });
          i = j;
        }
      }
    }
    // the default gone, names left: `R, { a }` → `{ a }`
    for (const l of lone) if (isGone(l) && group && keepEntries.length) changes.push({ from: l.from, to: group.from });
  }
  return changes;
}

/** The unused declaration at a span: a `const x = …;` of one name, a function, a class. */
function unusedDeclaration(state: EditorState, s: Span): { label: string; range: Span } | undefined {
  const def = nodeAt(state, s.from, 1);
  const name = state.sliceDoc(s.from, s.to);
  const decl = def.parent;
  if (!decl) return undefined;
  if (decl.name === "VariableDeclaration" && children(decl).filter((c) => c.name === "VariableDefinition").length === 1) return { label: `Remove unused variable '${name}'`, range: lines(state, decl.from, decl.to) };
  if (decl.name === "FunctionDeclaration") return { label: `Remove unused function '${name}'`, range: lines(state, decl.from, decl.to) };
  if (decl.name === "ClassDeclaration") return { label: `Remove unused class '${name}'`, range: lines(state, decl.from, decl.to) };
  return undefined;
}

/** `'a'` ⇄ `"a"`, and either as a template (no `${…}` in it). */
function requote(text: string, to: '"' | "'" | "`"): string {
  const q = text[0]!;
  let body = text.slice(1, -1);
  if (q !== "`") body = body.replace(new RegExp(`\\\\${q}`, "g"), q);
  else body = body.replace(/\\`/g, "`");
  if (to === "`") body = body.replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
  else body = body.replace(new RegExp(`(?<!\\\\)${to}`, "g"), `\\${to}`);
  return `${to}${body}${to}`;
}

/** The intentions for the code at `pos` (scripts). */
export function scriptIntentions(state: EditorState, pos: number): { label: string; changes: ChangeSpec; caret?: number }[] {
  const out: { label: string; changes: ChangeSpec; caret?: number }[] = [];
  const here = nodeAt(state, pos, 1);
  const str = up(here, (n) => n.name === "String" || n.name === "TemplateString");
  if (str && pos > str.from && pos < str.to) {
    const text = state.sliceDoc(str.from, str.to);
    const q = text[0];
    if (q === "'") out.push({ label: "Replace with double-quoted string", changes: { from: str.from, to: str.to, insert: requote(text, '"') } });
    if (q === '"') out.push({ label: "Replace with single-quoted string", changes: { from: str.from, to: str.to, insert: requote(text, "'") } });
    // (not an import's path)
    if (q !== "`" && !up(str, "ImportDeclaration")) out.push({ label: "Convert to template literal", changes: { from: str.from, to: str.to, insert: requote(text, "`") } });
    if (q === "`" && !children(str).some((c) => c.name === "Interpolation")) out.push({ label: "Convert to string literal", changes: { from: str.from, to: str.to, insert: requote(text, '"') } });
  }
  // (the caret at a body's end, before its `;`: the arrow it ends)
  const arrow = up(here, "ArrowFunction") ?? up(nodeAt(state, pos, -1), "ArrowFunction");
  if (arrow) {
    const body = arrow.lastChild;
    const arrowTok = children(arrow).find((c) => c.name === "Arrow");
    if (body && arrowTok) {
      if (body.name !== "Block") {
        const expr = state.sliceDoc(body.from, body.to);
        const inner = /^\(\s*(\{[\s\S]*\})\s*\)$/.exec(expr)?.[1] ?? expr;
        // (a body over lines: the return on its own line, as a formatter would put it)
        const ind = /^\s*/.exec(state.doc.lineAt(arrow.from).text)![0];
        const block = inner.includes("\n") ? `{\n${ind}  return ${inner};\n${ind}}` : `{ return ${inner}; }`;
        out.push({ label: "Add braces to arrow function body", changes: { from: body.from, to: body.to, insert: block } });
      } else {
        const stmts = children(body).filter((c) => c.name !== "{" && c.name !== "}");
        const ret = stmts.length === 1 && stmts[0]!.name === "ReturnStatement" ? stmts[0]! : undefined;
        const value = ret && children(ret).filter((c) => c.name !== "return" && c.name !== ";");
        if (value?.length === 1) {
          const expr = state.sliceDoc(value[0]!.from, value[0]!.to);
          out.push({ label: "Remove braces from arrow function body", changes: { from: body.from, to: body.to, insert: expr.startsWith("{") ? `(${expr})` : expr } });
        }
      }
    }
  }
  const tag = up(here, (n) => n.name === "JSXOpenTag" || n.name === "JSXSelfClosingTag");
  // (on the tag, not in an attribute's value)
  if (tag && !up(here, (n) => n.name === "JSXAttributeValue" || n.name === "JSXEscape")) {
    const el = tag.name === "JSXSelfClosingTag" ? (tag.parent?.name === "JSXElement" ? tag.parent : tag) : tag.parent;
    if (el) {
      const line = state.doc.lineAt(el.from);
      const indent = /^\s*/.exec(line.text)![0];
      const multi = state.doc.lineAt(el.to).number !== line.number || el.from === line.from + indent.length;
      const text = state.sliceDoc(el.from, el.to);
      out.push({
        label: "Wrap with <>…</> (fragment)",
        changes: { from: el.from, to: el.to, insert: multi ? `<>\n${indent}  ${text.replace(/\n/g, "\n  ")}\n${indent}</>` : `<>${text}</>` },
      });
    }
  }
  return out;
}

/** The intentions for a stylesheet at `pos`: a px length as rem (16px a rem). */
export function styleIntentions(state: EditorState, pos: number): { label: string; changes: ChangeSpec }[] {
  const line = state.doc.lineAt(pos);
  const out: { label: string; changes: ChangeSpec }[] = [];
  for (const m of line.text.matchAll(/(-?\d*\.?\d+)(px|rem)\b/g)) {
    const from = line.from + m.index!;
    const to = from + m[0].length;
    if (pos < from || pos > to) continue;
    const n = Number(m[1]);
    const next = m[2] === "px" ? `${+(n / 16).toFixed(4)}rem` : `${+(n * 16).toFixed(2)}px`;
    out.push({ label: `Convert to ${next}`, changes: { from, to, insert: next } });
  }
  // a colour: #hex ⇄ rgb()
  for (const m of line.text.matchAll(/#([0-9a-f]{3,8})\b|rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)/gi)) {
    const from = line.from + m.index!;
    const to = from + m[0].length;
    if (pos < from || pos > to) continue;
    if (m[1]) {
      let h = m[1];
      if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
      if (h.length !== 6 && h.length !== 8) continue;
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
      const a = h.length === 8 ? ` / ${+(parseInt(h.slice(6), 16) / 255).toFixed(2)}` : "";
      out.push({ label: `Convert to rgb(${r} ${g} ${b}${a})`, changes: { from, to, insert: `rgb(${r} ${g} ${b}${a})` } });
    } else {
      const hex = [m[2], m[3], m[4]].map((v) => Math.min(255, Number(v)).toString(16).padStart(2, "0")).join("");
      const alpha = m[5] ? (m[5].endsWith("%") ? Number(m[5].slice(0, -1)) / 100 : Number(m[5])) : 1;
      const next = `#${hex}${alpha < 1 ? Math.round(alpha * 255).toString(16).padStart(2, "0") : ""}`;
      out.push({ label: `Convert to ${next}`, changes: { from, to, insert: next } });
    }
  }
  return out;
}

/* ── the list at the caret ─────────────────────────────────────────────────────────────── */

interface Menu {
  pos: number;
  actions: ContextAction[];
  selected: number;
}
const setMenu = StateEffect.define<Menu | null>();
const menuField = StateField.define<Menu | null>({
  create: () => null,
  update(menu, tr) {
    for (const e of tr.effects) if (e.is(setMenu)) return e.value;
    return menu && (tr.docChanged || tr.selection) ? null : menu;
  },
  provide: (f) => showTooltip.from(f, (m): Tooltip | null => (m ? { pos: m.pos, above: false, create: menuDom } : null)),
});

function menuDom(view: EditorView) {
  const dom = document.createElement("div");
  dom.className = "pv-ctx";
  dom.setAttribute("role", "listbox");
  dom.setAttribute("aria-label", "Context actions");
  const render = () => {
    const m = view.state.field(menuField);
    if (!m) return;
    dom.replaceChildren();
    if (!m.actions.length) {
      const empty = document.createElement("div");
      empty.className = "pv-ctx__empty";
      empty.textContent = "No context actions here";
      dom.append(empty);
      return;
    }
    m.actions.forEach((a, i) => {
      const row = document.createElement("div");
      row.className = "pv-ctx__row";
      row.setAttribute("role", "option");
      row.dataset.kind = a.kind;
      if (i === m.selected) row.setAttribute("aria-selected", "true");
      const icon = document.createElement("span");
      icon.className = "pv-ctx__icon";
      icon.textContent = a.kind === "fix" ? "●" : "◆";
      row.append(icon, a.label);
      row.addEventListener("mousedown", (e) => {
        e.preventDefault();
        runAt(view, i);
      });
      dom.append(row);
    });
  };
  render();
  return { dom, update: render };
}

function runAt(view: EditorView, i: number) {
  const m = view.state.field(menuField);
  const action = m?.actions[i];
  view.dispatch({ effects: setMenu.of(null) });
  if (action) action.run(view);
  view.focus();
}

const move = (by: number) => (view: EditorView) => {
  const m = view.state.field(menuField);
  if (!m) return false;
  if (m.actions.length) view.dispatch({ effects: setMenu.of({ ...m, selected: (m.selected + by + m.actions.length) % m.actions.length }) });
  return true;
};

/** Opens the list at the caret with the provider's actions. */
export function openContextActions(view: EditorView, actions: ContextAction[]) {
  view.dispatch({ effects: setMenu.of({ pos: view.state.selection.main.head, actions, selected: 0 }) });
}

export function contextActionsMenu(provide: (view: EditorView) => ContextAction[]): Extension {
  const open = (view: EditorView) => (openContextActions(view, provide(view)), true);
  return [
    menuField,
    Prec.highest(
      keymap.of([
        { key: "ArrowDown", run: move(1) },
        { key: "ArrowUp", run: move(-1) },
        { key: "Enter", run: (view) => (view.state.field(menuField) ? (runAt(view, view.state.field(menuField)!.selected), true) : false) },
        { key: "Tab", run: (view) => (view.state.field(menuField) ? (runAt(view, view.state.field(menuField)!.selected), true) : false) },
        { key: "Escape", run: (view) => (view.state.field(menuField) ? (view.dispatch({ effects: setMenu.of(null) }), true) : false) },
      ]),
    ),
    Prec.high(keymap.of([{ key: "Alt-Enter", run: open }, { key: "Mod-.", run: open }])),
    EditorView.baseTheme({
      ".pv-ctx": { padding: "4px 0", minWidth: "240px", maxWidth: "520px", font: "inherit", fontFamily: "var(--chakra-fonts-body, system-ui)", fontSize: "calc(13px * var(--pv-text-scale, 1))" },
      ".pv-ctx__row": { display: "flex", alignItems: "center", gap: "8px", padding: "3px 12px 3px 8px", cursor: "pointer", whiteSpace: "nowrap" },
      ".pv-ctx__row[aria-selected]": { background: "var(--chakra-colors-accent-subtle, rgba(59,130,246,.2))", color: "var(--chakra-colors-fg)" },
      ".pv-ctx__icon": { width: "12px", fontSize: "calc(9px * var(--pv-text-scale, 1))", textAlign: "center", color: "var(--chakra-colors-fg-subtle)" },
      ".pv-ctx__row[data-kind=fix] .pv-ctx__icon": { color: "var(--chakra-colors-red-fg, #ef4444)" },
      ".pv-ctx__row[data-kind=intention] .pv-ctx__icon": { color: "var(--chakra-colors-yellow-fg, #eab308)" },
      ".pv-ctx__empty": { padding: "4px 12px", color: "var(--chakra-colors-fg-muted)", fontStyle: "italic" },
    }),
  ];
}

/** The fixes and intentions every script gets (the editor adds those that need the checker). */
export function localActions(state: EditorState, pos: number): ContextAction[] {
  const out: ContextAction[] = [];
  const unused = unusedSpans(state);
  const here = unused.filter((s) => s.from <= pos && pos <= s.to);
  for (const s of here) {
    if (up(nodeAt(state, s.from, 1), "ImportDeclaration")) {
      const name = state.sliceDoc(s.from, s.to);
      out.push({ label: /^[\w$]+$/.test(name) ? `Remove unused import '${name}'` : "Remove unused import", kind: "fix", run: (view) => view.dispatch({ changes: removeImports(view.state, [s]), userEvent: "delete.unused" }) });
    } else {
      const d = unusedDeclaration(state, s);
      if (d) out.push({ label: d.label, kind: "fix", run: (view) => view.dispatch({ changes: d.range, userEvent: "delete.unused" }) });
    }
  }
  if (unused.some((s) => up(nodeAt(state, s.from, 1), "ImportDeclaration"))) out.push({ label: "Optimize imports (remove unused)", kind: "fix", run: optimizeImports });
  for (const i of scriptIntentions(state, pos)) out.push({ label: i.label, kind: "intention", run: (view) => view.dispatch({ changes: i.changes, userEvent: "input.intention" }) });
  return out;
}

/** ⌥⌘O: every unused import gone. */
export function optimizeImports(view: EditorView): boolean {
  const spans = unusedSpans(view.state).filter((s) => up(nodeAt(view.state, s.from, 1), "ImportDeclaration"));
  if (!spans.length) return false;
  view.dispatch({ changes: removeImports(view.state, spans), userEvent: "delete.unused" });
  return true;
}
