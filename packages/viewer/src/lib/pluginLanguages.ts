import { LanguageSupport, StreamLanguage, type StreamParser, type StringStream } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { useSyncExternalStore } from "react";

/*
 * Languages from plugins: a declarative grammar (named states of regex rules, the shape of
 * CodeMirror's simple mode) checked by `validateGrammar` and run by our own small stream parser,
 * so every safety rule sits in one place (A10, A11): rules are compiled by us, tokens are one of
 * the nine editor tokens, zero-width loops and thrown errors can't break a parse, a line is read up
 * to 2,000 characters, and a grammar that turns out slow is switched off (`failed`).
 * The registry (`byExtension`, `version`) is what codeHighlight, codeFiles and the settings read.
 * No store import here (A3): codeHighlight.ts imports this file.
 */

export const TOKENS = ["keyword", "type", "function", "variable", "property", "string", "number", "punct", "comment"] as const;
export type GrammarToken = (typeof TOKENS)[number];

export const GRAMMAR_CAPS = { states: 30, rules: 300, regex: 300, lineChars: 2000, callMs: 100, lineMs: 250 } as const;
const STATE_RE = /^[a-z][A-Za-z0-9_]{0,31}$/;

export interface Rule {
  re: RegExp;
  token: GrammarToken | null;
  sol?: boolean;
  next?: string;
  push?: string;
  pop?: boolean;
}
export interface Grammar {
  states: Record<string, Rule[]>;
  comments?: { line?: string; block?: { open: string; close: string } };
  closeBrackets?: string[];
}

/**
 * A regex that could backtrack badly (A11a), or undefined: backreferences, lookbehind, or a
 * repeated group whose body repeats too (star height > 1; an optional `?` group adds none).
 */
export function regexRisk(src: string): string | undefined {
  const stack: { q: boolean }[] = [{ q: false }];
  let i = 0;
  /** The length of a quantifier at j (0: none), and whether it repeats (not a bare `?`). */
  const quant = (j: number): { len: number; repeats: boolean } => {
    const c = src[j];
    if (c === "+" || c === "*") return { len: 1, repeats: true };
    if (c === "?") return { len: 1, repeats: false };
    if (c === "{") {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(src.slice(j));
      if (m) return { len: m[0].length, repeats: m[2] !== undefined ? m[3] !== "1" && m[3] !== "0" : Number(m[1]) > 1 };
    }
    return { len: 0, repeats: false };
  };
  /** After an atom ending before `j`: a quantifier marks the enclosing group; a repeated group with a quantified body is refused. */
  const after = (j: number, group?: { q: boolean }): number | string => {
    const q = quant(j);
    if (!q.len) return j;
    if (group?.q && q.repeats) return "a repeated group that repeats inside (nested quantifiers)";
    stack[stack.length - 1]!.q = true;
    let k = j + q.len;
    if (src[k] === "?") k++;
    return k;
  };
  while (i < src.length) {
    const c = src[i]!;
    let next: number | string;
    if (c === "\\") {
      const n = src[i + 1];
      if (n && /[1-9]/.test(n)) return "a backreference";
      if (n === "k" && src[i + 2] === "<") return "a backreference";
      next = after(i + 2);
    } else if (c === "[") {
      let j = i + 1;
      if (src[j] === "^") j++;
      if (src[j] === "]") j++;
      while (j < src.length && src[j] !== "]") j += src[j] === "\\" ? 2 : 1;
      next = after(j + 1);
    } else if (c === "(") {
      if (src.startsWith("(?<=", i) || src.startsWith("(?<!", i)) return "a lookbehind";
      stack.push({ q: false });
      next = src[i + 1] === "?" ? (src[i + 2] === "<" ? src.indexOf(">", i) + 1 : i + 3) : i + 1;
    } else if (c === ")") {
      const g = stack.length > 1 ? stack.pop()! : { q: false };
      if (g.q) stack[stack.length - 1]!.q = true;
      next = after(i + 1, g);
    } else next = after(i + 1);
    if (typeof next === "string") return next;
    i = next;
  }
  return undefined;
}

/** A grammar file's JSON, checked (A10, A11, F5 caps) and compiled; or every reason it isn't one. */
export function validateGrammar(v: unknown): { grammar?: Grammar; errors: string[] } {
  const errors: string[] = [];
  if (!v || typeof v !== "object" || Array.isArray(v)) return { errors: ["The grammar isn't an object"] };
  const o = v as Record<string, unknown>;
  const raw = o.states;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { errors: ['The grammar needs "states"'] };
  const names = Object.keys(raw);
  if (!names.includes("start")) errors.push('A "start" state is required');
  if (names.length > GRAMMAR_CAPS.states) errors.push(`At most ${GRAMMAR_CAPS.states} states`);
  for (const n of names) if (!STATE_RE.test(n) || n === "languageData") errors.push(`The state name "${n.slice(0, 40)}" isn't allowed`);
  const flags = o.ignoreCase === true ? "i" : "";
  const states: Record<string, Rule[]> = Object.create(null);
  let count = 0;
  for (const n of names.slice(0, GRAMMAR_CAPS.states)) {
    const rules = (raw as Record<string, unknown>)[n];
    if (!Array.isArray(rules)) {
      errors.push(`State ${n} must be a list of rules`);
      continue;
    }
    count += rules.length;
    states[n] = [];
    rules.forEach((r: Record<string, unknown>, i) => {
      const at = `${n}[${i}]`;
      if (!r || typeof r !== "object") return void errors.push(`${at} isn't a rule`);
      const src = r.regex;
      if (typeof src !== "string" || !src) return void errors.push(`${at}: regex is required`);
      if (src.length > GRAMMAR_CAPS.regex) return void errors.push(`${at}: regex longer than ${GRAMMAR_CAPS.regex} characters`);
      let re: RegExp;
      try {
        new RegExp(src, flags);
        re = new RegExp(`^(?:${src})`, flags);
      } catch {
        return void errors.push(`${at}: the regex doesn't compile`);
      }
      if (re.test("")) return void errors.push(`${at}: the regex matches the empty string`);
      const risk = regexRisk(src);
      if (risk) return void errors.push(`${at}: the regex could be slow (${risk})`);
      if (r.token !== null && r.token !== undefined && !TOKENS.includes(r.token as GrammarToken)) return void errors.push(`${at}: unknown token ${JSON.stringify(r.token).slice(0, 30)}`);
      for (const k of ["next", "push"] as const) if (r[k] !== undefined && (typeof r[k] !== "string" || !names.includes(r[k] as string))) return void errors.push(`${at}: ${k} names no state`);
      states[n]!.push({ re, token: (r.token as GrammarToken | undefined) ?? null, ...(r.sol === true ? { sol: true } : {}), ...(typeof r.next === "string" ? { next: r.next } : {}), ...(typeof r.push === "string" ? { push: r.push } : {}), ...(r.pop === true ? { pop: true } : {}) });
    });
  }
  if (count > GRAMMAR_CAPS.rules) errors.push(`At most ${GRAMMAR_CAPS.rules} rules`);
  const g: Grammar = { states };
  const c = o.comments as { line?: unknown; block?: unknown } | undefined;
  if (c !== undefined) {
    if (!c || typeof c !== "object") errors.push("comments must be an object");
    else {
      if (c.line !== undefined && (typeof c.line !== "string" || !c.line || c.line.length > 10)) errors.push("comments.line must be up to 10 characters");
      const b = c.block;
      if (b !== undefined && (!Array.isArray(b) || b.length !== 2 || !b.every((x) => typeof x === "string" && x && x.length <= 10))) errors.push('comments.block must be ["open", "close"]');
      g.comments = { ...(typeof c.line === "string" ? { line: c.line } : {}), ...(Array.isArray(b) && b.length === 2 ? { block: { open: String(b[0]), close: String(b[1]) } } : {}) };
    }
  }
  if (o.closeBrackets !== undefined) {
    if (!Array.isArray(o.closeBrackets) || o.closeBrackets.length > 10 || !o.closeBrackets.every((x) => typeof x === "string" && x.length === 1)) errors.push("closeBrackets must be up to 10 single characters");
    else g.closeBrackets = o.closeBrackets as string[];
  }
  return errors.length ? { errors } : { grammar: g, errors };
}

interface ParseState {
  state: string;
  stack: string[];
  stall: number;
}

/**
 * The grammar as a stream parser, wrapped (A10, A11): a rule matches only within the line's first
 * 2,000 characters; three calls without progress step one character; a throw skips the line; a call
 * over 100 ms or a line over 250 ms calls `onSlow` once (the registry then drops the language).
 */
export function grammarParser(id: string, g: Grammar, onSlow: (why: string) => void = () => {}): StreamParser<ParseState> {
  let slow = false;
  let lineMs = 0;
  const step = (stream: StringStream, s: ParseState): GrammarToken | null => {
    if (stream.pos >= GRAMMAR_CAPS.lineChars) {
      stream.skipToEnd();
      return null;
    }
    const rest = stream.string.slice(stream.pos, GRAMMAR_CAPS.lineChars);
    for (const r of s.state in g.states ? g.states[s.state]! : g.states.start!) {
      if (r.sol && !stream.sol()) continue;
      const m = r.re.exec(rest);
      if (!m) continue;
      stream.pos += m[0].length;
      if (r.pop) s.state = s.stack.pop() ?? "start";
      else if (r.push) {
        if (s.stack.length < 32) s.stack.push(s.state);
        s.state = r.push;
      } else if (r.next) s.state = r.next;
      return r.token;
    }
    stream.next();
    return null;
  };
  return {
    name: id,
    startState: () => ({ state: "start", stack: [], stall: 0 }),
    copyState: (s) => ({ state: s.state, stack: [...s.stack], stall: s.stall }),
    token(stream, s) {
      if (slow) {
        stream.skipToEnd();
        return null;
      }
      if (stream.sol() && stream.pos === 0) lineMs = 0;
      const start = stream.pos;
      const t0 = performance.now();
      let tok: GrammarToken | null;
      try {
        tok = step(stream, s);
      } catch {
        stream.skipToEnd();
        tok = null;
      }
      const ms = performance.now() - t0;
      lineMs += ms;
      if (ms > GRAMMAR_CAPS.callMs || lineMs > GRAMMAR_CAPS.lineMs) {
        slow = true;
        onSlow("too slow");
      }
      if (stream.pos === start) {
        if (++s.stall >= 3) {
          s.stall = 0;
          stream.next();
          return null;
        }
      } else s.stall = 0;
      return tok;
    },
    languageData: {
      ...(g.comments ? { commentTokens: g.comments } : {}),
      ...(g.closeBrackets ? { closeBrackets: { brackets: g.closeBrackets } } : {}),
    },
    tokenTable: { keyword: t.keyword, type: t.typeName, function: t.function(t.variableName), variable: t.variableName, property: t.propertyName, string: t.string, number: t.number, punct: t.punctuation, comment: t.comment },
  };
}

// ── The registry ─────────────────────────────────────────────────────────────────────────────────

/** What a plugin declares, with its grammar checked. */
export interface LanguageInput {
  id: string;
  label: string;
  extensions: string[];
  grammar: Grammar;
  sample?: string;
  plugin: { id: string; name: string };
}
export interface PluginLanguage extends LanguageInput {
  support: LanguageSupport;
}

/** Extensions the built-in languages own (codeHighlight.ts). */
export const BUILT_IN_EXTENSIONS = [".ts", ".mts", ".cts", ".tsx", ".js", ".mjs", ".cjs", ".jsx", ".json", ".jsonc", ".css", ".scss", ".sass", ".less"];
const BUILT_IN_IDS = ["script", "json", "css", "scss", "less"];

/**
 * Who gets which extension (F5, A13), in plugin id order: an extension a built-in or an earlier
 * language owns, or a language id already taken, is refused with a warning.
 */
export function assignLanguages(inputs: readonly LanguageInput[]): { accepted: LanguageInput[]; warnings: { plugin: string; message: string }[] } {
  const owner = new Map<string, string>(BUILT_IN_EXTENSIONS.map((e) => [e, "a built-in language"]));
  const ids = new Set(BUILT_IN_IDS);
  const accepted: LanguageInput[] = [];
  const warnings: { plugin: string; message: string }[] = [];
  for (const l of inputs) {
    if (ids.has(l.id)) {
      warnings.push({ plugin: l.plugin.id, message: `The language id "${l.id}" is already registered: ${l.label} wasn't added` });
      continue;
    }
    const mine = l.extensions.filter((e) => {
      const o = owner.get(e);
      if (o) warnings.push({ plugin: l.plugin.id, message: `${e} already belongs to ${o}` });
      return !o;
    });
    if (!mine.length) continue;
    ids.add(l.id);
    for (const e of mine) owner.set(e, l.label);
    accepted.push({ ...l, extensions: mine });
  }
  return { accepted, warnings };
}

let list: PluginLanguage[] = [];
let byExtension = new Map<string, PluginLanguage>();
let version = 0;
const listeners = new Set<() => void>();
/** Set by lib/plugins.ts: a language switched off by the breaker (A11c). */
export const languageEvents: { failed: (lang: PluginLanguage, why: string) => void } = { failed: () => {} };

function publish(next: PluginLanguage[]) {
  list = next;
  byExtension = new Map(next.flatMap((l) => l.extensions.map((e) => [e, l] as const)));
  version++;
  for (const l of listeners) l();
}

/** Replaces the registered languages (already assigned): editors on screen are reconfigured by codeMirror.ts. */
export function setPluginLanguages(inputs: readonly LanguageInput[]) {
  const keep = new Map(list.map((l) => [l.id, l]));
  publish(
    inputs.map((l) => {
      const was = keep.get(l.id);
      if (was && was.grammar === l.grammar) return was;
      const lang: PluginLanguage = { ...l, support: undefined as unknown as LanguageSupport };
      lang.support = new LanguageSupport(StreamLanguage.define(grammarParser(l.id, l.grammar, (why) => dropLanguage(lang, why))));
      return lang;
    }),
  );
}

function dropLanguage(lang: PluginLanguage, why: string) {
  if (!list.includes(lang)) return;
  // after this parse: reconfiguring editors inside a parse would re-enter it
  setTimeout(() => {
    publish(list.filter((l) => l !== lang));
    languageEvents.failed(lang, why);
  }, 0);
}

const extOf = (file: string) => {
  const i = file.lastIndexOf(".");
  return i < 0 ? "" : file.slice(i).toLowerCase();
};
/** The plugin language that owns a file's extension. */
export const pluginLanguageFor = (file: string): PluginLanguage | undefined => byExtension.get(extOf(file));
export const pluginLanguages = (): readonly PluginLanguage[] => list;
export const languagesVersion = () => version;
export const onLanguagesChange = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
/** The registry's version, re-rendering when languages come or go (A17). */
export const useLanguagesVersion = () => useSyncExternalStore(onLanguagesChange, languagesVersion);
