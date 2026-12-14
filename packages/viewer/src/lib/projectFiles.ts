import type { Snapshot } from "@rae/schema";
import { useEffect, useState } from "react";
import { sourceOf } from "./diff.ts";
import { useCodeEditor } from "./codeEditor.ts";

/**
 * Every file of the project, scanned or not (a README, `.gitignore`, a YAML config, an image), for
 * the file tree: the server lists git's files (what .gitignore ignores left out) or, outside a
 * repository, walks the folder past the usual build folders. Of the snapshot's version: the
 * working tree's, or the scanned commit's. Asked again for each snapshot (the files changed) and
 * after a file is written here.
 */
export interface ProjectFiles {
  files: string[];
  truncated?: boolean;
  /** What isn't listed: what .gitignore ignores (`gitignore`), or the usual build folders (`folders`). */
  ignored: "gitignore" | "folders";
}

const cache = new Map<string, ProjectFiles>();

export async function fetchProjectFiles(root: string, sha: string): Promise<ProjectFiles> {
  const rev = sha === "worktree" ? "" : `&rev=${encodeURIComponent(sha)}`;
  const res = await fetch(`/api/code/tree?path=${encodeURIComponent(root)}${rev}`);
  const data = (await res.json()) as Partial<ProjectFiles> & { error?: string };
  if (!res.ok || data.error || !Array.isArray(data.files)) throw new Error(data.error ?? "listing the project's files failed");
  return { files: data.files.filter((f): f is string => typeof f === "string"), truncated: !!data.truncated, ignored: data.ignored === "folders" ? "folders" : "gitignore" };
}

/** The project's files (undefined until the first answer; the last answer while asking again). */
export function useProjectFiles(snapshot: Snapshot | undefined): ProjectFiles | undefined {
  const root = snapshot?.rootDir;
  const sha = snapshot ? sourceOf(snapshot).sha : "";
  const key = `${root}|${sha}`;
  const written = useCodeEditor((s) => s.written);
  const [got, setGot] = useState<{ key: string; list: ProjectFiles }>();
  useEffect(() => {
    if (!root) return;
    let live = true;
    fetchProjectFiles(root, sha)
      .then((list) => {
        cache.set(key, list);
        if (live) setGot({ key, list });
      })
      // (an older server, or not a folder any more: the scanned files only)
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [root, sha, key, snapshot, written]);
  return got?.key === key ? got.list : cache.get(key);
}
