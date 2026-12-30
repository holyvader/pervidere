import { NO_PAGES, onlyServes } from "../../graph/served.ts";
import { ActionIconButton, Button, ContextMenu, type MenuEntry, Spinner, useOwnWindow } from "@pervidere/design-system";
import { IconBack, IconChevronDown, IconMoveBack, IconClose, IconDebug, IconDownload, IconForward, IconInspect, IconPlay, IconStop, IconDiff, IconSplit, IconRestart, IconResume, IconStepOver, IconScreenshot, IconViewPreview } from "@pervidere/design-system/icons";
import { motionMs } from "@pervidere/design-system/motion";
import type { GraphIndex } from "../../graph/relations.ts";
import type { LiveValue, PreviewFromPage, PreviewItem, PreviewMark, PreviewShotStep, PreviewToPage, Snapshot } from "@pervidere/schema";
import { pageProblems } from "../../lib/pageProblems.ts";
import { pageNodesOf, rendersByNode, sameCounts, sameIds, samePageNodes, usePreviewDebug } from "../../lib/previewDebug.ts";
import { debugCommand, setDebugPreview, shortSite, useDebugger } from "../../lib/debugger.ts";
import { type ShotAnswer, type ShotPage, shotName, takeShot } from "../../lib/previewShot.ts";
import { useAgent } from "../../lib/agent.ts";
import { freshOnScreen } from "../../lib/followClaude.ts";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { checkerAnswers } from "../../lib/codeEditor.ts";
import { CHANGE_LETTER, CHANGE_WORD, changeOf, isComparison, sourceOf } from "../../lib/diff.ts";
import { changedInWorkingTree, type ElementChange } from "../../lib/changedElements.ts";
import { useGitStatus } from "../../lib/gitStatus.ts";
import { crumbsOf, marksOf, matchItems, type RouteContext, routeAt } from "../../lib/preview.ts";
import { copyText, groups, later } from "../menus/menuParts.ts";
import { PreviewCrumbs } from "./PreviewCrumbs.tsx";
import { type ConnState, PreviewAddressBar } from "./PreviewAddressBar.tsx";
import { addRecent, addressFor, clampSize, DEFAULT_PHONE, type FrameSize, frameScaleFor, frameViewport, normalizeFrameSize, type PreviewAddress, RESPONSIVE_DEFAULT, type RecentPage } from "../../lib/previewAddress.ts";
import type { FrameMenuContext } from "../menus/previewAddressMenu.tsx";
import { ResponsiveHandles } from "./PreviewFrameSize.tsx";
import type { Filled } from "../../lib/previewLogins.ts";
import { isInstall, useScripts } from "../../lib/scripts.ts";
import { readSetting, usePersistentState, writeSetting } from "../../lib/settings.ts";
import { useExplorer } from "../../store.ts";
import { introDid } from "../../lib/intro.ts";
import { isMac, keyHint } from "../../lib/keymap.ts";
import { outlineMenu, OUTLINES } from "../menus/panelMenus.tsx";
import { FrameSizeControls } from "./PreviewFrameSize.tsx";
import { StatusSlot, StatusText, ToolButton, ToolDivider } from "../StatusBar.tsx";
import { ViewKeys } from "../ViewKeys.tsx";
import { PanelEnd } from "./RightDock.tsx";
import { dockPanelMenu } from "../../lib/dockMenu.ts";
import { usePanel } from "../../lib/pane.ts";
import { previewBarEntries } from "../../lib/fileViewMenus.ts";
import { bringPreviewBack, windowInUse } from "../../lib/previewWindow.ts";
import { previewOutEntries } from "../../lib/previewWindowMenu.tsx";
import { Watermark } from "./Watermark.tsx";

/** How to pick a component on the page (the status bar's keys). */
const PREVIEW_KEYS = [
  { keys: ["⌥click"], does: "Select the component under the pointer" },
  { keys: ["Right-click"], does: "The component's menu" },
  { keys: ["⇧right-click"], does: "The page's own menu" },
  { keys: [isMac ? "⇧⌘C" : "Ctrl+Shift+C"], does: "Inspect: pick one component with a click, then back to the app" },
];
/** DevTools' element picker key. */
const INSPECT_KEY = isMac ? "⇧⌘C" : "Ctrl+Shift+C";
import { ReadOnlyBadge } from "./ReadOnlyBadge.tsx";
import { DEV_SCRIPTS, runnableSha, useBranchRun } from "../../lib/branchRun.ts";
import { allChangesSinceBase, runBase, setPreviewPath, setPreviewSide, stopBase, useBaseCompare } from "../../lib/baseCompare.ts";
import { menuOn, openMenu, openMenuBelow } from "../../lib/menuHost.ts";
import { NodeTooltip, type TipState } from "../NodeTooltip.tsx";
import { revealInTree } from "../../lib/treeReveal.ts";
import { showDetails } from "../../lib/showDetails.ts";
import { elementMenu } from "../menus/elementMenu.tsx";
import { ElementMenuTitle } from "../menus/ElementMenuTitle.tsx";
import "./preview.css";

/*
 * Live preview (View menu, `viewMode` "preview"): the app itself, from its dev server, through the
 * preview proxy (POST /api/preview → scanner/src/preview). The page script reports the components on
 * screen; they're matched to the snapshot here (lib/preview.ts) and the page marks them: changed ones
 * with a border and their name + A / M, every one by name with "All names", the one under the pointer
 * in inspect mode, where a click selects it (the details open on it, the file tree reveals it, its
 * instances stay outlined); a right-click on one is its menu (Select in inspector, its code, Open in
 * another view; ⇧ keeps the page's own menu). A selection elsewhere (the file tree, Find) flashes
 * its instances. Under the bar, the route on screen on a bar of its own, then a breadcrumb bar (PreviewCrumbs): route segments,
 * then the components on screen down to the one shown; a crumb opens its details. Any dev server and bundler: nothing in the app is changed.
 */

const originOf = (u: string) => {
  try {
    return new URL(u).origin;
  } catch {
    return u;
  }
};

/** Scripts that start a dev server, best first. */

/** A component picked on the page: shown in the details (open), revealed in the project tree. */
function selectInInspector(id: string) {
  useExplorer.getState().setDetailsOpen(true);
  showDetails(id);
  revealInTree();
}

/** The page's address on the app's own server (not the preview's proxy). */
function pageUrlOf(target: string, path: string): string | undefined {
  try {
    return target ? new URL(path, target).href : undefined;
  } catch {
    return undefined;
  }
}

/** A component's right-click menu on the page: the shared element menu, DevTools' Inspect first, then Screenshot ▸. */
function previewMenu(id: string, screenshot: MenuEntry, instance?: number): MenuEntry[] {
  return elementMenu(id, { own: [{ type: "item", value: "inspect", label: "Inspect", icon: <IconInspect size={14} />, onSelect: () => selectInInspector(id) }, screenshot], instance });
}

/** Puts a PNG on the clipboard as soon as it's made (handed over now, while the click still counts). */
function copyPng(png: Promise<Blob>): Promise<boolean> {
  try {
    const own = windowInUse() as Window & typeof globalThis;
    return own.navigator.clipboard.write([new own.ClipboardItem({ "image/png": png })]).then(
      () => true,
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}

/** A screenshot just taken (its picture, copied or not), or why it couldn't be. */
type ShotResult = { url: string; name: string; what: string; width: number; height: number; cut: boolean; copied: boolean } | { error: string };

/** Over the page's corner after a screenshot: what was taken, copied or not, Save. */
function ShotToast({ shot, onClose, onHold }: { shot: ShotResult; onClose: () => void; onHold: () => void }) {
  if ("error" in shot)
    return (
      <div className="pv-preview__shot" role="status" onPointerEnter={onHold}>
        <div className="pv-preview__shot-text">
          <strong>Couldn't take the screenshot</strong>
          <span>{shot.error}</span>
        </div>
        <ActionIconButton label="Close" icon={<IconClose />} size="2xs" onClick={onClose} />
      </div>
    );
  const save = () => {
    const a = document.createElement("a");
    a.href = shot.url;
    a.download = shot.name;
    a.click();
  };
  return (
    <div className="pv-preview__shot" role="status" onPointerEnter={onHold}>
      <img className="pv-preview__shot-img" src={shot.url} alt="" />
      <div className="pv-preview__shot-text">
        <strong>{shot.copied ? "Copied to the clipboard" : "Screenshot taken"}</strong>
        <span>
          {shot.what} · {shot.width} × {shot.height}
          {shot.cut ? " · cut at the bottom (too tall)" : ""}
        </span>
      </div>
      <Button size="xs" variant="outline" onClick={save}>
        <IconDownload size={13} /> Save
      </Button>
      <ActionIconButton label="Close" icon={<IconClose />} size="2xs" onClick={onClose} />
    </div>
  );
}

/**
 * Kept mounted once opened (App.tsx), hidden while another view is shown, so the page in the frame
 * keeps its state (where it is, what was typed, its scroll) across view switches. `active`: on screen.
 */
export function PreviewView({ active = true, detached }: { active?: boolean; /** In its own window (PreviewWindow.tsx). */ detached?: boolean }) {
  const snapshot = useExplorer((s) => s.snapshot);
  // compare with master (lib/baseCompare.ts): the base branch running beside this one
  const side = useBaseCompare((s) => s.previewSide && !!s.base);
  if (!snapshot) return null;
  // (one tree either way: the page in the frame isn't reloaded when master comes and goes)
  return (
    <div className="pv-base-preview" data-side={side || undefined} style={side && !active ? { display: "none" } : undefined}>
      <div className="pv-base-preview__pane">
        <Preview key={snapshot.rootDir} snapshot={snapshot} active={active} detached={detached} />
      </div>
      {/* on the right, so the view tabs stay where they are */}
      {side ? (
        <div className="pv-base-preview__pane pv-base-preview__pane--base" onContextMenu={(e) => openMenu(e, basePaneMenu, "Master beside")} data-menu tabIndex={-1}>
          <BasePreviewPane snapshot={snapshot} active={active} />
        </div>
      ) : null}
    </div>
  );
}

/** Master beside's own menu: run or stop it, close it, every change since it. */
function basePaneMenu(): MenuEntry[] {
  const st = useBaseCompare.getState();
  const run = useBranchRun.getState();
  const on = !!run.base && run.sha === st.sha && !!run.phase && run.phase !== "failed";
  return groups(
    [on ? { type: "item", value: "base-stop", label: `Stop ${st.base}`, icon: <IconStop size={14} />, onSelect: stopBase } : { type: "item", value: "base-run", label: `Run ${st.base}`, icon: <IconPlay size={14} />, onSelect: runBase }],
    [{ type: "item", value: "base-all", label: `All changes since ${st.base}`, icon: <IconDiff size={14} />, onSelect: later(allChangesSinceBase) }],
    [{ type: "item", value: "base-close", label: `Close ${st.base}`, hint: keyHint("compareBase"), icon: <IconClose size={14} />, onSelect: () => setPreviewSide(false) }],
  );
}

/** Master beside this branch: its commit in a copy of its own, its own dev server, following this branch's page. */
function BasePreviewPane({ snapshot, active }: { snapshot: Snapshot; active: boolean }) {
  const base = useBaseCompare((s) => s.base);
  const sha = useBaseCompare((s) => s.sha);
  const changes = useBaseCompare((s) => s.changes);
  const path = useBaseCompare((s) => s.path);
  const shown = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const index = useExplorer((s) => s.index);
  const run = useBranchRun();
  const mine = !!sha && run.sha === sha && run.rootDir === snapshot.rootDir;
  const url = mine && run.phase === "running" ? run.url : undefined;
  // what this branch changed that master has: outlined on master's page too
  const marks = useMemo(() => new Map([...changes].filter(([, c]) => c === "changed").map(([id]) => [id, "changed" as const])), [changes]);
  const [go, setGo] = useState<{ path: string; n: number }>();
  if (path && path !== go?.path) setGo({ path, n: (go?.n ?? 0) + 1 });
  const label = `${base} · ${sha?.slice(0, 7) ?? ""}`;
  const empty = (
    <div className="pv-base-preview__card">
      {mine && run.phase === "failed" ? (
        <>
          <p>Couldn't run {base}: {run.error ?? run.line}</p>
          <Button size="xs" variant="outline" onClick={runBase}>
            <IconPlay size={12} /> Try again
          </Button>
        </>
      ) : mine && run.phase ? (
        <>
          <p>
            <Spinner size="xs" /> {run.phase === "cloning" ? `Copying ${base}` : run.phase === "installing" ? "Installing its dependencies" : "Starting its dev server"}…
          </p>
          {run.line && <p className="pv-base-preview__line">{run.line}</p>}
        </>
      ) : (
        <>
          <p>
            Run {base} beside this branch: a copy of it (where this branch left it) gets its dependencies and its own dev server. Your checkout and your dev server aren&apos;t touched.
          </p>
          <Button size="xs" variant="solid" onClick={runBase}>
            <IconPlay size={12} /> Run {base}
          </Button>
        </>
      )}
    </div>
  );
  return (
    <>
      <div className="pv-base-preview__body">
        <EmbeddedPreview
          snapshot={snapshot}
          active={active}
          embed={{ target: url, empty, label, index: index ?? undefined, onPick: selectInInspector, shown, changes: marks, goTo: go, storeKey: `${snapshot.rootDir}|base`, menu: basePaneMenu, close: { label: `Close ${base} (${keyHint("compareBase")})`, run: () => setPreviewSide(false) } }}
        />
      </div>
    </>
  );
}

/**
 * Live preview inside another window (the All changes window's, a comparison's Before / After): one
 * given dev server, picks handed to the host, nothing of the main window's touched (its selection,
 * details, status bar, route, debugger).
 */
export interface PreviewEmbed {
  /** The dev server shown; none: `empty` instead. */
  target?: string;
  empty?: ReactNode;
  /** Beside the address: whose app this is. */
  label: ReactNode;
  index?: GraphIndex;
  /** A component picked on the page (inspect, ⌥-click, its menu, a crumb). */
  onPick: (nodeId: string) => void;
  /** The host's element: its instances outlined. */
  shown?: string;
  /** Go to this path (each new `n` once). */
  goTo?: { path: string; n: number };
  /** The page's path, as it changes. */
  onPath?: (path: string) => void;
  /** Marks from these changes instead of the snapshot's own diff (the Before side of a comparison). */
  changes?: ReadonlyMap<string, "added" | "changed">;
  /** Where the page's last path is kept. */
  storeKey: string;
  /** Menus open inside this (a dialog's). */
  container?: RefObject<HTMLElement | null>;
  /** More for the page's right-click menu (master beside: stop it, close it). */
  menu?: () => MenuEntry[];
  /** A close button at the end of the address bar row (master beside: it has no strip above). */
  close?: { label: string; run: () => void };
}

/** A Live preview inside another window (see PreviewEmbed). */
export function EmbeddedPreview({ snapshot, embed, active = true }: { snapshot: Snapshot; embed: PreviewEmbed; active?: boolean }) {
  return <Preview snapshot={snapshot} active={active} embed={embed} />;
}

function Preview({ snapshot, active, embed, detached }: { snapshot: Snapshot; active: boolean; embed?: PreviewEmbed; detached?: boolean }) {
  // the window it is drawn in: the page talks to that one
  const own = useOwnWindow();
  const root = snapshot.rootDir;
  // in the right dock: its panel (the address bar row holds the panel's close and menu)
  const panel = usePanel();
  // the host's pick (embedded), or the main window's details
  const pickRef = useRef<(id: string) => void>(selectInInspector);
  useEffect(() => {
    pickRef.current = embed?.onPick ?? selectInInspector;
  });
  const pick = (id: string) => pickRef.current(id);
  const isEmbed = !!embed;
  const baseName = useBaseCompare((b) => b.base);
  const baseSide = useBaseCompare((b) => b.previewSide);
  const storeIndex = useExplorer((s) => s.index);
  const index = embed ? embed.index : storeIndex;
  const runs = useScripts((s) => s.runs);
  const info = useScripts((s) => s.info);
  // every address the running scripts printed (a script may start a backend and its UI's dev server)
  const candidates = useMemo(() => {
    const out: string[] = [];
    for (const r of Object.values(runs)) {
      if (r.summary.status !== "running") continue;
      for (const u of r.summary.urls ?? (r.summary.url ? [r.summary.url] : [])) if (!out.some((x) => originOf(x) === originOf(u))) out.push(u);
    }
    return out;
  }, [runs]);
  const targetKey = `pervidere.previewTarget:${root}`;
  const [typed, setTyped] = useState(() => readSetting<string>(targetKey, ""));
  // React's build each address's page reported: one with no development React (a backend serving a
  // built UI) is passed over for the next address the scripts printed
  const [builds, setBuilds] = useState<Record<string, "dev" | "prod" | "none">>({});
  // Run this branch: its dev server (a copy of the compared commit) comes first while that comparison shows
  const branchUrl = useBranchRun((b) => (b.phase === "running" && b.rootDir === root && b.sha === runnableSha(snapshot) ? b.url : undefined));
  const target = embed ? (embed.target ?? "") : branchUrl || typed || candidates.find((u) => (builds[originOf(u)] ?? "dev") === "dev") || candidates[0] || "";
  // the address bar (design D, lib/previewAddress.ts): the project's named addresses, the one shown, recent pages, the frame's size
  const [addresses, setAddresses] = usePersistentState<PreviewAddress[]>(`pervidere.previewAddresses:${root}`, []);
  const [addressId, setAddressId] = usePersistentState<string>(`pervidere.previewAddress:${root}`, "");
  const [recent, setRecent] = usePersistentState<RecentPage[]>(`pervidere.previewRecent:${root}`, []);
  // the frame's size: fit, a phone from the list (upright or turned), responsive (any W × H)
  const [storedSize, setFrameSize] = usePersistentState<FrameSize>("pervidere.previewSize", "fit");
  const frameSize = normalizeFrameSize(storedSize);
  const [phoneId, setPhoneId] = usePersistentState<string>("pervidere.previewPhone", DEFAULT_PHONE);
  const [landscape, setLandscape] = usePersistentState<boolean>("pervidere.previewLandscape", false);
  const [responsive, setResponsive] = usePersistentState<{ width: number; height: number }>("pervidere.previewResponsive", RESPONSIVE_DEFAULT);
  const address = embed || branchUrl ? undefined : addressFor(addresses, target, addressId);
  // a named address may connect somewhere else than its name (localhost asked as a tenant's name)
  const connect = address?.connect;
  const proxyKey = `${target}|${connect ?? ""}`;
  const [proxy, setProxy] = useState<{ key: string; target: string; url?: string; error?: string }>();
  // one pick at a time (the app takes clicks otherwise): not kept
  const [inspect, setInspect] = useState(false);
  const afterPick = useRef(() => {});
  const [labels, setLabels] = usePersistentState<"changed" | "all" | "none">("pervidere.previewLabels", "changed");
  const [page, setPage] = useState<{ href: string; items: PreviewItem[]; lang?: string }>({ href: "", items: [] });
  // route parameters a proxy fills in that the URL doesn't show (name → value), kept per project
  const [hidden, setHidden] = usePersistentState<Record<string, string>>(`pervidere.hiddenParams:${root}`, {});
  const routeCtx = useMemo<RouteContext>(() => ({ hidden, lang: page.lang }), [hidden, page.lang]);
  // a component's menu (`id`: its element, `inst`: that instance on the page), or the bar's Screenshot menu (no id)
  const [menu, setMenu] = useState<{ id?: string; inst?: number; at: { x: number; y: number } }>();
  const [shot, setShot] = useState<ShotResult>();
  const [shooting, setShooting] = useState(false);
  const shotTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The page's answers to screenshot steps, by request. */
  const shotReqs = useRef(new Map<number, (a: ShotAnswer) => void>());
  const shotReq = useRef(0);
  /** Debug: the page's answers to expand / set requests, by request; each instance's render count. */
  const debugReqs = useRef(new Map<number, (m: PreviewFromPage) => void>());
  const renderCounts = useRef(new Map<number, number>());
  /** The page's answers to a login's fill, by request. */
  const fillReqs = useRef(new Map<number, (r: Filled) => void>());
  const fillReq = useRef(0);
  const debugOn = usePreviewDebug((s) => s.on);
  /** Renders per element into the store, only when they changed (the Render tree re-renders on each). */
  const publishRenders = (matched: Map<number, string>) => {
    const next = rendersByNode(renderCounts.current, matched);
    if (!sameCounts(usePreviewDebug.getState().rendersByNode, next)) usePreviewDebug.setState({ rendersByNode: next });
  };
  // the component under the pointer while picking: the diagram's tooltip over it (window coordinates)
  const [tip, setTip] = useState<TipState | null>(null);
  // where the frame starts (a reload starts where the page is); the page's own navigation doesn't touch it
  // (the last page shown in this project, so a restart or another project and back opens there again)
  const pathKey = embed ? `pervidere.previewPath:${embed.storeKey}` : `pervidere.previewPath:${root}`;
  const [start, setStart] = useState(() => ({ path: readSetting<string>(pathKey, "/") || "/", n: 0 }));
  const frame = useRef<HTMLIFrameElement>(null);
  const marksMsg = useRef<PreviewToPage>(undefined);
  /** The matches as last rendered (for a pick, which comes in a message handler). */
  const matchedRef = useRef(new Map<number, string>());
  /** The element last clicked on the page (a pick, its menu): showing it doesn't scroll the page. */
  const pickedOnPage = useRef<string>(undefined);
  /** Sends to the page: false when there's none to send to. */
  const send = (msg: PreviewToPage): boolean => {
    const to = frame.current?.contentWindow;
    if (!proxyOrigin.current || !to) return false;
    // (from the window the frame is in: the page takes messages from that one only)
    const post = (frame.current?.ownerDocument.defaultView as Window & { pvPost?: (to: Window, msg: PreviewToPage, origin: string) => void }).pvPost;
    if (post) post(to, msg, proxyOrigin.current);
    else to.postMessage(msg, proxyOrigin.current);
    return true;
  };

  // the proxy for the dev server shown
  useEffect(() => {
    if (!target) return;
    let live = true;
    const origin = (() => {
      try {
        return new URL(target).origin;
      } catch {
        return target;
      }
    })();
    void fetch("/api/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: origin, path: root, ...(connect ? { connect } : {}) }) })
      .then((r) => r.json() as Promise<{ url?: string; error?: string }>)
      .catch((e: Error) => ({ error: e.message }))
      .then((r) => live && setProxy({ key: `${target}|${connect ?? ""}`, target, ...r }));
    return () => {
      live = false;
    };
  }, [target, root, connect]);
  const proxyUrl = proxy?.key === proxyKey ? proxy.url : undefined;
  useEffect(() => {
    afterPick.current = () => setInspect(false);
  });
  // ⇧⌘C: Inspect on / off, as DevTools' picker (while this view is shown and connected)
  useEffect(() => {
    if (!active || !proxyUrl || isEmbed) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.code === "KeyC") {
        e.preventDefault();
        setInspect((on) => !on);
      }
    };
    own.addEventListener("keydown", onKey);
    return () => own.removeEventListener("keydown", onKey);
  }, [active, proxyUrl, isEmbed, own]);
  const proxyOrigin = useRef<string>(undefined);
  const targetRef = useRef(target);
  useEffect(() => {
    targetRef.current = target;
  }, [target]);
  const build = builds[originOf(target)];
  useEffect(() => {
    proxyOrigin.current = proxyUrl ? new URL(proxyUrl).origin : undefined;
  }, [proxyUrl]);

  // the page's reports
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow || e.origin !== proxyOrigin.current) return;
      const m = e.data as PreviewFromPage;
      if (!m || m.pv !== "preview") return;
      if (m.type === "tree") {
        setPage({ href: m.href, items: m.items, lang: m.lang });
        // instances gone from the page are forgotten
        const on = new Set(m.items.map((i) => i.id));
        for (const id of renderCounts.current.keys()) if (!on.has(id)) renderCounts.current.delete(id);
        const at = originOf(targetRef.current);
        setBuilds((b) => (b[at] === m.react ? b : { ...b, [at]: m.react }));
      }
      else if (m.type === "ready") {
        setPage((p) => ({ href: m.href, items: p.href === m.href ? p.items : [], lang: p.lang }));
        if (marksMsg.current) send(marksMsg.current);
        const { on, watched } = usePreviewDebug.getState();
        if (on) {
          renderCounts.current.clear();
          send({ pv: "preview", type: "debug", on, watch: watched });
        }
      }
      else if (m.type === "pick") {
        const nodeId = matchedRef.current.get(m.id);
        pickedOnPage.current = nodeId;
        if (nodeId) {
          pickRef.current(nodeId);
          introDid("preview");
        }
        // one pick, as a browser's element picker: then the app takes clicks again (⌥-click picks any time)
        afterPick.current();
      } else if (m.type === "hover") {
        const nodeId = m.id === undefined ? undefined : matchedRef.current.get(m.id);
        const r = frame.current.getBoundingClientRect();
        setTip(nodeId && m.rect ? { id: nodeId, rect: { left: r.left + m.rect.left, top: r.top + m.rect.top, width: m.rect.width, bottom: r.top + m.rect.bottom } } : null);
      } else if (m.type === "menu") {
        // a right-click on a component: its menu, where it was (the frame's point in the window)
        const nodeId = matchedRef.current.get(m.id);
        const r = frame.current.getBoundingClientRect();
        pickedOnPage.current = nodeId;
        if (nodeId) setMenu({ id: nodeId, inst: m.id, at: { x: r.left + m.x, y: r.top + m.y } });
      } else if (m.type === "problem") {
        // a flow may wait for it (lib/flowSignals.ts); the page decides what it says, so only text is taken
        if (typeof m.text === "string") for (const hear of pageProblems) hear({ href: String(m.href), text: m.text, ...(typeof m.stack === "string" ? { stack: m.stack } : {}) });
      } else if (m.type === "shot") {
        shotReqs.current.get(m.req)?.(m);
        shotReqs.current.delete(m.req);
      } else if (m.type === "values") {
        usePreviewDebug.setState((s) => ({ values: { ...s.values, ...Object.fromEntries(m.items.map((i) => [i.id, i])) } }));
      } else if (m.type === "renders") {
        for (const [id, n] of m.counts) renderCounts.current.set(id, n);
        publishRenders(matchedRef.current);
      } else if (m.type === "filled") {
        fillReqs.current.get(m.req)?.(m);
        fillReqs.current.delete(m.req);
      } else if (m.type === "expanded" || m.type === "applied") {
        debugReqs.current.get(m.req)?.(m);
        debugReqs.current.delete(m.req);
      }
    };
    own.addEventListener("message", onMessage);
    return () => own.removeEventListener("message", onMessage);
  }, [own]);

  const matched = useMemo(() => matchItems(snapshot, page.items, page.href, routeCtx), [snapshot, page, routeCtx]);
  useEffect(() => {
    matchedRef.current = matched;
  }, [matched]);
  const embedChanges = embed?.changes;
  const marks = useMemo<PreviewMark[]>(
    () => (embedChanges ? [...matched].flatMap(([id, n]) => (snapshot.nodes[n] ? [{ id, label: snapshot.nodes[n].name, change: embedChanges.get(n) }] : [])) : marksOf(snapshot, matched)),
    [snapshot, matched, embedChanges],
  );

  useEffect(() => {
    marksMsg.current = { pv: "preview", type: "marks", marks, inspect, labels };
    send(marksMsg.current);
  }, [marks, inspect, labels]);

  // the element shown in the details: its instances (a file's: its components') outlined while it is;
  // a new one also flashes (and scrolls to the first)
  const storeShown = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const shown = embed ? embed.shown : storeShown;
  const shownIds = useMemo(() => (shown ? [...matched].filter(([, n]) => n === shown || snapshot.nodes[n]?.moduleId === shown).map(([id]) => id) : []), [shown, matched, snapshot]);
  useEffect(() => {
    send({ pv: "preview", type: "select", ids: shownIds });
  }, [shownIds]);

  // what's on the page, Debug on or off: the details offer Debug for a component on it, menus Edit props… (L1)
  useEffect(() => {
    if (isEmbed) return;
    const d = usePreviewDebug.getState();
    const nodes = pageNodesOf(matched, page.items);
    if (!sameIds(d.onPage, shownIds) || !samePageNodes(d.pageNodes, nodes)) usePreviewDebug.setState({ onPage: shownIds, pageNodes: nodes });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isEmbed never changes for a mount
  }, [matched, page.items, shownIds]);
  useEffect(() => () => void (!isEmbed && usePreviewDebug.setState({ onPage: [], pageNodes: {}, loaded: false })), [isEmbed]);
  const loaded = !!proxyUrl && !!page.href;
  useEffect(() => {
    if (!isEmbed) usePreviewDebug.setState({ loaded });
  }, [loaded, isEmbed]);

  // ── Debug: the page counts renders and sends the values of the element shown (its instances) ──
  // (kept while another view is shown: the details show the values beside the Render tree, the diagram…)
  const watchKey = debugOn && !embed ? shownIds.join(",") : "";
  useEffect(() => {
    if (isEmbed) return;
    const watch = watchKey ? watchKey.split(",").map(Number) : [];
    usePreviewDebug.setState({ watched: watch });
    send({ pv: "preview", type: "debug", on: debugOn, watch });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isEmbed never changes for a mount
  }, [debugOn, watchKey, page.href]);
  useEffect(() => {
    if (!debugOn) renderCounts.current.clear();
  }, [debugOn]);
  // Debug on: the debugger attaches to this page (breakpoints stop it; the app around it goes on)
  // (an embedded preview leaves the debugger, its bridge and its counts to the main window's)
  useEffect(() => {
    if (!isEmbed) setDebugPreview(debugOn && proxyUrl ? new URL(proxyUrl).origin : undefined);
  }, [debugOn, proxyUrl, isEmbed]);
  useEffect(() => () => void (!isEmbed && setDebugPreview(undefined)), [isEmbed]);
  const pausedAt = useDebugger((s) => (s.status?.paused ? (s.status.paused.frames[s.frame] ?? s.status.paused.frames[0]) : undefined));
  const pausedOnServer = useDebugger((s) => s.status?.paused?.where === "server");
  useEffect(() => {
    if (debugOn && !isEmbed) publishRenders(matched);
  }, [debugOn, matched, isEmbed]);
  useEffect(() => {
    if (isEmbed) return;
    let req = 0;
    const ask = <T,>(msg: (req: number) => PreviewToPage, pick: (m: PreviewFromPage) => T): Promise<T> =>
      new Promise((resolve, reject) => {
        const n = ++req;
        debugReqs.current.set(n, (m) => resolve(pick(m)));
        if (!send(msg(n))) {
          debugReqs.current.delete(n);
          return reject(new Error("The live preview isn't connected"));
        }
        setTimeout(() => debugReqs.current.delete(n) && reject(new Error("The page didn't answer")), 5000);
      });
    usePreviewDebug.setState({
      bridge: {
        expand: (id, path) => ask((r) => ({ pv: "preview", type: "expand", req: r, id, path }), (m) => (m.type === "expanded" ? m.value : undefined) as LiveValue | undefined),
        setProps: (id, props, remove) => ask((r) => ({ pv: "preview", type: "setProps", req: r, id, props, remove }), (m) => (m.type === "applied" ? m.error : "No answer")),
        setState: (id, hook, value) => ask((r) => ({ pv: "preview", type: "setState", req: r, id, hook, value }), (m) => (m.type === "applied" ? m.error : "No answer")),
      },
    });
    return () => usePreviewDebug.setState({ bridge: undefined, watched: [], values: {} });
  }, [isEmbed]);

  // ── screenshots (lib/previewShot.ts): copied to the clipboard, Save on the toast ──
  // "What has changed": a comparison's (or Claude's) changed components, as the page marks them; on
  // the working tree, what the Changes view lists (against HEAD or the base branch)
  const git = useGitStatus((g) => (g.dir === root ? g.status : undefined));
  const wtSha = !embed && !snapshot.diff && !isComparison(snapshot) && !snapshot.commit ? git?.compared?.sha : undefined;
  const wtKey = wtSha && git?.files.length ? `${snapshot.createdAt}|${wtSha}|${git.files.map((f) => `${f.path}:${f.status}:${f.additions}/${f.deletions}`).join(",")}` : undefined;
  const [wt, setWt] = useState<{ key: string; changes: Map<string, ElementChange> }>();
  useEffect(() => {
    if (!wtKey || !wtSha || !git || !active) return;
    let live = true;
    void changedInWorkingTree(snapshot, wtSha, git.files).then((changes) => live && setWt({ key: wtKey, changes }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `wtKey` names everything read
  }, [wtKey, active]);
  const wtChanges = wt && wt.key === wtKey ? wt.changes : undefined;
  const changeMarks = useMemo<PreviewMark[]>(() => {
    if (snapshot.diff || embedChanges) return marks.filter((m) => m.change);
    if (!wtChanges) return [];
    return [...matched].flatMap(([id, n]) => {
      const change = wtChanges.get(n);
      return change ? [{ id, label: snapshot.nodes[n]?.name ?? "", change }] : [];
    });
  }, [snapshot, marks, matched, wtChanges, embedChanges]);
  const shotPage: ShotPage = {
    frame: () => frame.current,
    step: (step: PreviewShotStep) =>
      new Promise<ShotAnswer>((resolve, reject) => {
        const req = ++shotReq.current;
        shotReqs.current.set(req, resolve);
        send({ pv: "preview", type: "shot", req, ...step });
        setTimeout(() => shotReqs.current.delete(req) && reject(new Error("the page didn't answer")), 10000);
      }),
  };
  const showShot = (next: ShotResult | undefined) => {
    clearTimeout(shotTimer.current);
    setShot((old) => {
      if (old && "url" in old) URL.revokeObjectURL(old.url);
      return next;
    });
    if (next) shotTimer.current = setTimeout(() => showShot(undefined), 12000);
  };
  const shoot = (what: "view" | "page" | "ids", label: string, opts: { ids?: number[]; outline?: PreviewMark[] } = {}) => {
    if (shooting) return;
    setShooting(true);
    setTip(null);
    showShot(undefined);
    useExplorer.getState().notify(undefined);
    let made: (b: Blob) => void = () => {};
    let failed: (e: unknown) => void = () => {};
    const png = new Promise<Blob>((res, rej) => {
      made = res;
      failed = rej;
    });
    png.catch(() => undefined);
    const copied = copyPng(png);
    takeShot(shotPage, what, { ids: opts.ids, outline: opts.outline, settleMs: motionMs("popover") + 80 })
      .then(async (s) => {
        made(s.blob);
        showShot({ url: URL.createObjectURL(s.blob), name: shotName(root.split(/[\\/]/).pop() || "app", path, label), what: label, width: s.width, height: s.height, cut: s.cut, copied: await copied });
      })
      .catch((e: Error) => {
        failed(e);
        showShot({ error: e.name === "NotAllowedError" ? "The capture was cancelled (the tab wasn't shared)." : e.message });
      })
      .finally(() => setShooting(false));
  };
  /** Screenshot ▸ — `on`: the component right-clicked (its instance on the page). */
  const screenshotMenu = (on?: { inst: number; id: string }): MenuEntry => {
    const nameOf = (id: string) => snapshot.nodes[id]?.name ?? "component";
    const changedIds = changeMarks.map((m) => m.id);
    // the element shown in the details, when it's on the page and isn't the one right-clicked (its first instance)
    const selected = shown && shownIds.length && !(on && shownIds.includes(on.inst)) ? shownIds[0] : undefined;
    const this_: MenuEntry[] = on ? [{ type: "item", value: "shot-this", label: `Component: ${nameOf(on.id)}`, onSelect: () => shoot("ids", nameOf(on.id), { ids: [on.inst] }) }] : [];
    const selectedEntry: MenuEntry | undefined =
      selected !== undefined && shown
        ? { type: "item", value: "shot-selected", label: `Selected: ${nameOf(shown)}`, onSelect: () => shoot("ids", nameOf(shown), { ids: [selected] }) }
        : on
          ? undefined
          : { type: "item", value: "shot-selected", label: "Selected component", hint: "none on the page", disabled: true, onSelect: () => {} };
    return {
      type: "submenu",
      value: "screenshot",
      label: "Screenshot",
      icon: <IconScreenshot size={14} />,
      disabled: shooting || !proxyUrl,
      entries: [
        { type: "item", value: "shot-view", label: "Visible area", onSelect: () => shoot("view", "Visible area") },
        { type: "item", value: "shot-page", label: "Whole page", onSelect: () => shoot("page", "Whole page") },
        ...this_,
        selectedEntry,
        { type: "item", value: "shot-changed", label: "What has changed", hint: changedIds.length ? `${changedIds.length}` : "nothing on the page", disabled: !changedIds.length, onSelect: () => shoot("ids", "Changes", { ids: changedIds, outline: changeMarks }) },
      ].filter((e): e is MenuEntry => !!e),
    };
  };
  // once per element shown, not again when the project is read again (every saved file): that would
  // scroll the page back to it under the user. One picked on the page is where the user already is.
  useEffect(() => {
    const picked = pickedOnPage.current;
    pickedOnPage.current = undefined;
    if (!shown) return;
    const ids = [...matchedRef.current].filter(([, n]) => n === shown || snapshot.nodes[n]?.moduleId === shown).map(([id]) => id);
    if (ids.length) send({ pv: "preview", type: "highlight", ids, ...(picked === shown ? { scroll: false } : {}) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per element shown, on the snapshot it came with
  }, [shown]);

  // Follow Claude: after each tick, its fresh components on screen flash in the diff colour (never
  // scrolling the page, at most PREVIEW_MAX, none in a burst)
  const tickN = useAgent((s) => s.tick?.n);
  useEffect(() => {
    const { tick, follow } = useAgent.getState();
    if (!tickN || !tick || tick.burst || !follow || embed) return;
    const ids = freshOnScreen(matchedRef.current, tick.ids, snapshot);
    if (ids.length) send({ pv: "preview", type: "highlight", ids, tone: "change", scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per tick, on the snapshot it came with
  }, [tickN]);

  // changed components on screen (each once, however many instances), removed ones in the diff
  const removed = useMemo(() => Object.values(snapshot.nodes).filter((n) => n.kind === "component" && changeOf(snapshot, n.id) === "removed").length, [snapshot]);
  const counts = useMemo(() => {
    const on = new Set(matched.values());
    const of = (c: "added" | "changed") => [...on].filter((id) => changeOf(snapshot, id) === c).length;
    return { added: of("added"), changed: of("changed"), removed };
  }, [snapshot, matched, removed]);
  const onScreen = new Set(matched.values()).size;
  const { path, pathname } = (() => {
    try {
      const u = new URL(page.href);
      return { path: u.pathname + u.search, pathname: u.pathname };
    } catch {
      return { path: "/", pathname: "/" };
    }
  })();
  // the route bar's breadcrumb: the route's segments, then the components on screen down to the one shown
  // the route on screen: the Render / Call tree open it in a tab when switched to from here
  const route = useMemo(() => (page.href ? routeAt(snapshot, pathname, routeCtx) : undefined), [snapshot, page.href, pathname, routeCtx]);
  useEffect(() => {
    if (isEmbed) return;
    useExplorer.getState().setPreviewRoute(route?.id);
    return () => useExplorer.getState().setPreviewRoute(undefined);
  }, [route, isEmbed]);
  useEffect(() => {
    if (page.href) writeSetting(pathKey, path === "/" ? undefined : path);
  }, [page.href, path, pathKey]);
  const crumbs = useMemo(() => crumbsOf(snapshot, page.items, matched, page.href, shown ?? undefined, routeCtx), [snapshot, page, matched, shown, routeCtx]);
  const go = (p: string) => setStart((s) => ({ path: p.startsWith("/") ? p : `/${p}`, n: s.n + 1 }));
  // the address bar's Go: another dev server (typed, a named address, a running one) keeps the page unless a path is given
  const goTo_ = (to: { origin?: string; path?: string; address?: PreviewAddress }) => {
    const next = to.path ?? path;
    if (to.origin && to.origin !== originOf(target)) {
      setTyped(to.origin);
      writeSetting(targetKey, to.origin);
      setStart((s) => ({ path: next || "/", n: s.n + 1 }));
    } else if (to.path !== undefined) go(to.path || "/");
    setAddressId(to.address?.id ?? (to.origin && to.origin !== originOf(target) ? "" : addressId));
  };
  // each page shown goes first in the recent list (as the app sees it: the dev server's address + path)
  useEffect(() => {
    if (isEmbed || !page.href || !target) return;
    try {
      setRecent(addRecent(recent, new URL(path, target).href));
    } catch {
      /* no address */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when the page moves
  }, [page.href, target]);
  // the frame's size in CSS px (beside the size switch)
  const [dims, setDims] = useState<{ width: number; height: number }>();
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setDims({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [proxyUrl, start.n, frameSize]);
  const conn: ConnState = !target ? "none" : proxy?.key === proxyKey && proxy.error ? "failed" : proxyUrl && page.href ? "connected" : "starting";
  // Hard reload: the frame dropped and made again (a new document, its scripts run again), at the page shown
  const hardReload = () => setStart((s) => ({ path: path || s.path, n: s.n + 1 }));
  const device = frameViewport({ size: frameSize, phone: phoneId, landscape, responsive });
  // the pane's room for the frame (responsive: double-click an edge or "Fill the pane")
  const [stageRoom, setStageRoom] = useState<{ width: number; height: number }>();
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStageRoom({ width: el.clientWidth - 56, height: el.clientHeight - 44 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [proxyUrl, frameSize]);
  // a device wider than the pane is drawn smaller (the page still lays out at its own width), like DevTools' fit zoom
  const frameScale = device && stageRoom ? frameScaleFor(device, stageRoom) : 1;
  const frameCtl: Omit<FrameMenuContext, "copy"> = {
    size: frameSize,
    setSize: setFrameSize,
    phone: phoneId,
    setPhone: (id) => (setPhoneId(id), setFrameSize("phone")),
    landscape,
    rotate: () => (frameSize === "responsive" ? setResponsive({ width: responsive.height, height: responsive.width }) : setLandscape(!landscape)),
    responsive: clampSize(responsive),
    setResponsive: (r) => (setResponsive(clampSize(r)), frameSize !== "responsive" && setFrameSize("responsive")),
    fillPane: stageRoom ? () => setResponsive(clampSize(stageRoom)) : undefined,
  };
  // embedded: the host's navigation in, the page's path out (Before / After follow each other)
  const goTo = embed?.goTo;
  useEffect(() => {
    if (goTo && goTo.path !== path) go(goTo.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- each request once
  }, [goTo?.n]);
  // (the main page's path: master beside follows it, lib/baseCompare.ts)
  const onPath = embed ? embed.onPath : setPreviewPath;
  useEffect(() => {
    if (page.href) onPath?.(path);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when the page moves
  }, [page.href, path]);
  const devScript = info ? DEV_SCRIPTS.find((s) => info.scripts[s]) : undefined;
  const scripts = info ? [...(devScript ? [devScript] : []), ...Object.keys(info.scripts).filter((n) => n !== devScript && !isInstall(n))].slice(0, 5) : [];

  // off the buttons of its two bars
  const barMenu = (e: React.MouseEvent) => {
    if (e.defaultPrevented || embed) return;
    openMenu(e, () => previewBarEntries({ connected: !!proxyUrl, go: (by) => send({ pv: "preview", type: "history", go: by }), reload: () => go(path), panel: detached ? previewOutEntries().slice(1) : panel ? dockPanelMenu(panel) : [] }), "Live preview");
  };
  return (
    <div className="pv-view pv-preview" style={active ? undefined : { display: "none" }} inert={!active} aria-hidden={!active || undefined}>
      {/* the view's part of the status bar: what's on screen, and its changes */}
      {active && !embed && !detached && (
      <StatusSlot side="left">
        <StatusText icon={<IconViewPreview size={13} aria-hidden />}>
          {proxyUrl ? `${onScreen} project component${onScreen === 1 ? "" : "s"} on screen` : "Not connected to a dev server"}
        </StatusText>
        {(["added", "changed", "removed"] as const).map((c) =>
          counts[c] ? (
            <span key={c} className="pv-status__text pv-status__count" data-change={c} title={c === "removed" ? "Removed components can't be on screen: the Changes panel lists them" : `${CHANGE_WORD[c]} components on screen`}>
              {CHANGE_LETTER[c]} {counts[c]}
            </span>
          ) : null,
        )}
      </StatusSlot>
      )}
      {active && !embed && !detached && (
        <StatusSlot side="right">
          <ViewKeys area="preview" title="Live preview keys" shortcuts={PREVIEW_KEYS} note="Every other click is the app's own: links work." />
        </StatusSlot>
      )}
      {/* no strip of its own above (L2: its tab repeated the address): the panel's close and menu are on this row */}
      <div
        className="pv-preview__bar"
        data-menu=""
        tabIndex={-1}
        onContextMenu={barMenu}
      >
        {/* a browser's: back, forward, reload, then one address field (origin chip + path) */}
        <ActionIconButton label="Back" icon={<IconBack />} size="2xs" disabled={!proxyUrl} onClick={() => send({ pv: "preview", type: "history", go: -1 })} />
        <ActionIconButton label="Forward" icon={<IconForward />} size="2xs" disabled={!proxyUrl} onClick={() => send({ pv: "preview", type: "history", go: 1 })} />
        <ActionIconButton label="Reload" icon={<IconRestart />} size="2xs" disabled={!proxyUrl} onClick={() => go(path)} />
        {embed ? (
          <div className="pv-preview__omni">
            <input className="pv-preview__path" aria-label="Path" title={target} key={path} defaultValue={path} disabled={!proxyUrl} onKeyDown={(e) => e.key === "Enter" && go(e.currentTarget.value.trim() || "/")} />
          </div>
        ) : (
          <PreviewAddressBar
            snapshot={snapshot}
            target={target}
            path={proxyUrl && page.href ? path : start.path}
            state={conn}
            error={proxy?.key === proxyKey ? proxy.error : undefined}
            addresses={addresses}
            setAddresses={setAddresses}
            address={address}
            candidates={candidates.map(originOf)}
            recent={recent}
            setRecent={setRecent}
            frame={frameCtl}
            onGo={goTo_}
            reload={() => go(path)}
            hardReload={hardReload}
            clear={() => send({ pv: "preview", type: "clear" })}
            proxy={proxyUrl ? originOf(proxyUrl) : undefined}
            fill={(ticket) =>
              new Promise((resolve) => {
                const req = ++fillReq.current;
                fillReqs.current.set(req, resolve);
                if (!send({ pv: "preview", type: "fill", req, ticket })) resolve(undefined);
                setTimeout(() => fillReqs.current.delete(req) && resolve(undefined), 4000);
              })
            }
          />
        )}
        {/* the panel's close (L2: it had a strip of its own above; master beside's close the same), in
            sight when the row is too narrow */}
        {embed?.close ? (
          <span className="pv-preview__end">
            <ActionIconButton label={embed.close.label} icon={<IconClose />} size="2xs" onClick={embed.close.run} />
          </span>
        ) : detached ? (
          <span className="pv-preview__end">
            <ActionIconButton label="Bring it back into the main window" icon={<IconMoveBack />} size="2xs" onClick={bringPreviewBack} />
          </span>
        ) : (
          !embed && panel && (
            <span className="pv-preview__end">
              <PanelEnd />
            </span>
          )
        )}
      </div>
      {/* the page's tools, in a row of their own so none is cut off at the panel's default width (LOOK-R22) */}
      <div className="pv-preview__tools" role="toolbar" aria-label="Live preview tools" data-menu="" tabIndex={-1} onContextMenu={barMenu}>
      <div className="pv-preview__toolrow">
        <ToolButton
          name="Inspect"
          label={inspect ? `Inspect (${INSPECT_KEY}): on — click a component to select it (then it turns off; ⌥-click picks any time)` : `Inspect (${INSPECT_KEY}): pick a component to see its details (or ⌥-click one any time)`}
          icon={<IconInspect />}
          aria-pressed={inspect}
          onClick={() => setInspect(!inspect)}
        />
        {!embed && <ToolButton
          name="Debug"
          label={debugOn ? "Debug: on. Select a component to see its live props, hooks and renders in the details, and edit its props. Breakpoints and logpoints from the Code view's gutter stop or log this page (Debug tab, ⌘J)" : "Debug: see the live props, hooks and render counts of the component you select, and stop at breakpoints set in the Code view's gutter"}
          icon={<IconDebug />}
          aria-pressed={debugOn}
          disabled={!proxyUrl}
          onClick={() => {
            usePreviewDebug.getState().setOn(!debugOn);
            // nothing to show yet: the next click on the page picks one
            if (!debugOn && !shownIds.length) setInspect(true);
          }}
        />}
        <ActionIconButton
          label={shooting ? "Taking a screenshot…" : "Screenshot: the visible area, the whole page, the selected component or what has changed"}
          icon={<IconScreenshot />}
          size="2xs"
          disabled={!proxyUrl || shooting}
          onClick={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            setMenu({ at: { x: b.left, y: b.bottom + 4 } });
          }}
        />
        {!embed && baseName && (
          <ActionIconButton
            label={baseSide ? `Close ${baseName} beside (${keyHint("compareBase")})` : `Compare with ${baseName}: run it beside this branch, on the same page (${keyHint("compareBase")})`}
            icon={<IconSplit />}
            size="2xs"
            variant={baseSide ? "subtle" : "ghost"}
            aria-pressed={baseSide}
            onClick={() => setPreviewSide(!baseSide)}
          />
        )}
        {build && build !== "dev" && (
          <ReadOnlyBadge
            text={build === "prod" ? "production build" : "no React"}
            why={{
              why: build === "prod" ? "This page runs React's production build: it has no component names or source locations, so nothing on it can be matched to the code." : "No React reported in on this page: it may not be a React app, or not the one this project serves.",
              fix: `Point the address at the app's dev server (vite, next dev…)${candidates.length > 1 ? `; the running scripts printed ${candidates.map((u) => originOf(u).replace(/^https?:\/\//, "")).join(", ")}` : ""}.`,
            }}
          />
        )}
        {embed ? (
          <span className="pv-preview__branch">{embed.label}</span>
        ) : branchUrl ? (
          <span className="pv-preview__branch" title={`This commit's own dev server, run from a copy of the app's own (${branchUrl}). Your checkout and its dev server are left alone.`}>
            ● {sourceOf(snapshot).label}
          </span>
        ) : !checkerAnswers(snapshot) && (
          <ReadOnlyBadge
            text="not the files on disk"
            why={{
              why: `The app runs the files on disk, but this snapshot is of ${sourceOf(snapshot).label}: names and changes may not match what's on screen.`,
              fix: runnableSha(snapshot) ? "Run this branch (the band above) to preview this commit itself, or exit to the project." : "Pick Working tree in the branch menu (toolbar), or compare against the working tree.",
            }}
          />
        )}
          <ToolButton
            name="Outline"
            label={`Outline, which components are named on the page: ${OUTLINES.find((o) => o.value === labels)!.label}`}
            end={<IconChevronDown />}
            aria-haspopup="menu"
            data-menu=""
            onClick={(e) => openMenuBelow(e.currentTarget, outlineMenu(labels, setLabels), "Outline")}
            onContextMenu={menuOn(() => outlineMenu(labels, setLabels), "Outline")}
            style={{ marginLeft: "auto" }}
          />
          {!embed && (
            <>
              <ToolDivider />
              <FrameSizeControls frame={{ ...frameCtl, copy: copyText }} dims={proxyUrl ? (device ?? dims) : undefined} scale={frameScale} />
            </>
          )}
      </div>
      </div>
      {proxyUrl && page.href && <PreviewCrumbs snapshot={snapshot} pathname={pathname} crumbs={crumbs} shown={shown ?? undefined} onOpen={pick} ctx={routeCtx} onHidden={setHidden} pageUrl={pageUrlOf(target, path)} />}
      {!target && embed ? (
        <div className="pv-preview__empty">{embed.empty}</div>
      ) : !target && onlyServes(snapshot) ? (
        <div className="pv-preview__empty">
          <p>{NO_PAGES}. Its endpoints are in the Explorer's routes, each with its calls and database fields in the Call tree.</p>
        </div>
      ) : !target ? (
        <div className="pv-preview__empty pv-preview__empty--mark">
          {/* an empty browser's watermark: the scripts to start, dev first */}
          <Watermark rows={[["Start the app's dev server, or type its address above"], ["Inspect a component", INSPECT_KEY]]}>
            {scripts.length > 0 && (
              <div className="pv-preview__scripts">
                {scripts.map((name) => (
                  <Button key={name} size="xs" variant={name === devScript ? "outline" : "ghost"} onClick={() => void useScripts.getState().run(name)}>
                    <IconPlay size={13} /> {name}
                  </Button>
                ))}
              </div>
            )}
          </Watermark>
        </div>
      ) : proxy?.key === proxyKey && proxy.error ? (
        <div className="pv-preview__empty">
          <p>Couldn't preview {target}: {proxy.error}</p>
        </div>
      ) : !proxyUrl ? (
        <div className="pv-preview__empty">
          <Spinner size="sm" />
        </div>
      ) : (
        <div className="pv-preview__stage" data-size={frameSize} ref={stage}>
          <div className="pv-preview__device" style={device ? { width: device.width * frameScale, height: device.height * frameScale } : undefined}>
            <iframe
              key={`${proxyUrl}|${start.n}`}
              ref={frame}
              className="pv-preview__frame"
              title="Live preview"
              src={proxyUrl + start.path}
              style={device ? { width: device.width, height: device.height, flex: "none", ...(frameScale < 1 ? { transform: `scale(${frameScale})`, transformOrigin: "0 0" } : {}) } : undefined}
            />
            {frameSize === "responsive" && <ResponsiveHandles frame={{ ...frameCtl, copy: copyText }} pane={stageRoom} scale={frameScale} />}
          </div>
        </div>
      )}
      {pausedAt && (
        // over the page (not above it: the paused page can't lay itself out again)
        <div className="pv-pausedbar" role="status" style={{ top: (stage.current?.offsetTop ?? frame.current?.offsetTop ?? 0) + 8 }} title={pausedOnServer ? "The dev server is paused: the page waits for its answer" : undefined}>
          <span className="pv-pausedbar__text">
            {pausedOnServer ? "Server paused in " : "Paused in "}
            {pausedAt.name}
            {pausedAt.file ? ` (${shortSite(pausedAt.file, pausedAt.line)})` : ""}
          </span>
          <ActionIconButton label="Resume (F8)" icon={<IconResume />} size="2xs" onClick={() => debugCommand("resume")} />
          <ActionIconButton label="Step over (F10)" icon={<IconStepOver />} size="2xs" onClick={() => debugCommand("stepOver")} />
        </div>
      )}
      {/* (it doesn't take the pointer: picking goes on under it) */}
      <div className="pv-preview__tip">
        <NodeTooltip tip={active && !embed ? tip : null} snapshot={snapshot} index={index ?? undefined} onOpenDiff={() => {}} onPointerEnter={() => {}} onPointerLeave={() => {}} />
      </div>
      <ContextMenu
        at={active ? (menu?.at ?? null) : null}
        container={embed?.container}
        onClose={() => setMenu(undefined)}
        title={menu?.id ? <ElementMenuTitle id={menu.id} /> : undefined}
        entries={!menu ? [] : groups(menu.id && embed ? [{ type: "item", value: "pick", label: "Show here", icon: <IconInspect size={14} />, onSelect: () => pick(menu.id!) }, screenshotMenu(menu.inst !== undefined ? { inst: menu.inst, id: menu.id } : undefined)] : menu.id ? previewMenu(menu.id, screenshotMenu(menu.inst !== undefined ? { inst: menu.inst, id: menu.id } : undefined), menu.inst) : (screenshotMenu() as { entries: MenuEntry[] }).entries, embed?.menu?.())}
      />
      {active && shot && <ShotToast shot={shot} onClose={() => showShot(undefined)} onHold={() => clearTimeout(shotTimer.current)} />}
    </div>
  );
}
