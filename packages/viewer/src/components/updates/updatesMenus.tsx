import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCheck, IconChevronDown, IconChevronRight, IconClose, IconCollapseAll, IconCopy, IconDownload, IconExpandAll, IconGitGraph, IconList, IconSettings, IconUndo, IconViewDiagram } from "@pervidere/design-system/icons";
import type { AppUpdateState, GitSyncedCommit } from "@pervidere/schema";
import { itemText, type WhatsNewItem, type WhatsNewSource } from "../../lib/whatsNew.ts";
import { chipLabel, commitText, type SyncRecord } from "../../lib/syncNews.ts";
import { I, copyText } from "../menus/elementMenu.tsx";
import { askClaudeAbout } from "../menus/textMenu.tsx";

/*
 * Right-click menus of What's new and What changed (lib/whatsNew.ts, lib/syncNews.ts), in the
 * standing order: navigate · the place's own actions · Copy ▸ · Ask Claude · destructive last.
 * Pure builders: the dialogs pass what each entry does.
 */

const sep: MenuEntry = { type: "separator" };

// ── What's new ───────────────────────────────────────────────────────────────────────────────

export interface WhatsNewRowActions {
  toggle: () => void;
}

/** A row: Show / Hide details · Copy ▸ · Ask Claude. */
export function whatsNewRowEntries(item: WhatsNewItem, expanded: boolean, a: WhatsNewRowActions): MenuEntry[] {
  return [
    { type: "item", value: "toggle", label: expanded ? "Hide details" : "Show details", icon: expanded ? <IconChevronDown size={I} /> : <IconChevronRight size={I} />, disabled: !item.body, onSelect: a.toggle },
    sep,
    {
      type: "submenu",
      value: "copy",
      label: "Copy",
      icon: <IconCopy size={I} />,
      entries: [
        { type: "item", value: "copy-title", label: "Title", onSelect: () => copyText(item.title, "the title") },
        { type: "item", value: "copy-all", label: "Title and details", onSelect: () => copyText(itemText(item), "the entry") },
        { type: "item", value: "copy-version", label: `Version ${item.version}`, onSelect: () => copyText(item.version, "the version") },
        ...(item.sha ? [{ type: "item" as const, value: "copy-sha", label: "Commit sha", onSelect: () => copyText(item.sha!, "the sha") }] : []),
      ],
    },
    sep,
    { type: "item", value: "ask", label: "Ask Claude about this change", icon: <IconAgent size={I} />, onSelect: () => askClaudeAbout(itemText(item)) },
  ];
}

export interface WhatsNewAreaActions {
  allExpanded: boolean;
  setExpanded: (on: boolean) => void;
  /** Undefined when every row is already shown. */
  showAll?: () => void;
  source: WhatsNewSource;
  setSource: (s: WhatsNewSource) => void;
  settings: () => void;
  /** Whether Welcome opens after an update. */
  afterUpdates: boolean;
  setAfterUpdates: (on: boolean) => void;
}

/** The What's new section: Expand / Collapse all · Show all · Changelog / Commits · Settings · Copy all · Ask Claude · Don't open after updates. */
export function whatsNewAreaEntries(items: WhatsNewItem[], a: WhatsNewAreaActions): MenuEntry[] {
  const all = items.map(itemText).join("\n\n");
  return [
    { type: "item", value: "expand", label: a.allExpanded ? "Collapse all" : "Expand all", icon: a.allExpanded ? <IconCollapseAll size={I} /> : <IconExpandAll size={I} />, disabled: !items.length, onSelect: () => a.setExpanded(!a.allExpanded) },
    ...(a.showAll ? [{ type: "item" as const, value: "show-all", label: `Show all ${items.length}`, icon: <IconList size={I} />, onSelect: a.showAll }] : []),
    { type: "item", value: "source", label: a.source === "changelog" ? "Show commits instead" : "Show the changelog instead", icon: <IconGitGraph size={I} />, onSelect: () => a.setSource(a.source === "changelog" ? "commits" : "changelog") },
    { type: "item", value: "settings", label: "Welcome settings…", icon: <IconSettings size={I} />, onSelect: a.settings },
    sep,
    { type: "item", value: "copy-all", label: "Copy all entries", icon: <IconCopy size={I} />, disabled: !items.length, onSelect: () => copyText(all, `${items.length} entries`) },
    sep,
    { type: "item", value: "ask", label: "Ask Claude about these changes", icon: <IconAgent size={I} />, disabled: !items.length, onSelect: () => askClaudeAbout(all) },
    sep,
    { type: "item", value: "off", label: a.afterUpdates ? "Don't open after updates" : "Open after updates", icon: a.afterUpdates ? <IconClose size={I} /> : <IconCheck size={I} />, onSelect: () => a.setAfterUpdates(!a.afterUpdates) },
  ];
}

// ── What changed ─────────────────────────────────────────────────────────────────────────────

export interface CommitActions {
  diagram: () => void;
  gitLog: () => void;
  toggle: () => void;
}

/** A commit: Show on diagram · Show in Git log · Show / Hide description · Copy ▸ · Ask Claude. */
export function syncCommitEntries(c: GitSyncedCommit, expanded: boolean, a: CommitActions): MenuEntry[] {
  return [
    { type: "item", value: "diagram", label: "Show on diagram", icon: <IconViewDiagram size={I} />, onSelect: a.diagram },
    { type: "item", value: "git-log", label: "Show in Git log", icon: <IconGitGraph size={I} />, onSelect: a.gitLog },
    sep,
    { type: "item", value: "toggle", label: expanded ? "Hide description and files" : "Show description and files", icon: expanded ? <IconChevronDown size={I} /> : <IconChevronRight size={I} />, onSelect: a.toggle },
    sep,
    {
      type: "submenu",
      value: "copy",
      label: "Copy",
      icon: <IconCopy size={I} />,
      entries: [
        { type: "item", value: "copy-short", label: `Short sha (${c.sha.slice(0, 7)})`, onSelect: () => copyText(c.sha.slice(0, 7), "the sha") },
        { type: "item", value: "copy-sha", label: "Full sha", onSelect: () => copyText(c.sha, "the sha") },
        { type: "item", value: "copy-subject", label: "Subject", onSelect: () => copyText(c.subject, "the subject") },
        { type: "item", value: "copy-message", label: "Whole message", onSelect: () => copyText(commitText(c), "the message") },
      ],
    },
    sep,
    { type: "item", value: "ask", label: "Ask Claude about this commit", icon: <IconAgent size={I} />, onSelect: () => askClaudeAbout(commitText(c)) },
  ];
}

export interface SyncAreaActions {
  /** The chip only: opens the dialog. */
  show?: () => void;
  diagram: () => void;
  gitLog: () => void;
  settings: () => void;
  dismiss: () => void;
}

/** The dialog's empty area, its header and the status bar chip: Show what changed · All on diagram · Git log · Settings · Copy · Ask Claude · Dismiss. */
export function syncAreaEntries(record: SyncRecord, commits: GitSyncedCommit[], a: SyncAreaActions): MenuEntry[] {
  const all = commits.map(commitText).join("\n\n");
  return [
    ...(a.show ? [{ type: "item" as const, value: "show", label: "Show what changed", icon: <IconList size={I} />, onSelect: a.show }] : []),
    { type: "item", value: "diagram", label: `Show all ${record.count} on diagram`, icon: <IconViewDiagram size={I} />, onSelect: a.diagram },
    { type: "item", value: "git-log", label: "Open in Git log", icon: <IconGitGraph size={I} />, onSelect: a.gitLog },
    { type: "item", value: "settings", label: "What changed settings…", icon: <IconSettings size={I} />, onSelect: a.settings },
    sep,
    {
      type: "submenu",
      value: "copy",
      label: "Copy",
      icon: <IconCopy size={I} />,
      entries: [
        { type: "item", value: "copy-range", label: `Range (${record.from.slice(0, 7)}..${record.to.slice(0, 7)})`, onSelect: () => copyText(`${record.from}..${record.to}`, "the range") },
        { type: "item", value: "copy-all", label: "All commit messages", disabled: !commits.length, onSelect: () => copyText(all, `${commits.length} commits`) },
      ],
    },
    sep,
    { type: "item", value: "ask", label: "Ask Claude about these changes", icon: <IconAgent size={I} />, disabled: !commits.length, onSelect: () => askClaudeAbout(all) },
    sep,
    { type: "item", value: "dismiss", label: `Dismiss ${chipLabel(record)}`, icon: <IconClose size={I} />, onSelect: a.dismiss },
  ];
}

// ── the desktop app's update ─────────────────────────────────────────────────────────────────

export interface AppUpdateActions {
  /** The chip only: opens the dialog. */
  show?: () => void;
  check: () => void;
  page: (url: string) => void;
  settings: () => void;
  skip: () => void;
}

/** The update chip and dialog: Show · Check again · Release page · Settings · Copy ▸ · Ask Claude · Skip this version. */
export function appUpdateEntries(s: AppUpdateState, items: WhatsNewItem[], a: AppUpdateActions): MenuEntry[] {
  const r = s.release;
  const all = items.map(itemText).join("\n\n");
  const busy = s.phase === "checking" || s.phase === "downloading" || s.phase === "verifying" || s.phase === "ready";
  return [
    ...(a.show ? [{ type: "item" as const, value: "show", label: "Show the update", icon: <IconDownload size={I} />, onSelect: a.show }] : []),
    { type: "item", value: "check", label: "Check again", disabled: busy, onSelect: a.check },
    ...(r ? [{ type: "item" as const, value: "page", label: "Open release page", onSelect: () => a.page(r.page) }] : []),
    { type: "item", value: "settings", label: "Update settings…", icon: <IconSettings size={I} />, onSelect: a.settings },
    sep,
    {
      type: "submenu",
      value: "copy",
      label: "Copy",
      icon: <IconCopy size={I} />,
      entries: [
        { type: "item", value: "copy-version", label: `Version ${r?.version ?? s.version ?? ""}`, onSelect: () => copyText(r?.version ?? s.version ?? "", "the version") },
        { type: "item", value: "copy-all", label: "All changes", disabled: !items.length, onSelect: () => copyText(all, `${items.length} entries`) },
        ...(s.error ? [{ type: "item" as const, value: "copy-error", label: "Error", onSelect: () => copyText(s.error!, "the error") }] : []),
      ],
    },
    sep,
    { type: "item", value: "ask", label: "Ask Claude about these changes", icon: <IconAgent size={I} />, disabled: !items.length, onSelect: () => askClaudeAbout(all) },
    ...(r && !busy ? [sep, { type: "item" as const, value: "skip", label: "Skip this version", icon: <IconClose size={I} />, onSelect: a.skip }] : []),
  ];
}

// ── Settings › Updates ───────────────────────────────────────────────────────────────────────

export interface UpdatesSettingActions {
  /** What the row is about, opened from its menu (What's new, the last sync); undefined: none. */
  open?: { label: string; run: () => void };
  /** Undefined when the row is already at its default. */
  reset?: () => void;
}

/** A row of Settings › Updates: open what it's about · Reset to default · Copy ▸ name. */
export function updatesSettingEntries(label: string, a: UpdatesSettingActions, section = "Updates"): MenuEntry[] {
  return [
    ...(a.open ? [{ type: "item" as const, value: "open", label: a.open.label, icon: <IconList size={I} />, onSelect: a.open.run }, sep] : []),
    { type: "item", value: "reset", label: "Reset to default", icon: <IconUndo size={I} />, disabled: !a.reset, onSelect: () => a.reset?.() },
    sep,
    { type: "item", value: "copy-name", label: "Copy setting name", icon: <IconCopy size={I} />, onSelect: () => copyText(`Settings › ${section} › ${label}`, "the setting name") },
  ];
}
