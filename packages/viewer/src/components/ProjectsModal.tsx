import { Alert, Badge, Box, Button, Checkbox, Flex, HStack, Modal, Stack, Text } from "@pervidere/design-system";
import { useEffect, useState } from "react";
import type { SnapshotList } from "../lib/api.ts";
import { scannedFolders } from "../lib/folders.ts";
import { shortPath } from "../lib/paths.ts";
import { ensureProjectLabels, labelOf, useLabels } from "../lib/projectLabels.ts";
import { openMenu } from "../lib/menuHost.ts";
import { manageRowEntries } from "./menus/projectMenu.tsx";
import { removeProjects, viewKey } from "../lib/projects.ts";
import { discardThreadsOf, threadsOfProjects } from "../lib/threads.ts";
import { frameworkName, type ThreadRecord } from "@pervidere/schema";
import { plural } from "../lib/text.ts";

export interface ProjectsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  list?: SnapshotList;
  /** The open project's folder. */
  current?: string;
  /** Called with the snapshot files removed, so the app can refresh (and open another project if needed). */
  onDeleted: (removed: string[]) => void;
}


/** What a project keeps, in words: "working tree · 2 branches · 1 comparison". */
function keptOf(list: SnapshotList, dir: string): string {
  const keys = new Set(list.snapshots.filter((s) => s.rootDir === dir).map(viewKey));
  const branches = [...keys].filter((k) => k.startsWith("branch:")).length;
  const diffs = [...keys].filter((k) => k.startsWith("diff:")).length;
  return [keys.has("worktree") ? "working tree" : "", branches ? `${branches} ${branches === 1 ? "branch" : "branches"}` : "", diffs ? plural(diffs, "comparison") : ""].filter(Boolean).join(" · ");
}

/**
 * Manage projects: the ones opened so far, with what is kept of each (its working tree, branches,
 * comparisons). Remove the ones no longer needed: what was read of them goes (the project's own
 * folder isn't touched); opening one again reads it anew.
 */
export function ProjectsModal({ open, onOpenChange, list, current, onDeleted }: ProjectsModalProps) {
  const projects = scannedFolders(list);
  const labelFor = useLabels();
  const dirsKey = projects.map((p) => p.dir).join("\n");
  useEffect(() => {
    if (open) ensureProjectLabels(dirsKey.split("\n").filter(Boolean));
  }, [open, dirsKey]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // the selected projects' live threads (their worktrees are discarded with them) and whether Claude works there (S9)
  const [threads, setThreads] = useState<{ threads: ThreadRecord[]; running: string[] }>();
  const confirm = async (dirs = [...selected]) => {
    setConfirming(true);
    setThreads(undefined);
    setThreads(await threadsOfProjects(dirs));
  };

  const close = (o: boolean) => {
    if (busy) return;
    if (!o) {
      setSelected(new Set());
      setConfirming(false);
      setError(undefined);
      setThreads(undefined);
    }
    onOpenChange(o);
  };
  const toggle = (dir: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(dir);
      else next.delete(dir);
      return next;
    });
  const remove = async () => {
    setBusy(true);
    setError(undefined);
    try {
      // their threads first, through Discard: a refusal (Claude started meanwhile, a moved branch) keeps the projects
      if (threads?.threads.length && !(await discardThreadsOf(threads.threads))) throw new Error("A thread couldn't be discarded (its conversation says why): nothing was removed");
      const removed = await removeProjects([...selected]);
      setSelected(new Set());
      setConfirming(false);
      onDeleted(removed);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={close}
      title="Projects"
      size="lg" resizeId="projects"
      footer={
        confirming ? (
          <HStack w="full">
            <Text fontSize="sm" flex="1">
              {!threads
                ? "Checking their threads…"
                : threads.running.length
                  ? `An assistant is working in ${threads.running.map(labelOf).join(", ")}: stop it first.`
                  : `Remove ${plural(selected.size, "project")}? Their folders aren't touched: opening one again reads it anew.${threads.threads.length ? ` Their threads are discarded with them: ${threads.threads.map((t) => t.title).join(", ")}.` : ""}`}
            </Text>
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={busy}>
              Keep them
            </Button>
            <Button colorPalette="red" onClick={() => void remove()} loading={busy} disabled={!threads || threads.running.length > 0}>
              Remove
            </Button>
          </HStack>
        ) : (
          <HStack w="full">
            <Box flex="1" />
            <Button variant="outline" onClick={() => close(false)}>
              Close
            </Button>
            <Button colorPalette="red" variant="subtle" disabled={!selected.size} onClick={() => void confirm()}>
              Remove{selected.size ? ` ${selected.size}` : ""}…
            </Button>
          </HStack>
        )
      }
    >
      <Stack gap="3">
        {projects.length === 0 ? (
          <Text fontSize="sm" color="fg.muted" py="6" textAlign="center">
            No projects yet.
          </Text>
        ) : (
          <>
            <Checkbox checked={projects.length > 0 && selected.size === projects.length} onCheckedChange={(on) => setSelected(new Set(on ? projects.map((p) => p.dir) : []))}>
              Select all ({projects.length})
            </Checkbox>
            <Box borderWidth="1px" borderColor="border" rounded="l2" maxH="440px" overflowY="auto" data-dialog-list="">
              {projects.map((p, i) => (
                <Flex
                  key={p.dir}
                  data-menu
                  align="center"
                  gap="3"
                  px="3"
                  py="2.5"
                  borderTopWidth={i ? "1px" : 0}
                  borderColor="border.muted"
                  bg={selected.has(p.dir) ? "bg.muted" : undefined}
                  onContextMenu={(e) => openMenu(e, manageRowEntries(p.dir, { selected: selected.has(p.dir), toggle: (on) => toggle(p.dir, on), remove: () => (setSelected(new Set([p.dir])), void confirm([p.dir])) }), labelFor(p.dir))}
                >
                  <Checkbox checked={selected.has(p.dir)} onCheckedChange={(on) => toggle(p.dir, on)} aria-label={`Select ${labelFor(p.dir)}`} />
                  <Box flex="1" minW="0">
                    <HStack gap="2">
                      <Text fontSize="sm" fontWeight="semibold" truncate title={p.dir}>
                        {labelFor(p.dir)}
                      </Text>
                      {p.framework && (
                        <Badge size="xs" variant="outline">
                          {frameworkName(p.framework)}
                        </Badge>
                      )}
                      {p.dir === current && (
                        <Badge size="xs" colorPalette="accent" variant="subtle">
                          Open
                        </Badge>
                      )}
                    </HStack>
                    <Text fontSize="xs" color="fg.subtle" fontFamily="mono" truncate title={p.dir}>
                      {shortPath(p.dir)}
                    </Text>
                  </Box>
                  <Text fontSize="xs" color="fg.muted" textAlign="right" flexShrink={0}>
                    {list ? keptOf(list, p.dir) : ""}
                  </Text>
                </Flex>
              ))}
            </Box>
          </>
        )}
        {error && (
          <Alert status="error" title="Couldn't remove">
            {error}
          </Alert>
        )}
      </Stack>
    </Modal>
  );
}
