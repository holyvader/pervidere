import { ActionIconButton, Box, Button, chakra, dur, Flex, Spinner, Text, textPx } from "@pervidere/design-system";
import { IconAgent, IconAttachment, IconCheck, IconChevronRight, IconClose, IconPullRequest, IconScripts } from "@pervidere/design-system/icons";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { type AgentItem, folderHolder, type QueuedMessage, threadHooks, turnRunning, useAgent } from "../../lib/agent.ts";
import { queuedToWorktree, useTrustWaits } from "../../lib/chatWorktree.ts";
import { reviewTrust } from "../../lib/workspaceTrust.ts";
import { useThreads } from "../../lib/threads.ts";
import { type ChatRequest, requestMark } from "../../lib/chatLinks.ts";
import { ensureRequestInfo, openChatRequest, useRequestInfo } from "../../lib/chatRemote.ts";
import { openAllChanges } from "../../lib/compareDialog.ts";
import { activityLabel, activitySummary, type ConversationEntry, filesByFolder, turnFiles, type TurnFile } from "../../lib/conversationGroups.ts";
import { useGitStatus } from "../../lib/gitStatus.ts";
import { shortCount, tokensTitle, totalTokens } from "../../lib/planLimits.ts";
import { useExplorer } from "../../store.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { chatLinkMenu } from "./chatLinkMenu.tsx";
import { FileIcon } from "../views/HitCode.tsx";
import { useChatAt, useChatName } from "./chatAt.ts";
import { FitPath } from "./FitPath.tsx";
import { copyText } from "../menus/menuParts.ts";
import { activityMenu, fileBadgeMenu, filesCardMenu, folderMenu, openTurnFile, queuedMenu, backgroundMenu } from "./conversationMenu.tsx";

/*
 * The conversation's parts (Bart, 2026-12-22: chat bubbles, more room): what Claude ran in a turn folds
 * into one row, the files it changed are one card grouped by folder, a pull / merge request it opened is
 * a card, and messages written while it works wait as dashed bubbles.
 */

const FOCUS = { outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: "1px" } as const;

/** One of the assistant's entries: plain on the panel, as wide as it (LOOK-R35: only what you write is in a bubble). */
export function ClaudeRow({ first, index, children }: { first: boolean; index?: number; children: ReactNode }) {
  const ai = useChatName();
  return (
    <Flex align="flex-start" mt={first ? "5" : "2.5"} _first={{ mt: 0 }} data-item={index} minW="0">
      {first && (
        <chakra.span srOnly>
          {ai}
        </chakra.span>
      )}
      <Flex direction="column" align="flex-start" gap="2.5" flex="1" minW="0">
        {children}
      </Flex>
    </Flex>
  );
}

/** A bordered card in the conversation (a request, changed files). */
function Card({ children, ...rest }: { children: ReactNode; role?: string; "aria-label"?: string }) {
  return (
    <Box w="full" borderWidth="1px" borderColor="border" className="pv-cut pv-cut--lg" bg="bg.panel" overflow="hidden" data-fades-in="" {...rest}>
      {children}
    </Box>
  );
}

const KIND = { A: "added", M: "changed", D: "removed", R: "changed" } as const;

/**
 * A turn's tool calls, folded to one line ("Worked through 7 steps"; what they were is its tooltip).
 * `live`: nothing was said after them, so it says the call running now, with a spinner. A click unfolds
 * the steps, each as its own line (`renderStep`).
 */
export function ActivityRow({ entry, live = true, answerOf, renderStep }: { live?: boolean; entry: Extract<ConversationEntry, { type: "activity" }>; answerOf: (id: string) => "waiting" | "allowed" | "denied" | undefined; renderStep: (it: AgentItem, index: number) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const { text: did, failed, denied } = activitySummary(entry.steps, answerOf);
  const text = activityLabel(entry.steps, live);
  const running = live && entry.running;
  const toggle = () => setOpen((o) => !o);
  return (
    <Box data-activity="" maxW="full" data-running={entry.running || undefined}>
      <chakra.button
        type="button"
        data-menu=""
        aria-expanded={open}
        title={did === text ? undefined : did}
        aria-label={`${text}${failed ? `, ${failed} failed` : ""}${denied ? `, ${denied} denied` : ""} (${entry.steps.length} ${entry.steps.length === 1 ? "step" : "steps"})`}
        display="flex"
        alignItems="center"
        gap="2"
        maxW="full"
        minH="30px"
        px="1"
        color="fg.subtle"
        fontSize="body"
        textAlign="left"
        rounded="l1"
        _hover={{ color: "fg.muted" }}
        _focusVisible={FOCUS}
        onClick={toggle}
        onContextMenu={(e) => openMenu(e, () => activityMenu(entry.steps, open, toggle), text)}
      >
        <Box flexShrink={0} display="inline-flex" w="14px" justifyContent="center">
          {running ? <Spinner size="xs" /> : <IconChevronRight size={12} style={{ transform: open ? "rotate(90deg)" : undefined, transition: `transform ${dur("hover")} ease` }} />}
        </Box>
        <Text as="span" truncate minW="0">
          {text}
        </Text>
        {failed > 0 && (
          <Text as="span" flexShrink={0} color="diff.removed.fg">
            · {failed} failed
          </Text>
        )}
        {denied > 0 && (
          <Text as="span" flexShrink={0} color="diff.removed.fg">
            · {denied} denied
          </Text>
        )}
      </chakra.button>
      {open && (
        <Flex direction="column" gap="2" pt="1.5" pb="1" pl="1.5" role="list" aria-label="Steps">
          {entry.steps.map(({ item, index }) => (
            <Box key={index} data-item={index} role="listitem" minW="0">
              {renderStep(item, index)}
            </Box>
          ))}
        </Flex>
      )}
    </Box>
  );
}

const LETTER_WORD = { A: "Added", M: "Modified", D: "Deleted", R: "Renamed" } as const;

/** A changed file of its turn, a line: icon, name in its change's colour (`dir`: and its folder), lines added and removed; a click opens it. */
function FileRow({ f, dir }: { f: TurnFile; dir?: boolean }) {
  const at = useChatAt();
  // what git counts now: nothing once it is committed
  const lines = useGitStatus((s) => (at ? undefined : s.status?.files.find((g) => g.path === f.path)));
  const name = f.path.split("/").pop() ?? f.path;
  const folder = f.path.slice(0, -name.length - 1);
  const gone = f.status === "D";
  return (
    <chakra.button
      type="button"
      data-menu=""
      data-change={KIND[f.status]}
      className="pv-ai-file"
      display="flex"
      alignItems="center"
      gap="2.5"
      w="full"
      minH="var(--pv-row-h)"
      px="1"
      rounded="l2"
      textAlign="left"
      fontSize="body"
      cursor={gone ? "default" : "pointer"}
      title={f.from ? `${f.from} → ${f.path}` : gone ? `${f.path} (deleted)` : f.path}
      aria-label={`${LETTER_WORD[f.status]} ${f.path}`}
      _hover={gone ? undefined : { bg: "bg.muted" }}
      _focusVisible={{ ...FOCUS, outlineOffset: "-1.5px" }}
      onClick={() => (at ? at.showFile(f.path) : openTurnFile(f))}
      onContextMenu={(e) =>
        openMenu(
          e,
          () =>
            at
              ? [
                  { type: "item", value: "show", label: "Show the change", onSelect: () => at.showFile(f.path) },
                  { type: "separator" },
                  { type: "item", value: "copy-path", label: "Copy path", onSelect: () => copyText(f.path, "the path") },
                ]
              : fileBadgeMenu(f),
          name,
        )
      }
    >
      <FileIcon file={f.path} />
      <Text as="span" truncate minW="0" flexShrink={dir ? 0 : 1} maxW="full" color={`diff.${KIND[f.status]}.fg`} textDecoration={gone ? "line-through" : undefined}>
        {name}
      </Text>
      {dir && folder && (
        <Text as="span" truncate minW="0" color="fg.subtle" fontSize="note">
          <FitPath path={folder} plain />
        </Text>
      )}
      <Box flex="1" />
      {lines && lines.additions + lines.deletions > 0 && (
        <Text as="span" flexShrink={0} fontFamily="mono" fontSize="note" whiteSpace="nowrap">
          {lines.additions > 0 && <chakra.span color="diff.added.fg">+{lines.additions}</chakra.span>}
          {lines.deletions > 0 && <chakra.span color="diff.removed.fg"> −{lines.deletions}</chakra.span>}
        </Text>
      )}
      <Text as="span" flexShrink={0} w="10px" fontSize="note" fontWeight="medium" color={`diff.${KIND[f.status]}.fg`}>
        {f.status}
      </Text>
    </chakra.button>
  );
}

/** Up to this many files are listed at once; more start folded, grouped by folder. */
const LISTED = 3;

/** The files a turn changed: one row with Review, unfolding to its folders (the first one open). */
function FilesCard({ files, readOnly }: { files: TurnFile[]; readOnly?: boolean }) {
  const [open, setOpen] = useState(files.length <= LISTED);
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const folders = useMemo(() => (files.length > LISTED ? filesByFolder(files) : undefined), [files]);
  // Review shows the working tree's changes: only while one of these files is still among them (not once committed)
  const at = useChatAt();
  const pending = useGitStatus((s) => !!s.status?.files.some((g) => files.some((f) => f.path === g.path)));
  const title = `${files.length} ${files.length === 1 ? "file" : "files"} changed`;
  const toggle = () => setOpen((o) => !o);
  const review = pending && !readOnly && !at ? openAllChanges : undefined;
  return (
    <Box w="full" role="group" aria-label={title} data-fades-in="">
      <Flex align="center" gap="2" onContextMenu={(e) => openMenu(e, () => filesCardMenu(files, open, toggle, review), title)}>
        <chakra.button type="button" data-menu="" aria-expanded={open} display="flex" alignItems="center" gap="2" flex="1" minW="0" minH="30px" px="1" rounded="l2" textAlign="left" color="fg.subtle" _focusVisible={FOCUS} onClick={toggle}>
          <Chevron open={open} />
          <Text as="span" truncate>
            {title}
          </Text>
        </chakra.button>
        {review && (
          <Button size="2xs" variant="outline" onClick={review}>
            Review
          </Button>
        )}
      </Flex>
      {open && (
        <Box>
          {!folders && files.map((f) => <FileRow key={f.path} f={f} dir />)}
          {folders?.map(({ dir, files: inside }, i) => {
            const shown = folds[dir] ?? i === 0;
            const flip = () => setFolds((s) => ({ ...s, [dir]: !shown }));
            const name = dir || "Project folder";
            return (
              <Box key={dir}>
                <chakra.button type="button" data-menu="" aria-expanded={shown} display="flex" alignItems="center" gap="2" w="full" minH="var(--pv-row-h)" px="1" rounded="l2" textAlign="left" title={name} _hover={{ bg: "bg.muted" }} _focusVisible={{ ...FOCUS, outlineOffset: "-1.5px" }} onClick={flip} onContextMenu={(e) => openMenu(e, () => folderMenu(dir, inside, shown, flip), name)}>
                  <Chevron open={shown} />
                  <Text as="span" flex="1" minW="0" truncate fontFamily={dir ? "mono" : undefined} fontSize="body">
                    <FitPath path={name} plain />
                  </Text>
                  <Text as="span" color="fg.subtle" fontSize="body" flexShrink={0}>
                    {inside.length}
                  </Text>
                </chakra.button>
                {shown && (
                  <Box pl="5" pb="1">
                    {inside.map((f) => (
                      <FileRow key={f.path} f={f} />
                    ))}
                  </Box>
                )}
              </Box>
            );
          })}
        </Box>
      )}
    </Box>
  );
}

const Chevron = ({ open }: { open: boolean }) => (
  <Box as="span" display="inline-flex" flexShrink={0} color="fg.subtle">
    <IconChevronRight size={13} style={{ transform: open ? "rotate(90deg)" : undefined, transition: `transform ${dur("hover")} ease` }} />
  </Box>
);

/** A pull / merge request Claude linked to: its title (when the host's CLI lists it), a click opens it in Compare. */
export function RequestCard({ r }: { r: ChatRequest }) {
  const info = useRequestInfo((s) => s.byUrl[r.url]);
  useEffect(() => ensureRequestInfo(r), [r.url]); // eslint-disable-line react-hooks/exhaustive-deps
  const kind = r.provider === "gitlab" ? "merge request" : "pull request";
  const name = `${info?.draft ? `Draft ${kind}` : kind.charAt(0).toUpperCase() + kind.slice(1)} ${requestMark(r)}`;
  const open = () => void openChatRequest(r);
  return (
    <Card role="group" aria-label={name}>
      <Flex align="center" gap="3.5" px="4" py="3.5" data-request={r.number} onContextMenu={(e) => openMenu(e, chatLinkMenu(r.url, r), name)}>
        <Flex w="38px" h="38px" flexShrink={0} rounded="11px" align="center" justify="center" bg="accent.subtle" color="accent.fg">
          <IconPullRequest size={18} />
        </Flex>
        <Box flex="1" minW="0">
          <Text fontWeight="semibold" css={{ overflowWrap: "anywhere" }}>
            {info?.title ?? name}
          </Text>
          {info && (
            <Text color="fg.subtle" fontSize="body" css={{ overflowWrap: "anywhere" }}>
              {name}
              {info.baseBranch && ` into ${info.baseBranch}`}
            </Text>
          )}
        </Box>
        <Button size="xs" variant="subtle" px="3.5" data-menu="" aria-label={`Open ${requestMark(r)}`} onClick={open}>
          Open
        </Button>
      </Flex>
    </Card>
  );
}

const formatMs = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`);
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** A turn's end: the files it changed as a card, then how it ended, as a quiet line. */
export function TurnEnd({ entry, readOnly }: { entry: Extract<ConversationEntry, { type: "files" }>; readOnly?: boolean }) {
  const away = !!useChatAt();
  const diff = useExplorer((s) => (away ? undefined : s.snapshot?.diff));
  const files = useMemo(() => turnFiles(entry.paths, diff), [entry.paths, diff]);
  const end = entry.end?.item;
  const failed = end && !end.ok && !end.stopped;
  const word = end ? (end.plan ? "Plan ready" : end.stopped ? "Stopped" : end.ok ? "Done" : `Didn't finish: ${end.text ?? "unknown error"}`) : undefined;
  return (
    <>
      {files.length > 0 && <FilesCard files={files} readOnly={readOnly} />}
      {end && (
        <Flex align="center" gap="1" pl="1" color={failed ? "diff.removed.fg" : "fg.subtle"} fontSize="note" lineHeight={textPx(16)} data-turn-end="">
          {end.ok && (
            <Box as="span" display="inline-flex" flexShrink={0}>
              <IconCheck size={12} />
            </Box>
          )}
          <Text as="span" whiteSpace="pre-wrap" css={{ overflowWrap: "anywhere" }}>
            {word}
            {end.at !== undefined && ` · ${clock(end.at)}`}
            {end.ms !== undefined && ` · ${formatMs(end.ms)}`}
            {end.tokens && (
              <Text as="span" title={tokensTitle(end.tokens)}>
                {` · ${shortCount(totalTokens(end.tokens))} tokens`}
              </Text>
            )}
            {!!end.costUsd && ` · $${end.costUsd.toFixed(end.costUsd < 0.1 ? 3 : 2)}`}
          </Text>
        </Flex>
      )}
    </>
  );
}

/** Claude has answered, and something it started still runs: what, and a way to stop it. Not a spinner: Claude isn't working. */
export function BackgroundLine({ tasks }: { tasks: readonly string[] }) {
  const at = useChatAt();
  const ai = useChatName();
  const stop = () => void useAgent.getState().stop(at);
  const what = tasks.length > 1 ? `${tasks[0]} and ${tasks.length - 1} more` : tasks[0];
  return (
    <Flex align="center" gap="2" minH="30px" px="1" maxW="full" color="fg.subtle" fontSize="body" role="status" tabIndex={0} data-menu="" data-background="" _focusVisible={FOCUS} title={`${tasks.join("\n")}\n\n${ai} goes on by itself when this ends. Your next message stops it.`} onContextMenu={(e) => openMenu(e, () => backgroundMenu(tasks, stop), "In the background")}>
      <Box as="span" flexShrink={0} display="inline-flex">
        <IconScripts size={14} />
      </Box>
      <Text as="span" minW="0" lineClamp={3}>
        {ai} has answered. Still running in the background: {what}
      </Text>
      <Button size="xs" variant="ghost" h="26px" px="2" flexShrink={0} color="accent.fg" fontSize="body" onClick={stop}>
        Stop it
      </Button>
    </Flex>
  );
}

/** Messages written while Claude works, at the conversation's end: each waits for the turn to end, or goes now. */
export function QueueList({ queue }: { queue: QueuedMessage[] }) {
  const { sendQueuedNow, unqueue } = useAgent.getState();
  // another chat of the folder works: this one's turn comes after it
  useThreads((s) => s.byProject);
  const at = useChatAt();
  const ai = useChatName();
  const here = useAgent((s) => s.running);
  const key = at ?? threadHooks.key();
  const running = at ? turnRunning(at.root, at.thread) : here;
  const other = !running && key ? folderHolder(key) : undefined;
  const untrusted = useTrustWaits((s) => (key?.thread === "main" ? s[key.root]?.id : undefined));
  const byWhom = other && (useThreads.getState().byProject[other.root]?.list.find((t) => t.id === other.thread)?.title ?? "Main");
  return (
    <Flex direction="column" gap="3" mt="6" role="list" aria-label="Queued messages">
      {queue.map((q) => (
        <Flex
          key={q.id}
          role="listitem"
          data-fades-in=""
          tabIndex={0}
          data-menu=""
          direction="column"
          align="flex-end"
          alignSelf="flex-end"
          gap="1"
          maxW="86%"
          rounded="l3"
          _focusVisible={FOCUS}
          onContextMenu={(e) => openMenu(e, () => queuedMenu(q, at), "Queued message")}
        >
          <Box className="pv-cut pv-cut--lg pv-cut--mirror" px="4" py="2.5" borderWidth="1.5px" borderStyle="dashed" borderColor="accent.solid" whiteSpace="pre-wrap" maxH="200px" overflowY="auto" css={{ overflowWrap: "anywhere" }}>
            {q.text}
            {!!q.files?.length && (
              <Flex align="center" gap="1" color="fg.subtle" fontSize="note" title={q.files.map((f) => f.name).join(", ")}>
                <IconAttachment size={12} />
                {q.files.length} {q.files.length === 1 ? "file" : "files"}
              </Flex>
            )}
            {!!q.refs?.length && (
              <Text color="fg.subtle" fontSize="note" truncate title={q.refs.map((r) => r.path).join(", ")}>
                With {q.refs.map((r) => r.label).join(", ")}
              </Text>
            )}
          </Box>
          <Flex align="center" gap="0.5" color="fg.subtle" fontSize="body">
            {untrusted ? "Waits until you trust this worktree" : other ? <Text truncate minW="0" title={`“${byWhom}” is working in this folder`}>Waits for “{byWhom}”</Text> : `Sends when ${ai} finishes`}
            {/* (a new worktree is made from the project on screen) */}
            {!(at && other) && (
              <Button size="xs" variant="ghost" h="28px" px="2" flexShrink={0} color="accent.fg" fontSize="body" onClick={() => void (untrusted ? reviewTrust() : other ? queuedToWorktree(q.id) : sendQueuedNow(q.id, at))}>
                {untrusted ? "Review trust" : other ? "Do it in a new worktree" : "Send now"}
              </Button>
            )}
            <ActionIconButton label="Remove from the queue" icon={<IconClose />} size="2xs" color="fg.subtle" onClick={() => void unqueue(q.id, false, at)} />
          </Flex>
        </Flex>
      ))}
    </Flex>
  );
}
