import { Box, Button, Flex, Kbd, Spinner, Text, textPx, Tooltip } from "@pervidere/design-system";
import { IconBack, IconBranch, IconPlay, IconStop } from "@pervidere/design-system/icons";
import type { Snapshot } from "@pervidere/schema";
import { type BranchRunPhase, runBranch, runnableSha, stopBranchRun, useBranchRun } from "../lib/branchRun.ts";
import { askCheckout } from "../lib/gitWrite.ts";
import { leaveWorkspace } from "../lib/leaveWorkspace.ts";
import { FLIP_KEY, flipWorkspace, useWorkspace } from "../lib/workspace.ts";
import { useExplorer } from "../store.ts";
import { copyText, groups } from "./menus/elementMenu.tsx";
import { openMenu } from "./menus/menuHost.ts";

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
      <ExitButton />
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
        title={mine === "failed" ? `${run.error ?? "It stopped"}. Click to try again.` : "Check this commit out in a copy of the app's own (a shared git clone in the app's data), install it and start its dev server, with Live preview on it. Your checkout and its dev server aren't touched; Back to project stops it and deletes the copy."}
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
function ExitButton() {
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
        <IconBack size={13} /> Back to project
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
        title={`Show the project, keeping this branch view as it is (${FLIP_KEY} brings it back)`}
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
