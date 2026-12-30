import type { CodeResults } from "../../lib/codeEditor.ts";

/** "77 in 12 files", with what isn't exact about it; nothing for no results. */
export function resultsCount(r: Pick<CodeResults, "locations" | "truncated" | "approximate">): string | undefined {
  const count = r.locations?.length ?? 0;
  if (!count) return undefined;
  const files = new Set(r.locations!.map((l) => l.file)).size;
  return `${count} in ${files} ${files === 1 ? "file" : "files"}${r.truncated ? " (more not listed)" : ""}${r.approximate ? " · from the project's relations (approximate)" : ""}`;
}
