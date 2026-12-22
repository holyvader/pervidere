import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentConversationRecord, AgentHistory } from "@pervidere/schema";

/*
 * The Claude panel's conversations, kept with each project: reopening it (or reloading the page)
 * brings its conversation back, and the ones before it stay readable in the panel's History. One
 * JSON file per project (named by a hash of its real path) in the app's data folder, next to the
 * snapshots: the server's, so it survives the desktop app's new origin each launch and isn't held to
 * a browser's storage quota.
 */

/** Past conversations kept per project (the oldest go first). */
export const HISTORY_KEPT = 50;
/** The most a project's history file may hold. */
export const HISTORY_MAX_BYTES = 16 * 1024 * 1024;

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** A project's file; another thread than Main: `<hash>-<thread>.json` (Main keeps the file it always had). */
export const historyFile = (dir: string, rootDir: string, thread = "main") => join(dir, `${createHash("sha1").update(real(rootDir)).digest("hex").slice(0, 20)}${thread === "main" ? "" : `-${thread}`}.json`);

const EMPTY: AgentHistory = { past: [] };

/** A project's conversations (none yet: an empty history). */
export function readHistory(dir: string, rootDir: string, thread?: string): AgentHistory {
  try {
    const data = JSON.parse(readFileSync(historyFile(dir, rootDir, thread), "utf8")) as { rootDir?: string } & AgentHistory;
    return { ...(data.current ? { current: data.current } : {}), past: Array.isArray(data.past) ? data.past : [] };
  } catch {
    return EMPTY;
  }
}

const isRecord = (r: unknown): r is AgentConversationRecord =>
  !!r && typeof r === "object" && typeof (r as AgentConversationRecord).id === "string" && typeof (r as AgentConversationRecord).startedAt === "string" && Array.isArray((r as AgentConversationRecord).items);

/** Checks what the page sends: the shape, at most HISTORY_KEPT past ones, within the size limit. */
export function parseHistory(body: unknown): AgentHistory | { error: string } {
  const b = (body && typeof body === "object" ? body : {}) as { current?: unknown; past?: unknown };
  if (b.current !== undefined && b.current !== null && !isRecord(b.current)) return { error: "current must be a conversation" };
  if (!Array.isArray(b.past) || !b.past.every(isRecord)) return { error: "past must be a list of conversations" };
  return { ...(b.current ? { current: b.current as AgentConversationRecord } : {}), past: (b.past as AgentConversationRecord[]).slice(0, HISTORY_KEPT) };
}

/** Saves a project's conversations (written whole, then renamed into place: never half a file). */
export function writeHistory(dir: string, rootDir: string, history: AgentHistory, thread?: string): void {
  const text = JSON.stringify({ rootDir: real(rootDir), ...history });
  if (text.length > HISTORY_MAX_BYTES) throw new Error("The conversation history is too large to keep");
  mkdirSync(dir, { recursive: true });
  const file = historyFile(dir, rootDir, thread);
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}
