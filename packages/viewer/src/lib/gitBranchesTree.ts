import type { GitRefBranch, GitRefs, GitRequest, GitTag } from "@pervidere/schema";
import { branchPrefix } from "./branches.ts";
import { baseWords, dayMonth, shortSha, upstreamWords } from "./gitLogModel.ts";

/*
 * The Branches pane's rows (spec F6): HEAD, Favourites, Local (prefix groups: feat/ login, search),
 * Remote (per remote, then prefixes), Tags; a filter narrows by substring over the full name and
 * opens the groups holding matches; groups past 500 rows show "Show all N". Pure; tested in
 * test/gitBranchesTree.test.ts.
 */

export const GROUP_CAP = 500;

export type TreeRow =
  | { kind: "head"; key: "head"; label: string; depth: 0 }
  | { kind: "group"; key: string; label: string; depth: number; open: boolean; count: number; prefix?: boolean }
  | { kind: "branch"; key: string; branch: GitRefBranch; label: string; depth: number; favourite: boolean; request?: GitRequest; /** The copy in Favorites (the same ref shows again in its own group). */ inFavourites?: true }
  | { kind: "tag"; key: string; tag: GitTag; depth: number }
  | { kind: "more"; key: string; group: string; count: number; depth: number };

export interface TreeOptions {
  favourites?: readonly string[];
  requests?: readonly GitRequest[];
  filter?: string;
  /** Group keys folded (a group is open unless listed; while filtering every group with a match is open). */
  closed?: ReadonlySet<string>;
  /** Group keys showing all their rows. */
  showAll?: ReadonlySet<string>;
}

/** The request of a branch: by its head branch name (gh / glab), else by its tip's sha (git's listing). */
export function branchRequest(b: Pick<GitRefBranch, "name" | "remote" | "sha">, requests: readonly GitRequest[] | undefined): GitRequest | undefined {
  if (!requests?.length) return undefined;
  const own = b.remote ? b.name.slice(b.name.indexOf("/") + 1) : b.name;
  const named = requests.filter((r) => r.headBranch === own);
  if (named.length) return named.find((r) => r.state !== "closed" && r.state !== "merged") ?? named[0];
  return requests.find((r) => !r.headBranch && r.sha === b.sha);
}

export function treeRows(refs: GitRefs, o: TreeOptions = {}): TreeRow[] {
  const q = o.filter?.trim().toLowerCase() ?? "";
  const closed = o.closed ?? new Set<string>();
  const showAll = o.showAll ?? new Set<string>();
  const favs = new Set(o.favourites ?? []);
  const match = (name: string) => !q || name.toLowerCase().includes(q);
  const out: TreeRow[] = [];
  const isOpen = (key: string) => (q ? true : !closed.has(key));
  const head = refs.head;
  out.push({ kind: "head", key: "head", label: head?.branch ? `HEAD → ${head.branch}` : head ? `HEAD detached at ${head.sha.slice(0, 7)}` : "HEAD", depth: 0 });

  const branchRow = (b: GitRefBranch, label: string, depth: number): TreeRow => ({ kind: "branch", key: b.ref, branch: b, label, depth, favourite: favs.has(b.ref), request: branchRequest(b, o.requests) });
  /** A group of rows, capped (Show all N). */
  const group = (key: string, label: string, depth: number, rows: (d: number) => TreeRow[], count: number, prefix?: boolean) => {
    if (!count) return;
    const open = isOpen(key);
    out.push({ kind: "group", key, label, depth, open, count, ...(prefix ? { prefix } : {}) });
    if (!open) return;
    const inner = rows(depth + 1);
    if (inner.length > GROUP_CAP && !showAll.has(key)) {
      out.push(...inner.slice(0, GROUP_CAP));
      out.push({ kind: "more", key: `${key}:more`, group: key, count: inner.length, depth: depth + 1 });
    } else out.push(...inner);
  };
  /** Branches by prefix: a prefix shared by 2+ becomes a sub-group ("feat"), a lone one stays a full name. */
  const byPrefix = (list: GitRefBranch[], strip: string, key: string) => (d: number) => {
    const rows: TreeRow[] = [];
    const groups = new Map<string, GitRefBranch[]>();
    const plain: GitRefBranch[] = [];
    for (const b of list) {
      const own = b.name.slice(strip.length);
      const p = branchPrefix(own);
      if (p) groups.set(p, [...(groups.get(p) ?? []), b]);
      else plain.push(b);
    }
    for (const [p, bs] of groups)
      if (bs.length < 2) {
        plain.push(...bs);
        groups.delete(p);
      }
    for (const b of plain.sort((x, y) => x.name.localeCompare(y.name))) rows.push(branchRow(b, b.name.slice(strip.length), d));
    for (const [p, bs] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
      const gk = `${key}/${p}`;
      const open = isOpen(gk);
      rows.push({ kind: "group", key: gk, label: p, depth: d, open, count: bs.length, prefix: true });
      if (open) for (const b of bs.sort((x, y) => x.name.localeCompare(y.name))) rows.push(branchRow(b, b.name.slice(strip.length + p.length), d + 1));
    }
    return rows;
  };

  const favList = [...refs.local, ...refs.remote].filter((b) => favs.has(b.ref) && match(b.name));
  group("favourites", "Favorites", 0, (d) => favList.map((b): TreeRow => ({ ...(branchRow(b, b.name, d) as Extract<TreeRow, { kind: "branch" }>), inFavourites: true })), favList.length);
  const local = refs.local.filter((b) => match(b.name));
  group("local", "Local", 0, byPrefix(local, "", "local"), local.length);
  const remotes = new Map<string, GitRefBranch[]>();
  for (const b of refs.remote) if (match(b.name)) remotes.set(b.name.slice(0, b.name.indexOf("/")), [...(remotes.get(b.name.slice(0, b.name.indexOf("/"))) ?? []), b]);
  const remoteCount = [...remotes.values()].reduce((n, l) => n + l.length, 0);
  group(
    "remote",
    "Remote",
    0,
    (d) => {
      const rows: TreeRow[] = [];
      for (const [name, list] of [...remotes].sort(([a], [b]) => a.localeCompare(b))) {
        const key = `remote/${name}`;
        const open = isOpen(key);
        rows.push({ kind: "group", key, label: name, depth: d, open, count: list.length });
        if (open) rows.push(...byPrefix(list, `${name}/`, key)(d + 1));
      }
      return rows;
    },
    remoteCount,
  );
  const tags = refs.tags.filter((t) => match(t.name));
  group("tags", "Tags", 0, (d) => tags.map((tag) => ({ kind: "tag", key: `refs/tags/${tag.name}`, tag, depth: d })), tags.length);
  return out;
}

/** Every group key (Collapse all). */
export function groupKeys(rows: readonly TreeRow[]): string[] {
  return rows.flatMap((r) => (r.kind === "group" ? [r.key] : []));
}

/** A branch row's counters (design §4): ↑N ↓N against the upstream, "gone", else +a −b against the base, "merged". */
export function counters(b: GitRefBranch, base: string | undefined): { text: string; dir: "up" | "down" | "gone" | "merged" | "base" }[] {
  const out: { text: string; dir: "up" | "down" | "gone" | "merged" | "base" }[] = [];
  if (b.gone) out.push({ text: "gone", dir: "gone" });
  if (b.ahead) out.push({ text: `↑${b.ahead}`, dir: "up" });
  if (b.behind) out.push({ text: `↓${b.behind}`, dir: "down" });
  const isBase = !!base && (b.name === base || b.name === `origin/${base}` || `origin/${b.name}` === base);
  if (!b.upstream && b.base && !isBase) {
    if (b.base.ahead === 0) out.push({ text: "merged", dir: "merged" });
    else out.push({ text: `+${b.base.ahead} −${b.base.behind}`, dir: "base" });
  } else if (b.upstream && b.base && !isBase && b.base.ahead === 0 && !b.gone) out.push({ text: "merged", dir: "merged" });
  return out;
}

/** The row's tooltip: tip subject, author, date, upstream, both counter pairs in words. */
export function branchTip(b: GitRefBranch, base: string | undefined, request?: GitRequest): string {
  const lines = [b.name, [b.subject, b.author].filter(Boolean).join(" · "), b.date ? new Date(b.date).toLocaleString() : undefined];
  if (b.upstream && !b.gone) lines.push(`Tracks ${b.upstream}`);
  lines.push(...upstreamWords(b));
  const bw = base && b.name !== base ? baseWords(b, base) : undefined;
  if (bw) lines.push(bw);
  if (request) lines.push(`${request.provider === "gitlab" ? "Merge request !" : "Pull request #"}${request.number}${request.title ? ` ${request.title}` : ""}${request.author ? ` by ${request.author}` : ""}${request.sha && request.sha !== b.sha ? " (this branch differs from its head)" : ""}`);
  return lines.filter(Boolean).join("\n");
}

/** The row's accessible name: "feat/search, 1 commit not pushed, pull request 12". */
export function branchAria(b: GitRefBranch, base: string | undefined, request?: GitRequest): string {
  const parts = [b.name];
  if (b.current) parts.push("checked out");
  if (b.ahead) parts.push(`${b.ahead} ${b.ahead === 1 ? "commit" : "commits"} not pushed`);
  if (b.behind) parts.push(`${b.behind} ${b.behind === 1 ? "commit" : "commits"} not pulled`);
  if (b.gone) parts.push("upstream deleted");
  for (const c of counters(b, base)) if (c.dir === "merged") parts.push("merged");
  if (request) parts.push(`${request.provider === "gitlab" ? "merge request" : "pull request"} ${request.number}`);
  return parts.join(", ");
}

/** "Branched from main at 1a2b3c4 · 3 Dec · Merged into main by 9f8e7d6 · 5 Dec" (A20). */
export function flowWords(f: { forkPoint?: { sha: string; authorDate: string }; mergedBy?: { sha: string; authorDate: string }; inBase?: true; base?: string }, base?: string): string {
  const b = f.base ?? base ?? "the base";
  // fast-forwarded into the base: no merge commit to name (code review S2)
  if (f.inBase) return `In ${b} (fast-forward)`;
  const parts: string[] = [];
  if (f.forkPoint) parts.push(`Branched from ${b} at ${shortSha(f.forkPoint.sha)} · ${dayMonth(f.forkPoint.authorDate)}`);
  parts.push(f.mergedBy ? `Merged into ${b} by ${shortSha(f.mergedBy.sha)} · ${dayMonth(f.mergedBy.authorDate)}` : "Not merged");
  return parts.join(" · ");
}
