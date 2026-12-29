/**
 * Whether a project may run anything (docs/security.md): the server decides, this asks. The dialog
 * (components/WorkspaceTrust.tsx) opens the first time a project or a backend's code opens in this window,
 * when the server refuses something the user just did, and from the status bar (contract IDE-71).
 */
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { setWorkspaceTrust } from "./formatter.ts";

export interface TrustNote {
  file: string;
  why: "link" | "outside" | "broken" | "large" | "unread";
  to?: string;
}
export interface TrustReview {
  root: string;
  digest: string;
  files: string[];
  notes?: TrustNote[];
  tools?: string[];
  trusted: boolean;
}
export type TrustReason = "opened" | "backend" | "refused" | "review";
export interface TrustAsk {
  root: string;
  reason: TrustReason;
  /** What was refused, e.g. "Running a script". */
  what?: string;
}

interface TrustState {
  /** What the server last said, by folder. */
  trusted: Record<string, boolean>;
  /** Trusted once in this window: restricted again means its assistant files changed, or the user chose it. */
  before: Record<string, boolean>;
  ask?: TrustAsk;
  review?: TrustReview;
  error?: string;
  busy?: boolean;
}
export const useTrust = create<TrustState>(() => ({ trusted: {}, before: {} }));

const ENDPOINT = "/api/workspace/trust";
async function request(path: string, change?: { trust: boolean; digest: string }): Promise<TrustReview> {
  const res = change
    ? await fetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, ...change }) })
    : await fetch(`${ENDPOINT}?${new URLSearchParams({ path })}`, { cache: "no-store" });
  const body = (await res.json().catch(() => ({}))) as TrustReview & { error?: string };
  if (!res.ok) throw new Error(body.error ?? "Couldn't read what the project may do.");
  return body;
}

const setTrusted = (root: string, yes: boolean) => {
  useTrust.setState((s) => ({ trusted: { ...s.trusted, [root]: yes }, before: yes ? { ...s.before, [root]: true } : s.before }));
  setWorkspaceTrust(root, yes);
};

/** Reads where the project stands (undefined: the server didn't say, which counts as restricted). */
export async function checkTrust(root: string): Promise<TrustReview | undefined> {
  const review = await request(root).catch(() => undefined);
  setTrusted(root, !!review?.trusted);
  return review;
}

/** Opens the dialog on a folder. What it can't read is said in the dialog. */
export async function askTrust(root: string, reason: TrustReason, what?: string) {
  const now = useTrust.getState().ask;
  if (now?.root === root) return;
  const ask: TrustAsk = { root, reason, ...(what ? { what } : {}) };
  useTrust.setState({ ask, review: undefined, error: undefined, busy: false });
  try {
    const review = await request(root);
    if (useTrust.getState().ask !== ask) return;
    setTrusted(root, review.trusted);
    useTrust.setState({ review });
  } catch (e) {
    if (useTrust.getState().ask === ask) useTrust.setState({ error: (e as Error).message });
  }
}
/** The open project's dialog, from a place that waits for its trust. */
export const reviewTrust = () => {
  const root = useExplorer.getState().snapshot?.rootDir;
  if (root) void askTrust(root, "review");
};
export const closeTrust = () => useTrust.setState({ ask: undefined, review: undefined, error: undefined, busy: false });

export async function answerTrust(trust: boolean) {
  const { ask, review } = useTrust.getState();
  if (!ask || !review) return;
  useTrust.setState({ busy: true, error: undefined });
  try {
    const next = await request(ask.root, { trust, digest: review.digest });
    setTrusted(ask.root, next.trusted);
    if (useTrust.getState().ask === ask) closeTrust();
  } catch (e) {
    // (the files changed while the dialog was open: the new list, to look at again)
    const again = await request(ask.root).catch(() => undefined);
    if (useTrust.getState().ask === ask) useTrust.setState({ error: (e as Error).message, busy: false, ...(again ? { review: again } : {}) });
  }
}

// ── asking once by itself ────────────────────────────────────────────────────────────────────────
const ASKED = "pervidere.trustAsked";
const asked = (): string[] => {
  try {
    return JSON.parse(sessionStorage.getItem(ASKED) ?? "[]") as string[];
  } catch {
    return [];
  }
};
/** The first time a folder opens in this window, as a project or as a backend, and it isn't trusted: the dialog. */
export async function askOnce(root: string, reason: "opened" | "backend") {
  const review = await checkTrust(root);
  if (!review || review.trusted || asked().includes(`${reason} ${root}`)) return;
  sessionStorage.setItem(ASKED, JSON.stringify([...asked(), `${reason} ${root}`]));
  void askTrust(root, reason);
}

// ── refusals, from any place ─────────────────────────────────────────────────────────────────────
/** What runs by itself: its refusal only updates the status bar. */
const BY_ITSELF = new Set(["/api/code/format", "/api/debug"]);
const WHAT: [RegExp, string][] = [
  [/^\/api\/scripts\//, "Running a script"],
  [/^\/api\/tests\//, "Running tests"],
  [/^\/api\/terminal\//, "Opening a terminal"],
  [/^\/api\/preview/, "Starting the Live preview"],
  [/^\/api\/mcp\//, "Starting an MCP server"],
  [/^\/api\/scan$/, "Comparing with another version"],
  [/^\/api\/git\/commit-message$/, "Asking an assistant"],
  [/^\/api\/git\//, "Changing the Git repository"],
  [/^\/api\/(agent|threads)/, "Asking an assistant"],
];
export const refusedWhat = (path: string) => WHAT.find(([re]) => re.test(path))?.[1];

/** A refused request: the dialog when the user just did something, else only the status bar. */
export async function onRefused(path: string, res: Response, active: boolean) {
  const body = (await res.json().catch(() => undefined)) as { code?: string; root?: string } | undefined;
  if (body?.code !== "restricted" || typeof body.root !== "string") return;
  setTrusted(body.root, false);
  if (active && !BY_ITSELF.has(path)) void askTrust(body.root, "refused", refusedWhat(path));
}

/** Sees every answer of the app's own API, so no place has to handle Restricted mode itself. */
export function watchRefusals(w: Window & typeof globalThis = window) {
  const plain = w.fetch.bind(w);
  w.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
    const active = !!w.navigator.userActivation?.isActive;
    const res = await plain(...args);
    if (res.status === 403) {
      const url = new URL(args[0] instanceof Request ? args[0].url : String(args[0]), w.location.href);
      if (url.origin === w.location.origin && url.pathname.startsWith("/api/")) void onRefused(url.pathname, res.clone(), active);
    }
    return res;
  }, plain) as typeof fetch;
}
