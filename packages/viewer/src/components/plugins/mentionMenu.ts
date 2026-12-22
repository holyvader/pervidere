import type { MenuEntry } from "@pervidere/design-system";

/*
 * The right-click menus of @mentions in a ticket (Bart 2026-12-16, design D): a mention, the header's
 * "Mentions you · N" chip, and the ticket's own menu, which gains the same "mention of you" steps.
 * Group order: navigate · copy (the ticket's menu follows). Unit-tested in test/mentionMenu.test.ts.
 */

/** Next / Previous mention of you (Previous only when there are two or more); nothing without one. */
export function youSteps(count: number, jump: (step: 1 | -1) => void): MenuEntry[] {
  if (count < 1) return [];
  return [
    { type: "item", value: "you-next", label: "Next mention of you", onSelect: () => jump(1) },
    ...(count > 1 ? [{ type: "item" as const, value: "you-prev", label: "Previous mention of you", onSelect: () => jump(-1) }] : []),
  ];
}

/** A mention's own entries: Copy name and Copy @mention (`text` is what it shows, "@Dana Kim"). */
export function mentionCopies(text: string, copy: (value: string, what: string) => void): MenuEntry[] {
  const name = text.replace(/^@+/, "").trim();
  return [
    { type: "item", value: "copy-name", label: "Copy name", onSelect: () => copy(name, "the name") },
    { type: "item", value: "copy-mention", label: "Copy @mention", onSelect: () => copy(`@${name}`, "the mention") },
  ];
}

/** The menu's title for a mention: "@Dana Kim", or "@Bart Kowalski (you)". */
export const mentionTitle = (text: string, you: boolean) => `@${text.replace(/^@+/, "").trim()}${you ? " (you)" : ""}`;
