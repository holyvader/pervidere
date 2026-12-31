import type { GitRepo, GitRequest } from "@pervidere/schema";
import type { CompareRequest } from "./compareDialog.ts";
import { remoteParts, requestMark, requestOfUrl, requestRef } from "./chatLinks.ts";

/*
 * A link pasted into Compare: a pull / merge request, a branch or a compare page of the project's own
 * repository, compared with the newest commit of the branch a request goes into, or of the default
 * branch (read from origin first, so a checkout that is behind doesn't matter). Pure; tested in test/compareLink.test.ts.
 */

export type CompareLink = { url: string } & ({ label: string; diff: CompareRequest } | { problem: string });

/** What's typed is a link, not words to search for (`github.com/…` without its https:// too). */
const asUrl = (text: string): URL | undefined => {
  const t = text.trim().replace(/^<|>$/g, "");
  if (/\s/.test(t) || !/^(https?:\/\/[^/]+|[\w-]+(\.[\w-]+)+(:\d+)?\/)/i.test(t)) return undefined;
  try {
    return new URL(/^https?:/i.test(t) ? t : `https://${t}`);
  } catch {
    return undefined;
  }
};

const decoded = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** `feat/login/src/App.tsx` names the branch `feat/login` when that one is here; else all of it is the name. */
const branchIn = (path: string, names: readonly string[]) => {
  const own = names.map((n) => n.replace(/^origin\//, "")).filter((n) => path === n || path.startsWith(`${n}/`));
  return own.sort((a, b) => b.length - a.length)[0] ?? path;
};

export interface LinkPlace {
  remote?: Pick<NonNullable<GitRepo["remote"]>, "url" | "provider">;
  defaultBranch?: string;
  /** The branches here (`main`, `origin/feat/login`). */
  branches: readonly string[];
  /** The open requests, when they are listed: their titles. */
  requests?: readonly GitRequest[];
}

/** What a pasted link compares; undefined when it's no link (words to search for). */
export function compareLink(text: string, at: LinkPlace): CompareLink | undefined {
  const url = asUrl(text);
  return url && { url: url.href, ...asked(url, at) };
}

function asked(url: URL, at: LinkPlace): { label: string; diff: CompareRequest } | { problem: string } {
  const own = remoteParts(at.remote?.url);
  if (!own) return { problem: "This project has no remote repository, so there is nothing to look the link up in. Add an origin remote, or pick a branch below." };
  if (!at.defaultBranch) return { problem: "This repository's default branch isn't known here. Fetch from origin, or pick a base and a branch below." };
  const path = url.pathname.replace(/\/+$/, "");
  const m = /^\/(.+?)\/(?:-\/)?(pull|merge_requests|tree|compare)\/(.+)$/.exec(path);
  const what = "Paste the link of a pull request, a merge request or a branch.";
  if (!m) return { problem: `This link can't be compared. ${what}` };
  const [, repo, kind, rest] = m as unknown as [string, string, string, string];
  if (url.hostname.toLowerCase() !== own.host || repo.toLowerCase() !== own.path.toLowerCase()) return { problem: `This link is from ${url.hostname}/${repo}, and this project is ${own.host}/${own.path}. Open that project to compare it.` };
  if (kind === "pull" || kind === "merge_requests") {
    // whichever of its tabs was copied (/files, /diffs, /commits/…)
    const r = requestOfUrl(`https://${own.host}/${repo}/${kind === "pull" ? "" : "-/"}${kind}/${rest.split("/")[0]}`, at.remote);
    if (!r) return { problem: `This link can't be compared. ${what}` };
    const known = at.requests?.find((x) => x.number === r.number && x.provider === r.provider);
    return {
      label: [requestMark(r), known?.title].filter(Boolean).join(" "),
      diff: { base: known?.baseBranch ?? at.defaultBranch, request: requestRef(r), latest: true, against: "merge-base", requestInfo: { url: r.url, ...(known?.title ? { title: known.title } : {}), ...(known?.author ? { author: known.author } : {}) } },
    };
  }
  // `main...feat/login`: what the page shows is the branch after the dots
  const head = branchIn(decoded(kind === "compare" ? rest.split(/\.{2,3}/).pop()! : rest), at.branches);
  // another fork's branch (`eve:feat`), a commit: not a branch of this repository
  if (head.includes(":") || /^[0-9a-f]{40}$/.test(head)) return { problem: `This link can't be compared. ${what}` };
  if (head === at.defaultBranch) return { problem: `This is ${head} itself, the branch links are compared with. Paste the link of another branch or of a request.` };
  return { label: head, diff: { base: at.defaultBranch, head, latest: true, against: "merge-base" } };
}
