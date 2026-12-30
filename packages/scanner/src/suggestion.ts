import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

/*
 * What you would probably write next, offered in the empty message box (IDE-90). Claude Code says it by
 * itself after an answer (`promptSuggestions`); Codex and Gemini are asked aside, in a session of its own
 * that the conversation never sees (codexQuery.ts, geminiQuery.ts). It comes a moment after the answer, so
 * the turn ends without it and the page asks for it (POST /api/agent/suggestion).
 */

/** How long a suggestion may take after the answer. */
export const SUGGEST_MS = 15_000;
const LONGEST = 200;

/** Asked of an assistant that has no suggestions of its own. */
export const SUGGEST_PROMPT = `Predict the user's next message in this conversation: what they would most naturally type now, not what you think they should do.
Look at what they asked for and what is left of it: the step they named and that isn't done yet, the answer to your question, or the obvious follow-up ("run the tests", "commit this").
Write only that message, in the user's language and style, 2 to 12 words, without quotes or explanation. Don't praise, don't ask a question of your own, and don't use any tool.
If nothing obvious comes next, write only NONE.`;

/** A suggestion as the box can show it (one line), or none. */
export function cleanSuggestion(said: string | undefined): string | undefined {
  const lines = (said ?? "").trim().split("\n").filter((l) => l.trim());
  if (lines.length !== 1) return undefined;
  const text = lines[0]!.trim().replace(/^(["'`“])(.*)["'`”]$/, "$2").trim();
  return !text || text.length > LONGEST || /^\W*none\W*$/i.test(text) ? undefined : text;
}

interface Coming {
  text: Promise<string | undefined>;
  stop: () => void;
}
/** Those on their way or not asked for yet, by the thread they are for. */
const coming = new Map<string, Coming>();

/** The rest of a turn that has answered: read on for its suggestion, apart from the turn. */
export function awaitSuggestion(key: string, rest: AsyncIterator<SDKMessage>, abort: AbortController, ms = SUGGEST_MS) {
  dropSuggestion(key);
  const timer = setTimeout(() => abort.abort(), ms);
  const read = async () => {
    let found: string | undefined;
    try {
      for (let r = await rest.next(); !r.done; r = await rest.next()) if (r.value.type === "prompt_suggestion") found = cleanSuggestion(r.value.suggestion);
    } catch {
      /* stopped, or the assistant couldn't: nothing is suggested */
    } finally {
      clearTimeout(timer);
    }
    return found;
  };
  coming.set(key, { text: read(), stop: () => abort.abort() });
}

/** A thread's suggestion, once: waits while it's on its way. */
export async function takeSuggestion(key: string): Promise<string | undefined> {
  const c = coming.get(key);
  if (!c) return undefined;
  const text = await c.text;
  if (coming.get(key) !== c) return undefined;
  coming.delete(key);
  return text;
}

/** The next message is on its way, or the app quits (no key: every one): what was coming is no longer wanted. */
export function dropSuggestion(key?: string) {
  for (const [k, c] of key === undefined ? [...coming] : [...coming].filter(([k]) => k === key)) {
    coming.delete(k);
    c.stop();
  }
}
