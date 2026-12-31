import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconBack, IconCode, IconCodeDiff, IconComment, IconCopy, IconCoverage, IconForward, IconOpen, IconPlay, IconSelect, IconViewOptions } from "@pervidere/design-system/icons";
import type { Snapshot } from "@pervidere/schema";
import type { ReactNode } from "react";
import { CALLERS } from "../../graph/callTree.ts";
import { absolutePath, isOutside, type ChangesScope, type ChangesViewKind } from "../../lib/allChanges.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { closeCompareDialog } from "../../lib/compareDialog.ts";
import { displayName } from "../../lib/displayName.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { showCode } from "../../store.ts";
import { useAgent } from "../../lib/agent.ts";
import { setCoverageMode, useCoverage } from "../../lib/coverage.ts";
import { runChangedFiles } from "../../lib/tests.ts";
import { copyText, groups, I } from "../menus/menuParts.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";
import { copySubmenu } from "../menus/elementMenu.tsx";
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
  /** Opens the diagram's Add files: ones the change didn't touch. */
  addFiles?: () => void;
  /** The working tree (not a comparison of commits): its files open in the main window. */
  worktree: boolean;
  /** Paths of the changed files (a file not in it is unchanged). */
  changed: ReadonlySet<string>;
  /** The window's "Hide whitespace changes" switch (IDE-205). */
  whitespace?: { hidden: boolean; toggle: () => void };
  /** The window's Coverage switch (F17): on, why it can't be, flip it. */
  coverage?: { on: boolean; reason?: string; toggle: () => void };
  /** Run tests for my changes (the working tree only). */
  runChanged?: () => void;
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** A file in the main window's Code view (the window closes). Not for one elsewhere in the repository: Code opens the project's own. */
export function openInMainCode(file: string, line = 1) {
  closeCompareDialog();
  showCode();
  openCode({ file, line });
}

function pathCopy(snapshot: Snapshot, path: string, line?: number): MenuEntry {
  const abs = absolutePath(snapshot.rootDir, path);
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
      ...(ctx.worktree && path && !isOutside(path) ? [{ type: "item" as const, value: "main-code", label: "Open in Code", icon: <IconCode size={I} />, onSelect: () => openInMainCode(path, n.loc?.line ?? 1) }] : []),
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
      ...(ctx.worktree && !isOutside(path) ? [{ type: "item" as const, value: "main-code", label: "Open in Code", icon: <IconCode size={I} />, onSelect: () => openInMainCode(path) }] : []),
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
      ...(ctx.addFiles ? [{ type: "item" as const, value: "add-files", label: "Add files to the diagram…", onSelect: ctx.addFiles }] : []),
      ...(ctx.whitespace ? [{ type: "item" as const, value: "whitespace", label: "Hide whitespace changes", hint: ctx.whitespace.hidden ? "✓" : undefined, onSelect: ctx.whitespace.toggle }] : []),
      ...(ctx.coverage ? [{ type: "item" as const, value: "coverage", label: "Coverage", icon: <IconCoverage size={I} />, hint: ctx.coverage.on ? "✓" : undefined, disabled: !!ctx.coverage.reason, onSelect: ctx.coverage.toggle }] : []),
      ...(ctx.runChanged ? [{ type: "item" as const, value: "run-changed", label: "Run tests for my changes", icon: <IconPlay size={I} />, onSelect: ctx.runChanged }] : []),
    ],
  );
}

/**
 * A diff line's Coverage ▸ (F17, the window's switch on: the row carries `data-cov`): Show what's
 * missing in this file · Run its tests with coverage · Copy "fees.ts:5 never ran" · Ask Claude to
 * write a test for the changed lines that never ran.
 */
export function lineCoverageEntries(ctx: ChangesMenuContext, row: HTMLElement, path: string): MenuEntry[] {
  if (!row.dataset.cov) return [];
  const b = Number(row.dataset.b) || 1;
  const words = (row.querySelector<HTMLElement>(".pv-cdiff__cov")?.title || row.title || "").replace(/^⚠ /, "").replace(/: changed and not fully run$/, "");
  const risky = [...(row.closest("section[data-path]")?.querySelectorAll<HTMLElement>("tr[data-risk]") ?? [])].map((r) => Number(r.dataset.b)).filter(Boolean);
  const entries: MenuEntry[] = [
    ...(ctx.worktree
      ? [
          {
            type: "item" as const,
            value: "cov:missing",
            label: "Show what's missing in this file",
            icon: <IconCode size={I} />,
            onSelect: () => {
              if (useCoverage.getState().mode === "off") setCoverageMode("changed");
              openInMainCode(path, risky[0] ?? b);
            },
          },
          { type: "item" as const, value: "cov:run", label: "Run its tests with coverage", icon: <IconPlay size={I} />, onSelect: () => void runChangedFiles([path], "coverage") },
        ]
      : []),
    ...(words ? [{ type: "item" as const, value: "cov:copy", label: `Copy "${words}"`, icon: <IconCopy size={I} />, onSelect: () => copyText(words, "the line's coverage") }] : []),
    ...(risky.length
      ? [
          {
            type: "item" as const,
            value: "cov:ask",
            label: "Ask Claude to write a test for the changed lines that never ran",
            icon: <IconAgent size={I} />,
            onSelect: () => {
              closeCompareDialog();
              askClaudeAbout(`${path}: changed lines ${risky.join(", ")} never ran (or ran partly) in the last coverage run. Please write a test that runs them.`);
            },
          },
        ]
      : []),
  ];
  return entries.length ? [{ type: "submenu", value: "coverage", label: "Coverage", icon: <IconCoverage size={I} />, entries }] : [];
}

/** A diff line's menu: comment (when a request is open), copy, open at it. */
function lineEntries(ctx: ChangesMenuContext, row: HTMLElement, path: string): MenuEntry[] {
  const b = Number(row.dataset.b) || undefined;
  const a = Number(row.dataset.a) || undefined;
  const line = b ?? a;
  const text = row.querySelector(".pv-cdiff__code")?.textContent ?? "";
  const comment = row.querySelector<HTMLButtonElement>(".pv-cdiff__add");
  const section = row.closest("section[data-path]");
  const fold = section?.querySelector<HTMLButtonElement>(".pv-cdiff__fold:not(.pv-cdiff__rest) button");
  const rest = section?.querySelector<HTMLButtonElement>(".pv-cdiff__rest button");
  return groups(
    comment ? [{ type: "item", value: "comment", label: "Comment on this line", icon: <IconComment size={I} />, onSelect: () => comment.click() }] : [],
    [
      { type: "item", value: "copy-line", label: "Copy line", icon: <IconCopy size={I} />, onSelect: () => copyText(text, "the line") },
      ...(line ? [{ type: "item" as const, value: "copy-pl", label: b ? "Copy path:line" : "Copy path:line (before)", onSelect: () => copyText(`${path}:${line}`, "path and line") }] : []),
    ],
    [
      ...(ctx.worktree && b && !isOutside(path) ? [{ type: "item" as const, value: "main-code", label: "Open in Code at this line", icon: <IconCode size={I} />, onSelect: () => openInMainCode(path, b) }] : []),
      ...(fold ? [{ type: "item" as const, value: "whole", label: "Show every line", onSelect: () => fold.click() }] : []),
      ...(rest ? [{ type: "item" as const, value: "rest", label: "Show all of this file's diff", onSelect: () => rest.click() }] : []),
      ...lineCoverageEntries(ctx, row, path),
    ],
  );
}

/** The Review panel's header: open or fold it, the request on its host. */
export function reviewPanelEntries(o: { title: string; open: boolean; toggle: () => void; url?: string }): MenuEntry[] {
  const { url } = o;
  return groups(
    [{ type: "item", value: "review-toggle", label: o.open ? `Fold ${o.title}` : `Open ${o.title}`, icon: <IconComment size={I} />, onSelect: o.toggle }],
    url
      ? [
          { type: "item", value: "request-open", label: "Open in browser", icon: <IconOpen size={I} />, onSelect: () => openInBrowser(url) },
          { type: "item", value: "request-copy", label: "Copy link", icon: <IconCopy size={I} />, onSelect: () => copyText(url, "the link") },
        ]
      : [],
  );
}

/** The Code view's arrows: this file's, and every file's (they press the arrows there are). */
export function foldEntries(root: ParentNode | null | undefined, bar?: HTMLElement | null): MenuEntry[] {
  const arrows = [...(root?.querySelectorAll<HTMLButtonElement>(".pv-allch__file-fold") ?? [])];
  if (!arrows.length) return [];
  const own = bar?.querySelector<HTMLButtonElement>(".pv-allch__file-fold");
  const isOpen = (b: HTMLButtonElement) => b.getAttribute("aria-expanded") === "true";
  const press = (open: boolean) => arrows.filter((b) => isOpen(b) !== open).forEach((b) => b.click());
  return [
    ...(own ? [{ type: "item" as const, value: "fold", label: isOpen(own) ? "Collapse" : "Expand", onSelect: () => own.click() }] : []),
    { type: "item", value: "fold-all", label: "Collapse all files", disabled: !arrows.some(isOpen), onSelect: () => press(false) },
    { type: "item", value: "unfold-all", label: "Expand all files", disabled: arrows.every(isOpen), onSelect: () => press(true) },
  ];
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
    const fold = head?.querySelector<HTMLButtonElement>(".pv-cdiff__fold:not(.pv-cdiff__rest) button") ?? head?.querySelector<HTMLButtonElement>(".pv-cdiff__rest button");
    const extra: MenuEntry[] = [...(fold ? [{ type: "item" as const, value: "whole", label: "Show every line", onSelect: () => fold.click() }] : []), ...foldEntries(m.closest(".pv-allch__code"), m.closest<HTMLElement>(".pv-allch__file-bar"))];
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
  return { entries: groups(sel, windowEntries(ctx), foldEntries(el.closest(".pv-allch__code"))) };
}

