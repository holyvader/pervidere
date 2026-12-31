import type { GraphNode, ReviewThread, ReviewThreadList, Snapshot } from "@pervidere/schema";
import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * A pull / merge request's review comments (read-only), for a diff opened from one: read once per
 * request through the server (/api/git/review: gh / glab, logged in), each thread placed on the
 * element whose lines hold it — the innermost declaration of its file, else the file. Shown as
 * badges on the canvas (a popover per element) and under their line in the code diff.
 */

interface ReviewState {
  /** Which request the threads are of: `<rootDir>|<provider>|<number>`. */
  key?: string;
  threads: ReviewThread[];
  /** Thread ids by the element they're on. */
  byNode: Map<string, ReviewThread[]>;
  loading: boolean;
  error?: string;
  /** A badge's popover: its element, at the badge (`dialog`: a badge in the All changes window). */
  open?: { id: string; x: number; y: number; dialog?: boolean };
  setOpen: (open: ReviewState["open"]) => void;
}

export const useReview = create<ReviewState>((set) => ({
  threads: [],
  byNode: new Map(),
  loading: false,
  setOpen: (open) => set({ open }),
}));

/** The element a thread is on: the innermost declaration whose lines hold it (head side), else its file. */
export function placeThreads(s: Snapshot, threads: ReviewThread[]): Map<string, ReviewThread[]> {
  const inFile = new Map<string, GraphNode[]>();
  for (const n of Object.values(s.nodes)) {
    if (n.kind === "external" || n.kind === "route") continue;
    const list = inFile.get(n.filePath) ?? [];
    list.push(n);
    inFile.set(n.filePath, list);
  }
  const out = new Map<string, ReviewThread[]>();
  const put = (id: string, t: ReviewThread) => out.set(id, [...(out.get(id) ?? []), t]);
  for (const t of threads) {
    const nodes = inFile.get(t.path);
    if (!nodes) continue;
    const file = nodes.find((n) => n.kind === "module" || n.file);
    // lines on the base side (removed code) or outdated ones don't name today's declarations
    const line = t.side === "new" && !t.outdated ? t.line : undefined;
    let best: GraphNode | undefined;
    if (line !== undefined)
      for (const n of nodes) {
        if (n.kind === "module" || n.file || !n.loc) continue;
        const end = n.endLine ?? n.loc.line;
        if (n.loc.line <= line && line <= end && (!best || end - n.loc.line < (best.endLine ?? best.loc!.line) - best.loc!.line)) best = n;
      }
    const target = best ?? file;
    if (target) put(target.id, t);
  }
  return out;
}

/** The key of a comparison's request (`<rootDir>|<provider>|<number>`), if it is of one. */
export const reviewKey = (s: Snapshot | undefined): string | undefined => {
  const req = s?.diff?.head.request;
  return s && req ? `${s.rootDir}|${req.provider}|${req.number}` : undefined;
};

/**
 * Reads a comparison's request threads when it changes (nothing without a request): the All changes
 * window's comparison (a comparison never loads into the main window). `force`: read again (after a write).
 */
export async function loadReview(s: Snapshot | undefined, force = false) {
  const req = s?.diff?.head.request;
  const key = reviewKey(s);
  const st = useReview.getState();
  if (key === st.key && !force) {
    // the same request in a newer snapshot: place the threads again (lines may have moved)
    if (s && st.threads.length) useReview.setState({ byNode: placeThreads(s, st.threads) });
    return;
  }
  if (key === st.key) useReview.setState({ loading: true });
  else useReview.setState({ key, threads: [], byNode: new Map(), error: undefined, open: undefined, loading: !!key });
  if (!s || !req || !key) return;
  const q = new URLSearchParams({ path: s.rootDir, provider: req.provider, number: String(req.number), ...(req.url ? { url: req.url } : {}) });
  try {
    const res = (await (await fetch(`/api/git/review?${q}`)).json()) as ReviewThreadList;
    if (useReview.getState().key !== key) return; // another request since
    useReview.setState({ threads: res.threads, byNode: placeThreads(s, res.threads), error: res.error, loading: false });
  } catch (e) {
    if (useReview.getState().key === key) useReview.setState({ error: (e as Error).message, loading: false });
  }
}


/** "3 min ago", "2 h ago", "5 d ago", or the date. */
export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const m = Math.round((now - t) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} d ago`;
  return new Date(t).toLocaleDateString();
}

/* ---------------------------------------------------------------- writing (POST /api/git/review/<action>) */

/** A comment on a line of a file (relative to the project folder), on the head (`new`) or base (`old`) side. */
export interface LineComment {
  file: string;
  from?: string;
  line: number;
  startLine?: number;
  side: "new" | "old";
  body: string;
}

/** A comment kept for the review (Submit review sends them together), per request. */
export interface DraftComment extends LineComment {
  id: string;
  /** Written by Claude (a Review flow's suggestion): marked until edited. */
  fromClaude?: boolean;
}

export type ReviewEvent = "comment" | "approve" | "request_changes";

/** The request a comparison shows, for writing: its project folder, provider, number and head commit. */
export function requestOf(s: Snapshot | undefined): { path: string; provider: "github" | "gitlab"; number: number; commit: string; url?: string } | undefined {
  const d = s?.diff;
  const req = d?.head.request;
  if (!s || !d || !req) return undefined;
  return { path: s.rootDir, provider: req.provider, number: req.number, commit: d.head.sha, url: req.url };
}

/** Writes to the request's review through the server (gh / glab, logged in); its threads are read again after. */
export async function writeReview(s: Snapshot, action: "comment" | "reply" | "resolve" | "general" | "submit", body: Record<string, unknown>): Promise<{ url?: string }> {
  const r = requestOf(s);
  if (!r) throw new Error("Not a pull / merge request");
  const res = await fetch(`/api/git/review/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: r.path, provider: r.provider, number: r.number, ...(action === "comment" || action === "submit" ? { commit: r.commit } : {}), ...body }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; url?: string; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error ?? `Couldn't write the comment (${res.status})`);
  void loadReview(s, true);
  return { url: data.url };
}

/* drafts: kept per request (`pervidere.reviewDrafts:<key>`), until submitted or deleted */

const DRAFTS = (key: string) => `pervidere.reviewDrafts:${key}`;

interface DraftsState {
  key?: string;
  drafts: DraftComment[];
}

export const useDrafts = create<DraftsState>(() => ({ drafts: [] }));

/** Shows the drafts of a request (read from settings when it changes). */
export function loadDrafts(key: string | undefined) {
  if (useDrafts.getState().key === key) return;
  useDrafts.setState({ key, drafts: key ? readSetting<DraftComment[]>(DRAFTS(key), []) : [] });
}

function saveDrafts(drafts: DraftComment[]) {
  const key = useDrafts.getState().key;
  useDrafts.setState({ drafts });
  if (key) writeSetting(DRAFTS(key), drafts.length ? drafts : undefined);
}

let draftSeq = 0;
export const addDraft = (c: LineComment, fromClaude = false) => saveDrafts([...useDrafts.getState().drafts, { ...c, id: `d${Date.now().toString(36)}${draftSeq++}`, ...(fromClaude ? { fromClaude } : {}) }]);
export const updateDraft = (id: string, body: string) => saveDrafts(useDrafts.getState().drafts.map((d) => (d.id === id ? { ...d, body, fromClaude: undefined } : d)));
export const removeDraft = (id: string) => saveDrafts(useDrafts.getState().drafts.filter((d) => d.id !== id));
export const clearDrafts = () => saveDrafts([]);

/** Comments Claude suggested (a fenced `review-comments` JSON list, or the Review flow's comments.json): checked, at most 100. Pure. */
export function parseSuggestions(text: string): LineComment[] {
  const fenced = /```review-comments\s*\n([\s\S]*?)```/.exec(text)?.[1];
  let data: unknown;
  try {
    data = JSON.parse(fenced ?? text);
  } catch {
    return [];
  }
  const list = Array.isArray(data) ? data : Array.isArray((data as { comments?: unknown })?.comments) ? (data as { comments: unknown[] }).comments : [];
  const out: LineComment[] = [];
  for (const raw of list.slice(0, 100)) {
    const c = raw as Record<string, unknown>;
    const file = typeof c.file === "string" ? c.file : typeof c.path === "string" ? c.path : undefined;
    const line = typeof c.line === "number" && Number.isInteger(c.line) && c.line > 0 ? c.line : undefined;
    const body = typeof c.body === "string" ? c.body.trim() : "";
    if (!file || file.startsWith("/") || file.replace(/^(\.\.\/)+/, "").split("/").includes("..") || !line || !body) continue;
    const startLine = typeof c.startLine === "number" && Number.isInteger(c.startLine) && c.startLine > 0 && c.startLine < line ? c.startLine : undefined;
    out.push({ file, line, ...(startLine ? { startLine } : {}), side: c.side === "old" ? "old" : "new", body });
  }
  return out;
}
