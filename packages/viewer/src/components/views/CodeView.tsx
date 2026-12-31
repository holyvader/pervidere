import { session } from "../../lib/editorSession.ts";
import { fileViewMenuEntries } from "../../lib/fileViewMenus.ts";
import { copyText, groups as menuGroups } from "../menus/menuParts.ts";
import { FileContracts } from "../contracts/FileContracts.tsx";
import { TestBar } from "../tests/TestBar.tsx";
import { ActionIconButton, BrandMark, ContextMenu, FilterField, FilterRow, type MenuEntry, SegmentedControl, Spinner } from "@pervidere/design-system";
import { pluginLanguageFor, useLanguagesVersion } from "../../lib/pluginLanguages.ts";
import { IconMore, IconBack, IconChevronDown, IconChevronUp, IconClose, IconCodeDiff, IconCopy, IconFile, IconFolder, IconForward, IconPin, IconRevealFile, IconSplit } from "@pervidere/design-system/icons";
import { goToNextChunk, goToPreviousChunk } from "../../lib/codeMirror.ts";
import { fileChangeOf, useFileChange, useGitStatus } from "../../lib/gitStatus.ts";
import { useDiffChanges } from "../../lib/diffChanges.ts";
import { useTreeWalk } from "../../lib/treeDiffView.ts";
import { type Keymap, keyHint, useKeymap } from "../../lib/keymap.ts";
import { canRevealFiles, REVEAL_LABEL, revealFile } from "../../lib/revealFile.ts";
import { copySubmenu, showInSubmenu } from "../menus/elementMenu.tsx";
import { historyEntries } from "../menus/historyMenu.tsx";
import type { Snapshot } from "@pervidere/schema";
import { useLayoutEffect, Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  applyRename,
  cancelRename,
  checkerAnswers,
  closeAllTabs,
  closeGroup,
  closeOtherTabs,
  closeResults,
  closeTab,
  closeTabsToTheRight,
  closeSavedTabs,
  togglePinTab,
  type CodeResults,
  codeBack,
  codeForward,
  focusGroup,
  type GroupSide,
  groupAt,
  moveToOtherGroup,
  openCode,
  type OpenOptions,
  previewRename,
  reopenClosedTab,
  runSearch,
  setTabDiff,
  showDiffHere,
  showTab,
  keepTab,
  splitEditor,
  stepTab,
  useCodeEditor,
} from "../../lib/codeEditor.ts";
import { changeOf, isComparison, sourceOf } from "../../lib/diff.ts";
import { currentFileGroup } from "../menus/diffTabMenu.tsx";
import { KIND_META } from "../../lib/kinds.tsx";
import { hasCode } from "../../lib/nodeDiff.ts";
import { isRasterImage, isSvgFile, hasKeyLevels, opensInCode } from "../../lib/codeFiles.ts";
import { MarkdownPreview } from "./MarkdownPreview.tsx";
import { DocViewSwitch, useDocMode } from "./DocViewSwitch.tsx";
import { ImagePreview, SvgPreview } from "./ImagePreview.tsx";
import { showCode, useExplorer } from "../../store.ts";
import { effectiveView, isFileView } from "../../lib/viewModel.ts";
import { fileCan, noViewWhy } from "../../lib/fileViews.ts";
import { fileNoticeMenuEntries } from "../../lib/fileViewMenus.ts";
import { FileViewSwitch, PanelToggles } from "./FileViewSwitch.tsx";
import { resultsCount } from "./resultsCount.ts";
import { FileIcon, HitCode, ProblemText } from "./HitCode.tsx";
import { OpenTabsMenu } from "./OpenTabsMenu.tsx";
import { showProblems, useProblems } from "../../lib/problems.ts";
import { RenderTreeView } from "./RenderTreeView.tsx";
import { CallTreeView } from "./CallTreeView.tsx";
import { findInCurrent, saveCurrent, shownState } from "../../lib/codeEditorSession.ts";
import { topKeys } from "../../lib/keyLevels.ts";
import { keyPickEntries } from "../menus/keyMenu.tsx";
import { KeyCrumbs } from "./KeyCrumbs.tsx";
import { StatusSlot, StatusText } from "../StatusBar.tsx";
import { ViewKeys } from "../ViewKeys.tsx";

import type { FormatterInfo } from "../../lib/api.ts";
import { formatterLabel, loadFormatter } from "../../lib/formatter.ts";
import { Editor } from "./CodeEditor.tsx";
import { ReadOnlyBadge, type ReadOnlyWhy } from "./ReadOnlyBadge.tsx";
import "../syntax.css";
import "./codeView.css";
import { ViewStrip } from "./ViewStrip.tsx";
import { Watermark } from "./Watermark.tsx";
import { showSideView } from "../../lib/sideViews.ts";
import { checkSetup, closeWelcome, openWelcome, useWelcome, useWelcomeOpens, welcomeIn } from "../../lib/welcome.ts";
import { isAway } from "../../lib/workspace.ts";
import { openMenu, openMenuBelow } from "../../lib/menuHost.ts";
import { useStatusItem } from "../../lib/statusItems.ts";
import { lineMenu } from "../statusMenu.tsx";
import { WelcomeView } from "../welcome/WelcomeView.tsx";
import { welcomeTabEntries } from "../welcome/welcomeMenus.tsx";
import { nodesOfKind } from "../../graph/perProject.ts";

const LETTER = { added: "A", changed: "M", removed: "D" } as const;
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? "⌘" : "Ctrl+";

/** The Code view's keys (the status bar's keyboard button). */
const ALT = isMac ? "⌥" : "Alt+";
const SHIFT = isMac ? "⇧" : "Shift+";
const CTRL = isMac ? "⌃" : "Ctrl+";
/** The Code view's keys, as the keymap picked binds them (lib/ideKeys.ts: JetBrains' editing keys). */
function codeKeys(keymap: Keymap) {
  const jb = keymap === "jetbrains";
  return [
    { keys: [`${MOD}click`, jb ? `${MOD}B` : "F12"], does: "Go to declaration" },
    { keys: [jb ? `${ALT}F7` : "⇧F12"], does: "Find usages" },
    { keys: ["⌥F12"], does: "Peek declaration" },
    { keys: [isMac ? "⇧⌘B" : "Ctrl+Shift+B"], does: "Go to type definition" },
    { keys: [isMac ? "⌥⌘B" : "Ctrl+Alt+B"], does: "Go to implementation" },
    { keys: [jb ? "⇧F6" : "F2"], does: "Rename" },
    { keys: [`${ALT}↵`], does: "Context actions: fixes and intentions" },
    ...(jb
      ? [
          { keys: [isMac ? "⌥↑" : "Ctrl+W", isMac ? "⌥↓" : "Ctrl+Shift+W"], does: "Extend / shrink selection" },
          { keys: [`${ALT}${SHIFT}↑`, `${ALT}${SHIFT}↓`], does: "Move line" },
          { keys: [`${MOD}${SHIFT}↑`, `${MOD}${SHIFT}↓`], does: "Move statement" },
          { keys: [`${MOD}D`], does: "Duplicate line or selection" },
          { keys: [isMac ? "⌘⌫" : "Ctrl+Y"], does: "Delete line" },
          { keys: [isMac ? "⌃G" : "Alt+J", isMac ? "⌃⌘G" : "Ctrl+Alt+Shift+J"], does: "Add next occurrence / all" },
          { keys: [`${MOD}/`, isMac ? "⌥⌘/" : "Ctrl+Shift+/"], does: "Comment line / block" },
          { keys: ["F2", `${SHIFT}F2`], does: "Next / previous problem" },
          { keys: [`${MOD}${ALT}O`], does: "Optimize imports" },
          { keys: [`${SHIFT}↵`, `${MOD}${ALT}↵`], does: "New line below / above" },
          { keys: [`${CTRL}${SHIFT}J`], does: "Join lines" },
        ]
      : []),
    { keys: [`${MOD}P`], does: "Go to file (# symbol, @ in this file, : line)" },
    { keys: [isMac ? "⇧⌘O" : "Ctrl+Shift+O"], does: "Go to a symbol in this file" },
    { keys: [`${MOD}T`], does: "Go to a symbol in the project" },
    { keys: [jb && isMac ? "⌘L" : keyHint("line")], does: "Go to line" },
    { keys: [isMac ? "⇧⌘F" : "Ctrl+Shift+F"], does: "Find in files" },
    { keys: [`${MOD}S`], does: "Save" },
    { keys: [`${MOD}\\`], does: "Split the editor" },
    { keys: [`${MOD}[`, `${MOD}]`], does: "Back / Forward" },
    { keys: [keyHint("prevTab"), keyHint("nextTab")], does: "Previous / next tab" },
    { keys: [keyHint("recentFiles")], does: "Recent files" },
  ];
}

const baseName = (file: string) => file.slice(file.lastIndexOf("/") + 1);
const dirName = (file: string) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");

/** Typing somewhere other than the code (a field, the pickers): the view's keys stay out of it. */
const typingElsewhere = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el?.closest?.("input, textarea, [contenteditable]") && !el.closest(".cm-editor");
};

/**
 * The Code view (View menu → Code): the files opened, as an editor's tabs, and the one shown with
 * an IDE's moves on its names — ⌘ / Ctrl-click, F12 or ⌘B go to the declaration, ⇧F12 or ⌥F7 list
 * the usages under the code (lib/codeEditor.ts). A Project tree row opens its file here.
 */
export function CodeView() {
  const snapshot = useExplorer((s) => s.snapshot);
  const active = useCodeEditor((s) => s.active);
  const split = useCodeEditor((s) => !!s.other);
  const side = useCodeEditor((s) => s.side);

  // the Welcome tab lives in the left group, with or without a file beside it (lib/welcome.ts)
  const welcome = useWelcome((s) => !!snapshot && !isAway(snapshot) && !!s.tabs[snapshot.rootDir]);

  const root = useRef<HTMLDivElement>(null);
  // Temporary layout only. A manual toggle during the split supersedes it.
  useLayoutEffect(() => {
    const ex = useExplorer.getState();
    if (!split || !ex.panels.diagram || ex.panels.preview || ex.visible.length || !root.current || root.current.clientWidth >= 1440) return;
    const folded = { ...ex.panels, diagram: false };
    useExplorer.setState({ panels: folded, area: "editor" });
    return () => {
      if (useExplorer.getState().panels === folded) useExplorer.setState({ panels: ex.panels });
    };
  }, [split]);
  // the view's own keys (VS Code's): ⇧⌘T the tab closed last, ⌘\ split, ⇧⌘F, ⌘S, ⌘F; beside another
  // view (store `beside`) only while the focus is in it
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || typingElsewhere(e.target) || useExplorer.getState().codeView) return;
      if (!isFileView(useExplorer.getState().viewMode) && !root.current?.contains(document.activeElement)) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      // (⌘P, ⌘T, ⇧⌘O, ⌃G are the window's: QuickOpen.tsx)
      if (mod && e.shiftKey && !e.altKey && k === "t") reopenClosedTab();
      else if (mod && e.shiftKey && !e.altKey && k === "f") showSideView("search", window.getSelection()?.toString().split("\n")[0] || caretName());
      else if (mod && !e.shiftKey && !e.altKey && k === "s") void saveCurrent();
      else if (mod && !e.shiftKey && !e.altKey && k === "f") findInCurrent();
      else if (mod && !e.shiftKey && !e.altKey && e.key === "\\") splitEditor();
      // the tab before / after (⇧⌘[ / ⇧⌘], a browser's; Ctrl+Page Up / Down too, VS Code's)
      else if (isMac && e.metaKey && e.shiftKey && !e.altKey && (e.code === "BracketLeft" || e.code === "BracketRight")) stepTab(e.code === "BracketRight" ? 1 : -1);
      else if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && (e.key === "PageUp" || e.key === "PageDown")) stepTab(e.key === "PageDown" ? 1 : -1);
      // (⌘1 – ⌘3 are the file's views, the window's: App.tsx; a click focuses a group)
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!snapshot) return null;
  return (
    <div ref={root} className="pv-view pv-codev">
      <CodeStatus snapshot={snapshot} />
      {active || welcome ? (
        <>
          <div className="pv-codev__main">
            <div className="pv-codev__groups" data-split={split || undefined}>
              <Group snapshot={snapshot} side="left" focused={side === "left"} split={split} />
              {split && <Group snapshot={snapshot} side="right" focused={side === "right"} split={split} />}
            </div>
            <RenameBox />
          </div>
        </>
      ) : (
        <>
        <ViewStrip label="Open files" views={false} tools={<PanelToggles />} />
        <div className="pv-codev__empty-area">
          <Watermark
            rows={[
              ["Open a file", `${MOD}P`],
              ["Go to a symbol", `${MOD}T`],
              ["Find in files", isMac ? "⇧⌘F" : "Ctrl+Shift+F"],
              ["Go to declaration", keyHint("declaration")],
              ["Find usages", keyHint("usages")],
            ]}
          />
        </div>
        </>
      )}
    </div>
  );
}

/**
 * An editor group: its tabs, the path of the file shown, the editor. Split (⌘\), there are two side
 * by side; the focused one (a click or the focus in it) is where moves, pickers and ⌘S act.
 */
function Group({ snapshot, side, focused, split }: { snapshot: Snapshot; side: GroupSide; focused: boolean; split: boolean }) {
  const rev = useExplorer((s) => s.snapshotName);
  const group = useCodeEditor(useShallow((s) => groupAt(s, side) ?? { tabs: [] as string[], active: undefined }));
  const { tabs } = group;
  const welcomeTabs = useWelcome((s) => s.tabs);
  const welcome = side === "left" && !isAway(snapshot) ? welcomeIn(welcomeTabs, snapshot.rootDir, group.active) : { open: false, shown: false };
  // the Welcome tab in front: no file shown in this group
  const active = welcome.shown ? undefined : group.active;
  const previewTab = useCodeEditor((s) => s.preview[side]);
  const strip = useRef<HTMLDivElement>(null);
  const canBack = useCodeEditor((s) => s.past.length > 0);
  const canForward = useCodeEditor((s) => s.future.length > 0);
  const busy = useCodeEditor((s) => s.busy);
  const dirty = useCodeEditor((s) => s.dirty);
  const pinned = useCodeEditor((s) => s.pinned);
  const diffTabs = useCodeEditor((s) => s.diff);
  const git = useGitStatus((s) => (s.dir === snapshot.rootDir ? s.status : undefined));
  const [tabMenu, setTabMenu] = useState<{ at: { x: number; y: number }; file: string }>();
  const [pathMenu, setPathMenu] = useState<{ x: number; y: number }>();
  // acting on a tab of the other group: it's focused first (every action works on the focused one)
  const here = () => focusGroup(side);

  // two tabs of the same name: their folder beside it
  const labels = useMemo(() => {
    const count = new Map<string, number>();
    for (const t of tabs) count.set(baseName(t), (count.get(baseName(t)) ?? 0) + 1);
    return new Map(tabs.map((t) => [t, count.get(baseName(t))! > 1 ? baseName(dirName(t)) : ""]));
  }, [tabs]);
  const fileIds = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of nodesOfKind(snapshot, "module")) m.set(n.filePath, n.id);
    return m;
  }, [snapshot]);

  const source = sourceOf(snapshot);
  const exact = checkerAnswers(snapshot);
  // a Markdown file: its page, its source, or both (an SVG too: its picture; another image is shown as its picture alone)
  const mdMode = useDocMode(active);
  const picture = !!active && isRasterImage(active);
  // the group's view of its file (design: per-file views): the one remembered, else Code for a file without it
  const index = useExplorer((s) => s.index);
  const remembered = useExplorer((s) => s.groupViews[side]);
  const view = active ? effectiveView(remembered, fileCan(snapshot, index, active)) : "code";
  const fallback = !!active && !mdMode && view !== remembered && remembered !== "code" ? remembered : undefined;
  const [compact, setCompact] = useState<{ x: number; y: number }>();
  const compactMenu = (): MenuEntry[] => menuGroups(
    fileViewMenuEntries({ file: active, shown: view, can: fileCan(snapshot, index, active), panels: useExplorer.getState().panels,
      onView: (v) => useExplorer.getState().setFileView(v, side), onPanel: (p) => useExplorer.getState().setPanel(p) }),
    [
      { type: "item", label: "Back", value: "back", hint: keyHint("back"), onSelect: codeBack, disabled: !canBack },
      { type: "item", label: "Forward", value: "forward", hint: keyHint("forward"), onSelect: codeForward, disabled: !canForward },
      { type: "item", label: "Split editor", value: "split", hint: keyHint("split"), onSelect: () => splitEditor(), disabled: !active },
    ],
  );
  const [noticeMenu, setNoticeMenu] = useState<{ x: number; y: number }>();
  return (
    <section className="pv-codev__group-pane" data-focused={(split && focused) || undefined} aria-label={split ? `${side === "left" ? "Left" : "Right"} editor group` : undefined} onMouseDownCapture={here} onFocusCapture={here}>
      <ViewStrip
        label="Open files"
        views={false}
        strip={strip}
        tools={
          <>
            <OpenTabsMenu
              strip={strip}
              active={active}
              entries={() =>
                tabs.map((f): MenuEntry => ({
                  type: "item",
                  value: f,
                  label: f === active ? <b>{baseName(f)}</b> : baseName(f),
                  icon: <IconFile size={14} />,
                  hint: dirty[f] ? "unsaved" : baseName(dirName(f)),
                  onSelect: () => (here(), showTab(f)),
                }))
              }
            />
            <span className="pv-codev__compact" data-menu="" onContextMenu={(e) => { e.preventDefault(); setCompact({ x: e.clientX, y: e.clientY }); }}>
              <ActionIconButton label="Editor views and navigation" icon={<IconMore />} size="2xs" aria-haspopup="menu" onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setCompact({ x: r.left, y: r.bottom });
              }} />
              <ContextMenu at={compact ?? null} onClose={() => setCompact(undefined)} entries={compact ? compactMenu() : []} />
            </span>
            <span className="pv-codev__actions">
              {busy && focused && <Spinner size="xs" />}
              {(!split || side === "right") && (
                <>
                  <ActionIconButton label={`Back (${MOD}[)`} icon={<IconBack />} size="2xs" disabled={!canBack} onClick={codeBack} />
                  <ActionIconButton label={`Forward (${MOD}])`} icon={<IconForward />} size="2xs" disabled={!canForward} onClick={codeForward} />
                </>
              )}
              {!split && <ActionIconButton label={`Split editor (${MOD}\\)`} icon={<IconSplit />} size="2xs" disabled={!active} onClick={() => splitEditor()} />}
              {/* the right panels' toggles: at the strip's right end (the last group's) */}
              {(!split || side === "right") && <PanelToggles />}
            </span>
            {split && <ActionIconButton label="Close this group" icon={<IconClose />} size="2xs" onClick={() => (here(), closeGroup())} />}
          </>
        }
      >
          {welcome.open && <WelcomeTab root={snapshot.rootDir} shown={welcome.shown} files={tabs.length} here={here} />}
          {tabs.map((file) => {
            const id = fileIds.get(file);
            // the working tree: the same answer as Show diff's (contract IDE-135)
            const changed = fileChangeOf(snapshot, git?.compared, git?.files.find((f) => f.path === file), file);
            const change = isComparison(snapshot) ? (id ? changeOf(snapshot, id) : undefined) : changed?.change;
            const ref = changed?.diff?.ref ?? git?.compared?.ref ?? "HEAD";
            return (
              <div
                key={file}
                role="tab"
                aria-selected={file === active}
                className="pv-rtree__tab"
                data-change={change}
                data-preview={previewTab === file || undefined}
                onDoubleClick={() => (here(), keepTab(file))}
                onAuxClick={(e) => e.button === 1 && (e.preventDefault(), here(), closeTab(file))}
                onContextMenu={(e) => (e.preventDefault(), here(), setTabMenu({ at: { x: e.clientX, y: e.clientY }, file }))}
              >
                <button type="button" className="pv-rtree__tab-open" title={`${file}${previewTab === file ? "\nPreview: the next file you click takes this tab. Double-click or edit keeps it." : ""}\nMiddle click closes`} onClick={() => (here(), showTab(file))}>
                  {pinned.includes(file) && <IconPin size={11} className="pv-codev__tab-pin" aria-label="Pinned" />}
                  <span className="pv-codev__tab-name">{baseName(file)}</span>
                  {labels.get(file) && <span className="pv-codev__tab-dir">{labels.get(file)}</span>}
                  {change && <span className="pv-codev__tab-change">{LETTER[change]}</span>}
                  {diffTabs[file] && !isComparison(snapshot) && <span className="pv-codev__tab-diff" title={`Shown as a diff against ${ref}`}>↔ {ref}</span>}
                </button>
                <button
                  type="button"
                  className="pv-rtree__tab-close pv-codev__tab-close"
                  data-dirty={dirty[file] || undefined}
                  aria-label={dirty[file] ? `Close ${baseName(file)} (unsaved changes)` : `Close ${baseName(file)}`}
                  title={dirty[file] ? `Unsaved changes: ${MOD}S saves` : "Close"}
                  onClick={() => (here(), closeTab(file))}
                >
                  <span className="pv-codev__tab-x">✕</span>
                  {dirty[file] && <span className="pv-codev__tab-dot">●</span>}
                </button>
              </div>
            );
          })}
      </ViewStrip>
      {welcome.shown && <WelcomeView snapshot={snapshot} files={tabs.length} />}
      {active && (
        <>
          <div className="pv-codev__path pv-crumbs">
            <span className="pv-codev__crumbs" data-menu="" tabIndex={-1} title={active} onContextMenu={(e) => (e.preventDefault(), setPathMenu({ x: e.clientX, y: e.clientY }))}>
              <PathCrumbs snapshot={snapshot} file={active} />
            </span>
            <ContextMenu at={pathMenu ?? null} onClose={() => setPathMenu(undefined)} title={active} entries={pathMenu ? pathMenuEntries(snapshot, active) : []} />
            {!exact && <ReadOnlyBadge why={readOnlyWhy(snapshot, source.label)} />}
            <ProblemsCount file={active} />
            {exact && <FileContracts key={`contracts:${active}`} file={active} />}
            {dirty[active] && <span className="pv-codev__unsaved">unsaved · {MOD}S</span>}
            {!picture && <DiffTools snapshot={snapshot} file={active} side={side} inCode={view === "code"} />}
            {mdMode ? <DocViewSwitch side={side} file={active} mode={mdMode} /> : <FileViewSwitch side={side} file={active} />}
          </div>
          {fallback && (
            <div className="pv-fileview__notice" role="status" data-menu="" tabIndex={-1} onContextMenu={(e) => (e.preventDefault(), e.stopPropagation(), setNoticeMenu({ x: e.clientX, y: e.clientY }))}>
              <span>{noViewWhy(fallback, active)}. Showing Code; the {fallback === "tree" ? "Render tree" : "Call tree"} comes back on the next file that has one.</span>
              <button type="button" className="pv-fileview__notice-btn" onClick={() => useExplorer.getState().setFileView("code", side)}>
                Stay on Code
              </button>
              <ContextMenu
                at={noticeMenu ?? null}
                onClose={() => setNoticeMenu(undefined)}
                entries={fileNoticeMenuEntries(fallback, active, () => useExplorer.getState().setFileView("code", side))}
              />
            </div>
          )}
          {view === "tree" ? (
            <div className="pv-fileview__body">
              <RenderTreeView file={active} side={side} />
            </div>
          ) : view === "calls" ? (
            <div className="pv-fileview__body">
              <CallTreeView file={active} side={side} />
            </div>
          ) : (
          <>
          {exact && !picture && <TestBar file={active} />}
          <div className="pv-codev__scroll" data-md={mdMode}>
            {picture ? (
              <ImagePreview root={snapshot.rootDir} file={active} sha={sourceOf(snapshot).sha} version={snapshot} />
            ) : (
              <Editor snapshot={snapshot} file={active} rev={rev} side={side} focused={focused} />
            )}
            {mdMode && mdMode !== "code" && (isSvgFile(active) ? <SvgPreview file={active} /> : <MarkdownPreview key={active} side={side} mode={mdMode} file={active} root={snapshot.rootDir} sha={sourceOf(snapshot).sha} />)}
          </div>
          </>
          )}
        </>
      )}
      <ContextMenu at={tabMenu?.at ?? null} onClose={() => setTabMenu(undefined)} entries={tabMenu ? tabMenuEntries(snapshot, tabMenu.file, tabs, split) : []} />
    </section>
  );
}

/** The Welcome tab, before the files' (lib/welcome.ts). */
function WelcomeTab({ root, shown, files, here }: { root: string; shown: boolean; files: number; here: () => void }) {
  const opens = useWelcomeOpens();
  return (
    <div
      role="tab"
      aria-selected={shown}
      className="pv-rtree__tab"
      data-welcome-tab=""
      onAuxClick={(e) => e.button === 1 && (e.preventDefault(), closeWelcome(root))}
      onContextMenu={(e) => (here(), openMenu(e, () => welcomeTabEntries({ opens, files, check: () => void checkSetup(root) }), "Welcome"))}
    >
      <button type="button" className="pv-rtree__tab-open" title="Welcome: what this checkout needs and where to start" onClick={() => openWelcome(root)}>
        <span aria-hidden style={{ display: "inline-flex" }}><BrandMark size={16} /></span>
        <span className="pv-codev__tab-name">Welcome</span>
      </button>
      <button type="button" className="pv-rtree__tab-close pv-codev__tab-close" aria-label="Close Welcome" title="Close" onClick={() => closeWelcome(root)}>
        <span className="pv-codev__tab-x">✕</span>
      </button>
    </div>
  );
}

/** Why a snapshot's files can't be edited, and how to get to ones that can. */
function readOnlyWhy(s: Snapshot, label: string): ReadOnlyWhy {
  if (s.diff)
    return {
      why: `This comparison shows its files as they are in ${label}, not the files on disk: an edit couldn't be saved anywhere.`,
      fix: "To edit, leave the comparison and pick Working tree in the branch menu (toolbar), then open the file again.",
    };
  return {
    why: `This snapshot is of ${label}, a commit, not the files on disk: an edit couldn't be saved anywhere.`,
    fix: "To edit, pick Working tree in the branch menu (toolbar), then open the file again.",
  };
}

/** The name the caret is on in the file shown (for ⇧⌘F's first query). */
function caretName(): string {
  const { active, caret } = useCodeEditor.getState();
  return (active && caret[active]?.name) || "";
}

/** A tab's right-click menu (VS Code's): close tabs, pin, split, then Copy ▸ / Show in ▸ / Reveal in Finder. */
function tabMenuEntries(snapshot: Snapshot, file: string, tabs: string[], split: boolean): MenuEntry[] {
  const at = tabs.indexOf(file);
  const { closed, pinned, dirty, diff, preview } = useCodeEditor.getState();
  const isPinned = pinned.includes(file);
  // VS Code's tab menu: closing, then pinning and groups, then copy and reveal
  return menuGroups(
    // a diff tab (from Changes): back to the file's current code (AC3)
    currentFileGroup(file, !!diff[file] && !isComparison(snapshot)),
    [
      { type: "item", value: "close", label: "Close", onSelect: () => closeTab(file) },
      { type: "item", value: "others", label: "Close others", disabled: tabs.length < 2, onSelect: () => closeOtherTabs(file) },
      { type: "item", value: "right", label: "Close to the right", disabled: at === tabs.length - 1, onSelect: () => closeTabsToTheRight(file) },
      { type: "item", value: "saved", label: "Close saved", disabled: !tabs.some((t) => !dirty[t] && !pinned.includes(t)), onSelect: closeSavedTabs },
      { type: "item", value: "all", label: "Close all", onSelect: closeAllTabs },
      { type: "item", value: "reopen", label: "Reopen closed tab", hint: keyHint("reopenTab"), disabled: !closed.length, onSelect: reopenClosedTab },
    ],
    [
      ...(preview.left === file || preview.right === file ? [{ type: "item" as const, value: "keep", label: "Keep open", hint: "double-click", onSelect: () => keepTab(file) }] : []),
      { type: "item", value: "pin", label: isPinned ? "Unpin tab" : "Pin tab", icon: <IconPin size={14} />, onSelect: () => togglePinTab(file) },
      { type: "item", value: "split", label: split ? "Open in the other group" : "Split right", icon: <IconSplit size={14} />, hint: split ? undefined : keyHint("split"), onSelect: () => splitEditor(file) },
      { type: "item", value: "move", label: split ? "Move to the other group" : "Move into a new group", disabled: !split && tabs.length < 2, onSelect: () => moveToOtherGroup(file) },
      ...(split ? [{ type: "item" as const, value: "close-group", label: "Close this group", onSelect: closeGroup }] : []),
    ],
    historyEntries(file),
    pathMenuEntries(snapshot, file),
  );
}

/** A file's Copy ▸, Show in ▸ and Reveal in Finder: the tab menu's last group, and the path bar's menu. */
function pathMenuEntries(snapshot: Snapshot, file: string): MenuEntry[] {
  const fileNode = Object.values(snapshot.nodes).find((n) => n.kind === "module" && n.filePath === file);
  const abs = `${snapshot.rootDir.replace(/\/$/, "")}/${file}`;
  const copy: MenuEntry = fileNode
    ? copySubmenu([fileNode.id])!
    : {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={14} />,
        entries: [
          { type: "item", value: "copy:name", label: "Name", onSelect: () => copyText(baseName(file), "name") },
          { type: "item", value: "copy:rel", label: "Relative path", onSelect: () => copyText(file, "relative path") },
          { type: "item", value: "copy:abs", label: "Absolute path", onSelect: () => copyText(abs, "path") },
        ],
      };
  const showIn = fileNode ? showInSubmenu(fileNode.id) : undefined;
  return [
    copy,
    ...(showIn ? [showIn] : []),
    ...(canRevealFiles() ? [{ type: "item" as const, value: "reveal-os", label: REVEAL_LABEL, icon: <IconRevealFile size={14} />, onSelect: () => void revealFile(abs).catch((e: Error) => useExplorer.getState().notify(e.message, "failed")) }] : []),
  ];
}

/** The path bar's problem count: a click lists them under the code. */
/** A file's language, by its extension (the status bar). */
const LANGUAGES: Record<string, string> = { ts: "TypeScript", tsx: "TypeScript JSX", mts: "TypeScript", cts: "TypeScript", js: "JavaScript", jsx: "JavaScript JSX", mjs: "JavaScript", cjs: "JavaScript", json: "JSON", jsonc: "JSON", yaml: "YAML", yml: "YAML", css: "CSS", scss: "SCSS", md: "Markdown", mdx: "MDX", html: "HTML" };

/**
 * The Code view's part of the status bar: its keys on the left (approximate off the working tree);
 * the caret's line and column, the language and the unsaved files on the right.
 */
function CodeStatus({ snapshot }: { snapshot: Snapshot }) {
  const index = useExplorer((s) => s.index);
  const [keymap] = useKeymap();
  const side = useCodeEditor((s) => s.side);
  const file = useCodeEditor((s) => s.active);
  const behind = useWelcome((s) => side === "left" && !isAway(snapshot) && welcomeIn(s.tabs, snapshot.rootDir, file).shown);
  const active = behind ? undefined : file;
  const view = useExplorer((s) => s.groupViews[side]);
  const line = useCodeEditor((s) => (s.active ? s.caret[s.active]?.line : undefined));
  const col = useCodeEditor((s) => (s.active ? s.caret[s.active]?.col : undefined));
  const eol = useCodeEditor((s) => s.eol);
  const unsaved = useCodeEditor((s) => Object.keys(s.dirty).length);
  const exact = checkerAnswers(snapshot);
  const ext = active?.split(".").pop()?.toLowerCase() ?? "";
  // the project's formatter for this file (its indentation; ⌥⌘L, on save)
  const [fmt, setFmt] = useState<{ key: string; info: FormatterInfo }>();
  const fmtKey = active ? `${snapshot.rootDir}\u0000${active}` : "";
  useEffect(() => {
    if (!active) return;
    let live = true;
    void loadFormatter(snapshot.rootDir, active).then((info) => live && setFmt({ key: `${snapshot.rootDir}\u0000${active}`, info }));
    return () => {
      live = false;
    };
  }, [snapshot.rootDir, active]);
  const info = fmt?.key === fmtKey ? fmt.info : undefined;
  const fmtName = formatterLabel(info);
  const indent = info && `${info.indent.tabs ? "Tab" : `${info.indent.width} spaces`}${fmtName ? ` · ${fmtName}${info.missing ? " (not installed)" : ""}` : ""}`;
  const shows = { line: useStatusItem("line"), language: useStatusItem("language"), format: useStatusItem("format") };
  return (
    <>
      <StatusSlot side="left">
        {/* the files on disk need no word (LOOK-R33): what is looked at instead of them does */}
        {exact ? (
          isAway(snapshot) && <StatusText title="What the Code view shows">{sourceOf(snapshot).label}</StatusText>
        ) : (
          <StatusText title="This snapshot isn't the files on disk: declarations and usages come from its relations">Approximate: not the working tree</StatusText>
        )}
      </StatusSlot>
      <StatusSlot side="right">
        {(active ? effectiveView(view, fileCan(snapshot, index, active)) : "code") === "code" && <ViewKeys area="editor" title="Code keys" shortcuts={codeKeys(keymap)} />}
      </StatusSlot>
      {active && (
        <StatusSlot side="right">
          {unsaved > 0 && (
            <span className="pv-status__text pv-status__count" data-change="changed" title={`Unsaved files: ${MOD}S saves the one shown`}>
              {unsaved} unsaved
            </span>
          )}
          {shows.line && (
            <button type="button" className="pv-status__line" aria-haspopup="menu" title="Go to a line, line endings and indentation" onClick={(e) => openMenuBelow(e.currentTarget, lineMenu({ eol, indent }), "This file")}>
              Ln {line ?? 1}, Col {(col ?? 0) + 1}
            </button>
          )}
          {shows.format && eol && <span className="pv-status__text">{eol}</span>}
          {shows.format && info && (
            <span
              className="pv-status__text"
              title={
                !fmtName
                  ? "No formatter configured: the editor's indentation"
                  : info.missing
                    ? `${fmtName} is configured (${info.config}) but not installed in this repository`
                    : `Formatted with ${fmtName} (${info.config})${info.eslint || info.name === "biome" ? `, its linter's safe fixes first${info.eslint ? ` (ESLint, ${info.eslint.config})` : ""}` : ""}: ⌥${MOD}L reformats, and saving does (Settings → Editor)`
              }
            >
              {indent}
            </span>
          )}
          {shows.language && <span className="pv-status__text">{LANGUAGES[ext] ?? (active && pluginLanguageFor(active)?.label) ?? (ext.toUpperCase() || "Text")}</span>}
        </StatusSlot>
      )}
    </>
  );
}

function ProblemsCount({ file }: { file: string }) {
  const problems = useCodeEditor((s) => s.problems[file]);
  if (!problems?.length) return null;
  const errors = problems.filter((p) => p.severity === "error").length;
  const warnings = problems.length - errors;
  return (
    <button type="button" className="pv-codev__problems" data-severity={errors ? "error" : "warning"} onClick={() => showProblems(true)} title="TypeScript's problems in this file">
      {errors ? `${errors} ${errors === 1 ? "error" : "errors"}` : ""}
      {errors && warnings ? " · " : ""}
      {warnings ? `${warnings} ${warnings === 1 ? "warning" : "warnings"}` : ""}
    </button>
  );
}

/**
 * A changed file's diff against HEAD (or the base branch: the Changes view's choice; or an assistant's
 * start, for what was committed since: `fileChangeOf`, contract IDE-135): the toggle,
 * and while it's on, which change the caret is in with the previous / next arrows (F7 / ⇧F7).
 * It stands at the row's right end, the toggle last, so nothing on the row moves it (contract IDE-133).
 * In a tree (not `inCode`) the diff is in the tree, and the arrows walk its changes (contract IDE-134).
 */
function DiffTools({ snapshot, file, side, inCode }: { snapshot: Snapshot; file: string; side: GroupSide; inCode: boolean }) {
  const compared = useGitStatus((s) => (s.dir === snapshot.rootDir ? s.status?.compared?.ref : undefined));
  const against = useFileChange(snapshot, file)?.diff;
  const ref = against?.ref ?? compared ?? "HEAD";
  const on = useCodeEditor((s) => !!s.diff[file]);
  // (in a tree: its own changes, and its own walk between them: lib/treeDiffView.ts)
  const inText = useDiffChanges((s) => (s.file === file ? s : undefined));
  const walk = useTreeWalk((s) => (s[side]?.file === file ? s[side] : undefined));
  const changes = inCode ? inText : walk;
  if (isComparison(snapshot) || (!against && !on)) return null;
  const step = (next: boolean) => {
    if (!inCode) return walk?.go(next ? 1 : -1);
    const view = session.current?.view;
    if (!view) return;
    (next ? goToNextChunk : goToPreviousChunk)(view);
    view.focus();
  };
  return (
    <span className="pv-codev__diff">
      {on && changes && (
        <>
          <span className="pv-codev__diff-count">{changes.count ? `${changes.at ? `change ${changes.at} of ` : ""}${changes.count}${changes.at ? "" : changes.count === 1 ? " change" : " changes"}` : "no changes"}</span>
          <ActionIconButton label="Previous change (⇧F7)" icon={<IconChevronUp />} size="2xs" disabled={!changes.count} onClick={() => step(false)} />
          <ActionIconButton label="Next change (F7)" icon={<IconChevronDown />} size="2xs" disabled={!changes.count} onClick={() => step(true)} />
        </>
      )}
      {on && <span className="pv-codev__diff-count" data-ref="">Diff vs {ref}</span>}
      {/* while the diff is on, the button leads back to the file's current code (AC3; Esc in the code too) */}
      <button type="button" className="pv-codev__diff-toggle" data-on={on || undefined} title={on ? (inCode ? "Leave the diff: the file's current code (Esc)" : "Leave the diff: the tree as the file is now (Esc)") : `Show what changed since ${ref}`} onClick={() => (on ? setTabDiff(file, false) : showDiffHere(file, side))}>
        <IconCodeDiff size={12} aria-hidden /> {on ? "Show file" : "Show diff"}
      </button>
    </span>
  );
}

/** Rename: the new name, and what it changes (places by file) before Enter writes them. */
function RenameBox() {
  const rename = useCodeEditor((s) => s.rename);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  if (!rename) return null;
  const { plan } = rename;
  const files = new Set(plan?.edits.map((e) => e.file));
  const valid = /^[A-Za-z_$][\w$]*$/.test(rename.to);
  return (
    <div className="pv-codev__palette pv-codev__rename" role="dialog" aria-label={`Rename ${rename.name}`}>
      <div className="pv-codev__rename-title">
        Rename <code>{rename.name}</code>
        {rename.busy && <Spinner size="xs" />}
      </div>
      <input
        // eslint-disable-next-line jsx-a11y/no-autofocus -- opened by F2: typing the new name goes there
        autoFocus
        className="pv-codev__palette-input"
        aria-label="New name"
        defaultValue={rename.name}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          const to = e.target.value;
          useCodeEditor.setState({ rename: { ...rename, to } });
          clearTimeout(timer.current);
          timer.current = setTimeout(() => void previewRename(to), 250);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") cancelRename();
          else if (e.key === "Enter" && valid && !plan?.refused && !rename.busy) void applyRename(rename.to);
          else return;
          e.preventDefault();
        }}
      />
      <div className="pv-codev__palette-list">
        {!valid && <div className="pv-codev__palette-empty">Not a valid name</div>}
        {plan?.refused && <div className="pv-codev__palette-empty">{plan.refused}</div>}
        {plan?.error && <div className="pv-codev__palette-empty">Couldn't rename: {plan.error}</div>}
        {valid && plan && !plan.refused && !plan.error && (
          <>
            <div className="pv-codev__palette-empty">
              {plan.edits.length} {plan.edits.length === 1 ? "place" : "places"} in {files.size} {files.size === 1 ? "file" : "files"} · Enter renames, Esc cancels
            </div>
            {[...files].map((f) => (
              <div key={f} className="pv-codev__palette-item">
                <span className="pv-codev__palette-label">{baseName(f)}</span>
                <span className="pv-codev__palette-detail">
                  {plan.edits.filter((e) => e.file === f).length} · {dirName(f)}
                </span>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/** Find in files' bar: the query and VS Code's three switches (case, whole word, regex), then a folder / extension filter. */
function SearchBar({ results }: { results: CodeResults }) {
  const [query, setQuery] = useState(results.name);
  const [include, setInclude] = useState(results.search?.include ?? "");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const opts = results.search ?? {};
  const run = (q: string, o: typeof opts, delay = 250) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void runSearch(q, o), delay);
  };
  const toggle = (k: "caseSensitive" | "word" | "regex", label: string, text: string) => (
    <button type="button" className="pv-codev__search-opt" aria-pressed={!!opts[k]} title={label} onClick={() => run(query, { ...opts, [k]: !opts[k] }, 0)}>
      {text}
    </button>
  );
  const setPaths = (v: string, delay?: number) => (setInclude(v), run(query, { ...opts, include: v || undefined }, delay));
  return (
    <FilterRow>
      <FilterField
        className="pv-codev__search"
        value={query}
        onValueChange={(q) => (setQuery(q), run(q, opts))}
        placeholder="Find in files"
        label="Find in files"
        // eslint-disable-next-line jsx-a11y/no-autofocus -- opened by ⇧⌘F: typing goes there
        input={{ autoFocus: true }}
        noClear
        extra={
          <>
            {toggle("caseSensitive", "Match case", "Aa")}
            {toggle("word", "Match whole word", "ab")}
            {toggle("regex", "Use regular expression", ".*")}
          </>
        }
        active={include ? [{ label: `in ${include}` }] : []}
        onClearFilters={() => setPaths("", 0)}
        menu={(close) => (
          <label className="pv-codev__search-paths">
            Only in paths containing
            <input className="pv-codev__search-include" placeholder="src/components, .tsx" aria-label="Only paths containing" value={include} onChange={(e) => setPaths(e.target.value)} onKeyDown={(e) => e.key === "Enter" && close()} />
          </label>
        )}
        onKeyDown={(e) => {
          if (e.key === "Enter") run(query, opts, 0);
          if (e.key === "Escape") closeResults();
        }}
      />
    </FilterRow>
  );
}

/**
 * Usages (or several declarations, problems, find in files) by file, in the bottom panel
 * (components/panel/BottomPanel.tsx): a row opens it in the Code view, from any view.
 */
export function ResultsPanel({ results, tools, narrow }: { results: CodeResults; tools?: ReactNode; /** In a side panel, under its bar: a hit starts closer to its match. */ narrow?: boolean }) {
  const busy = useCodeEditor((s) => s.busy);
  const groups = useMemo(() => {
    const m = new Map<string, NonNullable<CodeResults["locations"]>>();
    for (const l of results.locations ?? []) m.set(l.file, [...(m.get(l.file) ?? []), l]);
    return [...m];
  }, [results.locations]);
  const count = results.locations?.length ?? 0;
  // a hit's or a file's right-click menu (VS Code's search results): open, copy, dismiss
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; file: string; hit?: NonNullable<CodeResults["locations"]>[number] }>();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const dismiss = (keep: (l: NonNullable<CodeResults["locations"]>[number]) => boolean) => {
    const r = useCodeEditor.getState().results;
    if (r?.locations) useCodeEditor.setState({ results: { ...r, locations: r.locations.filter(keep) } });
  };
  const posOf = (l: NonNullable<CodeResults["locations"]>[number]) => ({ file: l.file, line: l.line, col: l.endCol > l.col ? l.col : undefined, endCol: l.endCol > l.col ? l.endCol : undefined, name: l.endCol > l.col ? results.name : undefined });
  const lineOf = (l: NonNullable<CodeResults["locations"]>[number]) => `${l.file}:${l.line}: ${l.text.trim()}`;
  const menuEntries = (m: NonNullable<typeof menu>): MenuEntry[] => {
    const all = results.locations ?? [];
    const copyAll: MenuEntry = { type: "item", value: "copy-all", label: "Copy all results", icon: <IconCopy size={14} />, onSelect: () => copyText(all.map(lineOf).join("\n"), `${all.length} results`) };
    if (m.hit) {
      const l = m.hit;
      return menuGroups(
        [
          { type: "item", value: "open", label: "Open", disabled: l.outside, onSelect: () => reach(posOf(l)) },
          {
            type: "item",
            value: "side",
            label: "Open to the side",
            icon: <IconSplit size={14} />,
            disabled: l.outside,
            onSelect: () => {
              const st = useCodeEditor.getState();
              if (st.other) focusGroup(st.side === "left" ? "right" : "left");
              else splitEditor(l.file);
              reach(posOf(l));
            },
          },
        ],
        [
          { type: "item", value: "copy-text", label: "Copy line", icon: <IconCopy size={14} />, onSelect: () => copyText(l.text.trim(), "line") },
          { type: "item", value: "copy-where", label: "Copy path:line", icon: <IconCopy size={14} />, hint: `:${l.line}`, onSelect: () => copyText(`${l.file}:${l.line}`, "path and line") },
          copyAll,
        ],
        // (problems are live: one goes when it's fixed)
        results.kind === "problems" ? [] : [{ type: "item", value: "dismiss", label: "Dismiss", icon: <IconClose size={14} />, onSelect: () => dismiss((x) => x !== l) }],
      );
    }
    return menuGroups(
      [{ type: "item", value: "toggle", label: collapsed.has(m.file) ? "Expand" : "Collapse", onSelect: () => setCollapsed((c) => (c.has(m.file) ? new Set([...c].filter((f) => f !== m.file)) : new Set([...c, m.file]))) }],
      [{ type: "item", value: "copy-path", label: "Copy relative path", icon: <IconCopy size={14} />, onSelect: () => copyText(m.file, "relative path") }, copyAll],
      results.kind === "problems" ? [] : [{ type: "item", value: "dismiss-file", label: "Dismiss all in file", icon: <IconClose size={14} />, onSelect: () => dismiss((x) => x.file !== m.file) }],
    );
  };
  const problems = results.kind === "problems";
  const onlyFile = useProblems((s) => s.onlyFile);
  const what = { usages: "Usages", types: "Type definitions", implementations: "Implementations", declarations: "Declarations", search: "Find in files", problems: "Problems" }[results.kind];
  return (
    <section className="pv-codev__results" aria-label={`${what} of ${results.name}`}>
      {/* (in the side panel the view's own bar says what this is, and how many: SearchCount) */}
      {!narrow && <header className="pv-codev__results-bar">
        <b>
          {what}
          {results.kind === "search" || problems ? "" : " of "}
          {results.kind !== "search" && !problems && <code>{results.name}</code>}
        </b>
        {results.locations && count > 0 && (
          <span className="pv-codev__results-count">
            {resultsCount(results)}
          </span>
        )}
        {busy && !problems && <Spinner size="xs" />}
        {problems && (
          <SegmentedControl
            label="Problems of"
            compact
            value={onlyFile ? "file" : "open"}
            options={[{ value: "open", label: "Open files" }, { value: "file", label: "This file" }]}
            onValueChange={(v) => useProblems.setState({ onlyFile: v === "file" })}
          />
        )}
        {tools}
      </header>}
      {results.kind === "search" && <SearchBar key={results.asked} results={results} />}
      <div className="pv-codev__results-list">
        {results.error && <p className="pv-codev__note">{results.kind === "search" ? results.error : `Couldn't ask TypeScript: ${results.error}`}</p>}
        {results.locations && !count && !results.error && results.name && (
          <p className="pv-codev__note">{results.kind === "search" ? `No match for "${results.name}".` : problems ? (onlyFile ? "No problems in this file." : "No problems in the open files.") : results.kind === "usages" ? `Nothing uses ${results.name}.` : results.kind === "types" ? `No declared type for ${results.name} (a primitive, or inferred).` : `No declaration found for ${results.name} (a global, a keyword, or not in a TypeScript project).`}</p>
        )}
        {groups.map(([file, locs]) => (
          <div key={file} className="pv-codev__group">
            <div
              className="pv-codev__group-file"
              title={file}
              data-menu=""
              tabIndex={-1}
              onClick={() => setCollapsed((c) => (c.has(file) ? new Set([...c].filter((f) => f !== file)) : new Set([...c, file])))}
              onContextMenu={(e) => (e.preventDefault(), setMenu({ at: { x: e.clientX, y: e.clientY }, file }))}
            >
              <FileIcon file={file} />
              <span className="pv-codev__group-name">{baseName(file)}</span>
              <span className="pv-codev__tab-dir">{dirName(file)}</span>
              <span className="pv-codev__group-count">{locs.length}</span>
            </div>
            {!collapsed.has(file) && locs.map((l, i) => (
              <button
                onContextMenu={(e) => (e.preventDefault(), setMenu({ at: { x: e.clientX, y: e.clientY }, file, hit: l }))}
                type="button"
                key={`${l.line}:${l.col}:${i}`}
                className="pv-codev__hit"
                data-severity={l.severity}
                disabled={l.outside}
                title={l.outside ? "In a library: its code isn't shown here" : `${file}:${l.line}\n${l.text.trim()}`}
                onClick={() => reach(posOf(l), { preview: true, keepFocus: true })}
                onDoubleClick={() => reach(posOf(l))}
              >
                <span className="pv-codev__hit-no">{l.line}</span>
                <span className="pv-codev__hit-text">{l.severity ? <ProblemText text={l.text} /> : <HitCode file={file} text={l.text} col={l.col} endCol={l.endCol} lead={narrow ? 14 : 48} />}</span>
                {l.role && l.role !== "usage" && <span className="pv-codev__hit-role">{l.role}</span>}
                {l.severity && <span className="pv-codev__hit-role" data-severity={l.severity}>{l.severity}</span>}
              </button>
            ))}
          </div>
        ))}
      </div>
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu ? menuEntries(menu) : []} />
    </section>
  );
}

/**
 * The file shown as VS Code's breadcrumbs: its folders, the file, then the declaration around the
 * caret, in YAML and JSON the keys and list items around it.
 */
function PathCrumbs({ snapshot, file }: { snapshot: Snapshot; file: string }) {
  const parts = file.split("/");
  // a segment's picker (VS Code's breadcrumbs): its siblings, a folder's contents one level down
  const [pick, setPick] = useState<{ at: { x: number; y: number }; entries: MenuEntry[]; title: string }>();
  const languages = useLanguagesVersion();
  const files = useMemo(() => (languages < 0 ? [] : Object.values(snapshot.nodes).filter((n) => n.kind === "module" && opensInCode(n)).map((n) => n.filePath)), [snapshot, languages]);
  const openAt = (e: { currentTarget: HTMLElement }, entries: MenuEntry[], title: string) => {
    const r = e.currentTarget.getBoundingClientRect();
    setPick({ at: { x: r.left, y: r.bottom + 2 }, entries, title });
  };
  const keyed = hasKeyLevels(file);
  const inKeys = useCodeEditor((s) => keyed && !!s.levels[file]?.length);
  const decls = () => {
    const state = keyed ? shownState(file) : undefined;
    if (state) return keyPickEntries(file, state, topKeys(state), useCodeEditor.getState().levels[file]?.[0]?.from);
    return Object.values(snapshot.nodes)
      .filter((n) => n.filePath === file && n.kind !== "module" && n.loc && hasCode(n))
      .sort((a, b) => a.loc!.line - b.loc!.line)
      .map((n): MenuEntry => {
        const I = KIND_META[n.kind].icon;
        return { type: "item", value: n.id, label: n.name, icon: <I size={14} />, hint: `:${n.loc!.line}`, onSelect: () => openCode({ file, line: n.loc!.line, col: n.loc!.col - 1 }) };
      });
  };
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="pv-crumbs__sep">›</span>}
          <button
            type="button"
            className="pv-crumbs__seg"
            data-last={(i === parts.length - 1 && !inKeys) || undefined}
            title={i === parts.length - 1 ? `Its ${keyed ? "keys" : "declarations"}, and the files beside it` : "The folders and files beside it"}
            onClick={(e) => openAt(e, [...(i === parts.length - 1 ? [...decls(), ...(decls().length ? [{ type: "separator" } as MenuEntry] : [])] : []), ...folderEntries(files, parts.slice(0, i).join("/"), 1)], parts.slice(0, i).join("/") || "Project")}
          >
            {p}
          </button>
        </Fragment>
      ))}
      {keyed && <KeyCrumbs file={file} />}
      <ContextMenu at={pick?.at ?? null} onClose={() => setPick(undefined)} title={pick?.title} entries={pick?.entries ?? []} />
    </>
  );
}

/** A folder's contents as menu entries: its folders (each a submenu, `depth` levels down) then its files, which open in Code. */
function folderEntries(files: string[], dir: string, depth: number): MenuEntry[] {
  const prefix = dir ? `${dir}/` : "";
  const folders = new Set<string>();
  const own: string[] = [];
  for (const f of files) {
    if (!f.startsWith(prefix)) continue;
    const rest = f.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash < 0) own.push(f);
    else folders.add(rest.slice(0, slash));
  }
  const out: MenuEntry[] = [...folders].sort().map((name) => {
    const sub = `${prefix}${name}`;
    return depth > 0
      ? { type: "submenu", value: `dir:${sub}`, label: name, icon: <IconFolder size={14} />, entries: folderEntries(files, sub, depth - 1) }
      : { type: "item", value: `dir:${sub}`, label: `${name}/`, icon: <IconFolder size={14} />, onSelect: () => {}, disabled: true };
  });
  for (const f of own.sort()) out.push({ type: "item", value: f, label: f.slice(prefix.length), icon: <IconFile size={14} />, onSelect: () => openCode({ file: f, line: 1 }) });
  return out;
}

/** Opens a result in the Code view, switching to it from another view (the bottom panel is every view's). */
function reach(pos: Parameters<typeof openCode>[0], opts?: OpenOptions) {
  openCode(pos, true, opts);
  showCode();
}
