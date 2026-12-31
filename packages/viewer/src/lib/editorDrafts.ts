import { onLeave } from "./storage.ts";
import { readSetting } from "./settings.ts";

/** Store the common ancestor as well as the edit. A reload is not consent to rebase. */
export interface Draft { base: string; text: string }
const prefix = (root: string) => `pervidere.editorDraft:${JSON.stringify(root)}:`;
const pending = new Map<string, Draft>();
let timer: ReturnType<typeof setTimeout> | undefined;
let warned = false;
function flush() {
  clearTimeout(timer);
  for (const [key, draft] of pending) {
    try {
      localStorage.setItem(key, JSON.stringify(draft));
      pending.delete(key);
    } catch {
      if (!warned) void import("../store.ts").then(({ useExplorer }) => useExplorer.getState().notify("Draft storage unavailable or full. Save your changes before leaving.", "warning"));
      warned = true;
    }
  }
}
onLeave(flush);
if (typeof window !== "undefined") window.addEventListener("beforeunload", flush);

export function keepDraft(root: string, file: string, draft: Draft | null) {
  const key = prefix(root) + file;
  if (!draft) {
    pending.delete(key);
    try { localStorage.removeItem(key); } catch { /* storage disabled */ }
    return;
  }
  pending.set(key, draft);
  clearTimeout(timer);
  timer = setTimeout(flush, 150);
}

export function readDraft(root: string, file: string): Draft | undefined {
  const key = prefix(root) + file;
  const draft = pending.get(key) ?? readSetting<Draft | null>(key, null);
  if (typeof draft?.base === "string" && typeof draft.text === "string") return draft;
}

export function draftFiles(root: string): string[] {
  const keys = new Set(pending.keys());
  try { for (const k of Object.keys(localStorage)) keys.add(k); } catch { /* storage disabled */ }
  const start = prefix(root);
  return [...keys].filter((k) => k.startsWith(start)).map((k) => k.slice(start.length)).filter((file) => readDraft(root, file));
}

export function serialize(text: string, base: string) {
  return base.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text;
}
