import { Box, Button, Flex, Modal, Spinner, Text, textPx } from "@pervidere/design-system";
import { IconCopy, IconWarning } from "@pervidere/design-system/icons";
import type { ProjectChange } from "@pervidere/schema";
import { useEffect, useState } from "react";
import { fetchProjectChanges, revertProject } from "../../lib/api.ts";

/*
 * Revert all changes: the open project folder back to its last commit. Lists exactly what goes
 * (edits undone, deleted files back, new files removed), then reverts after a backup commit, whose
 * restore command it shows. Ignored files, the rest of a monorepo and the scanner's cache stay.
 */

const WORDS: Record<ProjectChange["status"], string> = { modified: "edited", added: "added", deleted: "deleted", renamed: "renamed", new: "new: removed" };
const LIST_MAX = 200;

export function RevertDialog({ dir, open, onOpenChange, onReverted }: { dir: string; open: boolean; onOpenChange: (open: boolean) => void; onReverted: () => void }) {
  const [changes, setChanges] = useState<ProjectChange[]>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ reverted: number; backup: string | null }>();
  const [copied, setCopied] = useState(false);

  // the changes as they are now (each opening is a fresh dialog: its parent keys it)
  useEffect(() => {
    if (!open) return;
    let live = true;
    fetchProjectChanges(dir)
      .then((c) => live && setChanges(c))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [open, dir]);

  const folder = dir.split(/[\\/]/).filter(Boolean).at(-1) ?? dir;
  const restore = done?.backup ? `git checkout ${done.backup} -- .` : "";
  const revert = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setDone(await revertProject(dir));
      onReverted();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removed = changes?.filter((c) => c.status === "new").length ?? 0;
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={done ? "Changes reverted" : `Revert all changes in ${folder}?`}
      footer={
        done ? (
          <Button size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        ) : (
          <Flex gap="2">
            <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button size="sm" colorPalette="red" loading={busy} disabled={!changes?.length} onClick={() => void revert()}>
              Revert {changes?.length ? `${changes.length} ${changes.length === 1 ? "change" : "changes"}` : ""}
            </Button>
          </Flex>
        )
      }
    >
      <Box fontSize={textPx(13)}>
        {error && (
          <Flex gap="2" color="diff.removed.fg" mb="3">
            <IconWarning size={15} style={{ flexShrink: 0, marginTop: 2 }} />
            <Text>{error}</Text>
          </Flex>
        )}
        {done ? (
          <>
            <Text mb="3">
              {done.reverted} {done.reverted === 1 ? "change" : "changes"} reverted: {folder} is as its last commit has it.
            </Text>
            {done.backup && (
              <>
                <Text color="fg.muted" mb="2">
                  Everything that was reverted is saved in a backup commit. To bring it back, run this in {folder}:
                </Text>
                <Flex align="center" gap="2" bg="bg.subtle" borderWidth="1px" borderColor="border.muted" rounded="l2" px="2.5" py="1.5">
                  <Text fontFamily="mono" fontSize={textPx(12)} flex="1" minW="0" css={{ overflowWrap: "anywhere" }}>
                    {restore}
                  </Text>
                  <Button
                    size="2xs"
                    variant="outline"
                    onClick={() => {
                      void navigator.clipboard.writeText(restore).then(() => setCopied(true));
                    }}
                  >
                    <IconCopy size={12} /> {copied ? "Copied" : "Copy"}
                  </Button>
                </Flex>
              </>
            )}
          </>
        ) : !changes && !error ? (
          <Flex align="center" gap="2" color="fg.muted">
            <Spinner size="xs" /> Looking for changes…
          </Flex>
        ) : changes && !changes.length ? (
          <Text color="fg.muted">Nothing to revert: {folder} has no uncommitted changes.</Text>
        ) : changes ? (
          <>
            <Text mb="2">
              Every uncommitted change in {folder} goes: edits are undone, deleted files come back{removed ? `, and ${removed} new ${removed === 1 ? "file is" : "files are"} removed` : ""}. A backup commit is saved first.
            </Text>
            <Text color="fg.muted" fontSize={textPx(12)} mb="2">
              Ignored files and the rest of the repository stay as they are.
            </Text>
            <Box as="ul" maxH="260px" overflowY="auto" borderWidth="1px" borderColor="border.muted" rounded="l2" py="1" aria-label="What gets reverted">
              {changes.slice(0, LIST_MAX).map((c) => (
                <Flex as="li" key={`${c.status}:${c.path}`} gap="3" px="2.5" py="0.5" fontSize={textPx(12)}>
                  <Text as="span" fontFamily="mono" flex="1" minW="0" truncate title={c.path}>
                    {c.path}
                  </Text>
                  <Text as="span" flexShrink={0} color={c.status === "new" || c.status === "added" ? "diff.removed.fg" : "fg.muted"}>
                    {WORDS[c.status]}
                  </Text>
                </Flex>
              ))}
              {changes.length > LIST_MAX && (
                <Text as="li" px="2.5" py="0.5" fontSize={textPx(12)} color="fg.subtle">
                  …and {changes.length - LIST_MAX} more
                </Text>
              )}
            </Box>
          </>
        ) : null}
      </Box>
    </Modal>
  );
}
