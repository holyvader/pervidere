import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * What's new (on the Welcome tab after the app updates, and on the page with no project): the entries of CHANGELOG.md (bundled with
 * the app, one entry per PR, written in the PR that bumps the version) for every version since the
 * one last seen, newest first, at most `limit` shown. A version the changelog doesn't cover falls
 * back to the commit that set it (its subject and message). Welcome opens for it once per new
 * version while `pervidere.whatsNew` is on (default); Help: What's New opens it any time (lib/welcome.ts).
 */

export const WHATS_NEW_KEY = "pervidere.whatsNew";
export const WHATS_NEW_SOURCE_KEY = "pervidere.whatsNewSource";
export const WHATS_NEW_LIMIT_KEY = "pervidere.whatsNewLimit";
/** The version whose What's new was last shown (or skipped). */
export const LAST_SEEN_KEY = "pervidere.lastSeenVersion";
export const DEFAULT_LIMIT = 5;

export type WhatsNewSource = "changelog" | "commits";
export const WHATS_NEW_SOURCES: { value: WhatsNewSource; label: string }[] = [
  { value: "changelog", label: "Changelog" },
  { value: "commits", label: "Commits" },
];
export type EntryTag = "New" | "Better" | "Fixed";

export interface ReleaseEntry {
  title: string;
  /** Lines under the title (may be empty). */
  body: string;
  tag?: EntryTag;
  /** "#121" when the entry names its PR. */
  pr?: string;
}

export interface Release {
  version: string;
  entries: ReleaseEntry[];
}

/** A commit that set a version (vite.config.ts, at build time). */
export interface ReleaseCommit {
  version: string;
  sha: string;
  subject: string;
  body: string;
}

/** A change listed. */
export interface WhatsNewItem {
  key: string;
  version: string;
  title: string;
  body: string;
  tag?: EntryTag;
  pr?: string;
  /** From a commit (the fallback, or the Commits source). */
  sha?: string;
}

const VERSION = /^\d+(?:\.\d+)*(?:[-+][\w.]+)?$/;

/**
 * CHANGELOG.md: `## <version>` headings, `- ` entries under each, indented lines after an entry are
 * its details. An entry may start with `New:`, `Better:` or `Fixed:` and end with `(#123)`; `**` is dropped.
 */
export function parseChangelog(text: string): Release[] {
  const list: Release[] = [];
  let release: Release | undefined;
  let entry: ReleaseEntry | undefined;
  let fenced = false;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    // an example inside a code fence is not a release
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const heading = /^##\s+\[?v?([^\]\s]+)\]?/.exec(raw);
    if (heading) {
      entry = undefined;
      release = VERSION.test(heading[1]!) ? { version: heading[1]!, entries: [] } : undefined;
      if (release) list.push(release);
      continue;
    }
    if (!release) continue;
    const item = /^[-*]\s+(.*)$/.exec(raw);
    if (item) {
      entry = entryOf(item[1]!);
      release.entries.push(entry);
      continue;
    }
    if (entry && /^\s+\S/.test(raw)) entry.body = entry.body ? `${entry.body}\n${raw.trim()}` : raw.trim();
  }
  return list;
}

function entryOf(line: string): ReleaseEntry {
  let title = line.replace(/\*\*/g, "").trim();
  let tag: EntryTag | undefined;
  const t = /^(New|Better|Fixed):\s*/i.exec(title);
  if (t) {
    tag = (t[1]![0]!.toUpperCase() + t[1]!.slice(1).toLowerCase()) as EntryTag;
    title = title.slice(t[0].length);
  }
  let pr: string | undefined;
  const p = /\s*\((#\d+)\)\s*$/.exec(title);
  if (p) {
    pr = p[1];
    title = title.slice(0, p.index);
  }
  return { title, body: "", ...(tag ? { tag } : {}), ...(pr ? { pr } : {}) };
}

/** Compares two versions number by number (1.10 after 1.9); a suffix sorts before the plain version. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split(/[-+]/)[0]!.split(".").map((n) => Number(n) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  const sa = /[-+]/.test(a);
  const sb = /[-+]/.test(b);
  return sa === sb ? 0 : sa ? -1 : 1;
}

/** Whether there is news at start: on, and the app's version is newer than the one last seen (or none was). */
export function shouldShowWhatsNew(enabled: boolean, current: string | undefined, lastSeen: string | undefined): boolean {
  if (!enabled || !current) return false;
  return !lastSeen || compareVersions(current, lastSeen) > 0;
}

const subjectTitle = (s: string) => s.replace(/\s*\((?:desktop\s+)?v?\d+\.\d+\.\d+\)\s*/i, " ").replace(/\s*\(#\d+\)\s*$/, "").replace(/\s+/g, " ").trim();
const prOf = (s: string) => /\((#\d+)\)\s*$/.exec(s)?.[1];

/**
 * The rows for versions after `since` up to `current`, newest first: the changelog's entries, or
 * the commit that set a version the changelog doesn't cover; only commits with `commits`.
 */
export function whatsNewItems(releases: Release[], commits: ReleaseCommit[], since: string | undefined, current: string, source: WhatsNewSource): WhatsNewItem[] {
  const inRange = (v: string) => compareVersions(v, current) <= 0 && (!since || compareVersions(v, since) > 0);
  const versions = new Set<string>();
  for (const r of releases) if (inRange(r.version)) versions.add(r.version);
  for (const c of commits) if (inRange(c.version)) versions.add(c.version);
  const items: WhatsNewItem[] = [];
  for (const v of [...versions].sort((a, b) => compareVersions(b, a))) {
    const r = source === "changelog" ? releases.find((x) => x.version === v) : undefined;
    if (r?.entries.length) {
      r.entries.forEach((e, i) => items.push({ key: `${v}#${i}`, version: v, ...e }));
      continue;
    }
    const c = commits.find((x) => x.version === v);
    if (c) {
      const pr = prOf(c.subject);
      items.push({ key: `${v}@${c.sha}`, version: v, title: subjectTitle(c.subject), body: c.body, sha: c.sha, ...(pr ? { pr } : {}) });
    }
  }
  return items;
}

/** The text of a row, for Copy and Ask Claude. */
export const itemText = (x: WhatsNewItem) => [`${x.version} · ${x.tag ? `${x.tag}: ` : ""}${x.title}${x.pr ? ` (${x.pr})` : ""}`, x.body].filter(Boolean).join("\n");

// ── its state ─────────────────────────────────────────────────────────────────────────

export interface WhatsNewState {
  /** The app was updated and this hasn't been read yet (closing Welcome reads it). */
  fresh: boolean;
  /** It was put on screen once already: no other project opens Welcome for it. */
  offered: boolean;
  /** Asked for (Help › What's New): the project whose Welcome shows it, "" with no project open. */
  asked?: string;
  /** The version last seen before this one (the range starts after it); undefined: every version. */
  since?: string;
  source: WhatsNewSource;
  /** Every row shown, not only the first `limit`. */
  all: boolean;
  /** Rows whose details are unfolded (by key). */
  expanded: Record<string, true>;
}

export const useWhatsNew = create<WhatsNewState>(() => ({
  fresh: false,
  offered: false,
  source: readSetting<WhatsNewSource>(WHATS_NEW_SOURCE_KEY, "changelog"),
  all: false,
  expanded: {},
}));

/** Read: gone from Welcome's top, one row under Look around. */
export const readWhatsNew = () => useWhatsNew.setState({ fresh: false, offered: true, asked: undefined, all: false, expanded: {} });

export function setWhatsNewSource(source: WhatsNewSource) {
  writeSetting(WHATS_NEW_SOURCE_KEY, source);
  useWhatsNew.setState({ source, expanded: {} });
}

export function toggleItem(key: string) {
  const { expanded } = useWhatsNew.getState();
  const next = { ...expanded };
  if (next[key]) delete next[key];
  else next[key] = true;
  useWhatsNew.setState({ expanded: next });
}

export function setAllExpanded(keys: string[], on: boolean) {
  useWhatsNew.setState({ expanded: on ? Object.fromEntries(keys.map((k) => [k, true as const])) : {} });
}

export const showAllItems = (all = true) => useWhatsNew.setState({ all });

/**
 * At start (App.tsx, once, before a project opens): there is news when the app is newer than the
 * version last seen; this version is remembered either way, so it shows once per update.
 */
export function startWhatsNew(current: string | undefined, firstKeyOf: (since: string | undefined) => string | undefined) {
  if (!current) return;
  const lastSeen = readSetting<string | undefined>(LAST_SEEN_KEY, undefined);
  const enabled = readSetting<boolean>(WHATS_NEW_KEY, true);
  if (lastSeen !== current) writeSetting(LAST_SEEN_KEY, current);
  // a browser driven by tests (Playwright) never gets it on its own: it would cover what they click
  if (typeof navigator !== "undefined" && navigator.webdriver) return;
  if (!shouldShowWhatsNew(enabled, current, lastSeen)) return;
  const first = firstKeyOf(lastSeen);
  if (first) useWhatsNew.setState({ fresh: true, since: lastSeen, expanded: { [first]: true } });
}
