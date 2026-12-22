/** A subsequence match of `q` in `text` (case ignored): its score (higher better), or -1. Runs and a match at a word's start count more. */
export function fuzzyScore(text: string, q: string): number {
  if (!q) return 0;
  const t = text.toLowerCase();
  const query = q.toLowerCase();
  let score = 0;
  let at = -1;
  let run = 0;
  for (const ch of query) {
    const i = t.indexOf(ch, at + 1);
    if (i < 0) return -1;
    run = i === at + 1 ? run + 1 : 0;
    score += 1 + run * 2 + (i === 0 || /[/._\-\s]/.test(t[i - 1]!) || (text[i] !== t[i] && text[i - 1] === t[i - 1]) ? 3 : 0);
    at = i;
  }
  return Math.max(0.001, score - text.length * 0.01);
}

/** Where `q` matched in `text` (the same greedy subsequence as `fuzzyScore`), to bold those letters; none when it doesn't. */
export function fuzzyMatches(text: string, q: string): number[] {
  const t = text.toLowerCase();
  const out: number[] = [];
  let at = -1;
  for (const ch of q.toLowerCase()) {
    const i = t.indexOf(ch, at + 1);
    if (i < 0) return [];
    out.push(i);
    at = i;
  }
  return out;
}

const TEST_FILE = /(?:^|\/)(?:__tests__|__mocks__|tests?|e2e|specs?|fixtures)\/|\.(?:test|spec|stories)\.[^/]+$/i;

/**
 * A symbol's score for a search in the whole project: the name typed exactly comes first (its case
 * too), and among equals the project's own code before tests, specs and stories.
 */
export function symbolScore(name: string, file: string, q: string): number {
  const s = fuzzyScore(name, q);
  if (s < 0) return s;
  const exact = name === q ? 40 : name.toLowerCase() === q.toLowerCase() ? 20 : 0;
  const sameCase = name.includes(q) ? 2 : 0;
  return s + 4 + exact + sameCase - (TEST_FILE.test(file) ? 4 : 0);
}

const WORD_START = /(?:^|[^A-Za-z0-9])$/;
/** Where each word of `q` stands in `text`: at a word's start, else anywhere; undefined when one isn't there whole. */
function wordPlaces(text: string, q: string): { at: number; length: number; start: boolean }[] | undefined {
  const t = text.toLowerCase();
  const out = [];
  for (const w of q.toLowerCase().split(/\s+/).filter(Boolean)) {
    let at = -1;
    let start = false;
    for (let i = t.indexOf(w); i >= 0 && !start; i = t.indexOf(w, i + 1)) {
      start = WORD_START.test(t.slice(0, i));
      if (at < 0 || start) at = i;
    }
    if (at < 0) return undefined;
    out.push({ at, length: w.length, start });
  }
  return out.length ? out : undefined;
}

/** `wordScore` from here up: every word typed is there whole. */
export const WORDS = 500;

/**
 * A command's score: its words typed whole (any order) come before letters scattered over it, words
 * at a word's start before ones inside a word ("format" → "Format Document" before "…information").
 */
export function wordScore(text: string, q: string): number {
  const places = wordPlaces(text, q);
  if (!places) return fuzzyScore(text, q.replace(/\s+/g, ""));
  const starts = places.filter((p) => p.start).length;
  return WORDS + (starts / places.length) * 500 - Math.min(...places.map((p) => p.at)) * 0.5 - text.length * 0.1;
}

/** The letters to bold for `wordScore`'s match. */
export function wordMatches(text: string, q: string): number[] {
  const places = wordPlaces(text, q);
  return places ? places.flatMap((p) => Array.from({ length: p.length }, (_, i) => p.at + i)) : fuzzyMatches(text, q.replace(/\s+/g, ""));
}
