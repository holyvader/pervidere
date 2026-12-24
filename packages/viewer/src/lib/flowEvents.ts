import type { FlowEventKind, GitMove, GitMoves, HostRequestRow, HostRequestRows } from "@pervidere/schema";

/*
 * What a flow's event steps wait for: a commit, a push, a pull / merge request opened, one merged to the
 * main branch. Pure comparison of two reads (`gitEvents`, `hostEvents`) and one watcher (`watchEvents`)
 * that polls while someone needs it. Git's own notes (GET /api/git/moves) tell a commit from a pull or a
 * rebase, whoever ran it; requests come from gh / glab (GET /api/git/branch-requests), and only the ones
 * from branches you have here count: a stranger's request never sets an assistant to work.
 */

/** The words of each event: the step's fixed name, when it happens, and what a waiting flow says. */
export const EVENTS: Record<FlowEventKind, { label: string; when: string; waiting: string; about: string }> = {
  commit: { label: "Commit", when: "When you commit", waiting: "waiting for a commit…", about: "A commit in this project: yours, from the app or a terminal, or an assistant's. A pull or a rebase isn't one." },
  push: { label: "Push", when: "When you push", waiting: "waiting for a push…", about: "The checked-out branch pushed to the remote, from the app, a terminal or an assistant." },
  request: { label: "PR / MR opened", when: "When a PR / MR is opened", waiting: "waiting for a pull / merge request…", about: "A pull or merge request opened from a branch you have here. Read through gh or glab, so you must be logged in there; it can take a minute to notice." },
  merged: { label: "Merged to main", when: "When it's merged to main", waiting: "waiting for a merge to main…", about: "A pull or merge request from a branch you have here merged into main, master or the repository's default branch, or a branch merged there on this computer. Requests are read through gh or glab, so you must be logged in there; it can take a minute to notice." },
};
export const EVENT_KINDS = Object.keys(EVENTS) as FlowEventKind[];
const HOST: readonly FlowEventKind[] = ["request", "merged"];

export interface FlowEvent {
  on: FlowEventKind;
  /** One line for the person: `Pushed feature (2 commits)`. */
  title: string;
  /** What the assistant is told. */
  text: string;
}

const short = (sha: string) => sha.slice(0, 9);
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** A name from git or the host on one line. */
// oxlint-disable-next-line no-control-regex -- deliberately matching control characters
const line = (s: string | undefined) => (s ?? "").replace(/[\0-\x1f\x7f]+/g, " ").trim().slice(0, 200);

const COMMIT_RE = /^commit(?: \((?:initial|amend|merge|cherry-pick)\))?: /;
const id = (m: GitMove) => `${m.sha} ${m.at} ${m.what}`;
/** The entries `now` has over `prev`, newest first. `since`: another branch's list, told by time. */
function added(prev: GitMove[], now: GitMove[], since?: number): GitMove[] {
  if (since !== undefined) return now.filter((m) => m.at > since);
  if (!prev.length) return now;
  const top = id(prev[0]!);
  const i = now.findIndex((m) => id(m) === top);
  return i < 0 ? [] : now.slice(0, i);
}
/** main, master, or the repository's default branch. */
export const isMain = (branch: string | undefined, defaultBranch: string | undefined) => !!branch && (branch === "main" || branch === "master" || branch === defaultBranch);

/** What happened in git between two reads: at most one event of a kind. */
export function gitEvents(prev: GitMoves, now: GitMoves): FlowEvent[] {
  if (prev.error || now.error) return [];
  const out: FlowEvent[] = [];
  const moves = added(prev.head, now.head);
  const on = now.branch ? ` on ${line(now.branch)}` : "";
  const commits = moves.filter((m) => COMMIT_RE.test(m.what));
  if (commits.length) {
    const last = commits[0]!;
    out.push({
      on: "commit",
      title: commits.length === 1 ? `Committed "${line(last.subject)}"${on}` : `${count(commits.length, "commit")}${on}`,
      text: `${count(commits.length, "commit")}${on}:\n${commits.map((m) => `- ${short(m.sha)} ${line(m.subject)}`).join("\n")}\nSee one with \`git show <sha>\`.`,
    });
  }
  // pushed: the remote's copy of the branch moved by a push (a fetch moves it too, and isn't one)
  const same = prev.branch === now.branch && prev.remoteName === now.remoteName;
  const pushes = added(prev.remote, now.remote, same ? undefined : prev.now).filter((m) => m.what === "update by push");
  if (pushes.length && now.branch) {
    const to = pushes[0]!;
    const from = now.remote[now.remote.indexOf(pushes.at(-1)!) + 1];
    const branch = line(now.branch);
    const range = from ? `${short(from.sha)}..${short(to.sha)}` : now.defaultBranch && now.defaultBranch !== now.branch ? `${now.remoteName}/${now.defaultBranch}..${short(to.sha)}` : short(to.sha);
    out.push({ on: "push", title: `Pushed ${branch}`, text: `Branch ${branch} was pushed to ${now.remoteName}; its newest commit is ${short(to.sha)} "${line(to.subject)}".\nSee what went with \`git log --oneline ${range}\`.` });
  }
  if (isMain(now.branch, now.defaultBranch)) {
    // `git merge x`, or its commit after a conflict; bringing main up to date from its own remote isn't a merge
    const merge = moves.find((m) => (/^merge (\S+): /.test(m.what) && !m.what.startsWith(`merge ${now.remoteName}/${now.branch}: `)) || m.what.startsWith("commit (merge): "));
    const what = merge && /^merge (\S+): /.exec(merge.what)?.[1];
    if (merge) out.push({ on: "merged", title: `Merged ${what ? `${line(what)} ` : ""}into ${line(now.branch)}`, text: `${what ? `${line(what)} was` : "A branch was"} merged into ${line(now.branch)} on this computer; it's now at ${short(merge.sha)} "${line(merge.subject)}".` });
  }
  return out;
}

/** What is known of the host's requests: their states by number. */
export type HostSeen = Map<number, HostRequestRow>;
export const hostSeen = (rows: readonly HostRequestRow[]): HostSeen => new Map(rows.map((r) => [r.number, r]));

/** What happened to pull / merge requests between two reads, only of branches that are here. */
export function hostEvents(prev: HostSeen, rows: readonly HostRequestRow[], git: Pick<GitMoves, "branches" | "defaultBranch">): FlowEvent[] {
  const newest = Math.max(0, ...prev.keys());
  const out: FlowEvent[] = [];
  for (const r of [...rows].sort((a, b) => a.number - b.number)) {
    const was = prev.get(r.number);
    // an old one that only now came into the list isn't news
    const fresh = !was && r.number > newest;
    if (!r.headBranch || !git.branches.includes(r.headBranch)) continue;
    const mark = `${r.provider === "gitlab" ? "Merge request !" : "Pull request #"}${r.number}`;
    const title = line(r.title);
    const about = `${mark}${title ? ` "${title}"` : ""}, ${line(r.headBranch)} → ${line(r.baseBranch) || "the default branch"}`;
    const link = r.url ? `\n${line(r.url)}` : "";
    if (fresh) out.push({ on: "request", title: `${mark} opened`, text: `${about}, was opened.${link}` });
    if (r.state === "merged" && (fresh || (was && was.state !== "merged")) && isMain(r.baseBranch, git.defaultBranch)) out.push({ on: "merged", title: `${mark} merged into ${line(r.baseBranch)}`, text: `${about}, was merged.${link}` });
  }
  return out;
}

/** How often git, and the host, are asked (tests ask more often). */
export const EVENT_MS = { git: 4000, host: 60_000 };
export interface EventWatch {
  /** The first read is done: what happens from now on is noticed. */
  ready: Promise<void>;
  /** Forgets what happened up to now without telling. */
  resync: () => Promise<void>;
  stop: () => void;
}

/** Watches a project folder for `kinds` until stopped. What happened before `ready` isn't told. */
export function watchEvents(dir: string, kinds: readonly FlowEventKind[], tell: (e: FlowEvent) => void, ms = EVENT_MS): EventWatch {
  const wantsHost = kinds.some((k) => HOST.includes(k));
  let git: GitMoves | undefined;
  let host: HostSeen | undefined;
  let hostAt = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: Promise<void> = Promise.resolve();
  const read = async <T>(route: string) => {
    const res = await fetch(`/api/git/${route}?${new URLSearchParams({ path: dir })}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`${route} failed (${res.status})`);
    return (await res.json()) as T;
  };
  const look = async (quiet: boolean) => {
    const found: FlowEvent[] = [];
    try {
      const now = await read<GitMoves>("moves");
      if (!now.error && Array.isArray(now.head)) {
        if (git) found.push(...gitEvents(git, now));
        git = now;
      }
    } catch {
      /* the server is away for a moment: compared at the next look */
    }
    // a push is often followed by its request
    if (wantsHost && git && (quiet || Date.now() - hostAt >= ms.host || found.some((e) => e.on === "push"))) {
      try {
        const list = await read<HostRequestRows>("branch-requests");
        hostAt = Date.now();
        if (!list.error && !list.unavailable && Array.isArray(list.requests)) {
          if (host) found.push(...hostEvents(host, list.requests, git));
          // one that left the list (closed) stays known
          host = new Map([...(host ?? []), ...hostSeen(list.requests)]);
        }
      } catch {
        /* as above */
      }
    }
    if (!quiet && !stopped) for (const e of found) if (kinds.includes(e.on)) tell(e);
  };
  // one look at a time
  const next = (quiet: boolean) => (last = last.then(() => (stopped ? undefined : look(quiet))));
  const again = () => {
    timer = setTimeout(() => void next(false).then(() => !stopped && again()), ms.git);
  };
  const ready = next(true);
  void ready.then(() => !stopped && again());
  return {
    ready,
    resync: () => next(true),
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
