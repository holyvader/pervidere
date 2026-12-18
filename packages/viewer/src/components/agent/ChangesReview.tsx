import { ActionIconButton, Box, Button, chakra, Flex, Text, textPx } from "@rae/design-system";
import { IconCheck, IconChevronDown, IconChevronRight, IconUndo } from "@rae/design-system/icons";
import type { SnapshotDiff } from "@rae/schema";
import { type KeyboardEvent, useMemo, useState } from "react";
import { usePersistentState } from "../../lib/settings.ts";
import { useAgent } from "../../lib/agent.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { isScanning } from "../../lib/scanJob.ts";
import { useExplorer } from "../../store.ts";
import { IconCode, IconCodeDiff } from "@rae/design-system/icons";
import { fileNodeOf } from "../../lib/changedElements.ts";
import { openDiff } from "../../lib/gitStatus.ts";
import { groups, I, showInSubmenu } from "../menus/elementMenu.tsx";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { openMenu } from "../menus/menuHost.ts";

type FileRow = { path: string; from?: string; status: "A" | "M" | "D" | "R"; additions?: number; deletions?: number };

const LETTER: Record<SnapshotDiff["files"][number]["status"], FileRow["status"]> = { added: "A", modified: "M", deleted: "D", renamed: "R" };
const KIND: Record<FileRow["status"], "added" | "changed" | "removed"> = { A: "added", M: "changed", D: "removed", R: "changed" };

/**
 * The files Claude changed in this conversation, one row each (replaces the old Keep / Discard bar):
 * status letter, path (opens it in Code), +a −d, Mark reviewed (only dims it: nothing is re-baselined,
 * the diagram keeps colouring the file) and Discard changes to it. Keep all / Discard all… (or the
 * unreviewed ones) below. Shown while Claude works too, its buttons disabled. Its header is the only
 * place that says "Claude changed N files".
 */
export function ChangesReview() {
  const changed = useAgent((s) => s.changed);
  const running = useAgent((s) => s.running);
  const baseline = useAgent((s) => s.baseline);
  const discarding = useAgent((s) => s.discarding);
  const reviewed = useAgent((s) => s.reviewed);
  const diff = useExplorer((s) => s.snapshot?.diff);
  // a project read running (a discard-all's, the watcher's): the server refuses a discard meanwhile
  const scanning = useExplorer((s) => isScanning(s.scan));
  // folded by default (compact: each turn's badges already name its files), kept as you leave it
  const [open, setOpen] = usePersistentState("rae.agentChangesOpen", false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();

  const rows = useMemo((): FileRow[] => {
    const wanted = new Set(changed);
    const out: FileRow[] = [];
    const seen = new Set<string>();
    if (diff?.session)
      for (const f of diff.files) {
        if (!wanted.has(f.path) && !(f.from && wanted.has(f.from))) continue;
        out.push({ path: f.path, ...(f.from ? { from: f.from } : {}), status: LETTER[f.status], additions: f.additions, deletions: f.deletions });
        seen.add(f.path);
        if (f.from) seen.add(f.from);
      }
    // reported but not in the diff (yet): the path alone
    for (const p of changed) if (!seen.has(p)) out.push({ path: p, status: "M" });
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }, [changed, diff]);

  if (!rows.length) return null;
  const time = baseline ? new Date(baseline.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  const canDiscard = !!baseline?.sha && !running && !scanning;
  const reviewedSet = new Set(reviewed);
  const unreviewed = rows.filter((r) => !reviewedSet.has(r.path));
  const anyReviewed = unreviewed.length < rows.length;
  const { keep, discard, toggleReviewed } = useAgent.getState();
  const discardOne = async (r: FileRow) => {
    setError(undefined);
    const err = await discard([r.path, ...(r.from ? [r.from] : [])]);
    if (err) setError(`Couldn't discard ${r.path.split("/").pop()}: ${err}`);
  };
  // ↑ / ↓ between the rows' paths (roving)
  const onListKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const buttons = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-row-path]")];
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    const next = buttons[Math.max(0, Math.min(buttons.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };

  return (
    <Box mb="2.5" fontSize={textPx(12)}>
      <Flex align="center" gap="1" h="24px">
        <chakra.button type="button" aria-expanded={open} display="flex" alignItems="center" gap="1" h="full" flex="1" minW="0" color="fg.muted" _hover={{ color: "fg" }} onClick={() => setOpen(!open)}>
          {open ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
          <Text as="span" fontWeight="medium" truncate>
            Claude changed {rows.length} {rows.length === 1 ? "file" : "files"}
          </Text>
          {!open && unreviewed.length < rows.length && (
            <Text as="span" color="fg.subtle" flexShrink={0}>
              · {rows.length - unreviewed.length} reviewed
            </Text>
          )}
        </chakra.button>
        {/* folded: Keep all / Discard… stay on its line */}
        {!open && !confirming && (
          <>
            <Button size="2xs" variant="ghost" h="20px" disabled={running} onClick={keep} title="The changes stay; from the next message on, the diagram compares with the project as it is then">
              Keep all
            </Button>
            <Button size="2xs" variant="ghost" h="20px" color="diff.removed.fg" disabled={!canDiscard || !unreviewed.length} title={baseline?.sha ? `Put the files back as they were at ${time}` : "Discarding needs a git repository (or the app restarted since this conversation started)"} onClick={() => setConfirming(true)}>
              {anyReviewed ? `Discard ${unreviewed.length}…` : "Discard…"}
            </Button>
          </>
        )}
      </Flex>
      {open && (
        <>
          <Box role="list" aria-label="Files Claude changed" maxH={`${5 * 26}px`} overflowY="auto" onKeyDown={onListKey}>
            {rows.map((r, i) => {
              const done = reviewedSet.has(r.path);
              const name = r.path.split("/").pop() ?? r.path;
              return (
                <Flex
                  key={r.path}
                  role="listitem"
                  className="rae-ai-change"
                  data-change={KIND[r.status]}
                  data-reviewed={done || undefined}
                  align="center"
                  gap="2"
                  h="26px"
                  pl="1"
                  opacity={done ? 0.55 : 1}
                  onContextMenu={(e) =>
                    openMenu(
                      e,
                      () => {
                        const snap = useExplorer.getState().snapshot;
                        const node = snap ? fileNodeOf(snap, r.path) : undefined;
                        const showIn = node ? showInSubmenu(node.id) : undefined;
                        return groups(
                          r.status === "D"
                            ? []
                            : [
                                { type: "item", value: "diff", label: "Open diff", icon: <IconCodeDiff size={I} />, onSelect: () => openDiff(r.path) },
                                { type: "item", value: "open", label: "Open file", icon: <IconCode size={I} />, onSelect: () => (useExplorer.getState().setViewMode("code"), openCode({ file: r.path, line: 1 })) },
                              ],
                          [...(showIn ? [showIn] : []), pathCopySubmenu(r.path), ...(r.status === "D" ? [] : revealEntries(r.path))],
                          [{ type: "item", value: "reviewed", label: done ? "Mark not reviewed" : "Mark reviewed", icon: <IconCheck size={I} />, disabled: running, onSelect: () => toggleReviewed(r.path) }],
                          [{ type: "item", value: "discard", label: "Discard changes to this file", icon: <IconUndo size={I} />, disabled: !canDiscard || discarding, onSelect: () => void discardOne(r) }],
                        );
                      },
                      name,
                    )
                  }
                >
                  <Text as="span" fontFamily="mono" fontWeight="bold" w="3" flexShrink={0} color={`diff.${KIND[r.status]}.fg`}>
                    {r.status}
                  </Text>
                  <chakra.button
                    type="button"
                    data-row-path
                    tabIndex={i === 0 ? 0 : -1}
                    flex="1"
                    minW="0"
                    textAlign="left"
                    fontFamily="mono"
                    fontSize={textPx(11.5)}
                    title={r.from ? `${r.from} → ${r.path}` : r.path}
                    // ellipsized on the left: the file name stays
                    css={{ direction: "rtl", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                    _hover={{ textDecoration: "underline" }}
                    onClick={() => {
                      if (r.status === "D") return;
                      useExplorer.getState().setViewMode("code");
                      openCode({ file: r.path, line: 1 });
                    }}
                  >
                    <bdi>{r.path}</bdi>
                  </chakra.button>
                  {r.additions !== undefined && (
                    <Text as="span" fontFamily="mono" fontSize={textPx(11)} flexShrink={0}>
                      <Text as="span" color="diff.added.fg">
                        +{r.additions}
                      </Text>{" "}
                      <Text as="span" color="diff.removed.fg">
                        −{r.deletions}
                      </Text>
                    </Text>
                  )}
                  <ActionIconButton label={`Mark ${name} reviewed`} icon={<IconCheck />} size="2xs" color={done ? "fg" : "fg.subtle"} aria-pressed={done} disabled={running} onClick={() => toggleReviewed(r.path)} />
                  <ActionIconButton label={`Discard changes to ${name}`} icon={<IconUndo />} size="2xs" color="fg.subtle" disabled={!canDiscard || discarding} onClick={() => void discardOne(r)} />
                </Flex>
              );
            })}
          </Box>
          {error && (
            <Text mt="1" color="diff.removed.fg" fontSize={textPx(11.5)} role="alert">
              {error}
            </Text>
          )}
          {!confirming && (
            <Flex gap="2" mt="1.5" justify="flex-end">
              <Button size="2xs" variant="outline" disabled={running} onClick={keep} title="The changes stay; from the next message on, the diagram compares with the project as it is then">
                Keep all
              </Button>
              <Button
                size="2xs"
                variant="outline"
                color="diff.removed.fg"
                disabled={!canDiscard || !unreviewed.length}
                title={baseline?.sha ? `Put the files back as they were at ${time}` : "Discarding needs a git repository (or the app restarted since this conversation started)"}
                onClick={() => setConfirming(true)}
              >
                {anyReviewed ? `Discard ${unreviewed.length} unreviewed…` : "Discard all…"}
              </Button>
            </Flex>
          )}
        </>
      )}
      {confirming && (
        <Box mt="2" px="3" py="2.5" rounded="l3" borderWidth="1px" borderColor="diff.removed.solid" bg="diff.removed.subtle">
          <Text mb="2">
            Put {unreviewed.length} {unreviewed.length === 1 ? "file back as it was" : "files back as they were"} at {time}? Edits you made to those files since then are lost too.
          </Text>
          <Flex gap="2" justify="flex-end">
            <Button size="xs" variant="outline" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              size="xs"
              colorPalette="red"
              loading={discarding}
              onClick={() => {
                const files = anyReviewed ? unreviewed.flatMap((r) => [r.path, ...(r.from ? [r.from] : [])]) : undefined;
                setError(undefined);
                // a refused partial discard says why here (discarding everything says it in the conversation)
                void discard(files)
                  .then((err) => {
                    if (err && files) setError(`Couldn't discard: ${err}`);
                  })
                  .finally(() => setConfirming(false));
              }}
            >
              Discard changes
            </Button>
          </Flex>
        </Box>
      )}
    </Box>
  );
}
