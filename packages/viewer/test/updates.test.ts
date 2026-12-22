import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { MenuEntry } from "@pervidere/design-system";
import type { GitSyncedCommit } from "@pervidere/schema";
import { syncAreaEntries, syncCommitEntries, updatesSettingEntries, whatsNewAreaEntries, whatsNewRowEntries } from "../src/components/updates/updatesMenus.tsx";
import { chipLabel, headStep, shouldAsk, syncTotals, type SyncRecord } from "../src/lib/syncNews.ts";
import { compareVersions, itemText, parseChangelog, shouldShowWhatsNew, whatsNewItems, type ReleaseCommit } from "../src/lib/whatsNew.ts";

/* What's new (after the app updates) and What changed (after syncing with the target branch). */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const sub = (es: MenuEntry[], value: string) => {
  const e = es.find((x) => "value" in x && x.value === value);
  return e?.type === "submenu" ? labels(e.entries) : [];
};

const CHANGELOG = `# Changelog

Intro text.

\`\`\`
## 9.9.9
- New: an example, not a release
\`\`\`

## 0.1.60
- New: **Orders page** with status pills (#123)
  Lists past orders.
  Second line.
- Fixed: Crash on empty folders

## 0.1.58
- Better: Faster file open
`;

describe("CHANGELOG.md", () => {
  test("parse: versions, tags, PRs, details; examples in fences skipped", () => {
    expect(parseChangelog(CHANGELOG)).toEqual([
      {
        version: "0.1.60",
        entries: [
          { title: "Orders page with status pills", body: "Lists past orders.\nSecond line.", tag: "New", pr: "#123" },
          { title: "Crash on empty folders", body: "", tag: "Fixed" },
        ],
      },
      { version: "0.1.58", entries: [{ title: "Faster file open", body: "", tag: "Better" }] },
    ]);
  });

  test("the repo's changelog has an entry for the app's version (the convention: one per PR)", () => {
    const version = (JSON.parse(readFileSync(new URL("../../desktop/package.json", import.meta.url), "utf8")) as { version: string }).version;
    const releases = parseChangelog(readFileSync(new URL("../../../CHANGELOG.md", import.meta.url), "utf8"));
    expect(releases[0]?.version).toBe(version);
    expect(releases[0]!.entries.length).toBeGreaterThan(0);
    // newest first, no version twice
    for (let i = 1; i < releases.length; i++) expect(compareVersions(releases[i - 1]!.version, releases[i]!.version)).toBeGreaterThan(0);
  });
});

describe("What's new", () => {
  const releases = parseChangelog(CHANGELOG);
  const commits: ReleaseCommit[] = [
    { version: "0.1.60", sha: "a".repeat(40), subject: "Orders (desktop 0.1.60) (#123)", body: "" },
    { version: "0.1.59", sha: "b".repeat(40), subject: "Tests: watch mode (desktop 0.1.59) (#122)", body: "lib/testsWatch.ts: debounce" },
    { version: "0.1.58", sha: "c".repeat(40), subject: "Open files faster (#121)", body: "" },
  ];

  test("versions compare number by number", () => {
    expect(compareVersions("0.1.10", "0.1.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0")).toBe(0);
    expect(compareVersions("1.0.0-beta", "1.0.0")).toBeLessThan(0);
  });

  test("shows once per newer version, never when turned off", () => {
    expect(shouldShowWhatsNew(true, "0.1.60", "0.1.58")).toBe(true);
    expect(shouldShowWhatsNew(true, "0.1.60", "0.1.60")).toBe(false);
    expect(shouldShowWhatsNew(true, "0.1.58", "0.1.60")).toBe(false);
    expect(shouldShowWhatsNew(true, "0.1.60", undefined)).toBe(true);
    expect(shouldShowWhatsNew(false, "0.1.60", "0.1.58")).toBe(false);
    expect(shouldShowWhatsNew(true, undefined, "0.1.58")).toBe(false);
  });

  test("changelog entries since the last version, a missing version from its commit; Commits lists commits only", () => {
    const rows = whatsNewItems(releases, commits, "0.1.58", "0.1.60", "changelog");
    expect(rows.map((r) => [r.version, r.title, r.sha ? "commit" : "log"])).toEqual([
      ["0.1.60", "Orders page with status pills", "log"],
      ["0.1.60", "Crash on empty folders", "log"],
      ["0.1.59", "Tests: watch mode", "commit"],
    ]);
    expect(rows[2]!.pr).toBe("#122");
    expect(whatsNewItems(releases, commits, undefined, "0.1.60", "commits").map((r) => r.title)).toEqual(["Orders", "Tests: watch mode", "Open files faster"]);
    expect(itemText(rows[0]!)).toBe("0.1.60 · New: Orders page with status pills (#123)\nLists past orders.\nSecond line.");
  });

  test("menus: a row, the dialog's area", () => {
    const [row] = whatsNewItems(releases, [], undefined, "0.1.60", "changelog");
    const noop = () => {};
    expect(labels(whatsNewRowEntries(row!, false, { toggle: noop, settings: noop }))).toEqual(["Show details", "What's new settings…", "|", "Copy", "|", "Ask Claude about this change"]);
    expect(sub(whatsNewRowEntries(row!, true, { toggle: noop, settings: noop }), "copy")).toEqual(["Title", "Title and details", "Version 0.1.60"]);
    const area = whatsNewAreaEntries([row!], { allExpanded: false, setExpanded: noop, showAll: noop, source: "changelog", setSource: noop, settings: noop, turnOff: noop });
    expect(labels(area)).toEqual(["Expand all", "Show all 1", "Show commits instead", "What's new settings…", "|", "Copy all entries", "|", "Ask Claude about these changes", "|", "Don't show after updates"]);
  });
});

describe("What changed", () => {
  const prev = { branch: "feat", head: "1".repeat(40) };
  test("HEAD: remembered, same, or moved on the same branch", () => {
    expect(headStep(undefined, { branch: "feat", head: "1".repeat(40) })).toBe("remember");
    expect(headStep(prev, { branch: "other", head: "2".repeat(40) })).toBe("remember");
    expect(headStep(prev, { branch: undefined, head: "2".repeat(40) })).toBe("remember");
    expect(headStep(prev, { branch: "feat", head: "1".repeat(40) })).toBe("same");
    expect(headStep(prev, { branch: "feat", head: "2".repeat(40) })).toBe("moved");
  });

  test("asked about: on, and outside syncs allowed or the app just pulled", () => {
    expect(shouldAsk(true, true, false)).toBe(true);
    expect(shouldAsk(true, false, false)).toBe(false);
    expect(shouldAsk(true, false, true)).toBe(true);
    expect(shouldAsk(false, true, true)).toBe(false);
  });

  const c = (sha: string, files: string[], more = 0): GitSyncedCommit => ({
    sha: sha.repeat(40),
    parents: ["f".repeat(40)],
    author: "Ann",
    email: "a@x",
    authorDate: "2026-12-21T07:00:00Z",
    commitDate: "2026-12-21T07:00:00Z",
    subject: `Commit ${sha}`,
    body: "Why",
    files: files.map((path) => ({ path, additions: 2, deletions: 1 })),
    fileCount: files.length + more,
    additions: files.length * 2,
    deletions: files.length,
  });
  const record: SyncRecord = { dir: "/p", branch: "feat", from: "1".repeat(40), to: "2".repeat(40), target: "origin/master", count: 2, at: 0 };

  test("chip and totals", () => {
    expect(chipLabel(record)).toBe("master +2");
    expect(chipLabel({ target: "develop", count: 1 })).toBe("develop +1");
    expect(syncTotals([c("a", ["x.ts", "y.ts"]), c("b", ["x.ts"], 3)])).toEqual({ files: 5, additions: 6, deletions: 3 });
  });

  test("menus: a commit, the dialog / chip, a settings row", () => {
    const noop = () => {};
    const commit = c("a", ["x.ts"]);
    expect(labels(syncCommitEntries(commit, false, { diagram: noop, gitLog: noop, toggle: noop }))).toEqual(["Show on diagram", "Show in Git log", "|", "Show description and files", "|", "Copy", "|", "Ask Claude about this commit"]);
    expect(sub(syncCommitEntries(commit, true, { diagram: noop, gitLog: noop, toggle: noop }), "copy")).toEqual(["Short sha (aaaaaaa)", "Full sha", "Subject", "Whole message"]);
    const chip = syncAreaEntries(record, [commit], { show: noop, diagram: noop, gitLog: noop, settings: noop, dismiss: noop });
    expect(labels(chip)).toEqual(["Show what changed", "Show all 2 on diagram", "Open in Git log", "What changed settings…", "|", "Copy", "|", "Ask Claude about these changes", "|", "Dismiss master +2"]);
    expect(labels(syncAreaEntries(record, [], { diagram: noop, gitLog: noop, settings: noop, dismiss: noop }))[0]).toBe("Show all 2 on diagram");
    expect(labels(updatesSettingEntries("Status bar chip", { open: { label: "Show the last sync", run: noop }, reset: noop }))).toEqual(["Show the last sync", "|", "Reset to default", "|", "Copy setting name"]);
    const atDefault = updatesSettingEntries("Entries shown", {});
    expect(atDefault.find((e) => e.type === "item" && e.value === "reset")).toMatchObject({ disabled: true });
  });
});
