import type { Snapshot } from "@pervidere/schema";
import { useEffect, useState } from "react";
import { useCodeEditor } from "./codeEditor.ts";
import { keyOf, listedFiles, listProjectFiles, makeTree, type ProjectFiles } from "./projectFiles.ts";

/** The project's files (undefined until the first answer; the last answer while asking again). */
export function useProjectFiles(snapshot: Snapshot | undefined): ProjectFiles | undefined {
  const key = snapshot ? keyOf(snapshot) : "";
  const written = useCodeEditor((s) => s.written);
  const [got, setGot] = useState<{ key: string; list: ProjectFiles }>();
  useEffect(() => {
    if (!snapshot) return;
    let live = true;
    listProjectFiles(snapshot)
      .then(async (list) => {
        if (live) await makeTree(snapshot);
        if (live) setGot((was) => (was?.key === key && was.list === list ? was : { key, list }));
      })
      // (an older server, or not a folder any more: the scanned files only)
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [key, snapshot, written]);
  return got?.key === key ? got.list : (snapshot && listedFiles(snapshot));
}
