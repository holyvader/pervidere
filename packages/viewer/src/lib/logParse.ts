/*
 * A run's output read as events (the Scripts output's structured view, design A of
 * "Script output formatting"; the Debug console's string logs too): structured JSON log lines
 * (ECS, pino, bunyan, winston), V8 stack traces with their code frames, Next.js request logs with
 * their fetches, `[browser]`-forwarded errors and repeats. A line nothing recognises stays a text
 * event, so nothing is ever hidden. Pure: no React, no store.
 */

export type LogLevel = "error" | "warn" | "info" | "debug";

/** One frame of a stack: `fn` may be empty; `file` undefined for `native` / `<anonymous>`. */
export interface StackFrame {
  fn: string;
  file?: string;
  line?: number;
  col?: number;
  /** Node's own (`node:`), a dependency's (node_modules) or no file: folded in the view. */
  internal: boolean;
  /** The project's own source (not a bundle chunk, not a dependency): bold in the view. */
  app: boolean;
}

export interface CodeFrameLine {
  n: number;
  text: string;
  /** The failing line (`>`). */
  mark: boolean;
}

export interface CodeFrame {
  lines: CodeFrameLine[];
  /** The caret's column under the marked line (0-based, in its text), when shown. */
  caret?: number;
}

export interface RequestChild {
  method: string;
  url: string;
  status: number;
  ms: number;
  /** `cache hit`, `cache skip`, … and the skip's reason when printed under it. */
  cache?: string;
  reason?: string;
}

interface Base {
  /** The lines it was read from, as printed (Copy raw, the filter, repeats). */
  raw: string;
  level: LogLevel;
  /** Times it came in a row (Group repeats); 1 when alone. */
  count: number;
}

export interface TextEvent extends Base {
  kind: "text";
}
export interface JsonEvent extends Base {
  kind: "json";
  time?: string;
  message: string;
  errorType?: string;
  errorMessage?: string;
  frames: StackFrame[];
  /** Every other field, flattened to dotted keys, in order. */
  fields: [string, string | number | boolean | null][];
  /** The parsed line, for Show as JSON / Copy as JSON. */
  json: unknown;
}
export interface ErrorEvent extends Base {
  kind: "error";
  /** `[browser]`: logged in the page, forwarded by the dev server. */
  browser: boolean;
  errorType?: string;
  message: string;
  frames: StackFrame[];
  codeFrame?: CodeFrame;
  /** Where it was reported (Next appends ` (file:line:col)` to the block). */
  reportedAt?: { file: string; line: number; col?: number };
}
export interface RequestEvent extends Base {
  kind: "request";
  method: string;
  path: string;
  status: number;
  ms: number;
  /** `next.js: 43ms, proxy.ts: 626ms, application-code: 566ms` as pairs. */
  timing: { label: string; ms: number }[];
  children: RequestChild[];
}
export type LogEvent = TextEvent | JsonEvent | ErrorEvent | RequestEvent;

const PINO_LEVELS: Record<number, LogLevel> = { 10: "debug", 20: "debug", 30: "info", 40: "warn", 50: "error", 60: "error" };
const LEVEL_WORDS: Record<string, LogLevel> = { trace: "debug", debug: "debug", verbose: "debug", info: "info", notice: "info", log: "info", warn: "warn", warning: "warn", error: "error", err: "error", fatal: "error", critical: "error", crit: "error", alert: "error", emerg: "error", panic: "error" };

const FRAME_RE = /^\s*at (?:(.*?) \((.*)\)|(.*))$/;
const LOC_RE = /^(.*?):(\d+)(?::(\d+))?$/;
const CODE_LINE_RE = /^\s*(>)?\s*(\d+) \| ?(.*)$/;
const CARET_RE = /^\s*\| ?(\s*)\^/;
const HEADER_RE = /^(?:Uncaught |⨯ |Error: \[[^\]]+\] )?([A-Z][\w$]*(?:Error|Exception|Warning|Rejection))(?: \[[^\]]*\])?:\s?(.*)$/;
const REQUEST_RE = /^\s*(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (\S+) (\d{3}) in (\d+(?:\.\d+)?)(ms|s)(?: \((.*)\))?\s*$/;
const CHILD_RE = /^\s*│\s(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (\S+) (\d{3}) in (\d+(?:\.\d+)?)(ms|s)(?: \((.*)\))?\s*$/;
const CHILD_REASON_RE = /^\s*│\s*│\s*(?:Cache skipped reason: )?\((.*)\)\s*$/;
const TRAILING_SITE_RE = /\s\(((?:\.{0,2}\/)?[^\s()][^()]*?):(\d+):(\d+)\)\s*$/;
const WEBPACK_RE = /^(?:webpack-internal:\/\/\/(?:\([\w-]+\)\/)?|file:\/\/)/;

/** A frame's `file:line:col` part as a frame (`native`, `<anonymous>`: no file). */
function frameOf(fn: string, loc: string): StackFrame {
  const m = LOC_RE.exec(loc.trim());
  if (!m || !m[1] || m[1] === "<anonymous>" || m[1] === "native") return { fn, internal: !fn || loc === "native", app: false };
  const file = m[1].replace(WEBPACK_RE, "").replace(/^\.\//, "");
  const internal = file.startsWith("node:") || /(^|\/)node_modules\//.test(file) || file.startsWith("internal/");
  const bundled = /(^|\/)\.next\/|(^|\/)dist\/|(^|\/)build\/|\/chunks\//.test(file);
  return { fn, file, line: Number(m[2]), ...(m[3] ? { col: Number(m[3]) } : {}), internal, app: !internal && !bundled };
}

/** A V8 `    at fn (file:1:2)` line as a frame, or undefined. */
export function parseFrame(line: string): StackFrame | undefined {
  const m = FRAME_RE.exec(line);
  if (!m) return undefined;
  if (m[2] !== undefined) return frameOf(m[1] ?? "", m[2]);
  const rest = m[3]!.trim();
  // `at file:1:2` (no function), or `at async fn` with nothing else
  return LOC_RE.test(rest) ? frameOf("", rest) : { fn: rest, internal: false, app: false };
}

/** A stack's text (`Type: message\n    at …`) as its header and frames. */
export function parseStack(text: string): { header: string; frames: StackFrame[] } {
  const lines = text.split("\n");
  const frames: StackFrame[] = [];
  const head: string[] = [];
  for (const l of lines) {
    const f = /^\s*at /.test(l) ? parseFrame(l) : undefined;
    if (f) frames.push(f);
    else if (!frames.length) head.push(l);
  }
  return { header: head.join("\n").trim(), frames };
}

const levelOf = (v: unknown): LogLevel | undefined => (typeof v === "number" ? PINO_LEVELS[Math.round(v / 10) * 10] : typeof v === "string" ? LEVEL_WORDS[v.toLowerCase()] : undefined);

function timeOf(v: unknown): string | undefined {
  const d = typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v) : typeof v === "string" && /^\d{4}-\d\d-\d\d/.test(v) ? new Date(v) : undefined;
  if (!d || Number.isNaN(d.getTime())) return undefined;
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function flatten(obj: Record<string, unknown>, prefix: string, out: [string, string | number | boolean | null][]) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v as Record<string, unknown>, key, out);
    else if (Array.isArray(v)) out.push([key, JSON.stringify(v)]);
    else out.push([key, v === undefined ? null : (v as string | number | boolean | null)]);
  }
}

/** A structured log line (one JSON object with a level or a message) as an event, or undefined. */
export function parseJsonLine(line: string): JsonEvent | undefined {
  const t = line.trim();
  if (!t.startsWith("{") || !t.endsWith("}")) return undefined;
  let json: Record<string, unknown>;
  try {
    const v = JSON.parse(t) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
    json = v as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const take = (...keys: string[]) => {
    for (const k of keys) if (k in json) return { k, v: json[k] };
    return undefined;
  };
  const lvl = take("log.level", "level", "severity", "lvl", "loglevel");
  const msg = take("message", "msg", "@message");
  if (!lvl && !msg) return undefined;
  const time = take("@timestamp", "time", "timestamp", "ts");
  const err = (json.error ?? json.err) as Record<string, unknown> | string | undefined;
  const skip = new Set([lvl?.k, msg?.k, time?.k, "error", "err"].filter(Boolean) as string[]);
  const fields: [string, string | number | boolean | null][] = [];
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(json)) if (!skip.has(k)) rest[k] = v;
  flatten(rest, "", fields);
  let errorType: string | undefined;
  let errorMessage: string | undefined;
  let frames: StackFrame[] = [];
  if (err && typeof err === "object") {
    errorType = typeof err.type === "string" ? err.type : typeof err.name === "string" ? err.name : undefined;
    errorMessage = typeof err.message === "string" ? err.message : undefined;
    const stack = [err.stack_trace, err.stack, err.stacktrace].find((s) => typeof s === "string") as string | undefined;
    if (stack) frames = parseStack(stack).frames;
    // the error's other keys (code, cause…) as fields
    const more: [string, string | number | boolean | null][] = [];
    const { type: _t, name: _n, message: _m, stack_trace: _s1, stack: _s2, stacktrace: _s3, ...others } = err;
    flatten(others, json.error ? "error" : "err", more);
    fields.push(...more);
  } else if (typeof err === "string") errorMessage = err;
  const level = levelOf(lvl?.v) ?? (errorType || errorMessage ? "error" : "info");
  return {
    kind: "json",
    raw: line,
    level,
    count: 1,
    ...(timeOf(time?.v) ? { time: timeOf(time?.v)! } : {}),
    message: typeof msg?.v === "string" ? msg.v : msg ? JSON.stringify(msg.v) : "",
    ...(errorType ? { errorType } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    frames,
    fields,
    json,
  };
}

const msOf = (n: string, unit: string) => (unit === "s" ? Number(n) * 1000 : Number(n));

/** `next.js: 43ms, proxy.ts: 626ms` as pairs (other words, like `cache hit`, are left out). */
function timingOf(s: string | undefined): { label: string; ms: number }[] {
  if (!s) return [];
  return [...s.matchAll(/([\w.-]+): (\d+(?:\.\d+)?)(ms|s)/g)].map((m) => ({ label: m[1]!, ms: msOf(m[2]!, m[3]!) }));
}

/** A plain line's level from its own marks (Next's ⨯ / ⚠, `Error:`, `warn`). */
function textLevel(line: string): LogLevel {
  const t = line.trimStart();
  if (/^(?:⨯|✖|×|\[error\]|error\b|ERR!|Error:|\w*Error:)/i.test(t)) return "error";
  if (/^(?:⚠|\[warn(?:ing)?\]|warn(?:ing)?\b)/i.test(t)) return "warn";
  return "info";
}

/** One error block: its header, frames, code frame and where it was reported. */
function errorOf(lines: string[]): ErrorEvent {
  let header = lines[0] ?? "";
  const browser = /^\s*\[browser\]\s?/.test(header);
  if (browser) header = header.replace(/^\s*\[browser\]\s?/, "");
  const h = HEADER_RE.exec(header.trim());
  const frames: StackFrame[] = [];
  const code: CodeFrameLine[] = [];
  let caret: number | undefined;
  let reportedAt: ErrorEvent["reportedAt"];
  const last = lines.length - 1;
  // a stack with no header line (it starts at a frame)
  const headFrame = /^\s*at /.test(header) ? parseFrame(header) : undefined;
  if (headFrame) frames.push(headFrame);
  lines.forEach((l, i) => {
    if (i === 0) return;
    let text = l;
    if (i === last) {
      const site = TRAILING_SITE_RE.exec(text);
      if (site && !/^\s*at /.test(text)) {
        reportedAt = { file: site[1]!.replace(WEBPACK_RE, "").replace(/^\.\//, ""), line: Number(site[2]), col: Number(site[3]) };
        text = text.slice(0, site.index);
      }
    }
    const f = /^\s*at /.test(text) ? parseFrame(text) : undefined;
    if (f) return void frames.push(f);
    const c = CODE_LINE_RE.exec(text);
    if (c) return void code.push({ n: Number(c[2]), text: c[3] ?? "", mark: !!c[1] });
    const k = CARET_RE.exec(text);
    if (k) caret = k[1]!.length;
  });
  const level: LogLevel = h?.[1]?.endsWith("Warning") ? "warn" : "error";
  return {
    kind: "error",
    raw: lines.join("\n"),
    level,
    count: 1,
    browser,
    ...(h ? { errorType: h[1]! } : {}),
    message: h ? h[2]! : headFrame ? "Stack trace" : header.trim(),
    frames,
    ...(code.length ? { codeFrame: { lines: code, ...(caret !== undefined ? { caret } : {}) } } : {}),
    ...(reportedAt ? { reportedAt } : {}),
  };
}

/** What makes two events the same for Group repeats: kind, message and first frame. */
export function signature(e: LogEvent): string {
  if (e.kind === "text") return `t|${e.raw}`;
  if (e.kind === "request") return `r|${e.raw}`;
  const f = e.frames[0];
  const where = f ? `${f.file}:${f.line}` : "";
  return e.kind === "json" ? `j|${e.level}|${e.message}|${e.errorType ?? ""}|${e.errorMessage ?? ""}|${where}` : `e|${e.browser}|${e.errorType ?? ""}|${e.message}|${where}`;
}

/**
 * A run's output as events, in order. A trailing line without its newline is read as it is (more
 * may come: the next parse reads it again). `group`: an event the same as the one before it
 * (blank lines between ignored) becomes that one's count.
 */
export function parseLog(text: string, opts: { group?: boolean } = {}): LogEvent[] {
  const lines = text.split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const out: LogEvent[] = [];
  const push = (e: LogEvent) => {
    if (opts.group) {
      const prev = out[out.length - 1];
      if (prev && signature(prev) === signature(e)) {
        prev.count++;
        return;
      }
    }
    out.push(e);
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    // a blank line: dropped when grouping (it separates repeats), else kept as text
    if (!line.trim()) {
      if (!opts.group) out.push({ kind: "text", raw: line, level: "info", count: 1 });
      i++;
      continue;
    }
    const json = parseJsonLine(line);
    if (json) {
      push(json);
      i++;
      continue;
    }
    const req = REQUEST_RE.exec(line);
    if (req) {
      const children: RequestChild[] = [];
      const raw = [line];
      let j = i + 1;
      for (; j < lines.length; j++) {
        const c = CHILD_RE.exec(lines[j]!);
        if (c) {
          const extra = c[6] ?? "";
          children.push({ method: c[1]!, url: c[2]!, status: Number(c[3]), ms: msOf(c[4]!, c[5]!), ...(extra ? { cache: extra } : {}) });
          raw.push(lines[j]!);
          continue;
        }
        const r = CHILD_REASON_RE.exec(lines[j]!);
        if (r && children.length) {
          children[children.length - 1]!.reason = r[1]!;
          raw.push(lines[j]!);
          continue;
        }
        break;
      }
      const status = Number(req[3]);
      push({ kind: "request", raw: raw.join("\n"), level: status >= 500 ? "error" : status >= 400 ? "warn" : "info", count: 1, method: req[1]!, path: req[2]!, status, ms: msOf(req[4]!, req[5]!), timing: timingOf(req[6]), children });
      i = j;
      continue;
    }
    // an error block: this line, then `at` frames (and a code frame, Next's site) right after it
    if (i + 1 < lines.length && /^\s*at /.test(lines[i + 1]!) && parseFrame(lines[i + 1]!)) {
      const block = [line];
      let j = i + 1;
      for (; j < lines.length; j++) {
        const l = lines[j]!;
        if ((/^\s*at /.test(l) && parseFrame(l)) || CODE_LINE_RE.test(l) || CARET_RE.test(l)) block.push(l);
        else break;
      }
      push(errorOf(block));
      i = j;
      continue;
    }
    push({ kind: "text", raw: line, level: textLevel(line), count: 1 });
    i++;
  }
  return out;
}

/** Secrets in a URL's query (`key=`, `token=`…) as •••, on screen only (Copy keeps the text). */
export function maskSecrets(text: string): string {
  return text.replace(/([?&](?:key|api[_-]?key|token|access[_-]?token|id[_-]?token|refresh[_-]?token|secret|client[_-]?secret|password|pass|sig|signature)=)[^&\s#"')]+/gi, "$1•••");
}

/** A path for a frame's link text: bundle chunks and long absolute paths shortened to …/file. */
export function shortPath(file: string, root?: string): string {
  const r = root?.replace(/\/$/, "");
  if (r && file.startsWith(`${r}/`)) file = file.slice(r.length + 1);
  const parts = file.split("/");
  if (/(^|\/)\.next\//.test(file) || (file.startsWith("/") && parts.length > 4)) return `…/${parts.pop()}`;
  // a deep source path: its last two parts (the whole path is the link's title)
  return parts.length > 3 && file.length > 40 ? `…/${parts.slice(-2).join("/")}` : file;
}

/** Counts for the filter chips. */
export function logCounts(events: LogEvent[]): { errors: number; warnings: number; requests: number; browser: number } {
  let errors = 0;
  let warnings = 0;
  let requests = 0;
  let browser = 0;
  for (const e of events) {
    if (e.kind === "request") requests += e.count;
    else if (e.level === "error") errors += e.count;
    else if (e.level === "warn") warnings += e.count;
    if (e.kind === "error" && e.browser) browser += e.count;
  }
  return { errors, warnings, requests, browser };
}

export type LogKindFilter = "all" | "errors" | "warnings" | "requests" | "browser";

/** A field's value as text (null shown as `null`). */
export const fieldText = (v: string | number | boolean | null) => (v === null ? "null" : String(v));

/**
 * The events a filter keeps. `query`: words that must all be in the event's text; `key:value` keeps
 * events whose field (a JSON key ending in `key`), or a request's status (`status:5xx`, `status:503`)
 * matches; `-word` leaves out events holding the word. `kind` keeps only that chip's events.
 */
export function filterEvents(events: LogEvent[], query: string, kind: LogKindFilter, hidden?: ReadonlySet<string>): LogEvent[] {
  const terms = query.trim().split(/\s+/).filter(Boolean);
  return events.filter((e) => {
    if (hidden?.has(signature(e))) return false;
    if (kind === "errors" && !(e.kind !== "request" && e.level === "error")) return false;
    if (kind === "warnings" && !(e.kind !== "request" && e.level === "warn")) return false;
    if (kind === "requests" && e.kind !== "request") return false;
    if (kind === "browser" && !(e.kind === "error" && e.browser)) return false;
    const low = e.raw.toLowerCase();
    return terms.every((t) => {
      const neg = t.startsWith("-") && t.length > 1;
      const term = neg ? t.slice(1) : t;
      const kv = /^([\w.@-]+):(.+)$/.exec(term);
      let hit: boolean;
      if (kv && kv[1]!.toLowerCase() === "status" && /^[1-5](?:\d\d|xx)$/i.test(kv[2]!)) {
        const want = kv[2]!.toLowerCase();
        const ok = (s: number) => (want.endsWith("xx") ? String(s)[0] === want[0] : String(s) === want);
        hit = e.kind === "request" ? ok(e.status) || e.children.some((c) => ok(c.status)) : false;
      } else if (kv && e.kind === "json") {
        const k = kv[1]!.toLowerCase();
        const v = kv[2]!.toLowerCase();
        hit = e.fields.some(([fk, fv]) => (fk.toLowerCase() === k || fk.toLowerCase().endsWith(`.${k}`) || fk.toLowerCase().startsWith(`${k}.`)) && fieldText(fv).toLowerCase() === v) || (k === "level" && e.level === v);
      } else hit = low.includes(term.toLowerCase());
      return neg ? !hit : hit;
    });
  });
}

/** The first frame worth opening: the project's own source first, then any with a file that isn't internal. */
export function firstAppFrame(frames: StackFrame[]): StackFrame | undefined {
  return frames.find((f) => f.app && f.file) ?? frames.find((f) => !f.internal && f.file);
}

/** The text of an event for Copy message. */
export function eventMessage(e: LogEvent): string {
  if (e.kind === "text") return e.raw;
  if (e.kind === "request") return `${e.method} ${e.path} ${e.status} in ${e.ms}ms`;
  if (e.kind === "json") return [e.message, e.errorType && e.errorMessage ? `${e.errorType}: ${e.errorMessage}` : e.errorMessage].filter(Boolean).join("\n");
  return e.errorType ? `${e.errorType}: ${e.message}` : e.message;
}

/** The stack as text for Copy stack (frames as V8 prints them). */
export function eventStack(e: LogEvent): string {
  if (e.kind !== "json" && e.kind !== "error") return "";
  return e.frames.map((f) => `    at ${f.fn ? `${f.fn} (` : ""}${f.file ? `${f.file}:${f.line}${f.col ? `:${f.col}` : ""}` : "<anonymous>"}${f.fn ? ")" : ""}`).join("\n");
}

/** Row chips for a JSON event: fields naming who/where (tenant, service, module…), at most 2. */
export function rowFields(e: JsonEvent): [string, string | number | boolean | null][] {
  return e.fields.filter(([k, v]) => v !== null && /(^|\.)(tenant|service|module|context|component|logger|name)(\.(id|name))?$/i.test(k) && !/^(host|process|ecs)\./.test(k)).slice(0, 2);
}

/** Keys for a list's events: the signature's start and its occurrence, so a kept-open row stays open as output grows. */
export function eventKeys(events: LogEvent[]): string[] {
  const seen = new Map<string, number>();
  return events.map((e) => {
    const base = `${e.kind}:${e.raw.slice(0, 160)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base}#${n}`;
  });
}
