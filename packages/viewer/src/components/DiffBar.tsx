import { aiName, useAiName } from "../lib/agent.ts";
import { ActionIconButton, Box, Button, Flex, Kbd, SegmentedControl, Spinner, Text, textPx, Tooltip } from "@pervidere/design-system";
import { IconAgent, IconBack, IconBranch, IconOpen, IconPlay, IconRouteChain, IconComment, IconStop } from "@pervidere/design-system/icons";
import { type BranchRunPhase, runBranch, runnableSha, stopBranchRun, useBranchRun } from "../lib/branchRun.ts";
import type { Snapshot, SnapshotDiff } from "@pervidere/schema";
import { useMemo } from "react";
import { sideLabel } from "../lib/diff.ts";
import { openRequestPage } from "../lib/openPage.ts";
import { useReview } from "../lib/review.ts";
import { type DiffMode, diffModeOf, useExplorer } from "../store.ts";
import { leaveWorkspace } from "../lib/leaveWorkspace.ts";
import { FLIP_KEY, flipWorkspace, useWorkspace } from "../lib/workspace.ts";
import { copyText, groups } from "./menus/elementMenu.tsx";
import { openMenu } from "./menus/menuHost.ts";
import { askCheckout } from "../lib/gitWrite.ts";

const DIFF_MODES: { value: DiffMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "overlay", label: "Overlay" },
  { value: "code", label: "Overlay + code" },
];

/**
 * The Git bar, under the app bar while the open snapshot is a diff: what it compares, how many
 * elements were added / changed / removed, the diff view and What it affects. The app bar itself
 * stays the same with or without a diff.
 */
export function DiffBar({ diff }: { diff: SnapshotDiff }) {
  const mode = useExplorer(diffModeOf);
  const counts = useMemo(() => {
    let added = 0;
    let changed = 0;
    for (const kind of Object.values(diff.nodes)) {
      if (kind === "added") added++;
      else if (kind === "changed") changed++;
    }
    return { added, changed, removed: Object.keys(diff.removed).length };
  }, [diff]);

  return (
    <Flex
      role="region"
      aria-label={diff.session ? `${aiName()}'s changes` : "Comparison"}
      onContextMenu={(e) =>
        openMenu(e, () =>
          groups(
            [{ type: "item", value: "affects", label: "What it affects", icon: <IconRouteChain size={14} />, onSelect: () => useExplorer.getState().setImpactOpen(true) }],
            DIFF_MODES.map((m) => ({ type: "item" as const, value: `mode:${m.value}`, label: `Diff view: ${m.label}`, hint: m.value === mode ? "✓" : undefined, onSelect: () => useExplorer.getState().setDiffMode(m.value) })),
            diff.session ? [] : [{ type: "item", value: "copy-refs", label: "Copy what it compares", onSelect: () => copyText(`${sideLabel(diff.base.ref, diff.base.sha, diff.base.worktree)} → ${sideLabel(diff.head.ref, diff.head.sha, diff.head.worktree)}`, "the refs") }],
            [
              { type: "item", value: "project", label: "Show the project (keep this)", hint: FLIP_KEY, onSelect: () => void flipWorkspace() },
              { type: "item", value: "exit", label: diff.session ? "Back to project" : "Exit compare", onSelect: () => leaveWorkspace() },
            ],
          ),
        )
      }
      align="center"
      gap="3"
      pl="3.5"
      pr="3"
      h="38px"
      flexShrink={0}
      minW="0"
      bg="diff.changed.subtle"
      borderBottomWidth="1px"
      borderColor="border"
      color="diff.changed.fg"
    >
      {diff.session ? <SessionRefs at={diff.session.at} files={diff.files.length} /> : <DiffRefs diff={diff} />}
      <Flex align="center" gap="2.5" flexShrink={0} fontFamily="mono" fontSize={textPx(12)}>
        <Count n={counts.added} sign="+" what="added" color="diff.added.fg" />
        <Count n={counts.changed} sign="~" what="changed" color="diff.changed.fg" />
        <Count n={counts.removed} sign="−" what="removed" color="diff.removed.fg" />
      </Flex>
      <Box flex="1" />
      <Tooltip content="Overlay: what changed in colour, removed elements as ghosts. Overlay + code: also the changed lines in the tooltip of a changed element.">
        <Text as="span" fontSize={textPx(12)} flexShrink={0}>
          Show
        </Text>
      </Tooltip>
      <SegmentedControl label="Diff view" tone="diff.changed" value={mode} options={DIFF_MODES} onValueChange={(v) => useExplorer.getState().setDiffMode(v as DiffMode)} />
      <Button
        size="xs"
        h="28px"
        px="10px"
        variant="outline"
        rounded="l2"
        flexShrink={0}
        borderColor="diff.changed.solid"
        color="diff.changed.fg"
        _hover={{ bg: "blackAlpha.100" }}
        fontSize={textPx(12)}
        gap="6px"
        onClick={() => useExplorer.getState().setImpactOpen(true)}
      >
        <IconRouteChain size={13} /> What it affects
      </Button>
      {!diff.session && <RunBranchButton />}
      {!diff.session && <ExitButton what="compare" />}
    </Flex>
  );
}

/**
 * The bar while a branch's newest commit is shown (read from git, never checked out): which, Check
 * out (the real git switch, behind its confirm dialog), Run this branch, and the way back to the project.
 */
export function BranchBar({ commit }: { commit: NonNullable<Snapshot["commit"]> }) {
  const rootDir = useExplorer((s) => s.snapshot?.rootDir);
  const checkout = () => rootDir && askCheckout(rootDir, commit.ref);
  return (
    <Flex
      role="region"
      aria-label="Branch view"
      data-menu=""
      tabIndex={-1}
      onContextMenu={(e) =>
        openMenu(e, () =>
          groups(
            [{ type: "item", value: "checkout", label: `Check out ${commit.ref}…`, icon: <IconBranch size={14} />, onSelect: checkout }],
            [{ type: "item", value: "run", label: "Run this branch", icon: <IconPlay size={14} />, onSelect: () => (void runBranch(useExplorer.getState().snapshot!), useExplorer.getState().setViewMode("preview")) }],
            [{ type: "submenu", value: "copy", label: "Copy", entries: [{ type: "item", value: "copy:ref", label: "Branch name", onSelect: () => copyText(commit.ref, "the branch name") }, { type: "item", value: "copy:sha", label: "Commit hash", onSelect: () => copyText(commit.sha, "the hash") }] }],
            [
              { type: "item", value: "project", label: "Show the project (keep this)", hint: FLIP_KEY, onSelect: () => void flipWorkspace() },
              { type: "item", value: "exit", label: "Back to project", onSelect: () => leaveWorkspace() },
            ],
          ),
        )
      }
      align="center" gap="3" pl="3.5" pr="3" h="38px" flexShrink={0} minW="0" bg="diff.changed.subtle" borderBottomWidth="1px" borderColor="border" color="diff.changed.fg">
      <Flex align="center" gap="1.5" minW="0" fontSize={textPx(12)}>
        <IconBranch size={13} style={{ flexShrink: 0 }} />
        <Text as="span" truncate>
          Viewing{" "}
          <Text as="span" fontFamily="mono" fontWeight="medium">
            {commit.ref}
          </Text>{" "}
          <Text as="span" fontFamily="mono" opacity={0.8}>
            {commit.sha.slice(0, 7)}
          </Text>
        </Text>
      </Flex>
      <Box flex="1" />
      <Button
        size="xs"
        h="28px"
        px="10px"
        variant="outline"
        rounded="l2"
        flexShrink={0}
        borderColor="diff.changed.solid"
        color="diff.changed.fg"
        _hover={{ bg: "blackAlpha.100" }}
        fontSize={textPx(12)}
        gap="6px"
        data-branch-checkout=""
        title={`git switch to ${commit.ref} in your project folder (asks first; uncommitted changes can be stashed)`}
        onClick={checkout}
      >
        <IconBranch size={13} /> Check out
      </Button>
      <RunBranchButton />
      <ExitButton what="branch" />
    </Flex>
  );
}

const PHASE_WORDS: Record<BranchRunPhase, string> = { cloning: "Copying the commit…", installing: "Installing…", starting: "Starting…", running: "Running", failed: "Run failed" };

/**
 * Run this branch: the compared commit in a throwaway clone of the app's own, installed and started,
 * Live preview on it (lib/branchRun.ts). Then how it's going, Live preview, and Stop.
 */
function RunBranchButton() {
  const snapshot = useExplorer((s) => s.snapshot);
  const run = useBranchRun();
  const sha = runnableSha(snapshot);
  if (!snapshot || !sha) return null;
  const mine = run.sha === sha && run.rootDir === snapshot.rootDir ? run.phase : undefined;
  const look = { size: "xs", h: "28px", px: "10px", variant: "outline", rounded: "l2", flexShrink: 0, borderColor: "diff.changed.solid", color: "diff.changed.fg", _hover: { bg: "blackAlpha.100" }, fontSize: textPx(12), gap: "6px" } as const;
  if (!mine || mine === "failed")
    return (
      <Button
        {...look}
        title={mine === "failed" ? `${run.error ?? "It stopped"}. Click to try again.` : "Check this commit out in a copy of the app's own (a shared git clone in the app's data), install it and start its dev server, with Live preview on it. Your checkout and its dev server aren't touched; Exit compare stops it and deletes the copy."}
        onClick={() => {
          void runBranch(snapshot);
          useExplorer.getState().setViewMode("preview");
        }}
      >
        <IconPlay size={13} /> {mine === "failed" ? "Run failed · retry" : "Run this branch"}
      </Button>
    );
  return (
    <Flex align="center" gap="1" flexShrink={0}>
      <Button {...look} title={mine === "running" ? `${run.url} (${run.script}), in a copy of the commit. Click for Live preview.` : run.line} onClick={() => useExplorer.getState().setViewMode("preview")}>
        {mine === "running" ? <Box as="span" w="7px" h="7px" rounded="full" bg="diff.added.fg" /> : <Spinner size="xs" />}
        {mine === "running" ? `Running · ${run.url?.replace(/^https?:\/\//, "").replace(/\/$/, "")}` : PHASE_WORDS[mine]}
      </Button>
      <Button {...look} px="8px" title="Stop this branch's dev server and delete its copy" onClick={() => void stopBranchRun()}>
        <IconStop size={11} fill="currentColor" /> Stop
      </Button>
    </Flex>
  );
}

/** Read only, your checkout untouched, and the way back to it (Esc Esc). */
function ExitButton({ what }: { what: "compare" | "branch" }) {
  const home = useWorkspace((s) => s.home);
  return (
    <>
      <Tooltip content="Read from git into a folder of the app's own: your checkout, its branch and your uncommitted changes aren't touched. Exit puts the project back as you left it and deletes that folder.">
        <Text as="span" fontSize={textPx(12)} flexShrink={0} opacity={0.85} whiteSpace="nowrap" display={{ base: "none", "2xl": "inline" }}>
          read only · your checkout untouched
        </Text>
      </Tooltip>
      <Button
        size="xs"
        h="28px"
        px="10px"
        variant="solid"
        rounded="l2"
        flexShrink={0}
        bg="diff.changed.solid"
        color="white"
        _hover={{ opacity: 0.9 }}
        fontSize={textPx(12)}
        gap="6px"
        title={home ? "Back to the project as you left it (Esc Esc)" : "Back to the project's working tree (Esc Esc)"}
        onClick={() => leaveWorkspace()}
      >
        <IconBack size={13} /> {what === "compare" ? "Exit compare" : "Back to project"}
      </Button>
      <Button
        size="xs"
        h="28px"
        px="8px"
        variant="ghost"
        rounded="l2"
        flexShrink={0}
        color="inherit"
        fontSize={textPx(12)}
        gap="6px"
        title={`Show the project, keeping this ${what === "compare" ? "comparison" : "branch view"} as it is (${FLIP_KEY} brings it back)`}
        onClick={() => void flipWorkspace()}
      >
        Project
        <Kbd size="sm" display={{ base: "none", xl: "inline-flex" }}>
          {FLIP_KEY}
        </Kbd>
      </Button>
    </>
  );
}

function Count({ n, sign, what, color }: { n: number; sign: string; what: string; color: string }) {
  return (
    <Text as="span" color={color} whiteSpace="nowrap" opacity={n ? 1 : 0.6}>
      {sign}
      {n} {what}
    </Text>
  );
}

/** Claude's changes in the conversation: since when, against what. */
function SessionRefs({ at, files }: { at: string; files: number }) {
  const who = useAiName();
  const time = new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <Tooltip content={`Compared with the project as it was when this conversation with ${who} started (${time}). ${files} ${files === 1 ? "file" : "files"} changed since. A new conversation in its panel starts over.`}>
      <Flex align="center" gap="1.5" minW="0" fontSize={textPx(12.5)} flexShrink={1}>
        <IconAgent size={13} style={{ flexShrink: 0 }} />
        <Text as="span" truncate>
          <Text as="span" fontWeight="medium">
            {who[0]!.toUpperCase() + who.slice(1)}'s changes
          </Text>{" "}
          <Text as="span" opacity={0.8}>
            since {time}
          </Text>
        </Text>
      </Flex>
    </Tooltip>
  );
}

/** What a diff compares: `main ← #12 Fix footer` (a PR / MR, with a link to its page), `main ← feature 1a2b3c4`. */
function DiffRefs({ diff }: { diff: SnapshotDiff }) {
  const req = diff.head.request;
  const head = req ? `${req.provider === "github" ? "#" : "!"}${req.number}${req.title ? ` ${req.title}` : ""}` : sideLabel(diff.head.ref, diff.head.sha, diff.head.worktree);
  const tip = [
    req?.title ? `${req.provider === "github" ? "Pull" : "Merge"} request ${req.provider === "github" ? "#" : "!"}${req.number}: ${req.title}${req.author ? ` (${req.author})` : ""}` : undefined,
    `Comparing ${diff.head.ref} (${diff.head.sha.slice(0, 7)}${diff.head.subject ? `: ${diff.head.subject}` : ""})`,
    `with ${diff.against === "merge-base" ? `its merge-base with ${diff.base.ref}` : diff.base.ref} (${diff.compared.slice(0, 7)})`,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <Flex align="center" gap="0.5" flexShrink={1} minW="0">
      <Tooltip content={tip}>
        <Flex align="center" gap="1.5" minW="0" fontFamily="mono" fontSize={textPx(12)}>
          <IconBranch size={13} style={{ flexShrink: 0 }} />
          <Text as="span" truncate>
            <Text as="span" opacity={0.8}>
              {sideLabel(diff.base.ref, diff.compared).split(" ")[0]}
            </Text>{" "}
            ← <Text as="span" fontWeight="medium">{head}</Text>
          </Text>
        </Flex>
      </Tooltip>
      {req?.url && (
        <ActionIconButton
          label={`Open ${req.provider === "github" ? "the pull request on GitHub" : "the merge request on GitLab"}`}
          icon={<IconOpen />}
          size="2xs"
          color="diff.changed.fg"
          onClick={() => void openRequestPage(req.url!).catch((e: Error) => useExplorer.getState().notify(e.message))}
        />
      )}
      {req && <ReviewCount />}
    </Flex>
  );
}

/** The request's review threads: how many (unresolved first), or why they couldn't be read. Badges on the canvas open them. */
function ReviewCount() {
  const threads = useReview((s) => s.threads);
  const loading = useReview((s) => s.loading);
  const error = useReview((s) => s.error);
  if (loading) return null;
  const open = threads.filter((t) => !t.resolved).length;
  const text = error ? "No comments" : `${threads.length} ${threads.length === 1 ? "comment" : "comments"}${open ? ` · ${open} open` : ""}`;
  const tip = error ? `Review comments couldn't be read: ${error}` : threads.length ? "Review threads on lines: the badges on the diagram and the code diff show them" : "No review comments on lines";
  return (
    <Tooltip content={tip}>
      <Flex align="center" gap="1" ml="2" flexShrink={0} fontSize={textPx(11.5)} color={error ? "fg.subtle" : open ? "diff.changed.fg" : "fg.muted"}>
        <IconComment size={12} />
        <Text as="span">{text}</Text>
      </Flex>
    </Tooltip>
  );
}
