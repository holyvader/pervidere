import { Box, Button, Flex, Modal, Text } from "@pervidere/design-system";
import { useMemo, useRef, useState } from "react";
import { saveCode } from "../../lib/api.ts";
import { closeProject, unsavedTexts } from "../../lib/openProjects.ts";
import { labelOf } from "../../lib/projectLabels.ts";
import { textHash } from "../../lib/textHash.ts";
import { useExplorer } from "../../store.ts";
import type { MenuEntry } from "@pervidere/design-system";
import { onDialogMenu } from "../gitlog/gitLogMenus.tsx";
import { copyText, groups } from "../menus/menuParts.ts";
import { unsavedOf, useProjectDialogs } from "./projectActions.ts";

/** Close with unsaved files (D23): Cancel (default) · Discard · Save all and close. */
export function CloseProjectConfirm() {
  const root = useProjectDialogs((s) => s.close);
  const files = useMemo(() => (root ? unsavedOf(root) : []), [root]);
  const onDone = () => useProjectDialogs.setState({ close: undefined });
  const cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const name = root ? labelOf(root) : "";
  const shown = useMemo(() => files.slice(0, 6), [files]);
  const saveAll = async () => {
    if (!root) return;
    setBusy(true);
    try {
      for (const f of unsavedTexts(root)) {
        const r = await saveCode(root, f.file, f.text, textHash(f.base));
        if (!r.saved) {
          useExplorer.getState().notify(`Couldn't save ${f.file.split("/").pop()}: ${r.conflict ? "it changed on disk" : (r.error ?? "unknown error")}`, "failed");
          return;
        }
      }
      onDone();
      await closeProject(root);
    } finally {
      setBusy(false);
    }
  };
  const discard = () => (onDone(), root && void closeProject(root));
  const menu = (): MenuEntry[] =>
    groups(
      [{ type: "item", value: "copy-paths", label: "Copy file paths", onSelect: () => copyText(files.join("\n"), "paths") }],
      [
        { type: "item", value: "save-close", label: "Save all and close", disabled: busy, onSelect: () => void saveAll() },
        { type: "item", value: "cancel", label: "Cancel", onSelect: onDone },
      ],
      [{ type: "item", value: "discard", label: "Discard and close", onSelect: discard }],
    );
  return (
    <Modal
      open={!!root}
      onOpenChange={(o) => !o && onDone()}
      size="sm"
      title={`Close ${name}?`}
      initialFocusEl={cancel}
      footer={
        <Flex gap="2" justify="flex-end">
          <Button ref={cancel} size="sm" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          <Button size="sm" variant="outline" color="diff.removed.fg" onClick={discard}>
            Discard
          </Button>
          <Button size="sm" colorPalette="accent" loading={busy} onClick={() => void saveAll()}>
            Save all and close
          </Button>
        </Flex>
      }
    >
      <Box data-menu="" onContextMenu={(e) => onDialogMenu(e, menu)}>
        <Text fontSize="sm" mb="2">
          These files have unsaved changes:
        </Text>
        <Box as="ul" fontFamily="mono" fontSize="xs" color="fg.muted" pl="4">
          {shown.map((f) => (
            <li key={f}>{f}</li>
          ))}
          {files.length > shown.length && <li>and {files.length - shown.length} more</li>}
        </Box>
      </Box>
    </Modal>
  );
}
