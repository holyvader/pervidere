/**
 * A TypeScript type as the checker prints it (one line: `{ id: string; entries: ({ kind: "a"; … } |
 * { … })[]; }[]`) laid out as code is: an object type of any size a block, a member a line,
 * indented; each block folds (its chevron; ⌥-click: everything inside too) to a summary of its
 * members (`{ kind: "design-doc", id, name }`); a long union one alternative a line. Small objects
 * stay inline. For the hover card and the completion list's docs panel.
 */
import { lexSource } from "./syntax.ts";

type Part = string | Group;
interface Group {
  open: "{" | "(" | "[";
  parts: Part[];
  /** Its text, brackets included. */
  text: string;
}

const CLOSE = { "{": "}", "(": ")", "[": "]" } as const;

/** Where a string literal starting at `i` ends (past its quote). */
function endOfString(s: string, i: number): number {
  const q = s[i];
  let j = i + 1;
  while (j < s.length && s[j] !== q) j += s[j] === "\\" ? 2 : 1;
  return Math.min(j + 1, s.length);
}

/** The text as runs and bracket groups (strings kept whole: a `{` in a literal isn't one). */
export function parseType(s: string): Part[] {
  let i = 0;
  const read = (close?: string): Part[] => {
    const out: Part[] = [];
    let buf = "";
    const flush = () => {
      if (buf) out.push(buf);
      buf = "";
    };
    while (i < s.length) {
      const c = s[i]!;
      if (c === '"' || c === "'" || c === "`") {
        const j = endOfString(s, i);
        buf += s.slice(i, j);
        i = j;
      } else if (c === "{" || c === "(" || c === "[") {
        flush();
        const start = i++;
        const parts = read(CLOSE[c]);
        out.push({ open: c, parts, text: s.slice(start, i) });
      } else if (c === close) {
        i++;
        flush();
        return out;
      } else {
        // (`=>`'s `>` and generics' `<>` don't nest anything a block could be in)
        buf += c;
        i++;
      }
    }
    flush();
    return out;
  };
  return read();
}

/** Splits a run at `sep`, outside string literals. */
function splitText(s: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; ) {
    const c = s[i]!;
    if (c === '"' || c === "'" || c === "`") {
      const j = endOfString(s, i);
      cur += s.slice(i, j);
      i = j;
    } else if (c === sep) {
      out.push(cur);
      cur = "";
      i++;
    } else {
      cur += c;
      i++;
    }
  }
  out.push(cur);
  return out;
}

/** The parts split at a separator at this level (`;` between members, `|` between alternatives). */
function splitTop(parts: Part[], sep: string): Part[][] {
  const out: Part[][] = [[]];
  for (const p of parts) {
    if (typeof p !== "string") {
      out.at(-1)!.push(p);
      continue;
    }
    splitText(p, sep).forEach((piece, n) => {
      if (n) out.push([]);
      if (piece) out.at(-1)!.push(piece);
    });
  }
  return out;
}

const flat = (parts: Part[]) => parts.map((p) => (typeof p === "string" ? p : p.text)).join("");
const trimParts = (parts: Part[]): Part[] => {
  const out = [...parts];
  if (typeof out[0] === "string") out[0] = out[0].trimStart();
  if (typeof out.at(-1) === "string") out[out.length - 1] = (out.at(-1) as string).trimEnd();
  return out.filter((p) => p !== "");
};

/** An object type laid out as a block (else inline): long, or holding another object. */
const INLINE_MAX = 44;
function isBlock(g: Group): boolean {
  if (g.open !== "{") return false;
  return g.text.length > INLINE_MAX || g.parts.some((p) => typeof p !== "string" && (p.open === "{" || isBlock(p)));
}
/** A union this long: one alternative a line. */
const UNION_MAX = 64;
const SUMMARY_MAX = 44;

const MEMBER_NAME = /^(\s*(?:readonly\s+)?)([\w$]+|"[^"]*"|'[^']*'|\[[^\]]*\])(\??)(\s*:)/;

function tokens(text: string): HTMLElement[] {
  const out: HTMLElement[] = [];
  lexSource(text).forEach((line, n) => {
    if (n) out.push(Object.assign(document.createElement("span"), { textContent: " " }));
    for (const tok of line) out.push(Object.assign(document.createElement("span"), { className: `pv-tok--${tok.k}`, textContent: tok.t }));
  });
  return out;
}

const span = (cls: string, text?: string) => Object.assign(document.createElement("span"), { className: cls, ...(text !== undefined ? { textContent: text } : {}) });

interface Ctx {
  depth: number;
  /** Blocks this deep and deeper start folded. */
  foldFrom: number;
}

/** A folded block's summary: its members' names, a literal one with its value (a discriminant). */
function summaryOf(members: Part[][]): string {
  const names: string[] = [];
  for (const m of members) {
    const first = typeof m[0] === "string" ? m[0] : "";
    const name = MEMBER_NAME.exec(first);
    if (!name) {
      names.push("…");
      continue;
    }
    const rest = first.slice(name[0].length).trim();
    const literal = m.length === 1 && /^("[^"]*"|'[^']*'|-?\d[\w.]*|true|false)$/.test(rest);
    names.push(literal && names.length === 0 ? `${name[2]}: ${rest}` : name[2]! + name[3]);
  }
  let out = "";
  for (let i = 0; i < names.length; i++) {
    const next = out ? `${out}, ${names[i]}` : names[i]!;
    if (next.length > SUMMARY_MAX && i > 0) return `${out}, … ${names.length - i} more`;
    out = next;
  }
  return out;
}

function renderParts(parts: Part[], ctx: Ctx): Node[] {
  const out: Node[] = [];
  for (const p of parts) {
    if (typeof p === "string") out.push(...tokens(p));
    else if (isBlock(p)) out.push(renderBlock(p, ctx));
    else if (p.open === "(" && unionOfBlocks(p.parts)) {
      // `({ … } | { … })[]`: the alternatives a line each, between the parentheses
      const box = span("pv-tv__group");
      box.append(span("pv-tok--punct", "("));
      renderTypeInto(box, p.parts, ctx, "");
      box.append(span("pv-tok--punct", ")"));
      out.push(box);
    } else {
      out.push(span("pv-tok--punct", p.open));
      out.push(...renderParts(p.parts, ctx));
      out.push(span("pv-tok--punct", CLOSE[p.open]));
    }
  }
  return out;
}

const hasBlock = (parts: Part[]) => parts.some((p) => typeof p !== "string" && isBlock(p));
const altsOf = (parts: Part[]) => splitTop(parts, "|").map(trimParts).filter((a) => a.length);
/** A union with an object block in it (two blocks on one line would share the gutter's fold). */
const unionOfBlocks = (parts: Part[]) => {
  const alts = altsOf(parts);
  return alts.length >= 2 && alts.some(hasBlock);
};

/** A type after a name: a long union or one with objects, one alternative a line; else inline. */
function renderTypeInto(row: HTMLElement, parts: Part[], ctx: Ctx, suffix: string) {
  const alts = altsOf(parts);
  const text = flat(parts);
  if (alts.length >= 2 && (alts.some(hasBlock) || (alts.length >= 3 && text.length > UNION_MAX))) {
    const list = Object.assign(document.createElement("div"), { className: "pv-tv__union" });
    alts.forEach((a, n) => {
      const alt = document.createElement("div");
      alt.append(span("pv-tok--punct", "| "), ...renderParts(a, ctx));
      if (n === alts.length - 1 && suffix) alt.append(span("pv-tok--punct", suffix));
      list.append(alt);
    });
    row.append(list);
    return;
  }
  row.append(...renderParts(parts, ctx));
  if (suffix) row.append(span("pv-tok--punct", suffix));
}

function renderMember(parts: Part[], ctx: Ctx): HTMLElement {
  const row = Object.assign(document.createElement("div"), { className: "pv-tv__member" });
  const first = typeof parts[0] === "string" ? parts[0] : undefined;
  const name = first ? MEMBER_NAME.exec(first) : null;
  if (!name) {
    renderTypeInto(row, parts, ctx, ";");
    return row;
  }
  if (name[1]!.trim()) row.append(...tokens(name[1]!));
  row.append(span("pv-tv__name", name[2]), span("pv-tok--punct", `${name[3]}:`), document.createTextNode(" "));
  const rest = [first!.slice(name[0].length).trimStart(), ...parts.slice(1)].filter((p) => p !== "");
  renderTypeInto(row, rest, ctx, ";");
  return row;
}

function renderBlock(g: Group, ctx: Ctx): HTMLElement {
  const members = splitTop(g.parts, ";").map(trimParts).filter((m) => m.length);
  const box = span("pv-tv__obj");
  const open = ctx.depth < ctx.foldFrom;
  if (open) box.classList.add("is-open");
  const fold = Object.assign(document.createElement("button"), { type: "button", className: "pv-tv__fold", title: `Fold / unfold (${members.length} member${members.length === 1 ? "" : "s"}) · ⌥-click: everything inside` });
  fold.setAttribute("aria-label", "Fold or unfold");
  // (never takes the focus: the editor keeps it, the completion list stays open)
  fold.addEventListener("mousedown", (e) => e.preventDefault());
  fold.addEventListener("click", (e) => {
    e.stopPropagation();
    const to = !box.classList.contains("is-open");
    box.classList.toggle("is-open", to);
    fold.setAttribute("aria-expanded", String(to));
    if (e.altKey) for (const inner of box.querySelectorAll(".pv-tv__obj")) inner.classList.toggle("is-open", to);
  });
  fold.setAttribute("aria-expanded", String(open));
  const body = Object.assign(document.createElement("div"), { className: "pv-tv__body" });
  const inner = { ...ctx, depth: ctx.depth + 1 };
  for (const m of members) body.append(renderMember(m, inner));
  const sum = span("pv-tv__sum", ` ${summaryOf(members)} `);
  sum.addEventListener("mousedown", (e) => e.preventDefault());
  sum.addEventListener("click", () => fold.click());
  box.append(fold, span("pv-tok--punct", "{"), sum, body, span("pv-tok--punct", "}"));
  return box;
}

/** Members over this many, all told: only the outermost block starts open. */
const OPEN_ALL_MAX = 14;

/** `name: type` laid out (the type alone when there's no name). */
export function typeView(name: string | undefined, type: string | undefined): HTMLElement {
  const root = Object.assign(document.createElement("div"), { className: "pv-code pv-tv" });
  const row = Object.assign(document.createElement("div"), { className: "pv-tv__member" });
  root.append(row);
  if (name) row.append(span("pv-tv__name pv-tv__name--head", name));
  if (!type || type === name) return root;
  const members = (type.match(/;/g) ?? []).length;
  const ctx: Ctx = { depth: 0, foldFrom: members <= OPEN_ALL_MAX ? Number.POSITIVE_INFINITY : 1 };
  if (name) row.append(span("pv-tok--punct", ":"), document.createTextNode(" "));
  renderTypeInto(row, parseType(type), ctx, "");
  return root;
}
