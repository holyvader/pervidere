import { LanguageSupport } from "@codemirror/language";
import { highlightTree } from "@lezer/highlight";
import { highlightClasses, language } from "./codeHighlight.ts";
import type { HitRun } from "./hitText.ts";

/*
 * One line of a file in the editor's colours, for the lists of hits (Search, Usages; HitCode.tsx).
 * Loaded on demand with the editor's languages. The line is read alone, so the state it starts in is
 * guessed: a comment's middle line and a stylesheet's declaration are told by how they look.
 */

/** Lines longer than this (minified code) stay plain. */
const LINE_MAX = 600;
/** Lines kept: the list is drawn again on every fold and keystroke. */
const KEEP = 4000;
const kept = new Map<string, HitRun[]>();
const SCRIPT = /\.[cm]?[jt]sx?$/i;
/** A key in quotes at the start of a script's line: `"a.b": 1` (alone on its line it reads as a string). */
const KEY = /^\s*(?:readonly\s+)?("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\??\s*:/;
const STYLE = /\.(css|scss|less)$/i;

/** The coloured runs of a line (offsets in it, sorted, plain text left out). */
export function hitRuns(file: string, line: string): HitRun[] {
  if (!line.trim() || line.length > LINE_MAX) return [];
  const key = `${file.slice(file.lastIndexOf(".") + 1)}\n${line}`;
  const known = kept.get(key);
  if (known) return known;
  const runs = read(file, line);
  if (kept.size >= KEEP) kept.clear();
  kept.set(key, runs);
  return runs;
}

function read(file: string, line: string): HitRun[] {
  // inside a block comment: ` * text`
  if ((SCRIPT.test(file) || STYLE.test(file)) && /^\s*(\*\s|\*\/|\*$)/.test(line)) return [{ from: line.search(/\S/), to: line.length, cls: "pv-hl-comment" }];
  const support = language(file);
  if (!(support instanceof LanguageSupport)) return [];
  // a declaration only reads as one inside a rule
  const before = STYLE.test(file) && /^\s*[-\w$@]+\s*:[^{]*$/.test(line) ? "a{" : "";
  const out: HitRun[] = [];
  const key = SCRIPT.test(file) ? KEY.exec(line) : null;
  const keyFrom = key ? line.indexOf(key[1]!) : -1;
  const keyTo = key ? keyFrom + key[1]!.length : -1;
  highlightTree(support.language.parser.parse(before + line), highlightClasses, (from, to, cls) => {
    if (to > before.length) out.push({ from: Math.max(0, from - before.length), to: to - before.length, cls: from >= keyFrom && to <= keyTo ? "pv-hl-property" : cls });
  });
  return out;
}
