import { contractMarks } from "./contractMarks.ts";
import { foldMarks } from "./foldMarks.ts";
import { testGutter } from "./testGutter.ts";
import { blameGutter, lineNumberContextMenu } from "./blameGutter.ts";
import { coverageLens } from "./coverageGutter.ts";
import { cssCompletionSource } from "@codemirror/lang-css";
import { pluginSnippetSource } from "./pluginSnippets.ts";
import { editorLanguage } from "./editorThemes.ts";
import { jsonParseLinter } from "@codemirror/lang-json";
import { lessCompletionSource } from "@codemirror/lang-less";
import { sassCompletionSource } from "@codemirror/lang-sass";
import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, type Completion, type CompletionContext, type CompletionResult, completionKeymap, completionStatus, snippet, startCompletion } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldKeymap, indentOnInput, indentUnit, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { breakpointGutter, breakpointTheme } from "./breakpointGutter.ts";
import { type Diagnostic, forEachDiagnostic, linter, lintKeymap } from "@codemirror/lint";
import { Chunk, getChunks, goToNextChunk, goToPreviousChunk, unifiedMergeView } from "@codemirror/merge";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension, Facet, Prec, RangeSet, StateEffect, StateField, type Text } from "@codemirror/state";
import {
  crosshairCursor,
  Decoration,
  closeHoverTooltips,
  hasHoverTooltips,
  type DecorationSet,
  drawSelection,
  dropCursor,
  EditorView,
  GutterMarker,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  hoverTooltip,
  type KeyBinding,
  keymap,
  lineNumbers,
  rectangularSelection,
  type ViewUpdate,
  ViewPlugin,
  WidgetType,
} from "@codemirror/view";
import { highlight, language, structureCss } from "./codeHighlight.ts";
import { structureHighlight } from "./codeStructure.ts";
import type { CodeCompletion, CodeHint, CodeHover, CodeProblem, CodeSemantic } from "./api.ts";
import { attributeValue, completionClass, completionParts, picking, type PvCompletion, toOptions } from "./completion.ts";
import { type SignatureAsk, signatureHints } from "./signatureHelp.ts";
import { chunkLines, groupLines, type LineChange } from "./changeStrip.ts";
import { pairedTags } from "./jsxTags.ts";
import { typeView } from "./typeView.ts";
import { isJsonFile, isScriptFile, isStyleFile } from "./codeFiles.ts";
import { type CssVariable, styleCompletion } from "./cssValues.ts";
import { intellijKeys } from "./ideKeys.ts";
import { type ContextAction, contextActionsMenu, localActions, optimizeImports, styleIntentions } from "./contextActions.ts";
import { currentKeymap } from "./keymap.ts";
import { editorPrefs } from "./editorPrefs.ts";
import { findBar } from "./findPanel.ts";

/*
 * The Code view's editor (CodeMirror 6): TypeScript / JSX colours in the app's syntax tokens, folding,
 * history, search, brackets; the checker's answers wired in by the caller (`codeExtensions`' hooks):
 * hover, completions, problems while typing, and the IDE's keys on the name at the caret.
 */

/** The file a state holds (its extensions answer for it). */
export const fileFacet = Facet.define<string, string>({ combine: (v) => v[0] ?? "" });

/** How much of an editor's top the pinned lines (sticky scroll) cover, in px: a caret moving up stays under them. */
export const pinnedHeight = new WeakMap<EditorView, number>();

/** 1-based line, 0-based column of an offset. */
export function lineCol(doc: Text, pos: number): { line: number; col: number } {
  const l = doc.lineAt(pos);
  return { line: l.number, col: pos - l.from };
}

/** The offset of a 1-based line and 0-based column (clamped to the text). */
export function offsetOf(doc: Text, line: number, col = 0): number {
  const l = doc.line(Math.max(1, Math.min(line, doc.lines)));
  return Math.min(l.from + Math.max(0, col), l.to);
}

/**
 * The caret inside a string literal (a JSX attribute's too): its text from the opening quote to the
 * caret, what string completion matches. Not in a template with `${` before the caret.
 */
export function stringAt(state: EditorState, node: StringNode, pos: number): { from: number; to: number; text: string; quote: string; path: boolean } | undefined {
  if (node.name !== "String" && node.name !== "TemplateString" && node.name !== "AttributeValue" && node.name !== "JSXAttributeValue") return undefined;
  const quote = state.sliceDoc(node.from, node.from + 1);
  if (!/["'`]/.test(quote) || pos <= node.from) return undefined;
  // after the closing quote: not inside
  const end = state.sliceDoc(node.to - 1, node.to);
  if (node.to - node.from > 1 && end === quote && pos >= node.to) return undefined;
  const text = state.sliceDoc(node.from + 1, pos);
  if (text.includes("\n") || (quote === "`" && text.includes("${"))) return undefined;
  // a module path: the word is its last part (`./components/Bu` → `Bu`), what the checker lists
  if (isModuleString(state, node)) {
    const cut = text.lastIndexOf("/") + 1;
    return { from: node.from + 1 + cut, to: pos, text: text.slice(cut), quote, path: true };
  }
  return { from: node.from + 1, to: pos, text, quote, path: false };
}

type StringNode = { name: string; from: number; to: number; parent?: StringNode | null };

/** A string that names a module: `from "…"`, `import("…")`, `require("…")`. */
function isModuleString(state: EditorState, str: StringNode): boolean {
  const parent = str.parent;
  if (parent?.name === "ImportDeclaration" || parent?.name === "ExportDeclaration" || parent?.name === "DynamicImport") return true;
  const call = parent?.name === "ArgList" ? parent.parent : undefined;
  return call?.name === "CallExpression" && /^(?:import|require)\s*\($/.test(state.sliceDoc(call.from, parent!.from + 1));
}

const IDENT = /[A-Za-z_$][\w$]*/g;
/** Syntax nodes that are a name the checker may know (not keywords, strings or comments); in YAML any word of a key or a value. */
const NAME_NODE = /Name|Definition|Identifier|^Label$|^(?:Literal|QuotedLiteral|BlockLiteralContent|Anchor|Alias)$/;

/** The name at an offset (also just before it: the caret at a name's end), when the syntax says it is one. */
export function nameAt(state: EditorState, pos: number): { from: number; to: number; name: string } | undefined {
  const line = state.doc.lineAt(pos);
  for (const m of line.text.matchAll(IDENT)) {
    const from = line.from + m.index;
    const to = from + m[0].length;
    if (pos < from || pos > to) continue;
    const node = syntaxTree(state).resolveInner(from, 1);
    if (!NAME_NODE.test(node.name) && node.name !== "⚠") {
      // a language without names in its tree (plain text): any identifier
      if (node.type.isTop && !node.firstChild) return { from, to, name: m[0] };
      continue;
    }
    return { from, to, name: m[0] };
  }
  return undefined;
}

/**
 * A module path at a position (`from "#/shared/box.tsx"`, `export … from`, `import("./x")`): its text
 * inside the quotes, for ⌘-click / F12 to open the file it names.
 */
export function moduleAt(state: EditorState, pos: number): { from: number; to: number; name: string } | undefined {
  const node = syntaxTree(state).resolveInner(pos, 1);
  const str = node.name === "String" ? node : node.parent?.name === "String" ? node.parent : undefined;
  if (!str || str.to - str.from < 3) return undefined;
  if (!isModuleString(state, str)) return undefined;
  return { from: str.from + 1, to: str.to - 1, name: state.sliceDoc(str.from + 1, str.to - 1) };
}

const v = (n: string) => `var(--chakra-colors-syntax-${n})`;
/**
 * The other places of the name the caret is on, marked as the selection's matches are (IDEs'
 * occurrences). Only once the caret was put there (a click, a move, typing): a file just opened has it
 * on the first word, and every `import` was lit. Keywords, strings and comments aren't names. A click's
 * marks wait for the button to be up: drawn between the press and the release they replace the pressed
 * element, and the browser sends the click to the whole line (a coverage mark's click was lost).
 */
const markCaretWord = StateEffect.define<null>();
const caretWord = ViewPlugin.fromClass(
  class {
    decorations = Decoration.none;
    moved = false;
    waiting?: AbortController;
    destroy() {
      this.waiting?.abort();
    }
    afterRelease(view: EditorView) {
      if (this.waiting) return;
      const waiting = (this.waiting = new AbortController());
      const done = () => {
        if (this.waiting !== waiting) return;
        this.waiting = undefined;
        waiting.abort();
        view.dispatch({ effects: markCaretWord.of(null) });
      };
      // (the click event comes right after the release)
      window.addEventListener("mouseup", () => setTimeout(done), { capture: true, signal: waiting.signal });
    }
    update(u: ViewUpdate) {
      if (u.transactions.some((tr) => tr.isUserEvent("select") || tr.isUserEvent("input") || tr.isUserEvent("delete"))) this.moved = true;
      if (u.transactions.some((tr) => tr.isUserEvent("select.pointer"))) {
        this.decorations = this.decorations.map(u.changes);
        return this.afterRelease(u.view);
      }
      if (u.docChanged || u.selectionSet || u.viewportChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(markCaretWord)))) this.decorations = this.moved ? this.marks(u.view) : Decoration.none;
    }
    marks(view: EditorView) {
      const { main, ranges } = view.state.selection;
      const at = ranges.length === 1 && main.empty ? nameAt(view.state, main.head) : undefined;
      if (!at || at.name.length > 200) return Decoration.none;
      const out = [];
      for (const { from, to } of view.visibleRanges) {
        const text = view.state.sliceDoc(from, to);
        for (let i = text.indexOf(at.name); i >= 0; i = text.indexOf(at.name, i + at.name.length)) {
          if (/[\w$]/.test(text[i - 1] ?? "") || /[\w$]/.test(text[i + at.name.length] ?? "")) continue;
          out.push(CARET_WORD.range(from + i, from + i + at.name.length));
        }
      }
      return out.length > 1 ? Decoration.set(out) : Decoration.none;
    }
  },
  { decorations: (p) => p.decorations },
);
const CARET_WORD = Decoration.mark({ class: "cm-selectionMatch" });

/** An editor colour: the language's editor theme (lib/editorThemes.ts), else the app theme's. */
const ed = (n: string, fallback: string) => `var(--pv-ed-${n}, ${fallback})`;

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
/** The keys, under the completion list. */
const FOOTER = `"↵ insert  ·  ⇥ replace  ·  ${MAC ? "⌃Space" : "Ctrl+Space"} more  ·  ${MAC ? "⇧⌘Space" : "Ctrl+Shift+Space"} parameters"`;

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "var(--pv-codev-text)", backgroundColor: ed("bg", v("bg")), color: ed("fg", "var(--chakra-colors-fg)") },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--chakra-fonts-code)", lineHeight: "var(--pv-code-lh, 1.6)" },
  ".cm-content": { caretColor: ed("fg", "var(--chakra-colors-fg)"), padding: "10px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: ed("fg", "var(--chakra-colors-fg)"), borderLeftWidth: "2px" },
  ".cm-gutters": { backgroundColor: ed("bg", v("bg")), color: ed("gutter", "var(--chakra-colors-fg-subtle)"), border: "none" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 6px 0 14px", fontVariantNumeric: "tabular-nums" },
  ".cm-activeLine": { backgroundColor: ed("active", "color-mix(in srgb, var(--chakra-colors-bg-muted) 70%, transparent)") },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: ed("fg", "var(--chakra-colors-fg)") },
  // the selection: the theme's Code › Selection seeds (a language's editor theme may set its own)
  ".cm-selectionBackground": { backgroundColor: `${ed("selection-inactive", "var(--chakra-colors-editor-selection-inactive)")} !important` },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: `${ed("selection", "var(--chakra-colors-editor-selection)")} !important`,
  },
  ".cm-selectionMatch": { backgroundColor: ed("match", "var(--chakra-colors-selection-row-bg, var(--chakra-colors-bg-emphasized))") },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "transparent", outline: `1px solid ${ed("bracket", "var(--chakra-colors-border-emphasized)")}` },
  "&.cm-focused .cm-nonmatchingBracket": { backgroundColor: "transparent", outline: "1px solid var(--chakra-colors-diff-removed-fg)" },
  ".cm-tooltip": { border: "1px solid var(--chakra-colors-border)", backgroundColor: "var(--chakra-colors-panel-bg, var(--chakra-colors-bg))", borderRadius: "6px", boxShadow: "var(--chakra-shadows-popover, 0 6px 24px rgba(0,0,0,.25))", overflow: "hidden" },
  // (as specific as CodeMirror's own 10em, or that one wins)
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { borderRadius: "6px", fontFamily: "var(--chakra-fonts-code)", maxHeight: "24em", minWidth: "360px", maxWidth: "min(560px, 90vw)" },
  // (the base theme's rows are `.cm-tooltip.cm-tooltip-autocomplete > ul > li`: as specific, or it wins)
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "4px 10px 4px 8px", display: "flex", alignItems: "center", gap: "8px", lineHeight: "20px" },
  // (as specific as the base theme's, which draws a silver line under and fades the header)
  ".cm-tooltip.cm-tooltip-autocomplete > ul > completion-section": { display: "block", padding: "6px 8px 2px", borderBottom: "none", opacity: "1", fontFamily: "var(--chakra-fonts-body)", fontSize: "calc(10.5px * var(--pv-text-scale, 1))", fontWeight: "600", letterSpacing: ".06em", textTransform: "uppercase", color: "var(--chakra-colors-fg-subtle)" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > completion-section:not(:first-child)": { borderTop: "1px solid var(--chakra-colors-border-subtle, var(--chakra-colors-border))", marginTop: "2px" },
  ".cm-completionLabel": { flex: "none", whiteSpace: "pre" },
  ".cm-pvKind": { flex: "none", width: "16px", height: "16px", borderRadius: "4px", display: "inline-flex", alignItems: "center", justifyContent: "center", fontFamily: "var(--chakra-fonts-body)", fontSize: "calc(10px * var(--pv-text-scale, 1))", fontWeight: "700", color: "var(--chakra-colors-bg)", backgroundColor: "var(--chakra-colors-fg-subtle)" },
  ".cm-pvKind[data-kind=function], .cm-pvKind[data-kind=method]": { backgroundColor: "var(--chakra-colors-kind-function-solid)" },
  ".cm-pvKind[data-kind=class]": { backgroundColor: "var(--chakra-colors-kind-component-solid)" },
  ".cm-pvKind[data-kind=interface], .cm-pvKind[data-kind=type]": { backgroundColor: "var(--chakra-colors-kind-type-solid)" },
  ".cm-pvKind[data-kind=variable], .cm-pvKind[data-kind=constant], .cm-pvKind[data-kind=property]": { backgroundColor: "var(--chakra-colors-kind-route-solid)" },
  ".cm-pvKind[data-kind=enum], .cm-pvKind[data-kind=namespace]": { backgroundColor: "var(--chakra-colors-kind-external-solid)" },
  // (params give way first, then the type)
  ".cm-pvParams": { flex: "0 100 auto", minWidth: "0", maxWidth: "40%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--chakra-colors-fg-subtle)" },
  ".cm-pvType": { flex: "0 1 auto", minWidth: "0", marginLeft: "auto", paddingLeft: "16px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--chakra-colors-fg-muted)" },
  ".cm-pvSource": { flex: "none", maxWidth: "260px", marginLeft: "auto", paddingLeft: "12px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "right", fontFamily: "var(--chakra-fonts-body)", fontSize: "calc(11.5px * var(--pv-text-scale, 1))", color: "var(--chakra-colors-fg-subtle)" },
  ".cm-pvType + .cm-pvSource": { marginLeft: "0" },
  ".cm-pvSource[data-import]": { fontStyle: "italic" },
  ".cm-pvOwn .cm-completionLabel": { fontWeight: "500" },
  // a row's source when the row above has the same one (a member list): only on the selected row
  ".cm-tooltip-autocomplete > ul > li:not([aria-selected]) .cm-pvSource[data-same]": { visibility: "hidden" },
  ".cm-pvDeprecated .cm-completionLabel": { textDecoration: "line-through", opacity: "0.75" },
  ".cm-pvToImport .cm-completionLabel": { opacity: "0.85" },
  // the docs beside the list are drawn inside its tooltip: not clipped by it (the list scrolls itself)
  ".cm-tooltip.cm-tooltip-autocomplete": { overflow: "visible" },
  ".cm-tooltip.cm-completionInfo": { padding: "0", maxWidth: "360px", overflow: "hidden" },
  // the keys, under the list
  // a tag's rows: their type (`Element`, `DetailedHTMLProps<…>`) says nothing
  ".cm-pvTagRow .cm-pvType": { display: "none" },
  // a filled-in prop's value to type (Tab to the next): visible in both themes
  ".cm-snippetField": { backgroundColor: "color-mix(in srgb, var(--chakra-colors-selection-solid, #3b82f6) 15%, transparent)", outline: "1px solid color-mix(in srgb, var(--chakra-colors-selection-solid, #3b82f6) 55%, transparent)", borderRadius: "2px" },
  ".cm-snippetFieldPosition": { borderLeft: "2px solid var(--chakra-colors-selection-solid, #3b82f6)", marginLeft: "-1px" },
  ".cm-pvEmpty .cm-completionLabel": { fontStyle: "italic", color: "var(--chakra-colors-fg-subtle)", fontFamily: "var(--chakra-fonts-body)" },
  ".cm-pvEmpty .cm-pvKind": { display: "none" },
  // hints: unused code faded, deprecated struck through (no underline)
  ".cm-lintRange-hint": { backgroundImage: "none" },
  ".cm-pvUnused": { opacity: "0.55" },
  ".cm-pvDeprecatedCode": { textDecoration: "line-through", textDecorationColor: "var(--chakra-colors-fg-subtle)" },
  // a problem's fix (Import…): the accent, not CodeMirror's grey chip
  ".cm-diagnosticAction": { backgroundColor: "var(--chakra-colors-selection-solid, #3b82f6)", color: "var(--chakra-colors-bg)", fontFamily: "var(--chakra-fonts-body)", fontSize: "calc(11.5px * var(--pv-text-scale, 1))", padding: "1px 8px", borderRadius: "4px", marginLeft: "8px", border: "none", cursor: "pointer" },
  ".cm-tooltip.cm-tooltip-autocomplete::after": { content: FOOTER, display: "block", padding: "3px 10px 4px", borderTop: "1px solid var(--chakra-colors-border-subtle, var(--chakra-colors-border))", fontFamily: "var(--chakra-fonts-body)", fontSize: "calc(11px * var(--pv-text-scale, 1))", color: "var(--chakra-colors-fg-subtle)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  ".pv-codev__hover-source": { padding: "0 10px 8px", color: "var(--chakra-colors-fg-subtle)", fontSize: "calc(11.5px * var(--pv-text-scale, 1))" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--chakra-colors-selection-row-bg, var(--chakra-colors-bg-emphasized))", color: "var(--chakra-colors-fg)" },
  ".cm-completionDetail": { color: "var(--chakra-colors-fg-subtle)", fontStyle: "normal", marginLeft: "1em" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "inherit", color: "var(--chakra-colors-selection-solid, #3b82f6)" },
  ".cm-tooltip-lint": { fontSize: "calc(12px * var(--pv-text-scale, 1))", maxWidth: "560px", fontFamily: "var(--chakra-fonts-code)" },
  ".cm-diagnostic": { whiteSpace: "pre-wrap", padding: "4px 8px", borderLeftWidth: "3px" },
  ".cm-diagnostic-error": { borderLeftColor: "var(--chakra-colors-diff-removed-fg)" },
  ".cm-diagnostic-warning": { borderLeftColor: "var(--chakra-colors-diff-changed-fg)" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "wavy underline var(--chakra-colors-diff-removed-fg, #e5484d) 1.5px", textDecorationSkipInk: "none", textUnderlineOffset: "3px" },
  ".cm-lintRange-warning": { backgroundImage: "none", textDecoration: "wavy underline var(--chakra-colors-diff-changed-fg, #f5a524) 1.5px", textDecorationSkipInk: "none", textUnderlineOffset: "3px" },
  ".cm-panels": { backgroundColor: "var(--chakra-colors-panel-bg)", color: "var(--chakra-colors-fg)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--chakra-colors-border)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--chakra-colors-border)" },
  ".cm-search": { fontSize: "calc(12px * var(--pv-text-scale, 1))", padding: "4px 8px" },
  ".cm-textfield": { border: "1px solid var(--chakra-colors-border)", borderRadius: "4px", backgroundColor: "transparent", color: "inherit", padding: "2px 6px" },
  ".cm-button": { backgroundImage: "none", backgroundColor: "transparent", border: "1px solid var(--chakra-colors-border)", borderRadius: "4px", color: "inherit" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--chakra-colors-diff-changed-fg, #f5a524) 30%, transparent)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--chakra-colors-diff-changed-fg, #f5a524) 55%, transparent)" },
  ".cm-pvLink": { textDecoration: "underline", textUnderlineOffset: "3px", color: "var(--sel)", cursor: "pointer" },
  // the bars: 3px, as wide as the strip under the pointer when they open the quick diff (easier to hit)
  ".cm-pvDiffGutter": { width: "7px" },
  ".cm-pvDiffGutter .cm-gutterElement": { padding: "0" },
  ".cm-pvDiff": { width: "3px", height: "100%", transition: "width var(--pv-dur-hover) var(--pv-ease)" },
  ".cm-pvDiff[data-live]": { cursor: "pointer" },
  ".cm-pvDiffGutter .cm-gutterElement:hover .cm-pvDiff[data-live]": { width: "7px" },
  ".cm-pvDiff[data-diff=added]": { backgroundColor: "var(--chakra-colors-diff-added-solid, var(--chakra-colors-diff-added-fg))" },
  ".cm-pvDiff[data-diff=changed]": { backgroundColor: "var(--chakra-colors-diff-changed-solid, var(--chakra-colors-diff-changed-fg))" },
  ".cm-pvDiff[data-diff=removed]": { height: "2px", backgroundColor: "var(--chakra-colors-diff-removed-solid, var(--chakra-colors-diff-removed-fg))" },
  ".cm-pvLit[data-diff=added]": { backgroundColor: "color-mix(in srgb, var(--chakra-colors-diff-added-solid) 22%, transparent)" },
  ".cm-pvLit[data-diff=changed]": { backgroundColor: "color-mix(in srgb, var(--chakra-colors-diff-changed-solid) 22%, transparent)" },
  ".cm-pvLit[data-diff=removed]": { boxShadow: "inset 0 2px 0 var(--chakra-colors-diff-removed-solid)" },
  // the diff against HEAD (the Changes view): your lines on the added green, what they replaced above them on red
  // one even tint per row; a mark behind words only where a line was edited (a wholly new or removed
  // line has none: every word would carry it, and the syntax colours drown in it)
  "&.cm-merge-b .cm-changedLine": { backgroundColor: "color-mix(in srgb, var(--chakra-colors-diff-added-fg) 11%, transparent)" },
  "&.cm-merge-b .cm-changedText": { background: "color-mix(in srgb, var(--chakra-colors-diff-added-fg) 26%, transparent)", borderRadius: "3px" },
  "&.cm-merge-b .cm-pvWholeLine .cm-changedText": { background: "none" },
  ".cm-deletedChunk": { backgroundColor: "color-mix(in srgb, var(--chakra-colors-diff-removed-fg) 11%, transparent)", paddingLeft: "6px", position: "relative" },
  ".cm-deletedChunk .cm-deletedText": { background: "color-mix(in srgb, var(--chakra-colors-diff-removed-fg) 26%, transparent)", borderRadius: "3px" },
  // a removed line with nothing of it kept: no marks either (unchanged pieces are spans without cm-deletedText)
  ".cm-deletedChunk .cm-deletedLine del:not(:has(> :not(.cm-deletedText))) .cm-deletedText": { background: "none" },
  ".cm-deletedChunk .cm-deletedLine": { opacity: ".85" },
  ".cm-changeGutter": { width: "3px", paddingLeft: "0" },
  "&.cm-merge-b .cm-changedLineGutter": { background: "var(--chakra-colors-diff-added-solid, var(--chakra-colors-diff-added-fg))" },
  ".cm-deletedLineGutter": { background: "var(--chakra-colors-diff-removed-solid, var(--chakra-colors-diff-removed-fg))" },
  // each change's Revert on a slim row of its own above it, kept in view when the code scrolls sideways
  ".cm-deletedChunk .cm-chunkButtons": { position: "sticky", left: "0", width: "max-content", padding: "2px 0", opacity: ".6" },
  ".cm-deletedChunk:hover .cm-chunkButtons, .cm-deletedChunk .cm-chunkButtons:focus-within": { opacity: "1" },
  ".cm-deletedChunk:not(:has(.cm-deletedLine))": { backgroundColor: "transparent" },
  ".cm-deletedChunk .cm-chunkButtons button.cm-pvRevertChunk": { fontFamily: "var(--chakra-fonts-body)", fontSize: "calc(11px * var(--pv-text-scale, 1))", lineHeight: "15px", padding: "0 6px", border: "1px solid var(--chakra-colors-border-emphasized)", borderRadius: "4px", background: "var(--chakra-colors-bg-panel, var(--chakra-colors-bg))", color: "var(--chakra-colors-fg-muted)", cursor: "pointer" },
  ".cm-deletedChunk .cm-chunkButtons button.cm-pvRevertChunk:hover": { color: "var(--chakra-colors-fg)", borderColor: "var(--chakra-colors-fg-subtle)" },
  ".cm-collapsedLines": { color: "var(--chakra-colors-fg-subtle)", background: "var(--chakra-colors-bg-muted)", fontSize: "calc(11px * var(--pv-text-scale, 1))" },
});

/* ——— diff against HEAD (the Changes view): the file shown with what changed, editable, a change at a time ——— */

const wholeLine = Decoration.line({ class: "cm-pvWholeLine" });

/** Lines the diff added whole (no part of them was there before): marked so their words aren't highlighted one by one. */
function wholeLineDeco(state: EditorState): DecorationSet {
  const chunks = getChunks(state)?.chunks ?? [];
  const ranges = [];
  for (const chunk of chunks)
    for (const ch of chunk.changes) {
      if (ch.fromB >= ch.toB) continue;
      const from = chunk.fromB + ch.fromB;
      const to = chunk.fromB + ch.toB;
      for (let line = state.doc.lineAt(from); ; line = state.doc.line(line.number + 1)) {
        if (line.from >= from && line.to <= to && line.to > line.from) ranges.push(wholeLine.range(line.from));
        if (line.to >= to || line.number >= state.doc.lines) break;
      }
    }
  return Decoration.set(ranges, true);
}

const wholeNewLines = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    chunks: unknown;
    constructor(view: EditorView) {
      this.chunks = getChunks(view.state)?.chunks;
      this.decorations = wholeLineDeco(view.state);
    }
    update(u: ViewUpdate) {
      const chunks = getChunks(u.state)?.chunks;
      if (chunks === this.chunks && !u.docChanged) return;
      this.chunks = chunks;
      this.decorations = wholeLineDeco(u.state);
    }
  },
  { decorations: (p) => p.decorations },
);

/*
 * The pointer over a removed chunk (the old lines a diff shows above a change). CodeMirror's hover
 * there answers for the widget's position, the start of the line *after* the removed ones, so the
 * type hover and the problems' hover described that line (AC5: `const` on a removed line showed
 * the next line's type or error). Those old lines aren't in the file the checker reads: no hover.
 */
let overOld = false;
/** Whether a pointer at this element is over a diff's removed lines. */
export const isOldText = (el: EventTarget | null) => !!(el as HTMLElement | null)?.closest?.(".cm-deletedChunk");
// (a plain listener: CodeMirror's own handlers skip events inside widgets, which the removed lines are)
const oldTextPointer = ViewPlugin.fromClass(
  class {
    move = (e: MouseEvent) => void (overOld = isOldText(e.target));
    leave = () => void (overOld = false);
    constructor(readonly view: EditorView) {
      view.dom.addEventListener("mousemove", this.move, true);
      view.dom.addEventListener("mouseleave", this.leave);
    }
    destroy() {
      this.view.dom.removeEventListener("mousemove", this.move, true);
      this.view.dom.removeEventListener("mouseleave", this.leave);
      overOld = false;
    }
  },
);
/** The pointer is over removed lines now (hovers stay closed there). */
export const pointerOverOldText = () => overOld;

/** The diff, on or off, per editor state (reconfigured when it's turned on or the original changes). */
export const mergeConf = new Compartment();

/**
 * Your file against `original` (its text at HEAD, or at the merge-base): changed lines marked, what
 * they replaced shown above them (read only), a Revert button on each change. The text stays yours
 * to edit. F7 / ⇧F7 (IntelliJ) and ⌥F5 / ⌥⇧F5 (VS Code) go to the next / previous change.
 */
export function diffAgainst(original: string, onMove?: (view: EditorView) => void, revertTo = "the committed text"): Extension {
  return [
    ...(onMove ? [EditorView.updateListener.of((u) => (u.selectionSet || u.docChanged || u.focusChanged) && onMove(u.view))] : []),
    wholeNewLines,
    oldTextPointer,
    unifiedMergeView({
      original,
      gutter: true,
      highlightChanges: true,
      syntaxHighlightDeletions: true,
      // a change can only be reverted here (accepting means committing it: that's git's job)
      mergeControls: (type, action) => {
        const el = document.createElement("button");
        if (type === "accept") {
          el.hidden = true;
          return el;
        }
        el.type = "button";
        el.className = "cm-pvRevertChunk";
        el.textContent = "Revert";
        el.title = `Revert this change (back to ${revertTo})`;
        el.onmousedown = action;
        return el;
      },
    }),
    Prec.high(
      keymap.of([
        { key: "F7", run: goToNextChunk },
        { key: "Shift-F7", run: goToPreviousChunk },
        { key: "Alt-F5", run: goToNextChunk },
        { key: "Shift-Alt-F5", run: goToPreviousChunk },
      ]),
    ),
  ];
}

/** The changes in a diffed editor, and which one the caret is in (1-based; 0 before the first). */
export function changeCount(state: EditorState): { count: number; at: number } | undefined {
  const chunks = getChunks(state)?.chunks;
  if (!chunks) return undefined;
  const head = state.selection.main.head;
  let at = 0;
  chunks.forEach((c, i) => {
    if (c.fromB <= head) at = i + 1;
  });
  return { count: chunks.length, at };
}

/** Where the first change at or after `line` starts in a diffed editor (the last one when none is); undefined without one. */
export function changeFrom(state: EditorState, line: number): number | undefined {
  const chunks = getChunks(state)?.chunks;
  if (!chunks?.length) return undefined;
  const from = state.doc.line(Math.max(1, Math.min(line, state.doc.lines))).from;
  // (`toB` is past the change's last line break, so a change that ends right before the line isn't it)
  const at = chunks.find((c) => c.fromB >= from || c.toB > from) ?? chunks[chunks.length - 1]!;
  return Math.min(Math.max(at.fromB, at.toB > from ? Math.min(from, state.doc.length) : 0), state.doc.length);
}

/** Whether a change of a diffed editor is on screen. */
export function changeInSight(view: EditorView): boolean {
  const box = view.scrollDOM.getBoundingClientRect();
  return (getChunks(view.state)?.chunks ?? []).some((c) => {
    const top = view.coordsAtPos(Math.min(c.fromB, view.state.doc.length));
    const end = view.coordsAtPos(Math.min(Math.max(c.fromB, c.toB - 1), view.state.doc.length));
    return !!(top && top.top >= box.top && top.bottom <= box.bottom) || !!(end && end.top >= box.top && end.bottom <= box.bottom) || !!(top && end && top.top < box.top && end.bottom > box.bottom);
  });
}

export { goToNextChunk, goToPreviousChunk };

/* ——— the ⌘ / Ctrl link: the name under the mouse underlined while the key is held ——— */

export const setLink = StateEffect.define<{ from: number; to: number } | null>();
const linkMark = Decoration.mark({ class: "cm-pvLink" });
export const linkField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const e of tr.effects) if (e.is(setLink)) next = e.value ? Decoration.set([linkMark.range(e.value.from, e.value.to)]) : Decoration.none;
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/* ——— diff marks: while comparing, a bar by each changed line (VS Code's gutter) ——— */

export type DiffMark = "added" | "changed" | "removed";
export const setDiffMarks = StateEffect.define<Map<number, DiffMark> | null>();
class DiffMarker extends GutterMarker {
  /** `live`: a change against HEAD, which a click opens in the quick diff (lib/quickDiff.ts). */
  constructor(readonly mark: DiffMark, readonly live = false) {
    super();
  }
  eq(other: DiffMarker) {
    return other.mark === this.mark && other.live === this.live;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-pvDiff";
    el.dataset.diff = this.mark;
    if (this.live) {
      el.dataset.live = "";
      el.title = "Show this change (right-click for more)";
    }
    return el;
  }
}
const MARKERS = { added: new DiffMarker("added"), changed: new DiffMarker("changed"), removed: new DiffMarker("removed") };
const LIVE_MARKERS = { added: new DiffMarker("added", true), changed: new DiffMarker("changed", true), removed: new DiffMarker("removed", true) };
const diffField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setDiffMarks)) continue;
      if (!e.value) {
        next = RangeSet.empty;
        continue;
      }
      const doc = tr.state.doc;
      const ranges = [...e.value].filter(([n]) => n <= doc.lines).sort((a, b) => a[0] - b[0]);
      next = RangeSet.of(ranges.map(([n, m]) => MARKERS[m].range(doc.line(n).from)));
    }
    return next;
  },
});
/**
 * Outside a comparison: bars against the file's text at HEAD (or the merge-base), kept in step as
 * you type (VS Code's and IntelliJ's change bars). `setLiveOriginal` gives that text (null: none).
 */
export const setLiveOriginal = StateEffect.define<string | null>();
interface LiveDiff {
  original: string | null;
  a?: Text;
  chunks: readonly Chunk[];
  marks: RangeSet<GutterMarker>;
}
const liveMarks = (doc: Text, chunks: readonly Chunk[]): RangeSet<GutterMarker> => {
  const out: { line: number; m: DiffMark }[] = [];
  for (const c of chunks) {
    if (c.fromB === c.toB) {
      // lines removed: a thin bar where they were
      out.push({ line: doc.lineAt(Math.min(c.fromB, doc.length)).number, m: "removed" });
      continue;
    }
    const kind: DiffMark = c.fromA === c.toA ? "added" : "changed";
    const first = doc.lineAt(c.fromB).number;
    const last = doc.lineAt(Math.min(c.endB, doc.length)).number;
    for (let l = first; l <= last; l++) out.push({ line: l, m: kind });
  }
  const seen = new Set<number>();
  return RangeSet.of(
    out
      .filter((o) => !seen.has(o.line) && (seen.add(o.line), true))
      .sort((x, y) => x.line - y.line)
      .map((o) => LIVE_MARKERS[o.m].range(doc.line(o.line).from)),
  );
};
const liveField = StateField.define<LiveDiff>({
  create: () => ({ original: null, chunks: [], marks: RangeSet.empty }),
  update(value, tr) {
    for (const e of tr.effects) {
      if (!e.is(setLiveOriginal)) continue;
      if (e.value === null) return { original: null, chunks: [], marks: RangeSet.empty };
      const a = tr.state.toText(e.value);
      const chunks = Chunk.build(a, tr.state.doc);
      return { original: e.value, a, chunks, marks: liveMarks(tr.state.doc, chunks) };
    }
    if (!tr.docChanged || !value.a) return value;
    const chunks = Chunk.updateB(value.chunks, value.a, tr.state.doc, tr.changes);
    return { ...value, chunks, marks: liveMarks(tr.state.doc, chunks) };
  },
});
/** The text the live bars are against (null: none). */
export const liveOriginal = (state: EditorState) => state.field(liveField, false)?.original ?? null;
/** The live changes against HEAD and the text they're against (undefined: no live bars). */
export function liveChanges(state: EditorState): { a: Text; chunks: readonly Chunk[] } | undefined {
  const f = state.field(liveField, false);
  return f?.a && f.original !== null ? { a: f.a, chunks: f.chunks } : undefined;
}
/** Every change marked in a file, as lines: shown as a diff, compared, or against HEAD (the strip beside the scrollbar). */
export function changedLinesIn(state: EditorState): LineChange[] {
  const merge = getChunks(state)?.chunks;
  if (merge) return chunkLines(state.doc, merge);
  const compared = state.field(diffField, false);
  if (compared?.size) {
    const marks: [number, DiffMark][] = [];
    compared.between(0, state.doc.length, (from, _to, m) => void marks.push([state.doc.lineAt(from).number, (m as DiffMarker).mark]));
    return groupLines(marks);
  }
  return chunkLines(state.doc, liveChanges(state)?.chunks ?? []);
}

/** Lines lit for a moment: the change a mark beside the scrollbar led to. */
export const setLitLines = StateEffect.define<LineChange | null>();
const litLines = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setLitLines)) continue;
      const lit = e.value;
      const doc = tr.state.doc;
      const deco = lit && Decoration.line({ class: "cm-pvLit", attributes: { "data-diff": lit.kind } });
      next = lit && deco && lit.to <= doc.lines ? Decoration.set(Array.from({ length: lit.to - lit.from + 1 }, (_, i) => deco.range(doc.line(lit.from + i).from))) : Decoration.none;
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** A press on a live change bar (a click, or a right-click: `menu`), with the line it's on (1-based). */
export type ChangeBarPress = (view: EditorView, line: number, event: MouseEvent, menu: boolean) => boolean;
const diffGutter = (onBar?: ChangeBarPress) => [
  diffField,
  liveField,
  litLines,
  gutter({
    class: "cm-pvDiffGutter",
    markers: (view) => [view.state.field(diffField), view.state.field(liveField).marks],
    domEventHandlers: onBar
      ? {
          mousedown: (view, block, event) => {
            const e = event as MouseEvent;
            if (e.button !== 0 || !(e.target as HTMLElement).closest?.(".cm-pvDiff[data-live]")) return false;
            e.preventDefault();
            return onBar(view, view.state.doc.lineAt(block.from).number, e, false);
          },
          contextmenu: (view, block, event) => {
            const e = event as MouseEvent;
            if (!(e.target as HTMLElement).closest?.(".cm-pvDiffGutter")) return false;
            const line = view.state.doc.lineAt(block.from).number;
            if (!onBar(view, line, e, true)) return false;
            e.preventDefault();
            e.stopPropagation();
            return true;
          },
        }
      : {},
  }),
];

/* ——— peek declaration: a block under a line, its content rendered by React (a portal) ——— */

export const setPeek = StateEffect.define<{ line: number; dom: HTMLElement } | null>();
class PeekWidget extends WidgetType {
  constructor(readonly dom: HTMLElement) {
    super();
  }
  eq(other: PeekWidget) {
    return other.dom === this.dom;
  }
  toDOM() {
    return this.dom;
  }
  ignoreEvent() {
    return true;
  }
  get estimatedHeight() {
    return 280;
  }
}
const peekField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setPeek)) continue;
      next = e.value ? Decoration.set([Decoration.widget({ widget: new PeekWidget(e.value.dom), block: true, side: 1 }).range(tr.state.doc.line(Math.min(e.value.line, tr.state.doc.lines)).to)]) : Decoration.none;
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** A problem's range in the text (one past a line's end → its last character). */
function problemRange(doc: Text, p: Pick<CodeProblem, "line" | "col" | "endLine" | "endCol">): { from: number; to: number } {
  const from = offsetOf(doc, p.line, p.col);
  let to = offsetOf(doc, p.endLine ?? p.line, p.endCol ?? p.col);
  if (to <= from) to = Math.min(from + 1, doc.length);
  if (from === to && from > 0) return { from: from - 1, to };
  return { from, to };
}

/** The checker's colours (`pv-sx-*` marks), moved along with edits until its next answer. */
const setSemantic = StateEffect.define<DecorationSet>();
const SEMANTIC_MARKS: Record<CodeSemantic["kind"], Decoration> = {
  param: Decoration.mark({ class: "pv-sx-param" }),
  tparam: Decoration.mark({ class: "pv-sx-tparam" }),
  global: Decoration.mark({ class: "pv-sx-global" }),
};
export const semanticField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (deco, tr) => {
    for (const e of tr.effects) if (e.is(setSemantic)) return e.value;
    return tr.docChanged ? deco.map(tr.changes) : deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** The checker's tokens as marks on a text (ones past its end, or across a line end, left out). */
export function semanticDecorations(doc: Text, tokens: readonly CodeSemantic[]): DecorationSet {
  const ranges = [];
  for (const t of tokens) {
    if (t.line < 1 || t.line > doc.lines || t.len <= 0) continue;
    const line = doc.line(t.line);
    if (t.col + t.len > line.length) continue;
    ranges.push(SEMANTIC_MARKS[t.kind].range(line.from + t.col, line.from + t.col + t.len));
  }
  return Decoration.set(ranges, true);
}

/** The `pv-sx-*` rules, added to the page once. */
function structureStyles(): Extension {
  if (typeof document !== "undefined" && !document.getElementById("pv-sx-classes")) {
    const style = document.createElement("style");
    style.id = "pv-sx-classes";
    style.textContent = structureCss;
    document.head.appendChild(style);
  }
  return [];
}

/** TypeScript's problems as the editor's diagnostics. */
/** "Cannot find name 'X'" (and "… Did you mean", "Cannot find namespace"): fixed by an import. */
export const MISSING_NAME = new Set([2304, 2552, 2503, 2686]);

export function toDiagnostics(doc: Text, problems: (CodeProblem | CodeHint)[], fix?: (view: EditorView, from: number, to: number) => void): Diagnostic[] {
  return problems.map((p) => ({
    ...problemRange(doc, p),
    // a hint: faded (unused) or struck through (deprecated), its message on hover
    ...("tag" in p ? { severity: "hint" as const, markClass: p.tag === "unused" ? "cm-pvUnused" : "cm-pvDeprecatedCode" } : { severity: p.severity }),
    message: p.message,
    source: p.code ? `ts(${p.code})` : undefined,
    ...(fix && !("tag" in p) && MISSING_NAME.has(p.code) ? { actions: [{ name: "Import… (⌥↵)", apply: fix }] } : {}),
  }));
}

/**
 * A hover's card: what the name is (a label), then the name and its type laid out as code (objects
 * as foldable blocks: lib/typeView.ts); its docs and tags under it.
 */
export function hoverDom(info: CodeHover): HTMLElement {
  const box = document.createElement("div");
  box.className = "pv-codev__hover";
  if (info.kind) {
    const kind = document.createElement("div");
    kind.className = "pv-codev__hover-kind";
    kind.textContent = info.kind;
    box.append(kind);
  }
  const code = typeView(info.name, info.type);
  code.classList.add("pv-codev__hover-code");
  box.append(code);
  if (info.docs) {
    const p = document.createElement("p");
    p.className = "pv-codev__hover-docs";
    p.textContent = info.docs;
    box.append(p);
  }
  if (info.props?.length) {
    // a component's props, as a JSX element takes them (required first)
    const list = document.createElement("div");
    list.className = "pv-codev__hover-props";
    const head = document.createElement("div");
    head.className = "pv-codev__hover-kind";
    head.textContent = "props";
    list.append(head);
    for (const p of info.props) {
      const row = document.createElement("div");
      row.className = "pv-codev__hover-prop";
      const sig = document.createElement("code");
      sig.className = "pv-code";
      const name = document.createElement("b");
      name.textContent = p.name + (p.optional ? "?" : "");
      sig.append(name, `: ${p.type}`);
      row.append(sig);
      if (p.docs) {
        const d = document.createElement("span");
        d.className = "pv-codev__hover-prop-docs";
        d.textContent = p.docs;
        row.append(d);
      }
      list.append(row);
    }
    box.append(list);
  }
  for (const tag of info.tags ?? []) {
    if (tag.name === "example") continue;
    const p = document.createElement("p");
    p.className = "pv-codev__hover-tag";
    const b = document.createElement("b");
    b.textContent = `@${tag.name}`;
    p.append(b, ` ${tag.text ?? ""}`);
    box.append(p);
  }
  return box;
}

/**
 * Where a completion's docs go: right of the list, else under (or over) it, never left of it, where
 * they'd cover the file tree and the code being typed (CodeMirror's own goes left when it fits).
 */
function infoBesideOrBelow(view: EditorView, list: Rect, option: Rect, info: Rect, space: Rect, tooltip?: HTMLElement): { style?: string; class?: string } {
  const spaceRight = space.right - list.right;
  const infoWidth = info.right - info.left;
  const infoHeight = info.bottom - info.top;
  const scaleY = tooltip?.offsetHeight ? (list.bottom - list.top) / tooltip.offsetHeight : 1;
  const scaleX = tooltip?.offsetWidth ? (list.right - list.left) / tooltip.offsetWidth : 1;
  if (infoWidth <= spaceRight) {
    const offset = Math.max(space.top, Math.min(option.top, space.bottom - infoHeight)) - list.top;
    return { style: `top: ${offset / scaleY}px; max-width: ${Math.min(360, spaceRight) / scaleX}px`, class: "cm-completionInfo-right" };
  }
  const maxWidth = Math.min(360, space.right - list.left - 30);
  const below = space.bottom - list.bottom >= infoHeight || space.bottom - list.bottom > list.top - space.top;
  void view;
  return { style: `${below ? "top" : "bottom"}: ${(list.bottom - list.top) / scaleY}px; max-width: ${maxWidth / scaleX}px`, class: "cm-completionInfo-right-narrow" };
}
type Rect = { left: number; right: number; top: number; bottom: number };

/** The list's row when there's nothing to suggest: picking it changes nothing. */
function emptyRow(label: string): Completion {
  return { label, type: "empty", apply: () => {}, boost: -99 };
}

/** What the editor asks the caller for (the checker's answers, the store's moves). */
export interface CodeHooks {
  /** The checker answers here (the working tree): hover, completions, problems. */
  checker: () => boolean;
  hover: (file: string, line: number, col: number) => Promise<CodeHover | undefined>;
  /** Completions for the word typed before a position (`more`: ⌃Space again). */
  completions: (file: string, line: number, col: number, word: string, more: boolean, signal: AbortSignal) => Promise<{ items: CodeCompletion[]; owner?: string; incomplete?: boolean; /** A JSX tag's name: components and HTML elements. */ tag?: boolean }>;
  /** Parameter hints at a position (the call around it). */
  signature?: SignatureAsk;
  /** The docs panel of a completion row. */
  /** `from`: one to import, from that module. */
  completionDetail: (file: string, line: number, col: number, name: string, from?: string) => Promise<(CodeHover & { source?: string }) | undefined>;
  /** Problems and hints, and the checker's colours (parameters, module-level variables). */
  problems: (file: string, doc: Text) => Promise<{ items: (CodeProblem | CodeHint)[]; semantic: CodeSemantic[] } | undefined>;
  /** Paused in this file: the hovered name's value (its card, once evaluated), else nothing asked. */
  debugHover?: (file: string, state: EditorState, pos: number) => { from: number; to: number; dom: Promise<HTMLElement | undefined> } | undefined;
  /** The custom properties (`--name:`) the project's stylesheets declare, for completion. */
  cssVariables?: () => Promise<CssVariable[]>;
  /** The IDE's keys and the ⌘-click, on the name at an offset. */
  keys: KeyBinding[];
  dom: Parameters<typeof EditorView.domEventHandlers>[0];
  changed: Parameters<typeof EditorView.updateListener.of>[0];
  /** A press on a change bar against HEAD: the quick diff (true: handled). */
  changeBar?: ChangeBarPress;
  /** The editor laid out again, or its changes are others (the change marks beside the scrollbar). */
  layout?: (view: EditorView) => void;
}

/** No checker, no completion: text shown apart from the project's open files. */
export const NO_HOOKS: CodeHooks = {
  checker: () => false,
  hover: async () => undefined,
  completions: async () => ({ items: [] }),
  completionDetail: async () => undefined,
  problems: async () => undefined,
  keys: [],
  dom: {},
  changed: () => {},
};

/** The file's language: a plugin language comes and goes without rebuilding the editor (F5). */
export const languageConf = new Compartment();
/** The editor's indentation: the project formatter's (reconfigured when it's known), else the tab size picked in Settings. */
export const indentConf = new Compartment();
/** Settings → Editor → Wrap long lines. */
export const wrapConf = new Compartment();
export const wrapExtensions = (on: boolean): Extension => (on ? EditorView.lineWrapping : []);
/** The indentation with the tab size picked in Settings (0: the formatter's own). */
export const withTabSize = (indent: { tabs: boolean; width: number }, size: number) => (size ? { ...indent, width: size } : indent);
export function indentExtensions(indent: { tabs: boolean; width: number }): Extension {
  return [EditorState.tabSize.of(indent.width), indentUnit.of(indent.tabs ? "\t" : " ".repeat(indent.width))];
}

/**
 * What an editor shows until its file is read. With `autocompletion`: the completion's timers outlive a
 * change of state (the library doesn't clear them) and look for its field in whatever is shown by then.
 */
export const emptyPage = () => EditorState.create({ doc: "", extensions: [EditorState.readOnly.of(true), EditorView.editable.of(false), autocompletion()] });

/** Every extension of a file's state. */
export function codeExtensions(file: string, readOnly: boolean, hooks: CodeHooks, indent: { tabs: boolean; width: number } = { tabs: false, width: 2 }): Extension[] {
  const script = isScriptFile(file);
  const style = isStyleFile(file);
  const snippets = pluginSnippetSource(() => editorLanguage(file));
  // the last answer, narrowed here as you type (asked again when it was cut, or the word moved)
  let last: { from: number; lead: string; mode?: "members" | "values"; word: string; more: boolean; items: CodeCompletion[]; owner?: string; incomplete?: boolean; tag?: boolean; line: number; col: number } | undefined;
  // ⌃Space again at the same word: globals and names to import match by humps too
  let moreAt: number | undefined;
  // the quick fix for a name not imported: the list of modules exporting it (⌥↵, ⌘., the problem's action)
  let importFix: { from: number; name: string } | undefined;
  const openImportFix = (view: EditorView, from: number, to: number) => {
    const name = view.state.sliceDoc(from, to);
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) return;
    importFix = { from, name };
    moreAt = from;
    // (the problem's popup closes: the list takes its place)
    view.dispatch({ selection: { anchor: to }, effects: closeHoverTooltips });
    view.focus();
    startCompletion(view);
  };
  /** A JSX element's missing required props (TypeScript's 2741 / 2739): ` a={} b=""` before its `>` / `/>`. */
  const addMissingProps = async (view: EditorView, at: number, names: string[]) => {
    type TagNode = { from: number; to: number; name: string; parent: TagNode | null };
    let tag = syntaxTree(view.state).resolveInner(at, 1) as unknown as TagNode | null;
    while (tag && tag.name !== "JSXOpenTag" && tag.name !== "JSXSelfClosingTag") tag = tag.parent;
    if (!tag) return;
    const text = view.state.sliceDoc(tag.from, tag.to);
    const end = tag.to - (text.endsWith("/>") ? 2 : 1);
    const insertAt = tag.from + view.state.sliceDoc(tag.from, end).trimEnd().length;
    view.dispatch({ changes: { from: insertAt, insert: " " }, selection: { anchor: insertAt + 1 }, userEvent: "input.complete" });
    const doc = view.state.doc;
    const { line, col } = lineCol(doc, insertAt + 1);
    const r = await hooks.completions(file, line, col, "", true, new AbortController().signal).catch(() => undefined);
    if (view.state.doc !== doc) return;
    const byName = new Map((r?.items ?? []).map((i) => [i.label.replace(/\?$/, ""), i]));
    const tail = (i: CodeCompletion | undefined) => (!i ? "={${}}" : i.attr === "bare" ? "" : i.attr === "string" || (!i.attr && attributeValue(i.type) === '=""') ? '="${}"' : "={${}}");
    // (`<A/>`: a space before the `/>` too; `<A />` has one)
    const gap = view.state.sliceDoc(insertAt + 1, insertAt + 2) === "/" ? " " : "";
    snippet(names.map((n) => `${n}${tail(byName.get(n))}`).join(" ") + gap)(view, null, insertAt + 1, insertAt + 1);
  };
  /** Where `async ` goes for the function around `pos` (before `function`, a method's name, an arrow's parameters). */
  const asyncTarget = (state: EditorState, pos: number): number | undefined => {
    type N = { from: number; name: string; parent: N | null; firstChild: N | null };
    for (let n = syntaxTree(state).resolveInner(pos, 1) as unknown as N | null; n; n = n.parent) {
      if (n.name === "ArrowFunction" || n.name === "FunctionExpression" || n.name === "MethodDeclaration") return n.from;
      if (n.name === "FunctionDeclaration") {
        const text = state.sliceDoc(n.from, n.from + 20);
        return n.from + (/^export\s+(?:default\s+)?/.exec(text)?.[0].length ?? 0);
      }
    }
    return undefined;
  };
  /** ⌥↵ / ⌘.: the fixes for the problems at the caret, then the intentions for the code there. */
  const scriptActions = (view: EditorView): ContextAction[] => {
    const head = view.state.selection.main.head;
    const out: ContextAction[] = [];
    forEachDiagnostic(view.state, (d, from, to) => {
      if (from > head || head > to || !/^ts\(\d+\)$/.test(d.source ?? "")) return;
      const code = Number(/\d+/.exec(d.source!)![0]);
      // “Did you mean 'X'?” (2551 a member, 2552 a name): the name as TypeScript spells it
      // (a capitalised name is more likely one to import: `<Header` isn't a misspelt `Headers`)
      const fixed = (code === 2551 || code === 2552) && !readOnly ? /Did you mean '([\w$]+)'\?/.exec(d.message)?.[1] : undefined;
      const name = view.state.sliceDoc(from, to);
      const spelling: ContextAction | undefined = fixed && /^[\w$]+$/.test(name) ? { label: `Change spelling to '${fixed}'`, kind: "fix", run: (v) => v.dispatch({ changes: { from, to, insert: fixed }, userEvent: "input.fix" }) } : undefined;
      if (spelling && !/^[A-Z]/.test(name)) out.push(spelling);
      if (MISSING_NAME.has(code) && !readOnly) {
        out.push({ label: `Import '${name}'…`, kind: "fix", run: (v) => openImportFix(v, from, to) });
        if (spelling && /^[A-Z]/.test(name)) out.push(spelling);
      } else if (spelling && /^[A-Z]/.test(name)) out.push(spelling);
      else if ((code === 1308 || code === 2311) && !readOnly) {
        // `await` outside an async function: the function made async
        const fn = asyncTarget(view.state, from);
        if (fn !== undefined) out.push({ label: "Make the function async", kind: "fix", run: (v) => v.dispatch({ changes: { from: fn, insert: "async " }, userEvent: "input.fix" }) });
      } else if ((code === 2741 || code === 2739 || code === 2740) && !readOnly) {
        const names = code === 2741 ? [/Property '([^']+)' is missing/.exec(d.message)?.[1]] : (/properties from type '[^']*': (.*?)(?:, and \d+ more)?\.?$/.exec(d.message)?.[1]?.split(/,\s*/) ?? []);
        const list = names.filter((n): n is string => !!n && /^[\w$-]+$/.test(n));
        if (list.length) out.push({ label: list.length === 1 ? `Add missing prop '${list[0]}'` : `Add missing props (${list.join(", ")})`, kind: "fix", run: (v) => void addMissingProps(v, from, list) });
      }
    });
    if (!readOnly) out.push(...localActions(view.state, head));
    return out;
  };
  /** After `<Comp` was picked (nothing else in the tag yet): ` required="" other={}` with tab stops. */
  const fillRequiredProps = async (view: EditorView, at: number) => {
    const after = view.state.sliceDoc(at, at + 40);
    if (!/^[^\S\n]*(?:\/?>|\n|$)/.test(after)) return;
    // nothing after it on the line: the tag closed too (` />`), the last stop past it
    const open = /^[^\S\n]*(?:\n|$)/.test(after);
    view.dispatch({ changes: { from: at, insert: " " }, selection: { anchor: at + 1 }, userEvent: "input.complete" });
    const doc = view.state.doc;
    const { line, col } = lineCol(doc, at + 1);
    const r = await hooks.completions(file, line, col, "", true, new AbortController().signal).catch(() => undefined);
    if (view.state.doc !== doc) return;
    const required = (r?.items ?? []).filter((i) => (i.kind === "property" || i.kind === "method") && !i.label.endsWith("?") && i.label !== "children" && i.label !== "key");
    if (!required.length) {
      // none required: as picked
      view.dispatch({ changes: { from: at, to: at + 1 }, selection: { anchor: at }, userEvent: "input.complete" });
      return;
    }
    const tail = (i: CodeCompletion) => (i.attr === "bare" ? "" : i.attr === "string" || (!i.attr && attributeValue(i.type) === '=""') ? '="${}"' : "={${}}");
    snippet(required.map((i) => `${i.insert ?? i.label}${tail(i)}`).join(" ") + (open ? " />${}" : "${}"))(view, null, at + 1, at + 1);
  };
  // a string the checker had no values for: not asked again as you type in it (⌃Space still asks);
  // known by where it starts and the line's text before it (an edit above or before it: another)
  let noValuesIn: string | undefined;
  const stringKey = (state: EditorState, from: number) => `${from}\u0000${state.sliceDoc(state.doc.lineAt(from).from, from)}`;
  const complete = async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    if (!hooks.checker()) return null;
    const node = syntaxTree(ctx.state).resolveInner(ctx.pos, -1);
    // inside quotes: the values the type allows, the whole text typed so far the word (`home.ti`)
    const str = stringAt(ctx.state, node, ctx.pos);
    if (!str && /Comment/.test(node.name) && !ctx.explicit) return null;
    const word = str ?? ctx.matchBefore(/[\w$]*/);
    if (!word) return null;
    const before = str ? "" : ctx.state.sliceDoc(Math.max(0, word.from - 1), word.from);
    if (str) {
      if (!ctx.explicit && noValuesIn === stringKey(ctx.state, str.from)) return null;
    } else if (!ctx.explicit && word.from === word.to && before !== "." && !(before === "<" && node.name === "JSXStartTag")) return null;
    const typed = word.text;
    const more = moreAt === word.from;
    if (importFix && importFix.from !== word.from) importFix = undefined;
    const mode = before === "." ? "members" : str ? "values" : undefined;
    // (the same text before it: `abc.` typed over with `foo.` asks again)
    const lead = ctx.state.sliceDoc(ctx.state.doc.lineAt(word.from).from, word.from);
    const reuse = last && last.from === word.from && last.lead === lead && last.mode === mode && typed.startsWith(last.word) && !last.incomplete && (last.more || !more);
    if (!reuse) {
      const ctl = new AbortController();
      ctx.addEventListener("abort", () => ctl.abort());
      const { line, col } = lineCol(ctx.state.doc, ctx.pos);
      const r = await hooks.completions(file, line, col, typed, more, ctl.signal).catch(() => undefined);
      if (ctx.aborted || !r) return null;
      last = { from: word.from, lead, mode, word: typed, more, items: r.items, owner: r.owner, incomplete: r.incomplete, tag: r.tag, line, col };
      if (str) noValuesIn = r.items.length || r.incomplete ? undefined : stringKey(ctx.state, str.from);
    }
    const at = last!;
    // a JSX attribute's name (no `=` after it yet): picked as `name=""` / `name={}`
    // (nothing typed yet: the caret in the tag after its name, `<Comp |`)
    const inTag = (node.name === "JSXIdentifier" && node.parent?.name === "JSXAttribute" && node.parent.from === node.from) || (word.from === word.to && (node.name === "JSXSelfClosingTag" || node.name === "JSXOpenTag") && /\s$/.test(ctx.state.sliceDoc(word.from - 1, word.from)));
    const attr = !str && inTag && !/^[\w$-]*\s*=/.test(ctx.state.sliceDoc(word.to, word.to + 80));
    const fixing = !!importFix;
    const options = toOptions(at.items, typed, more, at.tag ? "tags" : mode, ctx.state.doc, at.owner).map((o) => ({
      ...o,
      // a component picked at a tag: its required props filled in, as tab stops
      // (a component: a function or class, not an object like `motion`; not the import quick fix's pick)
      // (`const Card = () => …` too: a variable with a call signature; `Dialog` as an object isn't)
      // (one to import has no type yet: its props are looked up once it is imported)
      ...(at.tag && !fixing && /^[A-Z]/.test(o.item.label) && (o.item.kind === "function" || o.item.kind === "class" || !!o.item.params || !!o.item.import) ? { afterPick: fillRequiredProps } : {}),
      ...(attr ? { attr: true } : {}),
      ...(str ? { quote: str.quote, path: str.path } : {}),
      // docs beside the list: the name as resolved at the caret; one to import has only its module
      info: async () => {
        // a string value has no declaration of its own to show
        if (o.value) return null;
        if (o.item.import) {
          // its declaration from the module (a project's own), then the import picking it adds
          const d = o.item.group === "project" ? await hooks.completionDetail(file, at.line, at.col, o.label, o.item.import) : undefined;
          const box = d?.type ? hoverDom(d) : document.createElement("div");
          box.className = "pv-codev__hover";
          const code = document.createElement("div");
          code.className = "pv-code pv-codev__hover-code pv-codev__hover-import";
          code.textContent = o.item.importDefault ? `import ${o.label} from "${o.item.import}"` : `import { ${o.label} } from "${o.item.import}"`;
          const note = document.createElement("div");
          note.className = "pv-codev__hover-source";
          note.textContent = "Not imported yet: picking it adds this import.";
          box.append(code, note);
          return box;
        }
        const d = await hooks.completionDetail(file, at.line, at.col, o.label);
        if (!d || (!d.type && !d.docs)) return null;
        const box = hoverDom(d);
        if (d.source) {
          const src = document.createElement("div");
          src.className = "pv-codev__hover-source";
          src.textContent = d.source;
          box.append(src);
        }
        return box;
      },
    }));
    // the import quick fix: only the modules that export the name, as written
    const fix = importFix;
    // (once: typing on, or the next ⌃Space, is the plain list again)
    importFix = undefined;
    const shown: Completion[] = fix ? options.filter((o) => o.item.import && o.item.label === fix.name) : options;
    // asked for and nothing: say so (a row that does nothing)
    if (!shown.length && (ctx.explicit || fix)) shown.push(emptyRow(fix ? `No module exports ${fix.name}` : "No suggestions"));
    if (!shown.length) return null;
    return { from: word.from, options: shown, filter: false, getMatch: (c) => (c as Partial<PvCompletion>).ranges ?? [] };
  };
  /** ⌃Space: the list (open already: more of it, names to import matched anywhere in them too). */
  const openList = (view: EditorView) => {
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    const from = head - (/[\w$]*$/.exec(line.text.slice(0, head - line.from))?.[0].length ?? 0);
    moreAt = completionStatus(view.state) === "active" ? from : undefined;
    return startCompletion(view);
  };
  // by the physical key: a keyboard layout may give ⌃Space another `key` (a non-breaking space…)
  const ctrlSpace = EditorView.domEventHandlers({
    keydown(e, view) {
      if (!e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.code !== "Space") return false;
      e.preventDefault();
      openList(view);
      return true;
    },
  });
  const completionKeys: KeyBinding[] = [
    {
      key: "Tab",
      run: (view) => {
        if (completionStatus(view.state) !== "active") return false;
        picking.replaceWord = true;
        try {
          return acceptCompletion(view);
        } finally {
          picking.replaceWord = false;
        }
      },
    },
  ];
  return [
    fileFacet.of(file),
    languageConf.of(language(file)),
    syntaxHighlighting(highlight),
    // what the tags can't tell: definitions, parameters, type parameters (scripts); the checker's on top
    script ? [structureHighlight, semanticField, structureStyles()] : [],
    theme,
    indentConf.of(indentExtensions(withTabSize(indent, editorPrefs().tabSize))),
    wrapConf.of(wrapExtensions(editorPrefs().wrap)),
    mergeConf.of([]),
    EditorState.readOnly.of(readOnly),
    breakpointGutter(file),
    breakpointTheme,
    // the coverage lens's strip sits left of the numbers; the diff strip stays right of them (F9)
    readOnly ? [] : coverageLens(file),
    // git blame's annotations (GT2): left of the numbers, working-tree files only; the numbers' right-click menu
    readOnly ? [] : blameGutter(file),
    lineNumbers({ domEventHandlers: { contextmenu: (view, line, event) => lineNumberContextMenu(view, line.from, event, file, readOnly) } }),
    readOnly ? [] : testGutter(file),
    readOnly ? [] : contractMarks(file),
    diffGutter(hooks.changeBar),
    EditorView.updateListener.of((u) => (u.geometryChanged || u.docChanged || u.transactions.some((t) => t.effects.length > 0)) && hooks.layout?.(u.view)),
    foldMarks(file, readOnly),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    EditorView.scrollMargins.of((view) => ({ top: pinnedHeight.get(view) ?? 0 })),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches({ minSelectionLength: 2 }),
    caretWord,
    findBar(),
    // the checker's (hover, completion, problems): scripts only; stylesheets complete from their
    // language (properties, values, selectors, $ / @ variables); JSON's syntax checked here
    script ? autocompletion({ override: [complete, snippets], positionInfo: infoBesideOrBelow, activateOnTypingDelay: 60, maxRenderedOptions: 120, icons: false, addToOptions: completionParts, optionClass: completionClass }) : [],
    style ? autocompletion({ override: [styleCompletion(/\.less$/i.test(file) ? lessCompletionSource : /\.s[ac]ss$/i.test(file) ? sassCompletionSource : cssCompletionSource, file, hooks.cssVariables), snippets], activateOnTypingDelay: 60, maxRenderedOptions: 120, icons: false, addToOptions: completionParts }) : [],
    // any other file: the plugins' snippets for its language (F6), looked up as it's typed
    !script && !style ? autocompletion({ override: [snippets], activateOnTypingDelay: 60, icons: false }) : [],
    script || style ? Prec.highest([ctrlSpace, keymap.of(completionKeys)]) : [],
    script ? contextActionsMenu(scriptActions) : style ? contextActionsMenu((view) => (readOnly ? [] : styleIntentions(view.state, view.state.selection.main.head).map((i): ContextAction => ({ label: i.label, kind: "intention", run: (v) => v.dispatch({ changes: i.changes, userEvent: "input.intention" }) })))) : [],
    script && hooks.signature && !readOnly ? signatureHints(file, hooks.signature) : [],
    // IntelliJ's editing keys under the JetBrains keymap (after the hints: ⌥↑ cycles overloads while they show)
    Prec.high(intellijKeys(() => currentKeymap() === "jetbrains", script && !readOnly ? { optimizeImports } : {})),
    script && /\.[jt]sx$/i.test(file) && !readOnly ? pairedTags() : [],
    isJsonFile(file) && !readOnly ? linter(jsonParseLinter(), { delay: 250 }) : [],
    script ? linter(
      async (view) => {
        if (!hooks.checker()) return [];
        const doc = view.state.doc;
        const problems = await hooks.problems(file, doc);
        // the checker's colours, for this text (a newer one waits for its own answer)
        if (problems && view.state.doc === doc) view.dispatch({ effects: setSemantic.of(semanticDecorations(doc, problems.semantic)) });
        return problems ? toDiagnostics(doc, problems.items, readOnly ? undefined : openImportFix) : [];
      },
      // (not over a diff's removed lines: they'd show the next line's problems)
      { delay: 250, tooltipFilter: (d) => (overOld ? [] : [...d]) },
    ) : [],
    !script ? [] : hoverTooltip(
      async (view, pos) => {
        // over removed lines (a diff's widget) the position is the next line's: no hover there
        if (overOld) return null;
        // paused in this file: the name's value too, above its type (D1, lib/debugHover.ts)
        const paused = hooks.debugHover?.(file, view.state, pos);
        const checker = hooks.checker();
        if (!checker && !paused) return null;
        const at = nameAt(view.state, pos);
        const ask = checker && at ? hooks.hover(file, lineCol(view.state.doc, at.from).line, lineCol(view.state.doc, at.from).col) : undefined;
        const [info, value] = await Promise.all([ask, paused?.dom]);
        if (!info?.type && !value) return null;
        const range = at ?? paused!;
        const create = () => {
          const dom = info?.type ? hoverDom(info) : Object.assign(document.createElement("div"), { className: "pv-codev__hover" });
          if (value) dom.prepend(value);
          return { dom };
        };
        return { pos: range.from, end: range.to, above: false, create };
      },
      // (typing on, or a scroll away, closes it: it stayed over the code being written)
      { hoverTime: 350, hideOnChange: true },
    ),
    linkField,
    peekField,
    EditorView.domEventHandlers({
      // any key but a modifier alone (⌘ underlines the name under the pointer) closes the hover card
      keydown: (e, view) => {
        if (/^(?:Meta|Control|Alt|Shift)$/.test(e.key)) return false;
        const had = hasHoverTooltips(view.state);
        if (had) view.dispatch({ effects: closeHoverTooltips });
        return had && e.key === "Escape";
      },
    }),
    Prec.high(keymap.of(hooks.keys)),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...lintKeymap, indentWithTab]),
    EditorView.domEventHandlers(hooks.dom),
    EditorView.updateListener.of(hooks.changed),
  ];
}

