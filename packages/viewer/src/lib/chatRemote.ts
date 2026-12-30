import type { GitRequest } from "@pervidere/schema";
import { designId } from "@pervidere/schema/designs";
import { useEffect } from "react";
import { create } from "zustand";
import { fetchGit, fetchGitRequests, fetchGitTools } from "./api.ts";
import { baseBranchOf } from "./branches.ts";
import { type ChatRemote, type ChatRequest, requestMark, requestOfUrl, requestRef } from "./chatLinks.ts";
import { openCompare } from "./compareDialog.ts";
import { openDesign } from "./designs.ts";
import { openInBrowser } from "./pluginLinks.ts";
import { useExplorer } from "../store.ts";

/*
 * The project's remote for Claude's replies (AI5): read once per project when a reply with a link
 * is shown (GET /api/git for the URL, GET /api/git/tools for the provider, which also knows a
 * self-hosted GitLab through glab's login), and the ways a chat link opens: a request of that remote
 * in the Compare dialog, anything else in the browser.
 */

interface ChatRemoteState {
  dir?: string;
  remote?: ChatRemote;
}

export const useChatRemote = create<ChatRemoteState>(() => ({}));

let asked: string | undefined;

/** The open project's folder (the home project, also while a comparison is shown). */
const projectDir = () => useExplorer.getState().snapshot?.rootDir;

/** Reads the open project's remote, once per project (no remote / no git: none, links open in the browser). */
export function ensureChatRemote(): void {
  const dir = projectDir();
  if (!dir || asked === dir) return;
  asked = dir;
  void (async () => {
    try {
      const git = await fetchGit(dir);
      const remote = git.repo?.remote;
      if (!remote) return void (asked === dir && useChatRemote.setState({ dir, remote: undefined }));
      const tools = await fetchGitTools(dir).catch(() => undefined);
      // the setting None: no provider, so no request links
      const provider = tools ? tools.provider : remote.provider;
      if (asked === dir) useChatRemote.setState({ dir, remote: { url: remote.url, ...(provider ? { provider } : {}) } });
    } catch {
      if (asked === dir) useChatRemote.setState({ dir, remote: undefined });
    }
  })();
}

/** The open project's remote, read once per project (links to its requests open in Compare). */
export function useProjectRemote(): ChatRemote | undefined {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const dir = useChatRemote((s) => s.dir);
  const remote = useChatRemote((s) => s.remote);
  useEffect(() => ensureChatRemote(), [root]);
  return dir && dir === root ? remote : undefined;
}

/** The remote of the open project, when it has been read. */
export function chatRemoteNow(): ChatRemote | undefined {
  const s = useChatRemote.getState();
  return s.dir && s.dir === projectDir() ? s.remote : undefined;
}

/** The request a link names, when it's the open project's own. */
export const chatRequestOf = (url: string) => requestOfUrl(url, chatRemoteNow());

/** What the host's list says about the requests Claude links to (title, draft, target branch), by their page. */
export const useRequestInfo = create<{ byUrl: Record<string, GitRequest> }>(() => ({ byUrl: {} }));

const askedInfo = new Set<string>();
let listing: Promise<void> | undefined;

/** Reads the host's list for a request's card, once per request (one call at a time: a CLI). Without an answer the card has its number only. */
export function ensureRequestInfo(r: ChatRequest): void {
  const dir = projectDir();
  if (!dir || askedInfo.has(r.url)) return;
  askedInfo.add(r.url);
  const read = async () => {
    // an earlier call's list may have had it
    if (useRequestInfo.getState().byUrl[r.url]) return;
    const list = await fetchGitRequests(dir).catch(() => undefined);
    const found: Record<string, GitRequest> = {};
    for (const x of list?.requests ?? []) {
      const page = requestUrlOf(r, x);
      if (page && x.title) found[page] = x;
    }
    useRequestInfo.setState((s) => ({ byUrl: { ...s.byUrl, ...found } }));
  };
  listing = (listing ?? Promise.resolve()).then(read);
}

/** The page of another request of `r`'s repository. */
const requestUrlOf = (r: ChatRequest, x: Pick<GitRequest, "provider" | "number">) => (x.provider === r.provider ? r.url.replace(/\d+$/, String(x.number)) : undefined);

/**
 * A request in the Compare dialog: compared with the branch it merges into when the host's list says
 * which and that branch is here, else the repository's default branch (what the Compare list does).
 */
export async function openChatRequest(r: ChatRequest): Promise<void> {
  const dir = projectDir();
  if (!dir) return openInBrowser(r.url);
  try {
    const git = await fetchGit(dir);
    const names = git.branches.map((b) => b.name);
    // the host's list, briefly (a CLI call): its base branch and title, when it answers in time
    const listed = await Promise.race([fetchGitRequests(dir).catch(() => undefined), new Promise<undefined>((ok) => setTimeout(ok, 2500))]);
    const known = listed?.requests.find((x) => x.number === r.number && x.provider === r.provider);
    const into = known?.baseBranch && [known.baseBranch, `origin/${known.baseBranch}`].find((n) => names.includes(n));
    const base = into || baseBranchOf(names, git.repo);
    if (!base) return openInBrowser(r.url);
    await openCompare(dir, { base, request: requestRef(r), against: "merge-base", requestInfo: { url: r.url, ...(known?.title ? { title: known.title } : {}), ...(known?.author ? { author: known.author } : {}) } });
  } catch (e) {
    useExplorer.getState().notify(`Couldn't open ${requestMark(r)}: ${(e as Error).message}`);
  }
}

/** A chat link's click: its request in the app, a claude.ai design in its own window, else the browser. */
export function openChatLink(url: string): void {
  const r = chatRequestOf(url);
  if (r) void openChatRequest(r);
  else if (designId(url)) openDesign(url);
  else openInBrowser(url);
}
