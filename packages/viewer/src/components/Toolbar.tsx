import { keyHint } from "../lib/keymap.ts";
import { ActionIconButton, Box, BrandMark, Flex, Kbd, Spinner, Text, textPx, ToolGroup, Tooltip } from "@rae/design-system";
import { FolderSwitcher } from "./FolderSwitcher.tsx";
import { ProjectTabs } from "./ProjectTabs.tsx";
import { useOpenProjects } from "../lib/openProjects.ts";
import { CompareButton, GitControls } from "./git/GitControls.tsx";
import { IconAgent, IconSearch } from "@rae/design-system/icons";
import { openPalette } from "../lib/codeEditor.ts";
import { MOD } from "../lib/views.tsx";
import type { SnapshotList } from "../lib/api.ts";
import { useAgent } from "../lib/agent.ts";
import { useExplorer } from "../store.ts";


export interface ToolbarProps {
  list?: SnapshotList;
  onScan: () => void;
  /** Scans a folder or file right away with the remembered settings (Rescan, a pasted path). */
  onScanPath: (path: string) => void;
  onManageSnapshots: () => void;
}

/**
 * The title bar, as an IDE's: on the left the mark, the project switcher and git; in the middle the
 * command center (quick open, ⌘P: QuickOpen.tsx); on the right Claude and the settings. The views
 * are the first tabs of every view's editor tab strip (views/ViewStrip.tsx).
 * Undo / redo are the diagram's own (its part of the status bar). A comparison adds the `DiffBar` under it.
 */
export function Toolbar({ list, onScan, onScanPath, onManageSnapshots }: ToolbarProps) {
  // a quiet refresh in the background: a small note instead of the progress card
  const updating = useExplorer((s) => !!s.scan?.quiet && (s.scan.phase === "structure" || s.scan.phase === "types"));
  const hasProject = useExplorer((s) => !!s.snapshot);
  const openCount = useOpenProjects((s) => s.order.length);

  return (
    <Flex align="center" gap="2" pl="3" pr="2" h="38px" flexShrink={0} minW="0" bg="panel.bg" borderBottomWidth="1px" borderColor="border">
      {/* the project (switch, refresh, open another), then git (branch, compare); a comparison's controls are on the Git bar under this one */}
      {/* the left part takes what it needs (the project tabs scroll inside it: D8); the command
          center gives way first, the right part keeps its size */}
      <Flex flex="1 1 auto" minW="0" align="center" gap="1">
        <Flex align="center" gap="8px" flexShrink={0} mr="1">
          <BrandMark size={20} />
          <Text fontSize={textPx(12.5)} fontWeight="bold" letterSpacing="0.04em" color="fg" aria-label="React App Explorer" title="React App Explorer" hideBelow="xl">
            RAE
          </Text>
        </Flex>
        <Divider />
        <ProjectTabs switcher={<FolderSwitcher list={list} onScanPath={onScanPath} onBrowse={onScan} onManage={onManageSnapshots} compact={openCount > 1} />} />
        <GitControls />
        {updating && (
          <Tooltip content="Reading the latest changes in the background: they show when it's done">
            <Flex align="center" gap="1.5" px="1.5" flexShrink={0} fontSize={textPx(12)} color="fg.subtle" role="status">
              <Spinner size="xs" /> Updating…
            </Flex>
          </Tooltip>
        )}
      </Flex>

      {/* the command center: quick open in every view */}
      {hasProject && <CommandCenter />}

      <Flex flex="1 0 auto" justify="flex-end" align="center" gap="2">
        <CompareButton />
        <ToolGroup>
          <AgentButton />
        </ToolGroup>
      </Flex>
    </Flex>
  );
}

/** VS Code's command center: a search field look-alike opening quick open (files, # symbols, @, :). */
function CommandCenter() {
  return (
    <Flex
      as="button"
      align="center"
      gap="2"
      flex="0 1000 360px"
      minW="150px"
      h="26px"
      px="2.5"
      rounded="l2"
      borderWidth="1px"
      borderColor="border.emphasized"
      bg="bg.subtle"
      color="fg.subtle"
      fontSize={textPx(12)}
      cursor="pointer"
      _hover={{ bg: "bg.muted", color: "fg.muted" }}
      title={`Go to a file, or a symbol with # (${MOD}P)`}
      aria-label={`Search files and symbols (${MOD}P)`}
      onClick={() => openPalette("files")}
    >
      <IconSearch size={14} />
      <Text as="span" truncate>
        Search files and symbols
      </Text>
      <Kbd size="sm" ml="auto" flexShrink={0}>
        {MOD}P
      </Kbd>
    </Flex>
  );
}

const Divider = () => <Box w="1px" h="18px" bg="card.border" flexShrink={0} />;

/** Opens and closes the Claude panel (components/agent/AgentPanel.tsx); a dot while Claude works. */
function AgentButton() {
  const open = useAgent((s) => s.open);
  const running = useAgent((s) => s.running);
  return (
    <Box position="relative">
      <ActionIconButton
        label={running ? `Claude (${keyHint("claude")}) · working` : `Claude (${keyHint("claude")})`}
        icon={<IconAgent />}
        size="xs"
        w="26px"
        h="26px"
        minW="26px"
        color="kind.module.fg"
        bg={open ? "bg.muted" : undefined}
        aria-pressed={open}
        css={{ "& svg": { width: "15px", height: "15px" } }}
        onClick={() => useAgent.getState().setOpen(!open)}
      />
      {running && <Box position="absolute" top="5px" right="5px" w="6px" h="6px" rounded="full" bg="diff.added.solid" pointerEvents="none" />}
    </Box>
  );
}


