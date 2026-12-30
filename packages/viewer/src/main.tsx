import { applyStoredColorMode, applyStoredDensity, applyStoredDiagramPalette, applyStoredTextSize, DesignSystemProvider } from "@pervidere/design-system";
import "@xyflow/react/dist/style.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { usePlugins } from "./lib/pluginsStore.ts";
import { syncStorage } from "./lib/storage.ts";
import { applyStoredEditorThemes } from "./lib/editorThemes.ts";
import { ErrorBoundary } from "./components/errors/ErrorBoundary.tsx";
import { watchUncaughtErrors } from "./lib/uncaughtErrors.ts";
import { pinShell } from "./lib/pinShell.ts";
import { watchRefusals } from "./lib/workspaceTrust.ts";

// Safari's engine (the desktop app's web view): flagged so the canvas can skip hover animations,
// which make it rasterise a card as a layer at 1× — blurry under the diagram's zoom until it ends.
const ua = navigator.userAgent;
if (/AppleWebKit/.test(ua) && !/Chrome|Chromium|Edg\//.test(ua)) document.documentElement.dataset.webkit = "";

// the window itself never scrolls (lib/pinShell.ts)
pinShell();

// The desktop app's stored settings and diagrams first (they live on its server): everything else
// is loaded after, because the store reads its settings from localStorage as it loads.
await syncStorage();
applyStoredColorMode();
applyStoredDiagramPalette();
applyStoredTextSize();
applyStoredDensity();
applyStoredEditorThemes();
const [{ App }, { useExplorer }] = await Promise.all([import("./App.tsx"), import("./store.ts"), import("./lib/selectionHistory.ts")]);
// the desktop app's menu bar (lib/appMenu.ts): its state and commands, after the store
void import("./lib/appMenu.ts").then((m) => m.startAppMenu());
// turns that ran when the window reloaded go on here, then questions are watched for the system notification
void Promise.all([import("./lib/agent.ts"), import("./lib/attention.ts")]).then(([a, w]) => {
  w.startAttention();
  void a.resumeTurns();
});
// the flow in the top bar
void import("./lib/flowPill.ts").then((m) => m.startFlowPill());
// a window that stands still says so in the app's log (lib/freezeLog.ts)
void import("./lib/freezeLog.ts").then((m) => m.startFreezeLog());
// plugins: after the store (A3); the app never waits for them
void import("./lib/plugins.ts").then((m) => {
  m.startPlugins();
  if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__pvPlugins = usePlugins;
});

// Dev-only handle for debugging and headless tests.
// VITE_PERVIDERE_HANDLE=1 at build time: the same handle in a production build, for profiling it (e2e/zoomProfile.ts).
if (import.meta.env.DEV || import.meta.env.VITE_PERVIDERE_HANDLE) (window as unknown as { __pv: typeof useExplorer }).__pv = useExplorer;
// the loop editor, the conversation and the loop runner, for the loop e2e's assertions only
if (import.meta.env.DEV) void Promise.all([import("./lib/loopEditor.ts"), import("./lib/agent.ts"), import("./lib/agentLoop.ts"), import("./lib/flowEvents.ts"), import("./lib/flowRuns.ts"), import("./lib/flowTriggers.ts"), import("./lib/threads.ts")]).then(([e, a, l, f, r, tr, th]) => ((window as unknown as Record<string, unknown>).__pvLoops = { editor: e.useLoopEditor, agent: a.useAgent, loop: l.useLoop, eventMs: f.EVENT_MS, runs: r.useFlowRuns, triggers: tr.useFlowTriggers, conv: th.convOf }));
// (tests: a file of the project in the Code view, `__pvCode.openCode({ file, line, col })`; Code to the side, `__pvCode.openCodeToSide()`)
if (import.meta.env.DEV) void import("./lib/codeEditor.ts").then((m) => ((window as unknown as { __pvCode: { openCode: typeof m.openCode; openCodeToSide: typeof m.openCodeToSide; showNodeCode: typeof m.showNodeCode; useCodeEditor: typeof m.useCodeEditor } }).__pvCode = { openCode: m.openCode, openCodeToSide: m.openCodeToSide, showNodeCode: m.showNodeCode, useCodeEditor: m.useCodeEditor }));
// (tests: a status bar warning, `__pvWarn({ key, title, detail, file, source })`)
if (import.meta.env.DEV) void import("./lib/warnings.ts").then((m) => ((window as unknown as { __pvWarn: typeof m.warn }).__pvWarn = m.warn));

// (tests: the code store, project reads, the workspace pair, the scripts store, the open projects, Claude and its threads)
if (import.meta.env.DEV)
  void Promise.all([import("./lib/codeEditor.ts"), import("./lib/projects.ts"), import("./lib/workspace.ts"), import("./lib/scripts.ts"), import("./lib/openProjects.ts"), import("./lib/agent.ts"), import("./lib/threads.ts")]).then(([c, p, w, sc, op, ag, th]) =>
    Object.assign(window as unknown as Record<string, unknown>, { __pvCodeStore: c.useCodeEditor, __pvProjects: { read: p.read }, __pvWorkspace: w.useWorkspace, __pvScripts: sc.useScripts, __pvOpen: op.useOpenProjects, __pvAgent: ag.useAgent, __pvThreads: th.useThreads }),
  );

// errors outside rendering (event handlers, promises): a notice, not silence
watchRefusals();
watchUncaughtErrors((message) => useExplorer.getState().notify(message));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* the last line: whatever breaks the whole window shows what happened and ways out */}
    <ErrorBoundary area="Pervidere" kind="app">
      <DesignSystemProvider>
        <App />
      </DesignSystemProvider>
    </ErrorBoundary>
  </StrictMode>,
);
// (tests: compare with master, lib/baseCompare.ts)
if (import.meta.env.DEV) void import("./lib/baseCompare.ts").then((m) => ((window as unknown as Record<string, unknown>).__pvBase = { state: m.useBaseCompare, toggle: m.toggleBaseCompare, shown: m.shownElement }));
