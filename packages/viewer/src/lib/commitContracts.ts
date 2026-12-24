import type { FolderView, LineView } from "./contractsView.ts";

/*
 * What the Commit window says about the project's contracts (components/git/CommitContracts.tsx). It
 * warns, it never stops a commit: work in progress is committed too. It's about the files as they are
 * on disk, the unticked ones too. Pure; test/commitContracts.test.ts.
 */

export interface CommitContracts {
  /** broken: a line doesn't hold · unread: nobody knows · stale: not tested since the code changed. */
  kind: "broken" | "unread" | "stale";
  text: string;
  /** The lines it's about. */
  lines: LineView[];
}

const some = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** Undefined: nothing to say (no contracts, or they hold). */
export function commitContracts(views: readonly FolderView[], error?: string): CommitContracts | undefined {
  if (error) return { kind: "unread", text: `The contracts couldn't be checked: ${error}`, lines: [] };
  const lines = views.flatMap((v) => v.files.flatMap((f) => f.lines));
  // a failure from before the last change says nothing about the code as it is now
  const now = (l: LineView) => l.proof.violations.some((v) => !v.known) || l.proof.tests.some((t) => t.state === "failed" && !t.old);
  const broken = lines.filter((l) => l.state === "broken" && now(l));
  if (broken.length) {
    const ids = broken.slice(0, 3).map((l) => l.line.id).join(", ");
    return { kind: "broken", text: `${some(broken.length, "contract line")} ${broken.length === 1 ? "is" : "are"} broken: ${ids}${broken.length > 3 ? ` and ${broken.length - 3} more` : ""}`, lines: broken };
  }
  const stale = lines.filter((l) => l.state === "outdated" || (l.state === "broken" && !now(l)));
  return stale.length ? { kind: "stale", text: `${some(stale.length, "contract line")} not tested since the code changed`, lines: stale } : undefined;
}
