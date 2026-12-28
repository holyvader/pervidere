import { ActionIconButton, Alert, Box, Button, ContextMenu, Flex, FormField, Input, type MenuEntry, Modal, StateDot, SwitchField, Text, Textarea, textPx, Tooltip } from "@pervidere/design-system";
import { labelOf } from "../../lib/projectLabels.ts";
import { IconBranch, IconOpen, IconPlugin, IconPlus } from "@pervidere/design-system/icons";
import type { AgentEngine, ThreadRecord, ThreadState } from "@pervidere/schema";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { aiName, MODE_LABEL, pickAssistant, stopAgent, useAgent, useAiName, useEngine } from "../../lib/agent.ts";
import { readAi } from "../../lib/aiSettings.ts";
import { nameOf, useAssistants } from "../../lib/assistants.ts";
import { cancelDraft, createThread, endDraft, finishThread, laneWaiting, openWorkspace, REORDER_LOCK_MS, screenKey, selectThread, stripOrder, type ThreadDraft, threadsWithState, useThreads } from "../../lib/threads.ts";
import { useExplorer } from "../../store.ts";
import "../tabs.css";
import { useWheelScrollX } from "../../lib/wheelScroll.ts";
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

/** The thread's menu (right-click, ⇧F10): Open workspace · Stop · Apply · Keep as branch · Discard… */
function threadMenu(root: string, rec: ThreadRecord, state: ThreadState, onDiscard: () => void): MenuEntry[] {
  const out: MenuEntry[] = [];
  if (rec.isolated && !rec.archived) out.push({ type: "item", value: "open", label: "Open workspace", icon: <IconOpen size={14} />, onSelect: () => void openWorkspace(root, rec.id) });
  if (state === "working") out.push({ type: "item", value: "stop", label: "Stop", onSelect: () => void stopAgent(root, rec.id) });
  if (rec.isolated) {
    if (out.length) out.push({ type: "separator" });
    if (!rec.archived) {
      out.push({ type: "item", value: "apply", label: "Apply to my working tree", disabled: state === "working", onSelect: () => void finishThread(root, rec.id, "apply") });
      out.push({ type: "item", value: "keep", label: "Keep as branch", disabled: state === "working", onSelect: () => void finishThread(root, rec.id, "keep") });
    }
    out.push({ type: "item", value: "discard", label: "Discard…", disabled: state === "working", onSelect: onDiscard });
  }
  return out.length ? out : [{ type: "item", value: "none", label: "No actions", disabled: true, onSelect: () => {} }];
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
  const menuThread = threads.find((t) => t.rec.id === menu?.id);
  return (
    <Flex h="30px" flexShrink={0} bg="shell.bg" borderBottomWidth="1px" borderColor="border" align="stretch">
      <div ref={strip} className="pv-tabstrip" role="tablist" aria-label={`${ai} threads`} data-ai-threads="" style={{ flex: 1 }} onKeyDown={onKey}>
        {order.map((id) => threads.find((t) => t.rec.id === id)!).map(({ rec, state, seen }) => {
          const lost = rec.archived === "lost";
          const selected = rec.id === key.thread;
          const word = lost ? STATE_WORD.lost : STATE_WORD[state];
          const tip = [rec.title, word, rec.branch ?? "Working tree"].join(" · ");
          return (
            <Tooltip key={rec.id} content={tip}>
              <div
                role="tab"
                className="pv-ttab"
                aria-selected={selected}
                aria-label={`${rec.title}, ${word.toLowerCase()}`}
                tabIndex={selected ? 0 : -1}
                data-claude={state}
                data-thread={rec.id}
                style={lost ? { color: "var(--chakra-colors-fg-subtle)" } : undefined}
                onClick={() => selectThread(rec.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    selectThread(rec.id);
                  }
                  if ((e.key === "F10" && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) || e.key === "ContextMenu") {
                    e.preventDefault();
                    const r = e.currentTarget.getBoundingClientRect();
                    setMenu({ at: { x: r.left, y: r.bottom }, id: rec.id });
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ at: { x: e.clientX, y: e.clientY }, id: rec.id });
                }}
              >
                <StateDot state={lost ? "lost" : state} seen={seen} />
                <span className="pv-ttab__name" style={{ maxWidth: 160 }}>
                  {rec.title.length > 18 ? `${rec.title.slice(0, 17)}…` : rec.title}
                </span>
              </div>
            </Tooltip>
          );
        })}
      </div>
      <Flex align="center" px="1" flexShrink={0}>
        <ActionIconButton label="New thread" icon={<IconPlus />} size="2xs" color="fg.subtle" onClick={() => useThreads.setState({ creating: true })} />
      </Flex>
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menuThread ? threadMenu(key.root, menuThread.rec, menuThread.state, () => setDiscarding(menuThread.rec)) : []} title={menuThread?.rec.title} />
      {creating && (
        <NewThread
          draft={typeof creating === "object" ? creating : undefined}
          onClose={(created) => endDraft(created === true)}
        />
      )}
      <DiscardConfirm rec={discarding} onDone={() => setDiscarding(undefined)} />
    </Flex>
  );
}

/** The New thread dialog (D19). */
function NewThread({ onClose, draft }: { onClose: (created?: boolean) => void; draft?: ThreadDraft }) {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const key = screenKey();
  const mode = useAgent((s) => s.mode);
  const now = useEngine();
  const several = useAssistants((s) => s.on.length > 1);
  const [picked, setPicked] = useState<AgentEngine>();
  const by = picked ?? now;
  const [title, setTitle] = useState(draft?.title ?? "");
  const [first, setFirst] = useState(draft?.first ?? "");
  const [isolated, setIsolated] = useState(() => (key ? readAi(key.root).isolated : true));
  const [git, setGit] = useState<{ sha?: string; dirty?: number } | undefined>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!key) return;
    void fetch(`/api/git?path=${encodeURIComponent(key.root)}`)
      .then((r) => r.json() as Promise<{ repo?: { head?: string }; error?: string }>)
      .then(async (g) => {
        const changes = (await fetch(`/api/git/changes?path=${encodeURIComponent(key.root)}`).then((r) => r.json()).catch(() => ({}))) as { changes?: unknown[] };
        setGit(g.repo?.head ? { sha: g.repo.head, dirty: changes.changes?.length ?? 0 } : {});
      })
      .catch(() => setGit({}));
  }, [key?.root]); // eslint-disable-line react-hooks/exhaustive-deps
  const inGit = !!git?.sha;
  // until the git check answers, whether the thread can be isolated isn't known: nothing is created (S8)
  const checking = git === undefined;
  const submit = async () => {
    setTried(true);
    if (!title.trim() || checking) return;
    setBusy(true);
    setError(undefined);
    try {
      await createThread(title.trim(), isolated && inGit);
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
          <Button size="sm" colorPalette="accent" loading={busy} loadingText="Creating…" disabled={checking} onClick={() => void submit()}>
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
        <SwitchField
          checked={checking ? isolated : isolated && inGit}
          disabled={!inGit}
          onCheckedChange={setIsolated}
          label="Isolated: its own branch and folder"
          hint={checking ? "Checking git…" : inGit ? `${nameOf(by)} works on pervidere/${slug(title)}-… in a separate folder; your working tree is untouched.` : "This project isn't in git, so threads share the working tree."}
        />
        {/* A8: a plugin's text in a mode where Claude acts without asking */}
        {draft && (mode === "edit" || mode === "auto" || mode === "bypass") && (
          <Alert status="warning">
            This text comes from {draft.from}. In {MODE_LABEL[mode]} {nameOf(by)} may act on it without asking.
          </Alert>
        )}
        {isolated && inGit && (
          <Text fontSize="xs" color="fg.muted">
            Starts from your last commit {git!.sha!.slice(0, 7)} · {git!.dirty ? `${git!.dirty} uncommitted ${git!.dirty === 1 ? "file stays" : "files stay"} in your working tree` : "your working tree is clean"}.
          </Text>
        )}
        {error && <Alert status="error">{error}</Alert>}
      </Flex>
    </Modal>
  );
}
const slug = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "") || "thread";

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
  const rec = threads.find((t) => t.rec.id === key?.thread)?.rec;
  if (!key || !rec?.isolated || rec.archived || !changed) return null;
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
