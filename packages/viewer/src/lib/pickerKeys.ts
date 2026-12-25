import type { useCodeEditor } from "./codeEditor.ts";

type Picker = NonNullable<ReturnType<typeof useCodeEditor.getState>["palette"]>;
type Key = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

/**
 * The picker a key opens (QuickOpen.tsx). `inBox`: the keyboard is in the assistant's message box,
 * where the platform's own key counts only: on a Mac ⌃P, ⌃T and ⌃G are the text's (a line up, two
 * letters swapped).
 */
export function pickerOf(e: Key, { mac, inBox }: { mac: boolean; inBox: boolean }): Picker | undefined {
  if (e.altKey) return undefined;
  const own = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  const mod = inBox ? own : e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  if (e.shiftKey) return mod && k === "p" ? "commands" : mod && k === "o" ? "symbols" : undefined;
  if (mod && k === "p") return "files";
  if (own && k === "e") return "recent";
  if (e.ctrlKey && !e.metaKey && k === "g" && !(inBox && mac)) return "line";
  if (mod && k === "t") return "project";
  return undefined;
}
