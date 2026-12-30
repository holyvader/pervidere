import { appSent } from "@pervidere/schema/say";
import { createHash } from "node:crypto";
import { atomicText } from "./projectAccess.ts";
import { lstatSync, mkdirSync, readFileSync, realpathSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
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
  if (b.current !== undefined && b.current !== null && !isRecord(b.current)) return { error: appSent("current", "a conversation") };
  if (!Array.isArray(b.past) || !b.past.every(isRecord)) return { error: appSent("past", "a list of conversations") };
  return { ...(b.current ? { current: b.current as AgentConversationRecord } : {}), past: (b.past as AgentConversationRecord[]).slice(0, HISTORY_KEPT) };
}

function attachmentIds(history: AgentHistory) {
  const ids = new Set<string>();
  for (const c of [...history.past, history.current]) {
    if (!Array.isArray(c?.items)) continue;
    for (const item of c.items as { kind?: string; files?: { id?: string }[] }[]) {
      if (item?.kind !== "user" || !Array.isArray(item.files)) continue;
      for (const f of item.files) if (f?.id && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(f.id)) ids.add(f.id);
    }
  }
  return ids;
}

/** Saves a project's conversations (written whole, then renamed into place: never half a file). */
export function writeHistory(dir: string, rootDir: string, history: AgentHistory, thread?: string): void {
  const previous = attachmentIds(readHistory(dir, rootDir, thread));
  const text = JSON.stringify({ rootDir: real(rootDir), ...history }, (key,value) => key === "thumb" && typeof value === "string" && value.startsWith("data:image/") ? undefined : value);
  if (Buffer.byteLength(text) > HISTORY_MAX_BYTES) throw new Error("The conversation history is too large to keep");
  mkdirSync(dir, { recursive: true });
  const file = historyFile(dir, rootDir, thread);
  atomicText(file, text);
  for (const id of attachmentIds(history)) previous.delete(id);
  if (!previous.size) return;
  try {
    // Cleanup only when every other history can be checked.
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      const other = JSON.parse(readFileSync(join(dir, name), "utf8")) as AgentHistory;
      for (const id of attachmentIds(other)) previous.delete(id);
      if (!previous.size) return;
    }
    const store = join(dirname(dir), "agent-attachments");
    if (dirname(dir) !== dir && dir.endsWith("agent-history") && lstatSync(store).isDirectory())
      for (const id of previous) rmSync(join(store, id), { recursive: true, force: true });
  } catch { /* Keep the copy for scheduled cleanup when uncertain. */ }
}
