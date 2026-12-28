import { Box, Button, Flex, Spinner, Text, textPx } from "@pervidere/design-system";
import { IconWorktree } from "@pervidere/design-system/icons";
import { useEffect, useMemo } from "react";
import { useAgent } from "../../lib/agent.ts";
import { askKey, makeAsked, openAsked, readWorktreeAsk, useChatWorktrees, worktreeOn } from "../../lib/chatWorktree.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { useOpenProjects } from "../../lib/openProjects.ts";
import { refreshProjects, useProjectsPanel } from "../../lib/projectsPanel.ts";
import { screenKey } from "../../lib/threads.ts";
import { useExplorer } from "../../store.ts";
import { worktreeCardEntries } from "./worktreeMenu.tsx";

/** A worktree an assistant asked the app for, instead of its JSON: the branch, and Open (or Create, when it isn't there). */
export function WorktreeCard({ text }: { text: string }) {
  const shown = useExplorer((s) => s.snapshot?.rootDir);
  const root = shown && (screenKey()?.root ?? shown);
  const running = useAgent((s) => s.running);
  const list = useProjectsPanel((s) => s.list);
  const ask = useMemo(() => readWorktreeAsk(text), [text]);
  const branch = typeof ask === "string" ? "" : ask.branch;
  const { busy, error } = useChatWorktrees((s) => s[askKey(root ?? "", branch)]) ?? {};
  const dir = root && branch ? worktreeOn(root, branch, list) : undefined;
  useEffect(() => {
    if (!list) void refreshProjects(useOpenProjects.getState().order);
  }, [list]);
  if (typeof ask === "string")
    return running ? (
      <Flex align="center" gap="2" color="fg.muted" role="status">
        <Spinner size="xs" /> Preparing the worktree…
      </Flex>
    ) : (
      <Text color="diff.removed.fg">The worktree can't be made: {ask}</Text>
    );
  const working = busy || (running && !dir);
  const open = dir ? () => openAsked(dir) : undefined;
  const create = !dir && !working ? () => void makeAsked(ask) : undefined;
  return (
    <Box role="group" aria-label={`Worktree ${branch}`} borderWidth="1px" borderColor="border" rounded="l2" bg="bg.panel" px="3.5" py="3" tabIndex={0} data-menu="" data-worktree-card={branch} onContextMenu={(e) => openMenu(e, () => worktreeCardEntries(ask, { open, create }), branch)}>
      <Flex align="center" gap="2" color="accent.fg">
        <IconWorktree size={16} />
        <Text fontFamily="mono" fontWeight="medium" color="fg" truncate minW="0" title={branch}>
          {branch}
        </Text>
      </Flex>
      {ask.task && (
        <Text mt="1" color="fg.muted" fontSize={textPx(13)} lineClamp={3} title={ask.task}>
          {ask.task}
        </Text>
      )}
      {error && !dir && (
        <Text mt="1.5" role="alert" color="diff.removed.fg" fontSize={textPx(12.5)}>
          {error}
        </Text>
      )}
      <Flex mt="2.5" align="center" gap="2" color="fg.muted">
        {working ? (
          <>
            <Spinner size="xs" /> Making the worktree…
          </>
        ) : (
          <Button size="xs" px="3.5" colorPalette="accent" onClick={open ?? create}>
            {open ? "Open worktree" : "Create and open"}
          </Button>
        )}
      </Flex>
    </Box>
  );
}
