import { Button, Flex, Text, textPx } from "@pervidere/design-system";
import { useRef } from "react";
import type { TreeNode } from "../graph/tree.ts";
import { useExplorer } from "../store.ts";
import { ElementTree } from "./picker/ElementTree.tsx";

export interface ChangesListProps {
  /** A row: its details (and, when drawn, selected on the canvas). */
  onActivate: (node: TreeNode) => void;
  drawn: (node: TreeNode) => boolean;
  /** The + next to a row's name (rows not on the diagram). */
  selectedId?: string;
  /** Rows picked to add together (see ElementTree). */
  picked?: ReadonlySet<string>;
  onPick?: (keys: string[], how: "toggle" | "range" | "set" | "clear") => void;
  /** Rows can be dragged onto the canvas (the diagram is the main view). */
  canAdd?: boolean;
  /** Rows greyed out, with why (the call tree view: what has none). */
  inactive?: (node: TreeNode) => string | null;
  /** A row right-clicked. */
  onRowMenu?: (node: TreeNode, at: { x: number; y: number }) => void;
}

/**
 * A diff's changes as a tree: the folders and files the branch or pull request touched, each file
 * with its changed elements (and files git didn't change whose elements did), all open at first.
 * Rows open and add like the file tree's (the + puts one on the diagram).
 */
export function ChangesList({ onActivate, drawn, selectedId, onRowMenu, picked, onPick, canAdd, inactive }: ChangesListProps) {
  const diff = useExplorer((s) => s.snapshot?.diff);
  const inputRef = useRef<HTMLInputElement>(null);
  if (!diff) return null;
  const counts = { added: 0, changed: 0, removed: 0 };
  for (const c of Object.values(diff.nodes)) counts[c]++;
  return (
    <>
      <Flex align="center" gap="2" px="3" py="2" borderBottomWidth="1px" borderColor="border.muted" fontSize={textPx(12)}>
        <Text color="fg.muted" flex="1" truncate>
          {diff.files.length} files ·{" "}
          <Text as="span" color="diff.added.fg">
            +{counts.added}
          </Text>{" "}
          <Text as="span" color="diff.changed.fg">
            ~{counts.changed}
          </Text>{" "}
          <Text as="span" color="diff.removed.fg">
            −{counts.removed}
          </Text>
        </Text>
        {/* adding is the diagram's: not while the render stack or tree is the main view */}
        {canAdd !== false && (
          <Button size="2xs" variant="outline" rounded="l2" onClick={() => useExplorer.getState().showChanges(true)}>
            Show on canvas
          </Button>
        )}
      </Flex>
      <ElementTree mode="browse" changesOnly onActivate={onActivate} drawn={drawn} selectedId={selectedId} onRowMenu={onRowMenu} picked={picked} onPick={onPick} canAdd={canAdd} inactive={inactive} inputRef={inputRef} hideFilter emptyText="No changes under this folder." />
    </>
  );
}
