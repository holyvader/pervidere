import { Box, Button, Checkbox, Flex, Modal, Spinner, Text, textPx } from "@pervidere/design-system";
import { IconChevronRight, IconViewDiagram } from "@pervidere/design-system/icons";
import type { GitSyncedCommit } from "@pervidere/schema";
import type { MouseEvent as ReactMouseEvent } from "react";
import { closeSyncNews, dismissSync, syncTotals, toggleCommit, useSyncNews } from "../../lib/syncNews.ts";
import { setUpdatesSetting, useUpdatesSettings } from "../../lib/updatesSettings.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { syncAreaEntries, syncCommitEntries } from "./updatesMenus.tsx";
import { openSettings, showCommitOnDiagram, showInGitLog, showSyncOnDiagram } from "./syncActions.ts";

/*
 * What changed (lib/syncNews.ts): the commits a sync brought in from the target branch, newest
 * first, each with its description and files folded and Show on diagram (the All changes dialog on
 * that commit, read only). "All on diagram" shows the whole sync (old HEAD → new HEAD).
 */

const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? "yesterday" : `${d} days ago`;
};

export function WhatChangedDialog() {
  const open = useSyncNews((s) => s.open);
  const record = useSyncNews((s) => s.record);
  const result = useSyncNews((s) => s.result);
  const loading = useSyncNews((s) => s.loading);
  const expanded = useSyncNews((s) => s.expanded);
  const enabled = useUpdatesSettings((s) => s.whatChanged);
  const setEnabled = (on: boolean) => setUpdatesSetting("whatChanged", on);
  if (!record) return null;
  const commits = result?.commits ?? [];
  const totals = syncTotals(commits);
  const target = record.target.replace(/^origin\//, "");
  const n = commits.length || record.count;

  const areaMenu = (e: ReactMouseEvent | MouseEvent) =>
    openMenu(e, () => syncAreaEntries(record, commits, { diagram: () => showSyncOnDiagram(record), gitLog: () => showInGitLog(record.dir, commits[0]?.sha), settings: openSettings, dismiss: dismissSync }), "What changed");

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && closeSyncNews()}
      size="lg"
      title={`${target} brought ${n} new ${n === 1 ? "commit" : "commits"}`}
      description={
        <span data-testid="what-changed-into">
          Into {record.branch} · {record.from.slice(0, 7)} → {record.to.slice(0, 7)}
          {commits.length ? ` · ${totals.files} ${totals.files === 1 ? "file" : "files"} +${totals.additions} −${totals.deletions}` : ""}
        </span>
      }
      onContextMenu={areaMenu}
      footer={
        <Flex align="center" gap="3" w="full">
          <Checkbox size="xs" checked={enabled} onCheckedChange={setEnabled}>
            <Text fontSize={textPx(12)}>Show after syncing with {target}</Text>
          </Checkbox>
          <Button size="2xs" variant="ghost" onClick={() => showInGitLog(record.dir, commits[0]?.sha)}>
            Open in Git log
          </Button>
          <Button size="sm" variant="outline" ms="auto" onClick={() => showSyncOnDiagram(record)}>
            <IconViewDiagram size={14} /> All {n} on diagram
          </Button>
          <Button size="sm" colorPalette="accent" onClick={closeSyncNews}>
            Done
          </Button>
        </Flex>
      }
    >
      <Box fontSize={textPx(13)} data-testid="what-changed" onContextMenu={(e) => e.target === e.currentTarget && areaMenu(e)}>
        {loading ? (
          <Flex align="center" gap="2" color="fg.muted">
            <Spinner size="xs" /> Reading the commits…
          </Flex>
        ) : result?.error ? (
          <Text color="fg.muted">{result.error}</Text>
        ) : (
          <Flex as="ol" direction="column" gap="2" listStyleType="none" m="0" p="0" aria-label="Commits">
            {commits.map((c) => (
              <CommitRow key={c.sha} dir={record.dir} c={c} expanded={!!expanded[c.sha]} />
            ))}
            {result?.more && (
              <Text as="li" color="fg.subtle" fontSize={textPx(12)} onContextMenu={areaMenu}>
                …and more: Open in Git log lists them all.
              </Text>
            )}
          </Flex>
        )}
      </Box>
    </Modal>
  );
}

function CommitRow({ dir, c, expanded }: { dir: string; c: GitSyncedCommit; expanded: boolean }) {
  const menu = (e: ReactMouseEvent) => openMenu(e, () => syncCommitEntries(c, expanded, { diagram: () => showCommitOnDiagram(dir, c), gitLog: () => showInGitLog(dir, c.sha), toggle: () => toggleCommit(c.sha) }), c.subject);
  return (
    <Box as="li" data-sync-commit={c.sha} data-menu="" tabIndex={0} borderWidth="1px" borderColor="border.muted" rounded="l2" bg="bg.subtle" onContextMenu={menu}>
      <Flex align="flex-start" gap="3" px="3" py="2.5">
        <Box flex="1" minW="0">
          <Text fontWeight="semibold" lineHeight="1.4">
            {c.subject}
          </Text>
          <Flex mt="0.5" gap="2.5" wrap="wrap" color="fg.muted" fontSize={textPx(12)}>
            <span>{c.author}</span>
            <span>{ago(c.authorDate)}</span>
            <Text as="span" fontFamily="mono" color="accent.fg">
              {c.sha.slice(0, 7)}
            </Text>
            <span>
              {c.fileCount} {c.fileCount === 1 ? "file" : "files"} +{c.additions} −{c.deletions}
            </span>
          </Flex>
          <Button size="2xs" variant="ghost" mt="1" ms="-2" aria-expanded={expanded} onClick={() => toggleCommit(c.sha)}>
            <Box as="span" display="inline-flex" transform={expanded ? "rotate(90deg)" : undefined}>
              <IconChevronRight size={11} aria-hidden />
            </Box>
            {expanded ? (c.body ? "Hide description" : "Hide files") : c.body ? "Description and files" : "Files"}
          </Button>
        </Box>
        <Button size="xs" variant="outline" flexShrink={0} onClick={() => showCommitOnDiagram(dir, c)}>
          <IconViewDiagram size={13} /> Show on diagram
        </Button>
      </Flex>
      {expanded && (
        <Box px="3" pb="3" pl="3">
          {c.body && (
            <Text color="fg.muted" fontSize={textPx(12.5)} whiteSpace="pre-line" mb="2">
              {c.body}
            </Text>
          )}
          <Box as="ul" listStyleType="none" m="0" p="0" fontFamily="mono" fontSize={textPx(11.5)}>
            {c.files.map((f) => (
              <Flex as="li" key={f.path} gap="2">
                <Text as="span" flex="1" minW="0" truncate title={f.path}>
                  {f.path}
                </Text>
                <Text as="span" color="fg.subtle" flexShrink={0}>
                  +{f.additions} −{f.deletions}
                </Text>
              </Flex>
            ))}
            {c.fileCount > c.files.length && (
              <Text as="li" color="fg.subtle">
                …and {c.fileCount - c.files.length} more
              </Text>
            )}
          </Box>
        </Box>
      )}
    </Box>
  );
}
