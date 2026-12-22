import type { MenuEntry } from "@pervidere/design-system";
import { IconCoverage, IconPlay } from "@pervidere/design-system/icons";
import { runAll } from "../../lib/tests.ts";

/** The window's Run button: a menu of the test runs that fit here. */
export const runMenuEntries = ({ busy, onChanged }: { busy: boolean; onChanged?: () => void }): MenuEntry[] => [
  ...(onChanged ? [{ type: "item" as const, value: "run-changed", label: "Run tests for my changes", icon: <IconPlay size={14} />, disabled: busy, onSelect: onChanged }] : []),
  { type: "item", value: "run-coverage", label: "Run all with coverage", icon: <IconCoverage size={14} />, disabled: busy, onSelect: () => void runAll("coverage") },
];
