import { applyStoredColorMode, applyStoredDiagramPalette, applyStoredTextSize, DesignSystemProvider } from "@rae/design-system";
import "@xyflow/react/dist/style.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { syncStorage } from "./lib/storage.ts";
import { applyStoredEditorThemes } from "./lib/editorThemes.ts";
import { ErrorBoundary } from "./components/errors/ErrorBoundary.tsx";
import { watchUncaughtErrors } from "./lib/uncaughtErrors.ts";
import { pinShell } from "./lib/pinShell.ts";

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
applyStoredEditorThemes();
const [{ App }, { useExplorer }] = await Promise.all([import("./App.tsx"), import("./store.ts"), import("./lib/selectionHistory.ts")]);
// the desktop app's menu bar (lib/appMenu.ts): its state and commands, after the store
void import("./lib/appMenu.ts").then((m) => m.startAppMenu());
// plugins: after the store (A3); the app never waits for them
void import("./lib/plugins.ts").then((m) => {
  m.startPlugins();
  if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__raePlugins = m.usePlugins;
});

// Dev-only handle for debugging and headless tests.
// VITE_RAE_HANDLE=1 at build time: the same handle in a production build, for profiling it (e2e/zoomProfile.ts).
if (import.meta.env.DEV || import.meta.env.VITE_RAE_HANDLE) (window as unknown as { __rae: typeof useExplorer }).__rae = useExplorer;
// the loop editor, the conversation and the loop runner, for the loop e2e's assertions only
if (import.meta.env.DEV) void Promise.all([import("./lib/loopEditor.ts"), import("./lib/agent.ts"), import("./lib/agentLoop.ts")]).then(([e, a, l]) => ((window as unknown as Record<string, unknown>).__raeLoops = { editor: e.useLoopEditor, agent: a.useAgent, loop: l.useLoop }));
// (tests: a file of the project in the Code view, `__raeCode.openCode({ file, line, col })`; Code to the side, `__raeCode.openCodeToSide()`)
if (import.meta.env.DEV) void import("./lib/codeEditor.ts").then((m) => ((window as unknown as { __raeCode: { openCode: typeof m.openCode; openCodeToSide: typeof m.openCodeToSide } }).__raeCode = { openCode: m.openCode, openCodeToSide: m.openCodeToSide }));
// (tests: a status bar warning, `__raeWarn({ key, title, detail, file, source })`)
if (import.meta.env.DEV) void import("./lib/warnings.ts").then((m) => ((window as unknown as { __raeWarn: typeof m.warn }).__raeWarn = m.warn));

// (tests: the code store, project reads, the workspace pair, the scripts store, the open projects, Claude and its threads)
if (import.meta.env.DEV)
  void Promise.all([import("./lib/codeEditor.ts"), import("./lib/projects.ts"), import("./lib/workspace.ts"), import("./lib/scripts.ts"), import("./lib/openProjects.ts"), import("./lib/agent.ts"), import("./lib/threads.ts")]).then(([c, p, w, sc, op, ag, th]) =>
    Object.assign(window as unknown as Record<string, unknown>, { __raeCodeStore: c.useCodeEditor, __raeProjects: { read: p.read }, __raeWorkspace: w.useWorkspace, __raeScripts: sc.useScripts, __raeOpen: op.useOpenProjects, __raeAgent: ag.useAgent, __raeThreads: th.useThreads }),
  );

// errors outside rendering (event handlers, promises): a notice, not silence
watchUncaughtErrors((message) => useExplorer.getState().notify(message));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* the last line: whatever breaks the whole window shows what happened and ways out */}
    <ErrorBoundary area="React App Explorer" kind="app">
      <DesignSystemProvider>
        <App />
      </DesignSystemProvider>
    </ErrorBoundary>
  </StrictMode>,
);
// (tests: compare with master, lib/baseCompare.ts)
if (import.meta.env.DEV) void import("./lib/baseCompare.ts").then((m) => ((window as unknown as Record<string, unknown>).__raeBase = { state: m.useBaseCompare, toggle: m.toggleBaseCompare, shown: m.shownElement }));
