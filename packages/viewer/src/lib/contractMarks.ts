import { type Extension, Facet, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import { useCodeEditor } from "./codeEditor.ts";
import { codeUi } from "./codeUi.ts";
import { contractViews, showLine, useContracts } from "./contracts.ts";
import { breaksIn, type LineView } from "./contractsView.ts";
import { openMenu } from "./menuHost.ts";

/*
 * A contract's import rule broken in this file, said under the import that breaks it: the rule, and
 * the way to it. The rules are checked on the files on disk, so while the file has unsaved changes
 * what is there moves with the text and nothing new comes.
 */

export interface Break {
  line: number;
  rule: LineView;
}
const fileOf = Facet.define<string, string>({ combine: (v) => v[0] ?? "" });
export const setBreaks = StateEffect.define<Break[]>();

class BreakWidget extends WidgetType {
  constructor(readonly rule: LineView) {
    super();
  }
  eq(o: BreakWidget) {
    return o.rule.key === this.rule.key && o.rule.line.text === this.rule.line.text;
  }
  toDOM() {
    const { line } = this.rule;
    const el = document.createElement("div");
    el.className = "cm-pvContract";
    el.dataset.id = line.id;
    el.setAttribute("role", "note");
    el.setAttribute("aria-label", `This import breaks ${line.id}`);
    const text = document.createElement("span");
    text.textContent = `✗ ${line.id} ${line.text}`;
    const show = document.createElement("button");
    show.type = "button";
    show.className = "cm-pvContract__link";
    show.textContent = "Show the rule";
    show.dataset.menu = "";
    show.onmousedown = (e) => e.preventDefault();
    show.onclick = (e) => (e.preventDefault(), showLine(this.rule));
    el.append(text, show);
    el.addEventListener("contextmenu", (e) => openMenu(e, () => codeUi.contractBreak(this.rule), line.id));
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

/** (exported for the unit test) */
export const field = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(v, tr) {
    let next = v.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setBreaks)) continue;
      const doc = tr.state.doc;
      next = Decoration.set(
        e.value.filter((b) => b.line >= 1 && b.line <= doc.lines).map((b) => Decoration.widget({ widget: new BreakWidget(b.rule), block: true, side: 1 }).range(doc.line(b.line).to)),
        true,
      );
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const sync = ViewPlugin.fromClass(
  class {
    off: (() => void)[];
    queued = false;
    gone = false;
    constructor(readonly view: EditorView) {
      this.off = [useContracts.subscribe((s, p) => s.info !== p.info && this.push()), useCodeEditor.subscribe((s, p) => s.dirty !== p.dirty && this.push())];
      this.push();
    }
    push() {
      if (this.queued) return;
      this.queued = true;
      queueMicrotask(() => {
        this.queued = false;
        const file = this.view.state.facet(fileOf);
        if (this.gone || useCodeEditor.getState().dirty[file]) return;
        const breaks = breaksIn(contractViews(), file);
        if (breaks.length || this.view.state.field(field).size) this.view.dispatch({ effects: setBreaks.of(breaks) });
      });
    }
    destroy() {
      this.gone = true;
      for (const f of this.off) f();
    }
  },
);

export const contractMarks = (file: string): Extension => [fileOf.of(file), field, sync, theme];

const theme = EditorView.baseTheme({
  // (no margins: CodeMirror doesn't measure them, and the line numbers would drift)
  ".cm-pvContract": { display: "flex", flexWrap: "wrap", gap: "2px 10px", maxWidth: "640px", padding: "4px 10px", borderLeft: "3px solid var(--chakra-colors-contract-broken-fg)", background: "var(--chakra-colors-contract-broken-subtle)", borderRadius: "0 6px 6px 0", fontFamily: "var(--chakra-fonts-body)", fontSize: "calc(12px * var(--pv-text-scale, 1))", whiteSpace: "normal" },
  ".cm-pvContract__link": { all: "unset", cursor: "pointer", color: "var(--chakra-colors-fg)", textDecoration: "underline" },
  ".cm-pvContract__link:focus-visible": { outline: "2px solid var(--chakra-colors-selection-solid)", outlineOffset: "1px" },
});
