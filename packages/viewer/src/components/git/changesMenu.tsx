import type { MenuEntry } from "@rae/design-system";
import { IconAgent, IconBack, IconCode, IconCodeDiff, IconComment, IconCopy, IconForward, IconSelect, IconViewOptions } from "@rae/design-system/icons";
import type { Snapshot } from "@rae/schema";
import type { ReactNode } from "react";
import { CALLERS } from "../../graph/callTree.ts";
import type { ChangesScope, ChangesViewKind } from "../../lib/allChanges.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { closeCompareDialog } from "../../lib/compareDialog.ts";
import { displayName } from "../../lib/displayName.ts";
import { useExplorer } from "../../store.ts";
import { useAgent } from "../../lib/agent.ts";
import { copySubmenu, copyText, groups, I } from "../menus/elementMenu.tsx";
import { selectedTextAt, selectionGroup } from "../menus/textMenu.tsx";

/*
 * The All changes / Compare window's right-click menus (CLAUDE.md: every surface has one). Rows mark
 * what they are with data attributes, and the window's one handler reads them here:
 *   data-m-el (an element id) · data-m-file (a file path) · data-m-dir (a folder) · data-m-gone
 *   (a removed declaration: goneKey) · data-m-all (All changes) · data-m-copy (a row to copy) ·
 *   a diff line (tr[data-type] inside section[data-path]) · anywhere else: the window's own menu.
 */

type Gone = { path: string; name: string; line: number };
export const goneKey = (g: Gone) => `${g.line}\n${g.path}\n${g.name}`;
export function parseGone(k: string): Gone | undefined {
  const [line, path, ...name] = k.split("\n");
  return line && path ? { path, name: name.join("\n"), line: Number(line) } : undefined;
}

export interface ChangesMenuContext {
  snapshot: Snapshot;
  scope: ChangesScope;
  view: ChangesViewKind;
  /** The views this window offers (Live preview only for a comparison). */
  views: { value: ChangesViewKind; label: string; icon?: ReactNode }[];
  /** Picked, unpicked: as a click does. */
  pick: (s: ChangesScope) => void;
  /** An element (by id) in a view of the window. */
  showIn: (id: string, view: ChangesViewKind) => void;
  go: (p: { scope?: ChangesScope; view?: ChangesViewKind }) => void;
  back?: () => void;
  forward?: () => void;
  allFiles: boolean;
  setAllFiles: (on: boolean) => void;
  /** The working tree (not a comparison of commits): its files open in the main window. */
  worktree: boolean;
  /** Paths of the changed files (a file not in it is unchanged). */
  changed: ReadonlySet<string>;
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** A file in the main window's Code view (the window closes). */
export function openInMainCode(file: string, line = 1) {
  closeCompareDialog();
  const st = useExplorer.getState();
  if (st.viewMode !== "code" && st.beside !== "code") st.setViewMode("code");
  openCode({ file, line });
}

function pathCopy(snapshot: Snapshot, path: string, line?: number): MenuEntry {
  const abs = `${snapshot.rootDir.replace(/\/$/, "")}/${path}`;
  return {
    type: "submenu",
    value: "copy",
    label: "Copy",
    icon: <IconCopy size={I} />,
    entries: [
      { type: "item", value: "copy:name", label: "Name", onSelect: () => copyText(baseName(path) || path, "name") },
      { type: "item", value: "copy:rel", label: "Relative path", onSelect: () => copyText(path, "relative path") },
      { type: "item", value: "copy:abs", label: "Absolute path", onSelect: () => copyText(abs, "path") },
      ...(line ? [{ type: "item" as const, value: "copy:line", label: "Path:line", onSelect: () => copyText(`${path}:${line}`, "path and line") }] : []),
    ],
  };
}

function viewsFor(ctx: ChangesMenuContext, kind: string | undefined): ChangesMenuContext["views"] {
  return ctx.views.filter((v) => v.value !== "preview" && (v.value !== "render" || kind === "component") && (v.value !== "calls" || (kind !== undefined && CALLERS.has(kind as never))));
}

/** An element's menu in the window. */
export function elementEntries(ctx: ChangesMenuContext, id: string): MenuEntry[] {
  const n = ctx.snapshot.nodes[id];
  if (!n) return [];
  const picked = ctx.scope.kind === "el" && ctx.scope.id === id;
  const path = n.filePath;
  const showIn = viewsFor(ctx, n.kind).filter((v) => v.value !== ctx.view);
  return groups(
    [
      { type: "item", value: "pick", label: picked ? "Unpick" : "Pick", icon: <IconSelect size={I} />, onSelect: () => ctx.pick(picked ? { kind: "all" } : { kind: "el", id, path }) },
      { type: "item", value: "diff", label: ctx.changed.has(path) ? "Show diff" : "Show code", icon: <IconCodeDiff size={I} />, onSelect: () => ctx.showIn(id, "code") },
    ],
    [
      ...(showIn.length ? [{ type: "submenu" as const, value: "show-in", label: "Show in", icon: <IconViewOptions size={I} />, entries: showIn.map((v) => ({ type: "item" as const, value: `in:${v.value}`, label: v.label, icon: v.icon, onSelect: () => ctx.showIn(id, v.value) })) }] : []),
      ...(ctx.worktree && path ? [{ type: "item" as const, value: "main-code", label: "Open in Code", icon: <IconCode size={I} />, onSelect: () => openInMainCode(path, n.loc?.line ?? 1) }] : []),
    ],
    [copySubmenu([id]) ?? pathCopy(ctx.snapshot, path, n.loc?.line)],
    n.kind !== "external"
      ? [
          {
            type: "item",
            value: "ask-claude",
            label: "Ask Claude about this change",
            icon: <IconAgent size={I} />,
            onSelect: () => {
              closeCompareDialog();
              useAgent.getState().attach([id]);
            },
          },
        ]
      : [],
  );
}

/** A file's menu in the window. */
export function fileEntries(ctx: ChangesMenuContext, path: string, extra: MenuEntry[] = []): MenuEntry[] {
  const picked = ctx.scope.kind === "file" && ctx.scope.path === path;
  const changed = ctx.changed.has(path);
  return groups(
    [
      { type: "item", value: "pick", label: picked ? "Unpick" : "Pick", icon: <IconSelect size={I} />, onSelect: () => ctx.pick(picked ? { kind: "all" } : { kind: "file", path }) },
      { type: "item", value: "diff", label: changed ? "Show diff" : "Show code", icon: <IconCodeDiff size={I} />, onSelect: () => ctx.go({ scope: { kind: "file", path }, view: "code" }) },
      ...extra,
    ],
    [
      {
        type: "submenu",
        value: "show-in",
        label: "Show in",
        icon: <IconViewOptions size={I} />,
        entries: ctx.views.filter((v) => v.value !== ctx.view && v.value !== "preview").map((v) => ({ type: "item" as const, value: `in:${v.value}`, label: v.label, icon: v.icon, onSelect: () => ctx.go({ scope: { kind: "file", path }, view: v.value }) })),
      },
      ...(ctx.worktree ? [{ type: "item" as const, value: "main-code", label: "Open in Code", icon: <IconCode size={I} />, onSelect: () => openInMainCode(path) }] : []),
    ],
    [pathCopy(ctx.snapshot, path)],
  );
}

/** A removed declaration's menu. */
export function goneEntries(ctx: ChangesMenuContext, g: Gone): MenuEntry[] {
  return groups(
    [{ type: "item", value: "diff", label: "Show its diff", icon: <IconCodeDiff size={I} />, onSelect: () => ctx.go({ scope: { kind: "gone", ...g }, view: ctx.view === "preview" ? "code" : ctx.view }) }],
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        entries: [
          { type: "item", value: "copy:name", label: "Name", onSelect: () => copyText(g.name, "name") },
          { type: "item", value: "copy:line", label: "Path:line (before)", onSelect: () => copyText(`${g.path}:${g.line}`, "path and line") },
        ],
      },
    ],
  );
}

/** The window's own menu (empty space): views, all changes, history, files listed. */
export function windowEntries(ctx: ChangesMenuContext): MenuEntry[] {
  return groups(
    [
      { type: "item", value: "all", label: "Show all changes", disabled: ctx.scope.kind === "all", onSelect: () => ctx.pick({ kind: "all" }) },
      { type: "item", value: "back", label: "Back", icon: <IconBack size={I} />, hint: "⌘[", disabled: !ctx.back, onSelect: () => ctx.back?.() },
      { type: "item", value: "forward", label: "Forward", icon: <IconForward size={I} />, hint: "⌘]", disabled: !ctx.forward, onSelect: () => ctx.forward?.() },
    ],
    [
      { type: "submenu", value: "view", label: "View", icon: <IconViewOptions size={I} />, entries: ctx.views.map((v) => ({ type: "item" as const, value: `view:${v.value}`, label: v.label, icon: v.icon, hint: v.value === ctx.view ? "✓" : undefined, onSelect: () => ctx.go({ view: v.value }) })) },
      { type: "item", value: "files", label: ctx.allFiles ? "List only changed files" : "List all files", onSelect: () => ctx.setAllFiles(!ctx.allFiles) },
    ],
  );
}

/** A diff line's menu: comment (when a request is open), copy, open at it. */
function lineEntries(ctx: ChangesMenuContext, row: HTMLElement, path: string): MenuEntry[] {
  const b = Number(row.dataset.b) || undefined;
  const a = Number(row.dataset.a) || undefined;
  const line = b ?? a;
  const text = row.querySelector(".rae-cdiff__code")?.textContent ?? "";
  const comment = row.querySelector<HTMLButtonElement>(".rae-cdiff__add");
  const section = row.closest("section[data-path]");
  const fold = section?.querySelector<HTMLButtonElement>(".rae-cdiff__fold button");
  return groups(
    comment ? [{ type: "item", value: "comment", label: "Comment on this line", icon: <IconComment size={I} />, onSelect: () => comment.click() }] : [],
    [
      { type: "item", value: "copy-line", label: "Copy line", icon: <IconCopy size={I} />, onSelect: () => copyText(text, "the line") },
      ...(line ? [{ type: "item" as const, value: "copy-pl", label: b ? "Copy path:line" : "Copy path:line (before)", onSelect: () => copyText(`${path}:${line}`, "path and line") }] : []),
    ],
    [
      ...(ctx.worktree && b ? [{ type: "item" as const, value: "main-code", label: "Open in Code at this line", icon: <IconCode size={I} />, onSelect: () => openInMainCode(path, b) }] : []),
      ...(fold ? [{ type: "item" as const, value: "whole", label: "Show every line", onSelect: () => fold.click() }] : []),
    ],
  );
}

/** What a right-click at `target` in the window opens (entries and a header). */
export function changesMenuAt(target: EventTarget | null, ctx: ChangesMenuContext): { entries: MenuEntry[]; title?: ReactNode } {
  const el = target as HTMLElement | null;
  if (!el?.closest) return { entries: [] };
  const sel = selectionGroup(selectedTextAt(target));
  const row = el.closest<HTMLElement>("tr[data-type]");
  const section = row?.closest<HTMLElement>("section[data-path]");
  if (row && section) return { entries: groups(sel, lineEntries(ctx, row, section.dataset.path!)), title: `${baseName(section.dataset.path!)}${row.dataset.b ? `:${row.dataset.b}` : ""}` };
  const m = el.closest<HTMLElement>("[data-m-el], [data-m-file], [data-m-dir], [data-m-gone], [data-m-all], [data-m-copy]");
  if (m?.dataset.mEl) {
    const n = ctx.snapshot.nodes[m.dataset.mEl];
    return { entries: groups(sel, elementEntries(ctx, m.dataset.mEl)), title: n ? displayName(n) : undefined };
  }
  if (m?.dataset.mFile !== undefined && m.dataset.mFile) {
    const head = m.closest("section[data-path]");
    const fold = head?.querySelector<HTMLButtonElement>(".rae-cdiff__fold button");
    const extra: MenuEntry[] = fold ? [{ type: "item", value: "whole", label: "Show every line", onSelect: () => fold.click() }] : [];
    return { entries: groups(sel, fileEntries(ctx, m.dataset.mFile, extra)), title: baseName(m.dataset.mFile) };
  }
  if (m?.dataset.mGone) {
    const g = parseGone(m.dataset.mGone);
    if (g) return { entries: groups(sel, goneEntries(ctx, g)), title: `${g.name} (removed)` };
  }
  if (m && m.dataset.mDir !== undefined) {
    const dir = m.dataset.mDir;
    return { entries: groups(sel, [{ type: "item", value: "copy-dir", label: "Copy folder path", icon: <IconCopy size={I} />, onSelect: () => copyText(dir || ".", "folder path") }]), title: dir || "/" };
  }
  if (m && m.dataset.mCopy !== undefined) {
    const text = (m.textContent ?? "").replace(/\s+/g, " ").trim();
    return { entries: groups(sel, [{ type: "item", value: "copy-row", label: "Copy", icon: <IconCopy size={I} />, onSelect: () => copyText(text, "the row") }]) };
  }
  return { entries: groups(sel, windowEntries(ctx)) };
}

