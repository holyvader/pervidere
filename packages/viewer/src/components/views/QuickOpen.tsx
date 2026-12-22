import { openPalette, useCodeEditor } from "../../lib/codeEditor.ts";
import { useEffect } from "react";
import { isMac } from "../../lib/keymap.ts";
import { useExplorer } from "../../store.ts";
import { CodePalette } from "./CodePalette.tsx";

/** Typing somewhere other than the code (a field, the pickers): the keys stay out of it. */
const typingElsewhere = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el?.closest?.("input, textarea, [contenteditable]") && !el.closest(".cm-editor");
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useExplorer.getState();
      if (e.defaultPrevented || typingElsewhere(e.target) || st.codeView || !st.snapshot || st.settingsOpen) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && !e.shiftKey && !e.altKey && k === "p") openPalette("files");
      else if (mod && e.shiftKey && !e.altKey && k === "p") openPalette("commands");
      else if ((isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey) && !e.shiftKey && !e.altKey && k === "e") openPalette("recent");
      else if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && k === "g") openPalette("line");
      else if (mod && e.shiftKey && !e.altKey && k === "o") openPalette("symbols");
      else if (mod && !e.shiftKey && !e.altKey && k === "t") openPalette("project");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    // another view (⌘1 – ⌘5, a pick that opens Code…): a picker left open closes, as it did inside Code
    const unsub = useExplorer.subscribe((s, prev) => s.viewMode !== prev.viewMode && useCodeEditor.getState().palette && openPalette(undefined));
    return () => {
      window.removeEventListener("keydown", onKey);
      unsub();
    };
  }, []);

  if (!snapshot) return null;
  return <CodePalette file={code ? active : shownFile} />;
}
