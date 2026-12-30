import { Box, BrandMark, Flex, Text, textPx } from "@pervidere/design-system";
import { FolderSwitcher } from "./FolderSwitcher.tsx";
import { FlowPill } from "./flows/FlowPill.tsx";
import { NeedsYouChip } from "./projects/NeedsYouChip.tsx";
import { CompareButton, GitControls } from "./git/GitControls.tsx";
import { IconSearch } from "@pervidere/design-system/icons";
import { openPalette, useCodeEditor } from "../lib/codeEditor.ts";
import { MOD } from "../lib/views.tsx";
import type { SnapshotList } from "../lib/api.ts";
import { useExplorer } from "../store.ts";
import "./toolbar.css";
import "./titleBar.css";

export interface ToolbarProps {
  list?: SnapshotList;
  onScan: () => void;
  /** Scans a folder or file right away with the remembered settings (Rescan, a pasted path). */
  onScanPath: (path: string) => void;
  onManageSnapshots: () => void;
}

/**
 * The title bar, as an IDE's: on the left the mark, the project switcher, git and the flow that runs
 * (FlowPill); on the right Search (quick open, ⌘P: QuickOpen.tsx) and Compare, an icon each with what it opens right under it. The assistant is in the right sidebar. The views
 * are the first tabs of every view's editor tab strip (views/ViewStrip.tsx).
 * Undo / redo are the diagram's own (its part of the status bar). A branch view adds the `BranchBar` under it.
 */
export function Toolbar({ list, onScan, onScanPath, onManageSnapshots }: ToolbarProps) {
  const hasProject = useExplorer((s) => !!s.snapshot);

  return (
    <Flex align="center" gap="2" pr="2" h="38px" data-topbar="" flexShrink={0} minW="0" bg="panel.bg" borderBottomWidth="1px" borderColor="border">
      {/* the project (switch, refresh, open another), then git (branch, compare); a comparison's controls are on the Git bar under this one */}
      {/* the open projects are in the Projects panel (activity bar), not tabs here; the flow's
          words give way first */}
      <Flex flex="1 1 auto" minW="0" align="center" gap="1">
        <Flex align="center" gap="8px" flexShrink={0} mr="1">
          <BrandMark />
          <Text fontSize={textPx(12.5)} fontWeight="bold" color="fg" hideBelow="xl">
            Pervidere
          </Text>
        </Flex>
        <Divider />
        <FolderSwitcher list={list} onScanPath={onScanPath} onBrowse={onScan} onManage={onManageSnapshots} />
        <GitControls />
        <NeedsYouChip />
        <FlowPill />
      </Flex>

      {hasProject && (
        <Flex flexShrink={0} align="center" gap="1">
          <SearchButton />
          <CompareButton />
        </Flex>
      )}
    </Flex>
  );
}

/** Quick open (files, # symbols, @, :), in every view: it opens right under this icon, from its keys too. */
function SearchButton() {
  const open = useCodeEditor((s) => !!s.palette);
  return (
    <button
      type="button"
      className="pv-topicon"
      data-search-button=""
      data-open={open || undefined}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={`Search files and symbols (${MOD}P)`}
      title={`Search files, or symbols with # (${MOD}P)`}
      // the picker's field keeps the focus, or its blur would shut it and this click open it again
      onMouseDown={(e) => open && e.preventDefault()}
      onClick={() => openPalette(open ? undefined : "files")}
    >
      <IconSearch size={16} />
    </button>
  );
}

const Divider = () => <Box w="1px" h="18px" bg="card.border" flexShrink={0} />;
