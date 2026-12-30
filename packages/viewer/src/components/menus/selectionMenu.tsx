import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconClose, IconCopy, IconPlus } from "@pervidere/design-system/icons";
import { drawable, pickedFiles, topPicks } from "../../graph/picks.ts";
import { useAgent } from "../../lib/agent.ts";
import { addPicked } from "../../lib/addPicked.ts";
import { baseName, type FileTarget } from "../../lib/fileOps.ts";
import { useExplorer } from "../../store.ts";
import { apartFromCopy } from "./elementMenu.tsx";
import { absolutePath } from "./fileMenu.tsx";
import { deleteEntry, pasteEntry, pickedFileEntries } from "./fileTreeMenu.tsx";
import { copyText, groups, I } from "./menuParts.ts";

/**
 * Several rows of the Files tree picked together: add them to the diagram, cut / copy / duplicate,
 * their names or paths, ask about them, delete them. `on`: the row right-clicked, where Paste goes.
 */
export function selectionMenu(keys: ReadonlySet<string>, opts: { on?: FileTarget; clear: () => void }): MenuEntry[] {
  const s = useExplorer.getState().snapshot;
  if (!s) return [];
  const count = topPicks(s, keys).length;
  const files = pickedFiles(s, keys);
  const paths = files.map((t) => t.path);
  const drawn = drawable(s, keys).length;
  const paste = opts.on && files.length ? pasteEntry(opts.on) : undefined;
  return apartFromCopy(
    groups(
      drawn > 0 && [{ type: "item", value: "add", label: `Add ${drawn === count ? "all " : ""}${drawn} to diagram`, icon: <IconPlus size={I} />, onSelect: () => (addPicked(keys), opts.clear()) }],
      [...pickedFileEntries(files), ...(paste ? [paste] : []), { type: "item", value: "clear-picked", label: "Clear selection", icon: <IconClose size={I} />, hint: "Esc", onSelect: opts.clear }],
      files.length > 0 && [
        {
          type: "submenu",
          value: "copy",
          label: "Copy",
          icon: <IconCopy size={I} />,
          entries: [
            { type: "item", value: "copy:names", label: "Names", onSelect: () => copyText(paths.map(baseName).join("\n"), "names") },
            { type: "item", value: "copy:rel", label: "Relative paths", onSelect: () => copyText(paths.join("\n"), "relative paths") },
            { type: "item", value: "copy:abs", label: "Absolute paths", onSelect: () => copyText(paths.map((p) => absolutePath(p)).join("\n"), "paths") },
          ],
        },
      ],
      files.length > 0 && [
        {
          type: "item",
          value: "ask-claude",
          label: `Ask Claude about these ${files.length}`,
          icon: <IconAgent size={I} />,
          onSelect: () => {
            const a = useAgent.getState();
            if (!a.open) a.setOpen(true);
            a.insertText(files.map((t) => `@${t.path}${t.folder ? "/" : ""} `).join(""));
          },
        },
      ],
      deleteEntry(files),
    ),
  );
}
