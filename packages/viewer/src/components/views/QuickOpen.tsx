import { openPalette, useCodeEditor } from "../../lib/codeEditor.ts";
import { useEffect, useRef } from "react";
import { isMac } from "../../lib/keymap.ts";
import { pickerOf } from "../../lib/pickerKeys.ts";
import { useExplorer } from "../../store.ts";
import { CodePalette } from "./CodePalette.tsx";

/** The assistant's message box: a field you often type in, so the pickers open from it too, as from the code. */
const messageBox = (t: EventTarget | null) => (t as HTMLElement | null)?.closest?.<HTMLElement>("[data-ai-box]") ?? null;

/** Typing somewhere else (another field, the pickers): the keys stay out of it. */
const typingElsewhere = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el?.closest?.("input, textarea, [contenteditable]") && !el.closest(".cm-editor") && !messageBox(el);
};

/**
 * Quick open, the window's (App.tsx): the pickers (CodePalette) and their keys in every view, as
 * in VS Code — ⌘P a file, ⌘E a recent file, ⇧⌘P a command, ⌘T a symbol in the project, ⇧⌘O a symbol of the file shown, ⌃G a line.
 * The file shown: the Code view's tab, else the file of the element shown (the details').
 */
export function QuickOpen() {
  const snapshot = useExplorer((s) => s.snapshot);
  const code = useExplorer((s) => s.viewMode === "code");
  const active = useCodeEditor((s) => s.active);
  const shownFile = useExplorer((s) => {
    const id = s.inspectedId ?? s.selectedId;
    return id ? s.snapshot?.nodes[id]?.filePath : undefined;
  });

  // the message box a picker was opened from: Esc goes back to it, where you were typing
  const from = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useExplorer.getState();
      if (e.defaultPrevented || typingElsewhere(e.target) || st.codeView || !st.snapshot || st.settingsOpen) return;
      const box = messageBox(e.target);
      const picker = pickerOf(e, { mac: isMac, inBox: !!box });
      if (!picker) return;
      from.current = box;
      openPalette(picker);
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    // another view (⌘1 – ⌘5, a pick that opens Code…): a picker left open closes, as it did inside Code
    const unsub = useExplorer.subscribe((s, prev) => s.viewMode !== prev.viewMode && useCodeEditor.getState().palette && openPalette(undefined));
    const closed = useCodeEditor.subscribe((s) => !s.palette && (from.current = null));
    return () => {
      window.removeEventListener("keydown", onKey);
      unsub();
      closed();
    };
  }, []);

  if (!snapshot) return null;
  return <CodePalette file={code ? active : shownFile} onEscape={() => from.current?.focus({ preventScroll: true })} />;
}
