import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconBranch, IconComment, IconCopy, IconDiff, IconFilter, IconLink, IconNewTab, IconPullRequest, IconRescan } from "@pervidere/design-system/icons";
import { currentEngine } from "../../lib/agent.ts";
import type { HostRequestCheck, HostRequestComment, HostRequestFile, HostRequestRow } from "@pervidere/schema";
import { checkoutTarget, MR_FILTERS, type MrFilter, mrMark, mrNoun, pickRequest, setMrFilter, useMergeRequests } from "../../lib/mergeRequests.ts";
import { useGitLog } from "../../lib/gitLog.ts";
import { copyText, groups, I, later } from "../menus/menuParts.ts";
import { askClaudeAbout, selectionGroup } from "../menus/textMenu.tsx";
import { askReview, checkOut, openMr, openMrFile, refreshMrs } from "./mrActions.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";

/*
 * The Merge requests tab's right-click menus (GT3; CLAUDE.md: every surface has one), in the shared
 * group order: navigate · the place's own actions · copy / open in browser · Ask Claude. Tested in
 * test/mrMenus.test.ts.
 */

const item = (value: string, label: string, onSelect: () => void, more: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...more });

/** Check out branch: the target's words, or disabled with why. */
function checkoutItem(r: HostRequestRow): MenuEntry {
  const t = checkoutTarget(r, useGitLog.getState().refs);
  if ("reason" in t) return item("checkout", "Check out branch…", () => {}, { icon: <IconBranch size={I} />, disabled: true, hint: "not here" });
  if (t.current) return item("checkout", `Check out ${t.branch}`, () => {}, { icon: <IconBranch size={I} />, disabled: true, hint: "checked out" });
  return item("checkout", `Check out ${t.branch}…`, later(() => checkOut(r)), { icon: <IconBranch size={I} /> });
}

/** Copy ▸ link · number · title · branch. */
function copyEntries(r: HostRequestRow): MenuEntry {
  return {
    type: "submenu",
    value: "copy",
    label: "Copy",
    icon: <IconCopy size={I} />,
    entries: [
      ...(r.url ? [item("copy:link", "Link", () => copyText(r.url!, "the link"))] : []),
      item("copy:number", `Number (${mrMark(r)})`, () => copyText(mrMark(r), "the number")),
      ...(r.title ? [item("copy:title", "Title", () => copyText(r.title!, "the title"))] : []),
      ...(r.headBranch ? [item("copy:branch", `Branch name (${r.headBranch})`, () => copyText(r.headBranch!, "the branch name"))] : []),
    ],
  };
}

/**
 * A request's row (`picked`: it's the one previewed) and the preview's empty places: Show preview ·
 * Open in Compare │ Check out branch… · Refresh │ Copy ▸ · Open in browser │ Ask Claude to review.
 */
export function mrMenu(r: HostRequestRow, opts: { picked?: boolean; selection?: string } = {}): MenuEntry[] {
  return groups(
    opts.selection ? selectionGroup(opts.selection) : [],
    [...(opts.picked ? [] : [item("preview", "Show preview", () => pickRequest(r.number), { icon: <IconPullRequest size={I} /> })]), item("compare", "Open in Compare", later(() => openMr(r)), { icon: <IconDiff size={I} /> })],
    [checkoutItem(r), item("refresh", "Refresh", () => refreshMrs(), { icon: <IconRescan size={I} /> })],
    [copyEntries(r), ...(r.url ? [item("browser", "Open in browser", () => openInBrowser(r.url!), { icon: <IconNewTab size={I} /> })] : [])],
    [item("ask-review", "Ask Claude to review", () => {
      // (who is asked is known only while the entry runs)
      const by = currentEngine();
      later(() => void askReview(r, by))();
    }, { icon: <IconAgent size={I} /> })],
  );
}

/** The list's empty area and toolbar: Refresh │ the filters (the current one ticked). */
export function mrListMenu(): MenuEntry[] {
  const s = useMergeRequests.getState();
  return groups(
    [item("refresh", "Refresh", () => refreshMrs(), { icon: <IconRescan size={I} /> })],
    MR_FILTERS.map((f) => item(`filter:${f.value}`, f.label, () => setMrFilter(f.value as MrFilter), { icon: <IconFilter size={I} />, hint: s.filter === f.value ? "✓" : undefined })),
  );
}

/** A changed file in the preview: Open in Compare at this file │ Copy ▸ path │ the request's own. */
export function mrFileMenu(r: HostRequestRow, f: HostRequestFile): MenuEntry[] {
  return groups(
    [item("compare-file", "Open in Compare at this file", later(() => openMrFile(r, f.path)), { icon: <IconDiff size={I} /> })],
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        entries: [item("copy:path", "Path", () => copyText(f.path, "the path")), ...(f.from ? [item("copy:from", "Old path", () => copyText(f.from!, "the old path"))] : [])],
      },
    ],
    [item("ask-file", `Ask Claude about ${f.path.split("/").pop()} in ${mrMark(r)}`, () => askClaudeAbout(`${f.path} (${f.status}) in ${mrNoun(r.provider)} ${mrMark(r)}${r.title ? ` "${r.title}"` : ""}`), { icon: <IconAgent size={I} /> })],
  );
}

/** A CI check: Open in browser │ Copy ▸ name · link. */
export function mrCheckMenu(c: HostRequestCheck): MenuEntry[] {
  return groups(
    c.url ? [item("browser", "Open in browser", () => openInBrowser(c.url!), { icon: <IconNewTab size={I} /> })] : [],
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [item("copy:name", "Name", () => copyText(c.name, "the name")), ...(c.url ? [item("copy:link", "Link", () => copyText(c.url!, "the link"))] : [])] }],
  );
}

/** A comment: Open in browser │ Copy ▸ text · link │ Ask Claude about it. */
export function mrCommentMenu(r: HostRequestRow, c: HostRequestComment, selection?: string): MenuEntry[] {
  return groups(
    selection ? selectionGroup(selection) : [],
    c.url ? [item("browser", "Open in browser", () => openInBrowser(c.url!), { icon: <IconNewTab size={I} /> })] : [],
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [item("copy:text", "Comment text", () => copyText(c.body, "the comment")), ...(c.url ? [item("copy:link", "Link", () => copyText(c.url!, "the link"), { icon: <IconLink size={I} /> })] : [])] }],
    [item("ask-comment", "Ask Claude about this comment", () => askClaudeAbout(`${c.author ?? "Someone"} on ${mrMark(r)}${r.title ? ` "${r.title}"` : ""}:\n${c.body}`), { icon: <IconComment size={I} /> })],
  );
}
