import { ActionIconButton, Alert, Box, Button, ContextMenu, Flex, FormField, Input, type MenuEntry, Modal, Spinner, StateDot, Text, Textarea, textPx, Tooltip } from "@pervidere/design-system";
import { labelOf } from "../../lib/projectLabels.ts";
import { IconBranch, IconClose, IconNewChat, IconOpen, IconPlugin, IconPlus } from "@pervidere/design-system/icons";
import type { AgentEngine, ThreadRecord, ThreadState } from "@pervidere/schema";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { chatTerminalHooks, MODE_LABEL, pickAssistant, stopAgent, useAgent, useAiName, useEngine } from "../../lib/agent.ts";
import { nameOf, useAssistants } from "../../lib/assistants.ts";
import { cancelDraft, closeThread, closingStops, convOf, createThread, endDraft, finishThread, laneWaiting, openWorkspace, REORDER_LOCK_MS, screenKey, selectThread, stripOrder, type ThreadDraft, threadsWithState, useThreads } from "../../lib/threads.ts";
import { useTerminals } from "../../lib/terminal.ts";
import { useExplorer } from "../../store.ts";
import "../tabs.css";
import { useWheelScrollX } from "../../lib/wheelScroll.ts";
import { modeEntries } from "./chatTerminalMenus.tsx";
import { AssistantSelect } from "./ComposerControls.tsx";
import { DiscardConfirm as Shared } from "./DiscardConfirm.tsx";

/** A state in words (design §1.2). */
const STATE_WORD: Record<ThreadState | "lost", string> = { idle: "Idle", working: "Working", "needs-input": "Needs you", done: "Done", failed: "Failed", lost: "Folder missing" };

/** The project on screen's threads, with their states (re-read whenever a thread or the on-screen conversation changes). */
function useScreenThreads() {
  useThreads((s) => s.byProject);
  useAgent((s) => s.items);
  useAgent((s) => s.running);
  // a parallel step's question makes the thread on screen need you (D12): lanes change apart from items
  useAgent((s) => laneWaiting(s.lanes));
  // a chat's program in the terminal asks about an edit
  useTerminals((s) => s.edits);
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const key = root ? screenKey() : undefined;
  return { key, threads: key ? threadsWithState(key.root) : [] };
}

/** The strip's order (needs you first), changed no sooner than REORDER_LOCK_MS after the last change and never under the pointer. */
function useStripOrder(threads: ReturnType<typeof threadsWithState>, strip: React.RefObject<HTMLDivElement | null>): string[] {
  const want = stripOrder(threads);
  const [shown, setShown] = useState(want);
  const last = useRef(0);
  const ids = threads.map((t) => t.rec.id);
  // threads added or removed show at once (new ones at the end until the next reorder)
  const kept = [...shown.filter((id) => ids.includes(id)), ...ids.filter((id) => !shown.includes(id))];
  const wantKey = want.join(" ");
  useEffect(() => {
    if (kept.join(" ") === wantKey) return;
    const t = setInterval(() => {
      if (strip.current?.matches(":hover") || Date.now() - last.current < REORDER_LOCK_MS) return;
      last.current = Date.now();
      setShown(wantKey.split(" "));
    }, 250);
    return () => clearInterval(t);
  }, [wantKey, kept.join(" ")]); // eslint-disable-line react-hooks/exhaustive-deps
  return kept;
}

/** Main goes on with a new conversation, the one there goes to its History: what closing is to the other chats. */
function newInMain() {
  selectThread("main");
  if (screenKey()?.thread === "main") useAgent.getState().reset();
}

/** The thread's menu (right-click, ⇧F10): Open workspace · Stop · Apply · Keep as branch · Close · Discard…; Main, which stays, has New conversation. */
export function threadMenu(root: string, rec: ThreadRecord, state: ThreadState, onDiscard: () => void, discarding = false, onClose: () => void = () => {}): MenuEntry[] {
  if (discarding) return [{ type: "item", value: "discarding", label: "Discarding…", disabled: true, onSelect: () => {} }];
  const out: MenuEntry[] = [];
  const close: MenuEntry = { type: "item", value: "close", label: "Close", hint: "Del", icon: <IconClose size={14} />, onSelect: onClose };
  if (rec.isolated && !rec.archived) out.push({ type: "item", value: "open", label: "Open workspace", icon: <IconOpen size={14} />, onSelect: () => void openWorkspace(root, rec.id) });
  // Chat or the assistant's own program: the switch over the chat, for this one
  if (!rec.archived) out.push(...modeEntries(root, rec.id, state === "working"));
  if (state === "working") out.push({ type: "item", value: "stop", label: "Stop", onSelect: () => void stopAgent(root, rec.id) });
  if (rec.isolated) {
    if (out.length) out.push({ type: "separator" });
    if (!rec.archived) {
      out.push({ type: "item", value: "apply", label: "Apply to my working tree", disabled: state === "working", onSelect: () => void finishThread(root, rec.id, "apply") });
      out.push({ type: "item", value: "keep", label: "Keep as branch", disabled: state === "working", onSelect: () => void finishThread(root, rec.id, "keep") });
    }
    out.push(close);
    out.push({ type: "item", value: "discard", label: "Discard…", disabled: state === "working", onSelect: onDiscard });
  }
  else {
    if (out.length) out.push({ type: "separator" });
    if (rec.id === "main") out.push({ type: "item", value: "new", label: "New conversation (this one goes to History)", icon: <IconNewChat size={14} />, disabled: closingStops(root, "main") || !convOf(root, "main")?.items.length, onSelect: newInMain });
    else out.push(close);
  }
  return out;
}

/**
 * The Claude panel's thread strip (D14): one tab per thread of the project on screen (state dot +
 * title), `+` for a new one. Manual activation; right-click / ⇧F10 opens the thread's menu. Needs-you first;
 * a reorder waits 4 s after the last one and never happens under the pointer (§6.4); the strip scrolls sideways.
 */
export function ThreadStrip() {
  const { key, threads } = useScreenThreads();
  const ai = useAiName();
  const creating = useThreads((s) => s.creating);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; id: string }>();
  const [discarding, setDiscarding] = useState<ThreadRecord>();
  const [closing, setClosing] = useState<ThreadRecord>();
  const strip = useRef<HTMLDivElement>(null);
  const order = useStripOrder(threads, strip);
  useWheelScrollX(strip);
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [key?.thread]);
  // the dialog is drawn here only: with no project on screen an open one ends (code review S6; the
  // panel closing or Claude going away is handled in lib/pluginBridge.ts, not an unmount: StrictMode)
  const noKey = !key;
  useEffect(() => {
    if (noKey && useThreads.getState().creating) cancelDraft();
  }, [noKey, creating]);
  if (!key) return null;
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const tabs = [...(strip.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const i = tabs.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : undefined;
    if (to === undefined) return;
    e.preventDefault();
    tabs[(to + tabs.length) % tabs.length]?.focus();
  };
  const closeNow = (rec: ThreadRecord) => {
    // the keys stay in the strip when its tab goes
    const focused = strip.current?.contains(document.activeElement);
    void closeThread(key.root, rec.id).then((ok) => ok && focused && strip.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus());
  };
  const close = (rec: ThreadRecord) => (!rec.flow && (rec.isolated || closingStops(key.root, rec.id)) ? setClosing(rec) : closeNow(rec));
  const menuThread = threads.find((t) => t.rec.id === menu?.id);
  return (
    <Flex boxSizing="border-box" h="var(--pv-bar-h)" flexShrink={0} bg="panel.bg" borderBottomWidth="1px" borderColor="border" align="stretch">
      <div ref={strip} className="pv-tabstrip pv-threadtabs" role="tablist" aria-label={`${ai} threads`} data-ai-threads="" style={{ flex: 1 }} onKeyDown={onKey}>
        {order.map((id) => threads.find((t) => t.rec.id === id)!).map(({ rec, state, seen, discarding: going }) => {
          const lost = rec.archived === "lost";
          const selected = rec.id === key.thread;
          const word = going ? "Discarding…" : lost ? STATE_WORD.lost : STATE_WORD[state];
          const closable = rec.id !== "main" && !going;
          const tip = [rec.title, word, rec.branch ?? "Working tree"].join(" · ");
          return (
            <Tooltip key={rec.id} content={tip}>
              <div
                role="tab"
                className="pv-line"
                aria-selected={selected}
                aria-disabled={going}
                aria-busy={going}
                aria-label={`${rec.title}, ${word.toLowerCase()}`}
                tabIndex={selected ? 0 : -1}
                data-claude={state}
                data-thread={rec.id}
                style={lost && !going ? { color: "var(--chakra-colors-fg-subtle)" } : undefined}
                onClick={() => selectThread(rec.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    selectThread(rec.id);
                  }
                  if (closable && (e.key === "Delete" || e.key === "Backspace")) {
                    e.preventDefault();
                    close(rec);
                  }
                  if ((e.key === "F10" && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) || e.key === "ContextMenu") {
                    e.preventDefault();
                    const r = e.currentTarget.getBoundingClientRect();
                    setMenu({ at: { x: r.left, y: r.bottom }, id: rec.id });
                  }
                }}
                onMouseDown={(e) => e.button === 1 && e.preventDefault()}
                onAuxClick={(e) => e.button === 1 && closable && close(rec)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ at: { x: e.clientX, y: e.clientY }, id: rec.id });
                }}
              >
                {going ? <Spinner size="xs" /> : <StateDot state={lost ? "lost" : state} seen={seen} />}
                <span>
                  {rec.title.length > 18 ? `${rec.title.slice(0, 17)}…` : rec.title}
                </span>
                {closable && (
                  <button
                    type="button"
                    className="pv-threadtabs__x"
                    tabIndex={-1}
                    aria-label={`Close ${rec.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      close(rec);
                    }}
                  >
                    <IconClose size={11} />
                  </button>
                )}
              </div>
            </Tooltip>
          );
        })}
      </div>
      <Flex align="center" px="1" flexShrink={0}>
        <ActionIconButton label="New thread" icon={<IconPlus />} size="2xs" color="fg.subtle" onClick={() => useThreads.setState({ creating: true })} />
      </Flex>
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menuThread ? threadMenu(key.root, menuThread.rec, menuThread.state, () => setDiscarding(menuThread.rec), menuThread.discarding, () => close(menuThread.rec)) : []} title={menuThread?.rec.title} />
      {creating && (
        <NewThread
          draft={typeof creating === "object" ? creating : undefined}
          onClose={(created) => endDraft(created === true)}
        />
      )}
      <DiscardConfirm rec={discarding} onDone={() => setDiscarding(undefined)} />
      <CloseConfirm rec={closing} onDone={() => setClosing(undefined)} onClose={closeNow} />
    </Flex>
  );
}

/** Asked only when closing would cut something off: work that goes on, or a copy of the project the thread has. */
function CloseConfirm({ rec, onDone, onClose }: { rec?: ThreadRecord; onDone: () => void; onClose: (rec: ThreadRecord) => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  if (!rec) return null;
  const act = (fn: () => void) => () => (onDone(), fn());
  const lost = rec.archived === "lost";
  // the server refuses to end a copy an assistant works in (its program in a terminal is ended first)
  const busy = rec.isolated && closingStops(rec.rootDir, rec.id) && !chatTerminalHooks.holds(rec.rootDir, rec.id);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onDone()}
      size="sm"
      title={`Close ${rec.title}?`}
      initialFocusEl={cancel}
      footer={
        <Flex gap="2" justify="flex-end">
          <Button ref={cancel} size="sm" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          {rec.isolated ? (
            <>
              <Button size="sm" variant="ghost" color="diff.removed.fg" disabled={busy} onClick={act(() => void finishThread(rec.rootDir, rec.id, "discard"))}>
                {lost ? "Close" : "Discard"}
              </Button>
              {!lost && (
                <Button size="sm" colorPalette="accent" disabled={busy} onClick={act(() => void finishThread(rec.rootDir, rec.id, "keep"))}>
                  Keep as branch
                </Button>
              )}
            </>
          ) : (
            <Button size="sm" colorPalette="accent" onClick={act(() => onClose(rec))}>
              Stop and close
            </Button>
          )}
        </Flex>
      }
    >
      <Text fontSize="sm">
        {!rec.isolated
          ? "It is still at work or has messages waiting. Closing stops it and drops those messages. What it changed in your files stays."
          : busy
            ? "It is still at work: stop it first."
            : lost
              ? "Its folder is missing."
              : `Its work is in its own copy of the project. Keep it as the branch ${rec.branch ?? ""}, or discard it.`}{" "}
        The conversation goes to Main’s History.
      </Text>
    </Modal>
  );
}

/** The New thread dialog (D19). */
function NewThread({ onClose, draft }: { onClose: (created?: boolean) => void; draft?: ThreadDraft }) {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const mode = useAgent((s) => s.mode);
  const now = useEngine();
  const several = useAssistants((s) => s.on.length > 1);
  const [picked, setPicked] = useState<AgentEngine>();
  const by = picked ?? now;
  const [title, setTitle] = useState(draft?.title ?? "");
  const [first, setFirst] = useState(draft?.first ?? "");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const submit = async () => {
    setTried(true);
    if (!title.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await createThread(title.trim());
      if (by) pickAssistant(by);
      onClose(true);
      if (first.trim()) void useAgent.getState().send(first);
    } catch (e) {
      setError(`Couldn't create the thread: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      size="sm"
      title={`New thread in ${root ? labelOf(root) : ""}`}
      initialFocusEl={titleRef}
      footer={
        <Flex gap="2" justify="flex-end">
          <Button size="sm" variant="ghost" onClick={() => onClose()}>
            Cancel
          </Button>
          <Button size="sm" colorPalette="accent" loading={busy} loadingText="Creating…" onClick={() => void submit()}>
            {first.trim() ? "Create and send" : "Create thread"}
          </Button>
        </Flex>
      }
    >
      <Flex direction="column" gap="3" onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "Enter" && (e.preventDefault(), void submit())}>
        <FormField label="Title" required error={tried && !title.trim() ? "Give the thread a title" : undefined}>
          <Input ref={titleRef} size="sm" value={title} maxLength={120} placeholder="Fix header spacing" onChange={(e) => setTitle(e.target.value)} />
        </FormField>
        {draft && (
          <Flex align="center" gap="1" mt="-2" fontSize={textPx(11.5)} color="fg.subtle">
            <IconPlugin size={12} /> From {draft.from}
          </Flex>
        )}
        {several && (
          <FormField label="Assistant">
            <AssistantSelect boxed value={by} onChange={setPicked} disabled={busy} />
          </FormField>
        )}
        <FormField label="First message">
          <Textarea size="sm" rows={draft ? 8 : 3} value={first} placeholder={`What should ${nameOf(by)} do?`} onChange={(e) => setFirst(e.target.value)} />
        </FormField>
        <Text fontSize="xs" color="fg.muted" data-thread-where="">
          Another chat in the same folder. To work apart, ask {nameOf(by)} in the chat for a new worktree.
        </Text>
        {/* A8: a plugin's text in a mode where Claude acts without asking */}
        {draft && (mode === "edit" || mode === "auto" || mode === "bypass") && (
          <Alert status="warning">
            This text comes from {draft.from}. In {MODE_LABEL[mode]} {nameOf(by)} may act on it without asking.
          </Alert>
        )}
        {error && <Alert status="error">{error}</Alert>}
      </Flex>
    </Modal>
  );
}
function DiscardConfirm({ rec, onDone }: { rec?: ThreadRecord; onDone: () => void }) {
  return <Shared open={!!rec} title={`Discard ${rec?.title ?? ""}?`} body={`Its folder and the branch ${rec?.branch ?? ""} are removed. Its changed files are lost.`} onCancel={onDone} onConfirm={() => (onDone(), rec && void finishThread(rec.rootDir, rec.id, "discard"))} />;
}

/** Under an isolated thread's conversation once it changed files (D20): Apply · Keep as branch · Discard… · Open workspace. */
export function FinishBar() {
  const { key, threads } = useScreenThreads();
  const changed = useAgent((s) => s.changed.length);
  const running = useAgent((s) => s.running);
  const [busy, setBusy] = useState<string>();
  const [discarding, setDiscarding] = useState<ThreadRecord>();
  const { rec, discarding: going } = threads.find((t) => t.rec.id === key?.thread) ?? {};
  if (!key || !rec?.isolated || rec.archived || going || !changed) return null;
  const act = async (action: "apply" | "keep") => {
    setBusy(action);
    await finishThread(key.root, rec.id, action).finally(() => setBusy(undefined));
  };
  return (
    <Flex role="group" aria-label="Finish the thread" wrap="wrap" align="center" gap="2" px="3" py="1" minH="32px" bg="bg.subtle" borderTopWidth="1px" borderColor="border" fontSize="xs">
      <Box color="fg.subtle" display="inline-flex">
        <IconBranch size={13} />
      </Box>
      <Text flex="1" minW="0" truncate>
        {changed} {changed === 1 ? "file" : "files"} changed on <Text as="span" fontFamily="mono">{rec.branch}</Text>
      </Text>
      <Button size="2xs" colorPalette="accent" loading={busy === "apply"} disabled={running || !!busy} onClick={() => void act("apply")}>
        Apply to my working tree
      </Button>
      <Button size="2xs" variant="outline" loading={busy === "keep"} disabled={running || !!busy} onClick={() => void act("keep")}>
        Keep as branch
      </Button>
      <Button size="2xs" variant="ghost" color="diff.removed.fg" disabled={running || !!busy} onClick={() => setDiscarding(rec)}>
        Discard…
      </Button>
      <Button size="2xs" variant="ghost" onClick={() => void openWorkspace(key.root, rec.id)}>
        <IconOpen size={12} /> Open workspace
      </Button>
      <DiscardConfirm rec={discarding} onDone={() => setDiscarding(undefined)} />
    </Flex>
  );
}
