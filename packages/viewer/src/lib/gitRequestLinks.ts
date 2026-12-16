/*
 * Pull / merge requests named in commit messages (spec F9): "Merge pull request #7 from …", a
 * trailing "(#9)", GitLab's "See merge request acme/demo!7", and #N / !N in bodies. A link is only
 * built for a GitHub / GitLab remote, as https://<host>/<path>/pull/N or /-/merge_requests/N (the
 * same rule the server's `isRequestUrl` applies before opening a page). Pure; tested in
 * test/gitRequestLinks.test.ts.
 */

export type Provider = "github" | "gitlab";
const MAX = 1_000_000_000;
const valid = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX;

/** The requests a commit message says it came from (no host call). */
export function requestRefs(subject: string, body = "", provider?: Provider): number[] {
  const out = new Set<number>();
  const add = (s: string | undefined) => {
    if (!s || s.length > 10) return;
    const n = Number(s);
    if (valid(n)) out.add(n);
  };
  if (provider !== "gitlab") {
    add(/^Merge pull request #(\d+) from /.exec(subject)?.[1]);
    add(/\(#(\d+)\)\s*$/.exec(subject)?.[1]);
  }
  if (provider !== "github") {
    for (const m of `${subject}\n${body}`.matchAll(/See merge request [\w./-]+!(\d+)/g)) add(m[1]);
    add(/^Merge branch '.*' into '.*'$/.test(subject) ? /!(\d+)\b/.exec(body)?.[1] : undefined);
  }
  return [...out];
}

/** The host page of request `n` (https only; GitHub / GitLab remotes only). */
export function requestUrl(remoteUrl: string | undefined, provider: Provider | undefined, n: number): string | undefined {
  if (!remoteUrl || !provider || !valid(n)) return undefined;
  const m = /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[/:](.+?)(?:\.git)?\/?$/.exec(remoteUrl);
  if (!m) return undefined;
  const [, host, path] = m;
  if (!/^[\w.-]+$/.test(host!) || !/^[\w.-]+(\/[\w.-]+)+$/.test(path!)) return undefined;
  return provider === "github" ? `https://${host}/${path}/pull/${n}` : `https://${host}/${path}/-/merge_requests/${n}`;
}

export type Segment = { text: string } | { text: string; url: string } | { text: string; request: number };

/**
 * A message as text and links: web URLs (http/https), and #N (GitHub) / !N (GitLab) at a word's start
 * (not inside a URL or a word: `abc#12` stays text).
 */
export function linkSegments(text: string, provider?: Provider): Segment[] {
  const out: Segment[] = [];
  const mark = provider === "gitlab" ? "!" : provider === "github" ? "#" : undefined;
  const re = mark ? new RegExp(`(https?:\\/\\/[^\\s<>"')\\]]+)|(?<![\\w/#!&])\\${mark}(\\d{1,10})\\b`, "g") : /(https?:\/\/[^\s<>"')\]]+)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index!;
    if (m[1]) {
      if (at > last) out.push({ text: text.slice(last, at) });
      out.push({ text: m[1], url: m[1] });
      last = at + m[0].length;
    } else if (m[2]) {
      const n = Number(m[2]);
      if (!valid(n)) continue;
      if (at > last) out.push({ text: text.slice(last, at) });
      out.push({ text: m[0], request: n });
      last = at + m[0].length;
    }
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}
