import { isAbsolute } from "node:path";
import { appSent, NOT_JSON } from "@pervidere/schema/say";
import { answerEdit, openAssistant, pointAt } from "./assistantTerminal.ts";
import { clearTerminal, closeTerminal, MAX_INPUT, openTerminal, resizeTerminal, writeTerminal } from "./terminal.ts";

/** `/api/terminal/<op>`: the same answers from both servers. */
export async function terminalRequest(op: string, method: string | undefined, contentType: string, readBody: () => Promise<unknown>): Promise<{ status: number; body: object }> {
  if (!["open", "input", "resize", "clear", "close", "point", "answer"].includes(op)) return { status: 404, body: { error: "Not found" } };
  if (method !== "POST") return { status: 405, body: { error: "POST only" } };
  if (!contentType.startsWith("application/json")) return { status: 415, body: { error: NOT_JSON } };
  const b = ((await readBody().catch(() => undefined)) ?? {}) as Record<string, unknown>;
  const answer = (r: object) => ({ status: "error" in r ? 400 : 200, body: r });
  if (op === "open") {
    if (typeof b.project !== "string" || !isAbsolute(b.project)) return answer({ error: "project is required" });
    if (b.cwd !== undefined && (typeof b.cwd !== "string" || !isAbsolute(b.cwd))) return answer({ error: appSent("cwd", "a full path") });
    if (b.assistant !== undefined) return answer(await openAssistant({ project: b.project, assistant: b.assistant, cols: b.cols, rows: b.rows }));
    return answer(await openTerminal({ project: b.project, cwd: b.cwd as string | undefined, cols: b.cols, rows: b.rows }));
  }
  if (typeof b.id !== "string") return answer({ error: "id is required" });
  if (op === "input") return answer(typeof b.data === "string" && b.data.length <= MAX_INPUT ? writeTerminal(b.id, b.data) : { error: "data is required" });
  if (op === "resize") return answer(resizeTerminal(b.id, b.cols, b.rows));
  if (op === "point") return answer(pointAt(b.id, b.at));
  if (op === "answer") return answer(answerEdit(b.id, b.edit, b.text));
  if (op === "clear") return answer(clearTerminal(b.id));
  return answer(await closeTerminal(b.id, b.force === true));
}
