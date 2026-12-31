import { copyText } from "../menus/menuParts.ts";

/** The right-click menu of what a tool printed (ToolOutput.tsx). */
export const outputEntries = (text: string) => [{ type: "item" as const, value: "copy-output", label: "Copy output", onSelect: () => copyText(text, "the output") }];
