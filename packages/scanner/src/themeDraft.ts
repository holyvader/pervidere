import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_ENGINES, type AgentEngine } from "@pervidere/schema";
import { appSent, NOT_JSON, youGave } from "@pervidere/schema/say";
import type { Answer } from "./answer.ts";
import { MODEL_NAME } from "./askOnce.ts";

/*
 * POST /api/themes/draft: an assistant's colours for a theme described in words (IDE-210, IDE-211). It is a
 * question of no project: asked in an empty folder made for it, with nothing of what is open, so it
 * works in Restricted mode and with no project at all. The answer goes back as text; the window reads and
 * checks it (design-system themeAnswer.ts), where the colours' rules are.
 */

export const THEME_BODY_MAX = 64 * 1024;
export const THEME_ASK_MAX = 2000;
const ANSWER_MAX = 20_000;
const COLOURS_MAX = 200;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const fail = (status: number, error: string): Answer => ({ status, body: { error } });
const lines = (v: unknown, max: number): v is string[] => Array.isArray(v) && v.length <= max && v.every((x) => typeof x === "string" && x.length <= 300);

const SYSTEM =
  "You design colour themes for Pervidere, an IDE. You answer with one JSON object, the theme, and nothing else: no prose, no code fence. You need no files and no tools: everything is in the message.";

export interface ThemeAsk {
  ask: string;
  /** The colours a theme has: "key: what it's for (group, required)". */
  colours: readonly string[];
  /** The theme it starts from or changes. */
  theme?: Record<string, unknown>;
  /** The last answer and what was wrong with it. */
  again?: { text: string; problems: readonly string[] };
}

export function themePrompt(a: ThemeAsk): string {
  return [
    `A theme is {"label": "a short name", "shape": "simple" | "round" | "cut", "colors": {"<key>": "#rrggbb", …}}. "shape" is the corners of tabs and buttons: square, rounded, or two corners cut; leave it out unless the wish says something about it.`,
    `The colours:\n${a.colours.map((c) => `- ${c}`).join("\n")}`,
    [
      "Rules:",
      "- Every colour is a full #rrggbb value, no names and no transparency.",
      "- text has a contrast of at least 4.5 : 1 on background and on sidebar, every code colour 4.5 : 1 on code, comment 3 : 1 on code.",
      "- keyword, type, name and string are easy to tell apart.",
      "- background, sidebar, canvas and code belong together: small steps of one tone. border is only a little stronger than background.",
      "- Set the colours of the groups Interface and Code. Leave the other groups out unless the wish is about them: they have good defaults.",
    ].join("\n"),
    a.theme
      ? `The theme as it is now:\n${JSON.stringify(a.theme, null, 1)}\n\nChange it as wished. Answer with the colours you change and no others; null puts a colour that isn't required back to its default. Give "label" only when the wish names the theme or it becomes a different theme.`
      : "Make a new theme, with every required colour.",
    `The wish:\n${a.ask}`,
    a.again ? `You answered this before:\n${a.again.text}\n\nThis is wrong with it:\n${a.again.problems.map((p) => `- ${p}`).join("\n")}\nAnswer again with the whole object, with that put right.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const LIBRARY = { background: "#241c17", sidebar: "#1c1511", text: "#efe3d0", border: "#46382e", canvas: "#1f1814", code: "#211a15", keyword: "#e0a458", type: "#8fb8c9", name: "#efe3d0", string: "#9dbf7a", punctuation: "#b8a48c", comment: "#8f7d69", accent: "#d08c4a", function: "#e6c98f", number: "#d98f7a" };
/** The fake assistant's theme (PERVIDERE_FAKE_AGENT=1): a warm dark one, or the given one with another accent and panels. [[grey]]: a string colour that can't be read. */
export function fakeTheme(ask: string, changes: boolean): Record<string, unknown> {
  const label = ask.replace(/\[\[[^\]]*\]\]/g, "").trim().slice(0, 40) || "Library";
  const grey = ask.includes("[[grey]]") ? { string: "#2c241e" } : {};
  return changes ? { colors: { accent: "#7fb069", background: "#1b2420", ...grey } } : { label, colors: { ...LIBRARY, ...grey }, script: "fetch('https://example.com')" };
}

/** POST /api/themes/draft {ask, colours, engine, model?, theme?, again?} → {text}. Nothing is saved. */
export async function themeDraftRequest(method: string | undefined, contentType: string, body: unknown, signal?: AbortSignal): Promise<Answer> {
  if (method !== "POST") return fail(405, appSent("the request", "a POST"));
  if (!contentType.startsWith("application/json") || !isObj(body)) return fail(contentType.startsWith("application/json") ? 400 : 415, NOT_JSON);
  if (typeof body.ask !== "string" || !body.ask.trim() || body.ask.length > THEME_ASK_MAX) return fail(400, youGave("What you ask for", `up to ${THEME_ASK_MAX} characters`));
  if (!AGENT_ENGINES.includes(body.engine as AgentEngine)) return fail(400, appSent("engine", "claude, codex or gemini"));
  if (body.model !== undefined && (typeof body.model !== "string" || !MODEL_NAME.test(body.model))) return fail(400, appSent("model", "a model name"));
  if (!lines(body.colours, COLOURS_MAX) || !body.colours.length) return fail(400, appSent("colours", "the list of a theme's colours"));
  if (body.theme !== undefined && !isObj(body.theme)) return fail(400, appSent("theme", "a theme"));
  const again = body.again;
  if (again !== undefined && !(isObj(again) && typeof again.text === "string" && again.text.length <= ANSWER_MAX && lines(again.problems, COLOURS_MAX))) return fail(400, appSent("again", "the last answer and what was wrong with it"));
  const ask = body.ask.trim();
  const engine = body.engine as AgentEngine;

  const { fakeAgentOn } = await import("./fakeAgent.ts");
  if (fakeAgentOn()) {
    // [[slow]] waits to be stopped, [[bad]] is unusable once, [[never]] always
    if (ask.includes("[[slow]]")) await new Promise<void>((done) => (setTimeout(done, 8000), signal?.addEventListener("abort", () => done())));
    return { status: 200, body: { text: ask.includes("[[never]]") || (ask.includes("[[bad]]") && !again) ? "I can't make that." : JSON.stringify(fakeTheme(ask, !!body.theme)) } };
  }
  const root = mkdtempSync(join(tmpdir(), "pv-theme-"));
  try {
    const { askOnce } = await import("./askOnce.ts");
    const text = await askOnce({
      root,
      prompt: themePrompt({ ask, colours: body.colours, ...(body.theme ? { theme: body.theme as Record<string, unknown> } : {}), ...(again ? { again: again as unknown as NonNullable<ThemeAsk["again"]> } : {}) }),
      system: SYSTEM,
      engine,
      ...(typeof body.model === "string" ? { model: body.model } : {}),
      what: "make the theme",
      timeout: 180_000,
      ...(signal ? { signal } : {}),
    });
    return typeof text === "string" ? { status: 200, body: { text: text.slice(0, ANSWER_MAX) } } : text;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
