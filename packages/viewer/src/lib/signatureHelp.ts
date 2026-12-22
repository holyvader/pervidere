/**
 * Parameter hints (VS Code's signature help, WebStorm's parameter info): above the call being typed,
 * its signature with the argument the caret is in bold, that parameter's docs, and its overloads
 * (n/m, ⌥↑ / ⌥↓). Opens on `(` and `,` and on ⇧⌘Space (⌃⇧Space elsewhere); follows the caret while
 * open (asked again as you type); closes on Escape, outside the call, or when the call has none.
 */
import { completionStatus } from "@codemirror/autocomplete";
import { type EditorState, type Extension, Prec, StateEffect, StateField, type Transaction } from "@codemirror/state";
import { EditorView, keymap, showTooltip, type Tooltip, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { CodeSignatureHelp } from "./api.ts";

export type SignatureAsk = (file: string, line: number, col: number, signal: AbortSignal, explicit?: boolean) => Promise<CodeSignatureHelp | undefined>;

interface Hint {
  /** The call's `(`, kept in place through edits. */
  pos: number;
  help: CodeSignatureHelp;
  /** The overload shown (⌥↑ / ⌥↓), else the one TypeScript picked. */
  shown: number;
}

const setHint = StateEffect.define<Hint | null>();

const hintField = StateField.define<Hint | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setHint)) return e.value;
    return v && tr.docChanged ? { ...v, pos: tr.changes.mapPos(v.pos) } : v;
  },
  provide: (f) => showTooltip.from(f, (v): Tooltip | null => (v ? { pos: v.pos, above: true, strictSide: false, arrow: false, create: () => ({ dom: hintDom(v) }) } : null)),
});

/** The hint's text: `name(a: A, **b: B**): R`, the parameter's docs, the function's. */
export function hintDom(h: Hint): HTMLElement {
  const sigs = h.help.signatures ?? [];
  const sig = sigs[h.shown] ?? sigs[0]!;
  const box = document.createElement("div");
  box.className = "rae-codev__hover rae-codev__sig";
  const code = document.createElement("div");
  code.className = "rae-code rae-codev__hover-code";
  if (sigs.length > 1) {
    const n = document.createElement("span");
    n.className = "rae-codev__sig-count";
    n.textContent = `${h.shown + 1}/${sigs.length}`;
    n.title = "⌥↑ / ⌥↓: other overloads";
    code.append(n, " ");
  }
  code.append(`${sig.name}(`);
  // past the last parameter: a rest parameter takes them all
  const last = sig.params.length - 1;
  const active = h.help.param !== undefined && last >= 0 ? (h.help.param > last && sig.params[last]!.label.startsWith("...") ? last : h.help.param) : -1;
  sig.params.forEach((p, i) => {
    if (i) code.append(", ");
    if (i === active) {
      const b = document.createElement("b");
      b.className = "rae-codev__sig-active";
      b.textContent = p.label;
      code.append(b);
    } else code.append(p.label);
  });
  code.append(`)${sig.returns ? `: ${sig.returns}` : ""}`);
  box.append(code);
  const pdoc = sig.params[active]?.docs;
  if (pdoc) {
    const p = document.createElement("p");
    p.className = "rae-codev__hover-docs";
    const b = document.createElement("b");
    b.textContent = sig.params[active]!.label.split(/[?:]/)[0]!.replace(/^\.\.\./, "");
    p.append(b, ` — ${pdoc}`);
    box.append(p);
  }
  if (sig.docs) {
    const p = document.createElement("p");
    p.className = pdoc ? "rae-codev__hover-tag" : "rae-codev__hover-docs";
    p.textContent = sig.docs.split(/\n\s*\n/)[0]!;
    box.append(p);
  }
  return box;
}

/** A transaction that typed `(` or `,` (what opens the hint). */
function typedOpener(tr: Transaction): boolean {
  if (!tr.isUserEvent("input.type")) return false;
  let hit = false;
  tr.changes.iterChanges((_a, _b, _c, _d, text) => {
    const s = text.toString();
    if (s.startsWith("(") || s.startsWith(",")) hit = true;
  });
  return hit;
}

const lineColOf = (state: EditorState, pos: number) => {
  const l = state.doc.lineAt(pos);
  return { line: l.number, col: pos - l.from };
};

/** The parameter hints of a file's editor, asking `ask` (the checker) where the caret is. */
export function signatureHints(file: string, ask: SignatureAsk): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      timer: ReturnType<typeof setTimeout> | undefined;
      ctl: AbortController | undefined;
      constructor(readonly view: EditorView) {}
      update(u: ViewUpdate) {
        const open = !!u.state.field(hintField);
        if (u.transactions.some(typedOpener)) this.schedule(0);
        else if (open && (u.docChanged || u.selectionSet)) this.schedule(250);
        if (open && !u.view.hasFocus && u.focusChanged) this.close();
      }
      /** Asked by hand (⇧⌘Space): the call around a function body too. */
      explicit = false;
      schedule(ms: number, explicit = false) {
        clearTimeout(this.timer);
        // (kept while it stays open: following the caret inside the call asked for)
        this.explicit = explicit || (this.explicit && !!this.view.state.field(hintField));
        this.timer = setTimeout(() => void this.run(), ms);
      }
      async run() {
        this.ctl?.abort();
        const ctl = (this.ctl = new AbortController());
        const { state } = this.view;
        const pos = state.selection.main.head;
        const { line, col } = lineColOf(state, pos);
        const help = await ask(file, line, col, ctl.signal, this.explicit).catch(() => undefined);
        if (ctl.signal.aborted || this.view.state.doc !== state.doc) return;
        if (!help?.signatures?.length || help.line === undefined) return this.close();
        const prev = this.view.state.field(hintField);
        const at = Math.min(this.view.state.doc.line(Math.min(help.line, this.view.state.doc.lines)).from + (help.col ?? 0), this.view.state.doc.length);
        // the same call: the overload picked by hand stays
        const shown = prev && prev.pos === at && prev.help.signatures?.length === help.signatures.length && prev.shown !== prev.help.active ? prev.shown : (help.active ?? 0);
        this.view.dispatch({ effects: setHint.of({ pos: at, help, shown }) });
      }
      close() {
        clearTimeout(this.timer);
        this.ctl?.abort();
        if (this.view.state.field(hintField, false)) this.view.dispatch({ effects: setHint.of(null) });
      }
      destroy() {
        clearTimeout(this.timer);
        this.ctl?.abort();
      }
    },
  );
  const cycle = (by: number) => (view: EditorView) => {
    const h = view.state.field(hintField);
    const n = h?.help.signatures?.length ?? 0;
    if (!h || n < 2 || completionStatus(view.state) === "active") return false;
    view.dispatch({ effects: setHint.of({ ...h, shown: (h.shown + by + n) % n }) });
    return true;
  };
  return [
    hintField,
    plugin,
    Prec.high(keymap.of([
      {
        key: "Escape",
        run: (view) => {
          // the completion list first
          if (!view.state.field(hintField) || completionStatus(view.state) === "active") return false;
          view.dispatch({ effects: setHint.of(null) });
          return true;
        },
      },
      {
        key: "Mod-Shift-Space",
        run: (view) => {
          view.plugin(plugin)?.schedule(0, true);
          return true;
        },
      },
      { key: "Alt-ArrowUp", run: cycle(-1) },
      { key: "Alt-ArrowDown", run: cycle(1) },
    ])),
    EditorView.baseTheme({
      ".rae-codev__sig-active": { fontWeight: "700", textDecoration: "underline", textUnderlineOffset: "3px" },
      ".rae-codev__sig-count": { opacity: "0.7", fontSize: "0.9em" },
    }),
  ];
}
