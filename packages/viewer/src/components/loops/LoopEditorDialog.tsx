import { Button, Flex, Modal, Panel, Text } from "@pervidere/design-system";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLibrary } from "../../lib/agentLibrary.ts";
import { armLoop, useLoop } from "../../lib/agentLoop.ts";
import { runNow } from "../../lib/flowRuns.ts";
import { heldWords, isUnsaved, pickedIds, useLoopEditor } from "../../lib/loopEditor.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { flowSaved } from "../../lib/flowTriggers.ts";
import { useContracts } from "../../lib/contracts.ts";
import { stepsOf, validateLoop } from "../../lib/loopGraph.ts";
import { type FlowChange, flowChanges } from "../../lib/flowDraft.ts";
import { useScripts } from "../../lib/scripts.ts";
import { shownName } from "../../lib/shownName.ts";
import { PANE, readPane, savePane } from "../../lib/loopPane.ts";
import { plural } from "../../lib/text.ts";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { RECOVERY } from "../errors/recovery.ts";
import { useEngine } from "../../lib/agent.ts";
import { FlowAsk, FlowStart } from "./FlowDraw.tsx";
import { FlowPanel } from "./FlowPanel.tsx";
import { FlowToolbar } from "./FlowToolbar.tsx";
import { LoopCanvas } from "./LoopCanvas.tsx";
import { selectAll } from "./loopMenu.tsx";
import { keepFocus, removeAndFocus } from "./removeStep.ts";
import "./loops.css";

/*
 * The loop editor (A1): a full-window dialog, mounted once in App.tsx, open while `useLoopEditor.open`
 * names a project. The toolbar, the canvas, and a panel as wide as you drag it (FlowPanel.tsx).
 * Closing keeps the draft (A2). Nothing here reads the main store's view state.
 */

const NONE: FlowChange[] = [];
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/**
 * A button that is disabled by its own press (the last Undo, Save) gives the focus to the page, outside
 * the dialog. Keys pressed then are still the editor's, and never the diagram's behind it.
 */
function StrayKeys({ keys }: { keys: (e: KeyboardEvent) => void }) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (document.activeElement !== document.body) return;
      // a question on top of the editor has its own keys
      if (![...document.querySelectorAll("[role=dialog], [role=alertdialog]")].at(-1)?.querySelector("[data-flow-editor]")) return;
      keepFocus();
      keys(e);
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [keys]);
  return null;
}

export function LoopEditorDialog() {
  const root = useLoopEditor((s) => s.open);
  const draft = useLoopEditor((s) => (s.current ? s.drafts[s.current] : undefined));
  const saving = useLoopEditor((s) => s.saving);
  const notice = useLoopEditor((s) => s.notice);
  const noticeUndo = useLoopEditor((s) => s.noticeUndo);
  const running = useLoop((s) => s.running);
  const lib = useLibrary((s) => s.lib);
  const scripts = useScripts((s) => s.info?.scripts);
  useEffect(() => {
    if (!root) return;
    void useLibrary.getState().load(root, true);
    void useScripts.getState().load(root);
    void useLoopFiles.getState().load(root);
  }, [root]);
  const graph = draft?.graph;
  const before = draft?.before;
  const changes = useMemo(() => (before && graph ? flowChanges(before, graph) : NONE), [before, graph]);
  const engine = useEngine();
  const current = useLoopEditor((s) => s.current);
  const own = useRef<HTMLDivElement>(null);
  // the field with words typed in it since it got the focus
  const typed = useRef<EventTarget | null>(null);
  const [pane, setPane] = useState(readPane);
  // the empty flow you chose to fill by hand
  const [byHand, setByHand] = useState<string>();
  const agents = useMemo(() => (lib?.agents ?? []).filter((a) => !a.invalid), [lib]);
  // undefined: not read yet
  const contracts = useContracts((c) => (c.info ? c.info.folders.length > 0 : undefined));
  const problems = useMemo(() => (graph ? validateLoop(graph, { agents: lib ? agents.map((a) => a.name) : undefined, skills: lib?.skills.filter((s) => !s.invalid).map((s) => s.name), scripts: scripts ? Object.keys(scripts) : undefined, contracts }) : []), [graph, lib, agents, scripts, contracts]);
  const info = useMemo(() => {
    const first = new Map<string, string>();
    for (const p of problems) if (p.level === "error" && p.node && !first.has(p.node)) first.set(p.node, p.message);
    const missing = new Set(problems.filter((p) => p.node && /^(Missing role|Script ")/.test(p.message)).map((p) => p.node!));
    return { problems: first, missing, models: Object.fromEntries(agents.flatMap((a) => (a.model ? [[a.name, a.model]] : []))), roles: Object.fromEntries(agents.map((a) => [a.name, shownName(a)])) };
  }, [problems, agents]);
  if (!root || !graph) return null;
  const ed = useLoopEditor.getState();
  const unsaved = isUnsaved(draft);
  const held = heldWords(draft);
  const scope = draft.scope ?? "project";
  const flash = (text: string) => {
    ed.setNotice(text);
    setTimeout(() => useLoopEditor.getState().notice === text && useLoopEditor.getState().setNotice(undefined), 2000);
  };
  // one save at a time (S5); a saved loop whose file is gone is written again as new
  const save = async () => {
    const said = await useLoopEditor.getState().saveDraft((g, create, to, from) => useLoopFiles.getState().save(g, create, to, from));
    if (said?.startsWith("Saved")) {
      flash(said);
      void flowSaved(root, graph, scope, draft.savedScope);
    } else if (said) ed.setNotice(said);
  };
  const status = notice ?? (running ? "A flow is running: changes apply to the next run." : "");
  // An edit can take away what has the focus (a card that went into a group). It stays in the editor then:
  // the dialog would hand it to its first button, the one that undoes.
  const editing = (f: () => void) => () => {
    own.current?.focus({ preventScroll: true });
    f();
  };
  const keys = (e: React.KeyboardEvent | KeyboardEvent) => {
    // The keys the editor handles are its own: they never reach the main diagram's handler
    // (useCanvasKeys, on window) behind the dialog. Other keys go on as usual.
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    const st = useLoopEditor.getState();
    const picked = pickedIds(st);
    const row = (e.target as HTMLElement).closest?.<HTMLElement>("[data-step]")?.dataset.step;
    const run = (f: () => void) => (e.preventDefault(), e.stopPropagation(), f());
    if (mod && key === "s") return run(() => void save());
    // In a field, Undo is about the words typed there; with none typed yet (a step just added has its
    // name focused) it is about the flow.
    if (typing(e.target) && (e.defaultPrevented || !(mod && (key === "z" || key === "y")) || typed.current === e.target)) return;
    if (e.key === "Delete" || e.key === "Backspace") return run(() => removeAndFocus(picked.length ? picked : row ? [row] : []));
    if (mod && key === "a") return run(selectAll);
    if (mod && key === "z") return run(editing(e.shiftKey ? st.redo : st.undo));
    if (mod && key === "y") return run(editing(st.redo));
    if (mod && key === "g") return run(editing(() => void (e.shiftKey ? picked.length === 1 && st.ungroup(picked[0]!) : picked.length > 1 && st.group(picked))));
  };
  return (
    <Modal
      open
      onOpenChange={(o) => {
        if (o) return;
        // Esc lets go of several steps first; the editor closes with the next one
        if (useLoopEditor.getState().several.length) ed.pick([]);
        else ed.close();
      }}
      size="cover" resizeId="flow-editor"
      flush
      height="calc(100dvh - 80px)"
      title={
        <>
          Flow: {shownName(graph)}
          {unsaved && (
            <Text as="span" color="fg.muted" fontWeight="normal">
              {" "}
              · unsaved
            </Text>
          )}
        </>
      }
      description={plural(stepsOf(graph), "step")}
      headerActions={
        // the editor's keys work from here too: Undo is where the focus is after a press on it
        <Flex align="center" gap="2" onKeyDown={keys}>
          <Text fontSize="note" color={/^(Couldn't|Can't|A flow named)/.test(status) ? "diff.removed.fg" : "fg.muted"} role="status">
            {status}
          </Text>
          {notice && noticeUndo && (
            <Button size="xs" variant="outline" onClick={editing(ed.undo)}>
              Undo
            </Button>
          )}
        </Flex>
      }
    >
      {/* Esc is the dialog's (it lets go of the steps, or closes); on a focused card React Flow would select that one again */}
      <Flex ref={own} data-flow-editor="" onFocusCapture={() => void (typed.current = null)} onInputCapture={(e) => void (typed.current = e.target)} tabIndex={-1} outline="none" direction="column" flex="1" minW="0" onKeyDownCapture={(e) => e.key === "Escape" && (e.target as HTMLElement).closest(".react-flow__node") && e.stopPropagation()} onKeyDown={keys}>
        <StrayKeys keys={keys} />
        <FlowToolbar held={held} saveOff={!unsaved || saving || !!held} runOff={!!held || !graph.nodes.length} onSave={() => void save()} onRun={() => void runNow(root, graph, scope)} onRunWithMessage={() => void armLoop(root, graph, undefined, scope)} />
        <ErrorBoundary area="Flow editor" kind="panel" recovery={RECOVERY.loops}>
          <Flex flex="1" minH="0">
            <Flex direction="column" flex="1" minW="0">
              {!graph.nodes.length && !draft.before && engine && (byHand !== current || draft.drawing !== undefined) ? (
                <FlowStart key={current} draft={draft} byHand={() => setByHand(current)} />
              ) : (
                <>
                  <LoopCanvas graph={graph} info={info} {...(draft.before ? { before: draft.before, changes } : {})} />
                  <FlowAsk key={current} draft={draft} changes={changes} />
                </>
              )}
            </Flex>
            <Panel resize={{ width: pane, onWidthChange: setPane, onWidthCommit: savePane, ...PANE }} display="flex" flexDirection="column" overflowY="hidden">
              <FlowPanel draft={draft} problems={problems} info={info} changes={changes} />
            </Panel>
          </Flex>
        </ErrorBoundary>
      </Flex>
    </Modal>
  );
}
