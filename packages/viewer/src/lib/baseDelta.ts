import { type DiffLine, diffLines } from "./lineDiff.ts";

/*
 * What changed in one element since the base branch (master), read from its text then and now: its
 * props, the hooks it calls, what it renders, the project functions it calls, and its lines. Both
 * sides are read the same way (the same patterns), so a row says what really differs, even where a
 * pattern can't see everything. Pure: tested in test/baseDelta.test.ts.
 */

export type DeltaGroup = "Props" | "Hooks" | "Renders" | "Calls";
export const DELTA_GROUPS: DeltaGroup[] = ["Props", "Hooks", "Renders", "Calls"];

export interface DeltaRow {
  group: DeltaGroup;
  sign: "+" | "-" | "~";
  /** Now (or, removed, as it was). */
  text: string;
  /** `~`: as it was. */
  was?: string;
  /** The name it's about (a prop, a hook, a tag, a function), for menus and matching. */
  name: string;
}

export interface ElementDelta {
  change: "added" | "changed";
  rows: DeltaRow[];
  /** The element's lines then and now, diffed (numbers are file lines). */
  lines: DiffLine[];
  added: number;
  removed: number;
  /** The element's first line then, when it existed. */
  wasAt?: number;
}

// a declaration of `name` at any depth: function a / const a = / class A …
const declOf = (name: string) =>
  new RegExp(`^[ \\t]*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|class|abstract\\s+class|interface|type|enum)\\s+${name.replace(/\$/g, "\\$")}(?![\\w$])`, "m");

/** The lines (1-based, inclusive) a declaration of `name` spans in `text`, if it's declared there. */
export function elementRange(text: string, name: string): { from: number; to: number } | undefined {
  const src = text.replace(/\r/g, "");
  const m = declOf(name).exec(src);
  if (!m) return undefined;
  const lines = src.split("\n");
  const from = src.slice(0, m.index).split("\n").length;
  let depth = 0;
  let opened = false;
  let quote: string | undefined;
  for (let l = from - 1; l < lines.length; l++) {
    const line = lines[l]!;
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!;
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = undefined;
        continue;
      }
      if (c === "/" && line[i + 1] === "/") break;
      if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{" || c === "(" || c === "[") {
        depth++;
        opened = true;
      } else if (c === "}" || c === ")" || c === "]") depth--;
    }
    if (quote !== "`") quote = undefined;
    // closed again, and the statement doesn't go on (`) {` / `=>` / a trailing operator)
    if (opened && depth <= 0 && !/(=>|[=,(&|?:+-])\s*$/.test(line)) return { from, to: l + 1 };
    if (!opened && /;\s*$/.test(line)) return { from, to: l + 1 };
  }
  return { from, to: lines.length };
}

interface Facts {
  props: Map<string, string>;
  hooks: Map<string, string>;
  tags: Map<string, number>;
  calls: Map<string, string>;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** `name(…)` with its arguments, from where `at` points at the name; the closing paren matched (one line or a few). */
function callAt(src: string, at: number, name: string): string {
  let i = src.indexOf("(", at + name.length);
  if (i < 0) return `${name}()`;
  const start = i;
  let depth = 0;
  for (; i < src.length && i - start < 240; i++) {
    const c = src[i];
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return squash(`${name}${src.slice(start, i + 1)}`);
  }
  return `${name}(…)`;
}

/** Names a file imports (`import { a, b as c } from`, `import d from`, `import * as e from`). */
export function importedNames(fileText: string): Set<string> {
  const out = new Set<string>();
  for (const m of fileText.matchAll(/^\s*import\s+(?!type\s)([^'";]*?)\s+from\s+['"][^'"]+['"]/gm)) {
    const spec = m[1]!;
    const braces = /\{([^}]*)\}/.exec(spec);
    if (braces)
      for (const part of braces[1]!.split(",")) {
        const p = part.trim().replace(/^type\s+/, "");
        if (!p) continue;
        const as = /\bas\s+([\w$]+)$/.exec(p);
        out.add(as ? as[1]! : p);
      }
    const rest = spec.replace(/\{[^}]*\}/, "");
    for (const n of rest.split(",")) {
      const t = n.trim();
      const star = /^\*\s+as\s+([\w$]+)$/.exec(t);
      if (star) out.add(star[1]!);
      else if (/^[\w$]+$/.test(t)) out.add(t);
    }
  }
  return out;
}

/** The props a component's first parameter destructures (`{ a, b = 1, ...rest }`), with their types when written inline. */
function propsOf(src: string, name: string): Map<string, string> {
  const out = new Map<string, string>();
  const at = src.indexOf(name);
  if (at < 0) return out;
  const open = src.indexOf("(", at);
  const head = open < 0 ? "" : src.slice(open, open + 600);
  const m = /^\(\s*\{([^}]*)\}\s*(?::\s*\{([^}]*)\})?/.exec(head);
  if (!m) return out;
  const types = new Map<string, string>();
  for (const t of (m[2] ?? "").split(/[;,]/)) {
    const tm = /^\s*([\w$]+)(\??)\s*:\s*(.+?)\s*$/.exec(t);
    if (tm) types.set(tm[1]!, `${tm[2]}: ${tm[3]}`);
  }
  for (const part of m[1]!.split(",")) {
    const p = part.trim();
    if (!p || p.startsWith("...")) continue;
    const key = /^([\w$]+)/.exec(p)?.[1];
    if (key) out.set(key, types.get(key) ?? "");
  }
  return out;
}

const NOT_CALLS = new Set(["if", "for", "while", "switch", "return", "function", "catch", "typeof", "await", "new", "super"]);

/** What a piece of code (an element's lines) uses, by the same patterns on either side. */
export function factsOf(src: string, fileText: string, self: string): Facts {
  const imported = importedNames(fileText);
  const hooks = new Map<string, string>();
  const calls = new Map<string, string>();
  const tags = new Map<string, number>();
  const body = src.replace(/\/\/.*$/gm, "");
  for (const m of body.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
    const n = m[1]!;
    if (n === self || NOT_CALLS.has(n)) continue;
    if (/^use[A-Z0-9]/.test(n)) {
      if (!hooks.has(n)) hooks.set(n, callAt(body, m.index!, n));
    } else if (imported.has(n) && !/^[A-Z]/.test(n) && !calls.has(n)) calls.set(n, callAt(body, m.index!, n));
  }
  for (const m of body.matchAll(/<([A-Za-z][\w.]*)(?=[\s/>])/g)) {
    const n = m[1]!;
    // a generic's `<T>` in a signature is no tag; neither is the element itself
    if (n === self || (/^[A-Z]$/.test(n) && !imported.has(n))) continue;
    tags.set(n, (tags.get(n) ?? 0) + 1);
  }
  return { props: propsOf(body, self), hooks, tags, calls };
}

/** The rows that tell `then` from `now`: + new, − gone, ~ the same name written differently. */
export function deltaRows(then: Facts | undefined, now: Facts): DeltaRow[] {
  const rows: DeltaRow[] = [];
  const before = then ?? { props: new Map(), hooks: new Map(), tags: new Map(), calls: new Map() };
  for (const [n, t] of now.props) {
    if (!before.props.has(n)) rows.push({ group: "Props", sign: "+", text: `${n}${t}`, name: n });
    else if (before.props.get(n) !== t && before.props.get(n) && t) rows.push({ group: "Props", sign: "~", text: `${n}${t}`, was: `${n}${before.props.get(n)}`, name: n });
  }
  for (const [n, t] of before.props) if (!now.props.has(n)) rows.push({ group: "Props", sign: "-", text: `${n}${t}`, name: n });
  const named = (group: DeltaGroup, a: Map<string, string>, b: Map<string, string>) => {
    for (const [n, t] of a) if (!b.has(n)) rows.push({ group, sign: "-", text: t, name: n });
    for (const [n, t] of b) {
      if (!a.has(n)) rows.push({ group, sign: "+", text: t, name: n });
      else if (a.get(n) !== t) rows.push({ group, sign: "~", text: t, was: a.get(n), name: n });
    }
  };
  named("Hooks", before.hooks, now.hooks);
  const tag = (n: string) => `<${n}>`;
  const gone = [...before.tags.keys()].filter((n) => !now.tags.has(n));
  const fresh = [...now.tags.keys()].filter((n) => !before.tags.has(n));
  // components first, then HTML elements
  const order = (a: string, b: string) => Number(/^[a-z]/.test(a)) - Number(/^[a-z]/.test(b));
  for (const n of fresh.sort(order)) rows.push({ group: "Renders", sign: "+", text: tag(n), name: n });
  for (const n of gone.sort(order)) rows.push({ group: "Renders", sign: "-", text: tag(n), name: n });
  named("Calls", before.calls, now.calls);
  return rows;
}

const linesOf = (text: string) => text.replace(/\r/g, "").split("\n");

/**
 * An element's delta: `after` / `before` are its file now and then (no `before`: the file is new),
 * `from` / `to` its lines now, `name` its name.
 */
export function elementDelta(name: string, after: string, from: number, to: number, before?: string): ElementDelta {
  const now = linesOf(after).slice(from - 1, to);
  const range = before !== undefined ? elementRange(before, name) : undefined;
  const then = range && before !== undefined ? linesOf(before).slice(range.from - 1, range.to) : [];
  const lines = diffLines(then, now, range?.from ?? 1, from);
  const rows = deltaRows(range && before !== undefined ? factsOf(then.join("\n"), before, name) : undefined, factsOf(now.join("\n"), after, name));
  return {
    change: range ? "changed" : "added",
    rows,
    lines,
    added: lines.filter((l) => l.type === "add").length,
    removed: lines.filter((l) => l.type === "del").length,
    wasAt: range?.from,
  };
}

/** The changed runs of a line diff with `context` same lines around each (for a peek). */
export function hunksOf(lines: DiffLine[], context = 1): DiffLine[][] {
  const keep = lines.map(() => false);
  lines.forEach((l, i) => {
    if (l.type === "same") return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true;
  });
  const out: DiffLine[][] = [];
  let cur: DiffLine[] = [];
  lines.forEach((l, i) => {
    if (keep[i]) cur.push(l);
    else if (cur.length) {
      out.push(cur);
      cur = [];
    }
  });
  if (cur.length) out.push(cur);
  return out;
}

/** The line a hunk's peek hangs under (now): its last added line, else the line before what was removed. */
export function hunkAnchor(hunk: DiffLine[], fallback: number): number {
  const adds = hunk.filter((l) => l.type === "add");
  const last = adds.at(-1);
  if (last && last.type === "add") return last.b;
  const firstDel = hunk.findIndex((l) => l.type === "del");
  const before = hunk.slice(0, Math.max(0, firstDel)).reverse().find((l) => l.type === "same");
  return before && before.type === "same" ? before.b : fallback;
}

/**
 * Putting a hunk back as the base had it, in a text that still has the hunk's lines (else undefined:
 * the file changed since). Returns the edit as lines (1-based, inclusive) to replace and the lines to put there;
 * `to` < `from` means an insert before `from`.
 */
export function revertEdit(hunk: DiffLine[], now: string[]): { from: number; to: number; lines: string[] } | undefined {
  const adds = hunk.filter((l): l is Extract<DiffLine, { type: "add" }> => l.type === "add");
  const dels = hunk.filter((l) => l.type === "del").map((l) => l.text);
  for (const l of hunk) if (l.type !== "del" && now[l.b - 1] !== l.text) return undefined;
  if (adds.length) return { from: adds[0]!.b, to: adds.at(-1)!.b, lines: dels };
  // only removed lines: put them back after the same line before them (or before the one after)
  const firstDel = hunk.findIndex((l) => l.type === "del");
  const before = hunk.slice(0, firstDel).reverse().find((l) => l.type === "same");
  const after = hunk.slice(firstDel).find((l) => l.type === "same");
  const at = before && before.type === "same" ? before.b + 1 : after && after.type === "same" ? after.b : undefined;
  return at === undefined ? undefined : { from: at, to: at - 1, lines: dels };
}
