import type { ElicitationRequest, PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import type { AgentAlways, AgentQuestion } from "@pervidere/schema";

/*
 * What an assistant asks the user, as the questions the viewer draws (AgentQuestion), and the answers
 * back in the asker's own shape: Claude's AskUserQuestion tool, and MCP servers' forms (elicitation).
 * The viewer answers with JSON: one entry a question (a list where several may be picked, "" for an
 * optional one left out), or `{"reply": "…"}` when the user typed a message instead of picking.
 */

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export type QuestionAnswers = { values: (string | string[])[] } | { reply: string };

/** The viewer's answer, read; undefined when it isn't one for these questions. */
export function parseAnswers(message: string | undefined, count: number): QuestionAnswers | undefined {
  if (!message) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(message);
  } catch {
    return undefined;
  }
  const reply = str(obj(v).reply).trim();
  if (reply) return { reply };
  if (!Array.isArray(v) || v.length !== count || !v.every((x) => typeof x === "string" || (Array.isArray(x) && x.every((y) => typeof y === "string")))) return undefined;
  return { values: v as (string | string[])[] };
}

const joined = (v: string | string[]) => (Array.isArray(v) ? v.join(", ") : v.trim());

// ── Claude's AskUserQuestion ────────────────────────────────────────────────────────────────────

/** Told to Claude, so that it asks with choices to press and not in its text. */
export const ASK_RULE =
  "When you need the user to decide something or to answer before you can go on, ask with the AskUserQuestion tool: Pervidere shows its options as choices to press, with room for the user's own answer. Don't write a list of options in your text and stop. Don't ask about what you can find out or what has an obvious default.";

/** What Claude is told when the user closes its questions without an answer. */
export const SKIPPED = "The user skipped these questions. Go on with your best judgement, say what you assumed, and don't ask them again.";

export function claudeQuestions(input: unknown): AgentQuestion[] {
  return list(obj(input).questions).map(obj).filter((q) => str(q.question)).map((q, i) => ({
    id: String(i),
    header: str(q.header),
    question: str(q.question),
    isSecret: false,
    // Claude Code always leaves room for another answer
    isOther: true,
    ...(q.multiSelect === true ? { multiSelect: true } : {}),
    options: list(q.options).map(obj).filter((o) => str(o.label)).map((o) => ({ label: str(o.label), description: str(o.description), ...(str(o.preview) ? { preview: str(o.preview) } : {}) })),
  }));
}

/** The tool's input with the answers in it (what "allow" sends back). */
export function claudeAnswers(input: Obj, questions: AgentQuestion[], a: QuestionAnswers): Obj {
  if ("reply" in a) return { ...input, answers: {}, response: a.reply };
  return { ...input, answers: Object.fromEntries(questions.map((q, i) => [q.question, joined(a.values[i]!)])) };
}

/** What was answered, a line a question: kept in the conversation. */
export const answersSaid = (a: QuestionAnswers): string[] => ("reply" in a ? [a.reply] : a.values.map(joined));

// ── MCP servers' forms ──────────────────────────────────────────────────────────────────────────

const YES = "Yes";
const NO = "No";
const INPUT: Record<string, AgentQuestion["input"]> = { email: "email", uri: "url", date: "date", "date-time": "datetime-local" };

/** A field's choices, whichever way the schema writes them: value, and the label shown. */
function choices(p: Obj): { value: string; label: string }[] {
  const titled = [...list(p.oneOf), ...list(p.anyOf)].map(obj).filter((o) => typeof o.const === "string");
  if (titled.length) return titled.map((o) => ({ value: str(o.const), label: str(o.title) || str(o.const) }));
  const names = list(p.enumNames);
  return list(p.enum).filter((v): v is string => typeof v === "string").map((value, i) => ({ value, label: str(names[i]) || value }));
}
const fieldsOf = (schema: unknown) => Object.entries(obj(obj(schema).properties)).map(([key, p]) => ({ key, p: obj(p) }));

/** A form's fields as questions (none: it only asks for a yes). */
export function formQuestions(schema: unknown): AgentQuestion[] {
  const required = new Set(list(obj(schema).required));
  return fieldsOf(schema).map(({ key, p }) => {
    const type = str(p.type);
    const multi = type === "array";
    const from = choices(multi ? obj(p.items) : p);
    const labelOf = (v: unknown) => from.find((c) => c.value === v)?.label;
    const title = str(p.title) || key;
    const about = str(p.description);
    const initial = multi ? list(p.default).map(labelOf).filter((x): x is string => !!x)
      : type === "boolean" ? (typeof p.default === "boolean" ? (p.default ? YES : NO) : undefined)
      : from.length ? labelOf(p.default)
      : typeof p.default === "string" || typeof p.default === "number" ? String(p.default) : undefined;
    const numeric = type === "number" || type === "integer";
    const min = num(numeric ? p.minimum : p.minLength);
    const max = num(numeric ? p.maximum : p.maxLength);
    return {
      id: key,
      header: about ? title : "",
      question: about || title,
      isSecret: false,
      isOther: false,
      ...(multi ? { multiSelect: true } : {}),
      ...(required.has(key) ? {} : { optional: true }),
      ...(numeric ? { input: type } : !from.length && type === "string" && INPUT[str(p.format)] ? { input: INPUT[str(p.format)] } : {}),
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(initial !== undefined && initial.length ? { initial } : {}),
      options: (type === "boolean" ? [YES, NO] : from.map((c) => c.label)).map((label) => ({ label, description: "" })),
    } as AgentQuestion;
  });
}

/** The answers as the form's content, each in its field's own type; fields left empty are left out. */
export function formContent(schema: unknown, values: (string | string[])[]): Record<string, string | number | boolean | string[]> {
  const out: Record<string, string | number | boolean | string[]> = {};
  fieldsOf(schema).forEach(({ key, p }, i) => {
    const v = values[i] ?? "";
    const type = str(p.type);
    if (type === "array") {
      const from = choices(obj(p.items));
      const picked = Array.isArray(v) ? v : v ? [v] : [];
      if (picked.length || list(obj(schema).required).includes(key)) out[key] = picked.map((l) => from.find((c) => c.label === l)?.value ?? l);
      return;
    }
    const text = joined(v);
    if (!text) return;
    if (type === "boolean") out[key] = text === YES;
    else if (type === "number" || type === "integer") {
      const n = Number(text);
      if (Number.isFinite(n)) out[key] = n;
    } else if (str(p.format) === "date-time" && !Number.isNaN(Date.parse(text))) out[key] = new Date(text).toISOString();
    else out[key] = choices(p).find((c) => c.label === text)?.value ?? text;
  });
  return out;
}

/** A page a server may send the user to: the web only. */
export function webPage(url: string | undefined): string | undefined {
  try {
    const u = new URL(url ?? "");
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** What an MCP server asks through its host: Claude Code's and Codex's requests both read as this. */
export type FormRequest = Pick<ElicitationRequest, "serverName" | "message" | "mode" | "url" | "requestedSchema">;
export type FormAnswer = { action: "accept" | "decline" | "cancel"; content?: Record<string, string | number | boolean | string[]> };

// ── "Always allow" ──────────────────────────────────────────────────────────────────────────────

/**
 * The rules Claude Code offers so it needn't ask again. Only ones that allow this kind of call: never a
 * change of mode (the mode is the panel's). The project's own (kept in .claude/settings.local.json) go
 * before ones that end with the turn.
 */
export function alwaysOf(suggestions: readonly PermissionUpdate[] | undefined): { offer: AgentAlways; updates: PermissionUpdate[] } | undefined {
  const allow = (suggestions ?? []).filter((s) => (s.type === "addRules" && s.behavior === "allow" && s.rules.length > 0) || (s.type === "addDirectories" && s.directories.length > 0));
  for (const [destination, scope] of [["localSettings", "project"], ["session", "turn"]] as const) {
    const updates = allow.filter((s) => s.destination === destination);
    if (!updates.length) continue;
    const rules = updates.flatMap((s) => (s.type === "addRules" ? s.rules.map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)) : s.type === "addDirectories" ? s.directories : []));
    return { offer: { scope, rules }, updates };
  }
  return undefined;
}
