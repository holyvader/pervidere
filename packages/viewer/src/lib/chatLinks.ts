/*
 * Links in Claude's replies (AI5): bare web addresses as links (trailing punctuation left out), and
 * which of them are pull / merge requests of the project's own remote (they open in the app's Compare
 * dialog; any other link opens in the browser). GitLab's `!123` is a merge request when the remote is
 * GitLab. GitHub's `#123` isn't linked: issues share its numbers, so it may not be a pull request.
 * Pure; tested in test/chatLinks.test.ts.
 */

export type Provider = "github" | "gitlab";

/** The project's remote, as the chat needs it: its URL (any git form) and host kind (GitTools.provider, else the URL's). */
export interface ChatRemote {
  url: string;
  provider?: Provider;
}

/** A pull / merge request a link names. */
export interface ChatRequest {
  provider: Provider;
  number: number;
  /** Its page (https). */
  url: string;
}

export type ChatSegment = { text: string } | { text: string; url: string } | { text: string; request: number };

const MAX = 1_000_000_000;
const valid = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX;

/** A bare web address: up to whitespace or a character no URL in prose ends with. */
const URL_RE = /https?:\/\/[^\s<>"'`]+/g;

/**
 * A URL as written in prose without what follows it: trailing `.,;:!?` and closing brackets or quotes
 * that have no opening partner inside the URL (`(see https://x.dev/a_(b))` keeps `(b)`).
 */
export function trimUrl(raw: string): string {
  let url = raw;
  for (;;) {
    const last = url.at(-1);
    if (!last) return url;
    if (/[.,;:!?*_~]/.test(last)) {
      url = url.slice(0, -1);
      continue;
    }
    const open = last === ")" ? "(" : last === "]" ? "[" : last === "}" ? "{" : undefined;
    if (open && count(url, open) < count(url, last)) {
      url = url.slice(0, -1);
      continue;
    }
    return url;
  }
}
const count = (s: string, ch: string) => s.split(ch).length - 1;

/**
 * Text as plain parts and links: web addresses (http/https, trimmed), and with a GitLab remote `!N`
 * at a word's start (`abc!12` and `!12abc` stay text).
 */
export function chatSegments(text: string, provider?: Provider): ChatSegment[] {
  const out: ChatSegment[] = [];
  const re = provider === "gitlab" ? new RegExp(`(${URL_RE.source})|(?<![\\w/#!&])!(\\d{1,10})(?![\\w])`, "g") : new RegExp(`(${URL_RE.source})`, "g");
  let last = 0;
  const plain = (to: number) => {
    if (to > last) out.push({ text: text.slice(last, to) });
  };
  for (const m of text.matchAll(re)) {
    const at = m.index!;
    if (at < last) continue;
    if (m[1]) {
      const url = trimUrl(m[1]);
      if (!/^https?:\/\/[^/?#\s]+/.test(url)) continue;
      plain(at);
      out.push({ text: url, url });
      last = at + url.length;
    } else if (m[2]) {
      const n = Number(m[2]);
      if (!valid(n)) continue;
      plain(at);
      out.push({ text: m[0], request: n });
      last = at + m[0].length;
    }
  }
  plain(text.length);
  return out;
}

/** A git remote URL (https, ssh, scp-like) → its host and project path, or undefined. */
export function remoteParts(remoteUrl: string | undefined): { host: string; path: string } | undefined {
  if (!remoteUrl) return undefined;
  const m = /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[/:](.+?)(?:\.git)?\/?$/.exec(remoteUrl.trim());
  if (!m) return undefined;
  const host = m[1]!.toLowerCase();
  const path = m[2]!;
  if (!/^[\w.-]+$/.test(host) || !/^[\w.-]+(\/[\w.-]+)+$/.test(path)) return undefined;
  return { host, path };
}

/**
 * The pull / merge request a web link names, when it's one of the project's own remote: GitHub's
 * `https://<host>/<path>/pull/N` (and its tabs: `/files`, `/commits`…), GitLab's
 * `https://<host>/<path>/-/merge_requests/N`. Same host and project path as the remote (case-insensitive
 * host, path as written, `.git` dropped). A link of the other kind than the remote's known provider isn't one.
 */
export function requestOfUrl(url: string, remote: ChatRemote | undefined): ChatRequest | undefined {
  const own = remoteParts(remote?.url);
  if (!own) return undefined;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
  if (u.hostname.toLowerCase() !== own.host) return undefined;
  const path = u.pathname.replace(/\/+$/, "");
  const gh = /^\/(.+?)\/pull\/(\d{1,10})(?:\/[\w-]*)?$/.exec(path);
  const gl = /^\/(.+?)\/-\/merge_requests\/(\d{1,10})(?:\/[\w-]*)?$/.exec(path);
  const m = gl ?? gh;
  const provider: Provider = gl ? "gitlab" : "github";
  if (!m || (remote?.provider && remote.provider !== provider)) return undefined;
  if (m[1]!.toLowerCase() !== own.path.toLowerCase()) return undefined;
  const n = Number(m[2]);
  if (!valid(n)) return undefined;
  return { provider, number: n, url: requestPage(own, provider, n) };
}

const requestPage = (own: { host: string; path: string }, provider: Provider, n: number) => (provider === "github" ? `https://${own.host}/${own.path}/pull/${n}` : `https://${own.host}/${own.path}/-/merge_requests/${n}`);

/** `!N` of a GitLab remote as a request (undefined: no GitLab remote known). */
export function requestOfNumber(n: number, remote: ChatRemote | undefined): ChatRequest | undefined {
  const own = remoteParts(remote?.url);
  if (!own || remote?.provider !== "gitlab" || !valid(n)) return undefined;
  return { provider: "gitlab", number: n, url: requestPage(own, "gitlab", n) };
}

/** The git ref the Compare dialog fetches for a request. */
export const requestRef = (r: Pick<ChatRequest, "provider" | "number">) => (r.provider === "github" ? `refs/pull/${r.number}/head` : `refs/merge-requests/${r.number}/head`);

/** How a request is written: `#12` (GitHub), `!12` (GitLab). */
export const requestMark = (r: Pick<ChatRequest, "provider" | "number">) => `${r.provider === "gitlab" ? "!" : "#"}${r.number}`;
