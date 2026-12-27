import type { MenuEntry } from "@pervidere/design-system";
import { IconChevronLeft, IconChevronRight, IconClose, IconCodeDiff, IconCopy, IconDiff, IconSplit } from "@pervidere/design-system/icons";
import { type BaseWhere, allChangesSinceBase, baseDelta, changedOrder, closeBaseCompare, deltaText, diffInCode, fileDiffWithBase, goToChange, useBaseCompare } from "../../lib/baseCompare.ts";
import { type ElementDelta, hunksOf } from "../../lib/baseDelta.ts";
import type { DiffLine } from "../../lib/lineDiff.ts";
import { askClaude } from "../menus/elementMenu.tsx";
import { copyText, groups, I, later } from "../menus/menuParts.ts";

/* Compare with master (BaseCompare.tsx): its menu, and the hooks its parts read the comparison with. */

/** The comparison's right-click menu (popover, strip, section, peek): its actions, Copy, Ask Claude, Close. */
export function baseMenu(id: string, where: BaseWhere, extra: MenuEntry[] = []): MenuEntry[] {
  const st = useBaseCompare.getState();
  const many = changedOrder().length > 1;
  return groups(
    [
      ...(where !== "code" ? [{ type: "item" as const, value: "base-code", label: "Diff in Code", icon: <IconCodeDiff size={I} />, onSelect: later(() => diffInCode(id)) }] : []),
      { type: "item", value: "base-file", label: `File diff with ${st.base ?? "the base"}`, icon: <IconSplit size={I} />, onSelect: later(() => fileDiffWithBase(id)) },
      { type: "item", value: "base-all", label: `All changes since ${st.base ?? "the base"}`, icon: <IconDiff size={I} />, onSelect: later(allChangesSinceBase) },
    ],
    many && [
      { type: "item", value: "base-next", label: "Next change", hint: "F7", icon: <IconChevronRight size={I} />, onSelect: () => goToChange(1) },
      { type: "item", value: "base-prev", label: "Previous change", hint: "⇧F7", icon: <IconChevronLeft size={I} />, onSelect: () => goToChange(-1) },
    ],
    extra,
    [{ type: "item", value: "base-copy", label: "Copy what changed", icon: <IconCopy size={I} />, onSelect: () => copyText(deltaText(id), "what changed") }],
    [askClaude(id, [])],
    [{ type: "item", value: "base-close", label: "Close", hint: "Esc", icon: <IconClose size={I} />, onSelect: closeBaseCompare }],
  );
}

/** What changed in an element since the base, read again with each new read of the base. */
export function useBaseDelta(id: string | undefined): ElementDelta | undefined {
  // read again with each new read of the base (the cache is cleared then)
  useBaseCompare((s) => s.changes);
  return id ? baseDelta(id) : undefined;
}

/** An element's changed runs of lines (with a line around each), for the Code view's peek. */
export function useBaseHunks(id: string | undefined): DiffLine[][] {
  const delta = useBaseDelta(id);
  return delta ? hunksOf(delta.lines) : [];
}

