import { useAssistants } from "../lib/assistants.ts";
import { openMenu } from "../lib/menuHost.ts";
import { problemWords, useStatusItem } from "../lib/statusItems.ts";
import { statusBarMenu } from "./statusMenu.tsx";
import { ActionIconButton, Box, Flex, Popover, type Shortcut, ShortcutList, Text } from "@pervidere/design-system";
import { IconBranch, IconClose, IconError, IconKeyboard, IconWarning } from "@pervidere/design-system/icons";
import { dropParked, FLIP_KEY, flipWorkspace, useWorkspace } from "../lib/workspace.ts";
import { useCodeEditor } from "../lib/codeEditor.ts";
import { countProblems, openProblems, showProblems } from "../lib/problems.ts";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { StatusIcon } from "./StatusIcon.tsx";
import { ScriptsChips } from "./scripts/ScriptsChips.tsx";
import { ContractsStatusItem } from "./contracts/ContractsStatusItem.tsx";
import { TestsStatusItem } from "./tests/TestsStatusItem.tsx";
import { CoverageStatusItem } from "./coverage/CoverageStatusItem.tsx";
import { ClaudeActivity } from "./agent/ClaudeActivity.tsx";
import { PluginStatusItems } from "./PluginStatusItems.tsx";
import { WarningsChip } from "./WarningsChip.tsx";
import { NotificationsChip } from "./NotificationsChip.tsx";
import { AppUpdateChip } from "./updates/AppUpdateDialog.tsx";
import { IntroStatusItem } from "./intro/IntroCard.tsx";
import { WorkspaceTrust } from "./WorkspaceTrust.tsx";
import { ServerDownStatusItem } from "./ServerDown.tsx";
import { ScanStatus } from "./ScanStatus.tsx";
import { PreviewOutStatusItem } from "./views/PreviewOutStatusItem.tsx";
import { SyncChip } from "./updates/SyncChip.tsx";
import { useExplorer } from "../store.ts";
import "./statusBar.css";

/*
 * The status bar: always at the window's foot, whatever the view, slim (24px) as an IDE's. It says
 * what *is* (state), never how to use the view: on the left what's always there (the package.json
 * scripts), then what is wrong and what the assistant does, then the view's state; on the right the
 * place in the file, its language and the types. Good news and what never changes have no place here
 * (contract LOOK-R33): a right-click picks what shows (lib/statusItems.ts), a view's keys are in Help
 * (`ViewKeys`), the project's counts and its trust in the project's menu. A view fills its part with
 * `<StatusSlot>` (a portal into the bar), so its state stays where it lives; a view not on screen
 * renders none. Controls in it are 20px high (`STATUS_CONTROL`).
 */

const useSlots = create<{ left: HTMLElement | null; right: HTMLElement | null; tools: HTMLElement | null }>(() => ({ left: null, right: null, tools: null }));

/**
 * Where a view's tools go when its editor tab strip is drawn elsewhere (the diagram's:
 * `DiagramHeader`): the strip draws `ToolsBox`, the view portals into it with `ToolsSlot`.
 */
export function ToolsBox() {
  return <div className="pv-rtree__tools" ref={(el) => void useSlots.setState({ tools: el })} />;
}
export function ToolsSlot({ children }: { children: ReactNode }) {
  const el = useSlots((s) => s.tools);
  return el ? createPortal(children, el) : null;
}

/** A tool's icon button in an editor tab strip (24px). */
export function ToolIcon({ pressed, ...props }: { label: string; icon: ReactNode; onClick?: () => void; disabled?: boolean; pressed?: boolean }) {
  return (
    <ActionIconButton
      size="xs"
      w="24px"
      h="24px"
      minW="24px"
      color="kind.module.fg"
      bg={pressed ? "bg.muted" : undefined}
      aria-pressed={pressed}
      css={{ "& svg": { width: "15px", height: "15px" } }}
      {...props}
    />
  );
}

/** A tool with its name beside the icon (`pv-tool`); in a row too narrow for the names, the icon alone. */
export function ToolButton({ label, name, icon, end, ...rest }: { /** What the tooltip and a screen reader say. */ label: string; name: string; icon?: ReactNode; /** After the name: a dropdown's arrow. */ end?: ReactNode } & Omit<React.ComponentProps<"button">, "name">) {
  return (
    <button type="button" aria-label={label} title={label} {...rest} className="pv-tool">
      {icon}
      <span className="pv-tool__name">{name}</span>
      {end}
    </button>
  );
}
/** Between a bar's groups of tools. */
export const ToolDivider = () => <span className="pv-tool-divider" aria-hidden />;

export function StatusBar() {
  const aiOn = useAssistants((s) => s.on.length > 0);
  // in a plugin workspace (design D54) the hidden view's items go: its slots stay mounted, not shown
  const inSpace = useExplorer((s) => !!s.pluginSpace);
  const show = { scripts: useStatusItem("scripts"), problems: useStatusItem("problems"), tests: useStatusItem("tests"), contracts: useStatusItem("contracts"), assistants: useStatusItem("assistants") };
  return (
    <Flex role="toolbar" aria-label="Status bar" className="pv-status" data-menu="" onContextMenu={(e) => openMenu(e, statusBarMenu, "Status bar")} align="center" gap="1" h="24px" px="1.5" flexShrink={0} bg="panel.bg" borderTopWidth="1px" borderColor="border">
      <WorkspaceTrust />
      <ServerDownStatusItem />
      {show.scripts && <ScriptsChips />}
      {show.problems && <ProblemsChip />}
      {show.tests && <TestsStatusItem />}
      {show.contracts && <ContractsStatusItem />}
      <PreviewOutStatusItem />
      <CoverageStatusItem />
      <WarningsChip />
      <NotificationsChip />
      <SyncChip />
      <AppUpdateChip />
      <IntroStatusItem />
      {aiOn && show.assistants && <ClaudeActivity />}
      <ParkedChip />
      {!inSpace && <Box className="pv-status__divider" />}
      <div className="pv-status__left" hidden={inSpace} ref={(el) => void useSlots.setState({ left: el })} />
      <div className="pv-status__right" hidden={inSpace} ref={(el) => void useSlots.setState({ right: el })} />
      <PluginStatusItems />
      <ScanStatus>{!inSpace && <TypesItem />}</ScanStatus>
    </Flex>
  );
}

/** The view's part of the status bar: information on the left, tools on the right. */
export function StatusSlot({ side, children }: { side: "left" | "right"; children: ReactNode }) {
  const el = useSlots((s) => s[side]);
  return el ? createPortal(children, el) : null;
}

/** A line of help or information in the bar (an icon, then text that's cut short when it must). */
export function StatusText({ icon, children, title }: { icon?: ReactNode; children: ReactNode; title?: string }) {
  return (
    <span className="pv-status__text" title={title}>
      {icon}
      <span className="pv-status__clip">{children}</span>
    </span>
  );
}

export function StatusDivider() {
  return <span className="pv-status__divider" />;
}

/** A panel's keys and gestures behind a keyboard button in its own bar (the Git log's). A view's are in Help (`ViewKeys`). */
export function StatusKeys({ title, shortcuts, note }: { title: string; shortcuts: Shortcut[]; note?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={title}
      placement="top-end"
      width="440px"
      trigger={
        <Box display="inline-flex">
          <StatusIcon label={title} icon={<IconKeyboard />} pressed={open} />
        </Box>
      }
    >
      <Box p="3.5" overflowY="auto" maxH="70vh">
        <Text textStyle="panelLabel" color="fg.subtle" mb="2.5">
          {title}
        </Text>
        <ShortcutList shortcuts={shortcuts} />
        {note && (
          <Text mt="3" fontSize="xs" color="fg.subtle">
            {note}
          </Text>
        )}
      </Box>
    </Popover>
  );
}

/** Whether the project's types are in, at the bar's right end (while it is read, ScanStatus has the place). */
function TypesItem() {
  const stats = useExplorer((s) => s.snapshot?.stats);
  if (!stats) return null;
  return (
    <span className="pv-status__text" data-types={stats.types ? "ready" : "none"} title={stats.types ? "Types are read: props, signatures and type relations" : "Types weren't read for this project"}>
      {stats.types ? "Types ready" : "No types"}
    </span>
  );
}

/**
 * A comparison (or branch view) kept while the project shows (⌃⇧G left it): a click, or ⌃⇧G,
 * brings it back as it was; × lets it go.
 */
function ParkedChip() {
  const parked = useWorkspace((s) => s.parked);
  if (!parked) return null;
  return (
    <span className="pv-status__parked">
      <button type="button" title={`Back to the ${parked.compare ? "comparison" : "branch view"} as you left it (${FLIP_KEY})`} onClick={() => void flipWorkspace()}>
        <IconBranch size={12} aria-hidden /> {parked.label} <span className="pv-status__mono">{FLIP_KEY}</span>
      </button>
      <button type="button" aria-label={`Close the kept ${parked.compare ? "comparison" : "branch view"}`} title="Close it" onClick={dropParked}>
        <IconClose size={11} aria-hidden />
      </button>
    </span>
  );
}

/**
 * TypeScript's problems in the open files ("3 problems", red when one is an error): a click shows the
 * bottom panel's Problems tab for the Code view's file. Hidden when there are none.
 */
function ProblemsChip() {
  const counts = useCodeEditor((s) => {
    const { errors, warnings } = countProblems(openProblems(s));
    return `${errors},${warnings}`;
  });
  const [errors, warnings] = counts.split(",").map(Number) as [number, number];
  if (!errors && !warnings) return null;
  return (
    <button type="button" className="pv-status__problems" data-tone={errors ? "error" : "warning"} title={`${errors} ${errors === 1 ? "error" : "errors"}, ${warnings} ${warnings === 1 ? "warning" : "warnings"} in the open files (the panel's Problems)`} onClick={() => showProblems()}>
      {errors ? <IconError size={13} aria-hidden /> : <IconWarning size={13} aria-hidden />}
      {problemWords(errors, warnings)}
    </button>
  );
}
