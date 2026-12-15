import { useEffect, useState } from "react";
import { docWatchers, editorText } from "./codeEditorSession.ts";

/** The text an editor has for the file (unsaved changes too), following the typing; asked until the editor has it. */
export function useLiveText(file: string): string | undefined {
  const [got, setGot] = useState<{ file: string; text?: string }>(() => ({ file, text: editorText(file) }));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const now = editorText(file);
    // (opened just now: the editor makes its state once the text is read)
    let poll = now === undefined ? setInterval(() => {
      const t = editorText(file);
      if (t === undefined) return;
      clearInterval(poll);
      poll = undefined;
      setGot({ file, text: t });
    }, 100) : undefined;
    const watch = (f: string) => {
      if (f !== file) return;
      clearTimeout(timer);
      timer = setTimeout(() => setGot({ file, text: editorText(file) }), 120);
    };
    docWatchers.add(watch);
    return () => {
      docWatchers.delete(watch);
      clearTimeout(timer);
      if (poll) clearInterval(poll);
    };
  }, [file]);
  // (another file: what its editor has, until the next change)
  return got.file === file ? got.text : editorText(file);
}
