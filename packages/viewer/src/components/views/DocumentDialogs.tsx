import { Box, Button, Flex, Modal, Text, type MenuEntry } from "@pervidere/design-system";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchSource } from "../../lib/api.ts";
import { closeTab, discardTab, openCode, useCodeEditor } from "../../lib/codeEditor.ts";
import { fileState, resolveConflict, reviewText, saveFile } from "../../lib/codeEditorSession.ts";
import { onDialogMenu } from "../gitlog/gitLogMenus.tsx";

export function DocumentDialogs() {
  const root = useCodeEditor((s) => s.root);
  const closing = useCodeEditor((s) => s.closing);
  const conflict = useCodeEditor((s) => s.conflict);
  if (!root) return null;
  if (conflict) return <Conflict key={JSON.stringify([root, conflict])} root={root} file={conflict} />;
  return closing ? <Close key={JSON.stringify([root, closing])} root={root} file={closing} /> : null;
}

type Target = { root: string; file: string };
function Close({ root, file }: Target) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const dismiss = () => useCodeEditor.setState({ closing: undefined });
  const save = async () => {
    setBusy(true);
    try {
      const saved = await saveFile(file, true);
      const now = useCodeEditor.getState();
      if (saved && now.root === root && !now.dirty[file]) closeTab(file);
    } finally { setBusy(false); }
  };
  const discard = () => discardTab(file);
  const menu = (): MenuEntry[] => [
    { type: "item", value: "save", label: "Save", disabled: busy, onSelect: () => void save() },
    { type: "item", value: "cancel", label: "Cancel", disabled: busy, onSelect: dismiss },
    { type: "item", value: "discard", label: "Don’t Save", disabled: busy, onSelect: discard },
  ];
  return <Modal open size="sm" title="Save changes before closing?" initialFocusEl={cancel} onOpenChange={(open) => !open && !busy && dismiss()}
    footer={<>
      <Button ref={cancel} size="sm" variant="ghost" disabled={busy} onClick={dismiss}>Cancel</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={discard}>Don’t Save</Button>
      <Button size="sm" loading={busy} onClick={() => void save()}>Save</Button>
    </>}>
    <Text data-menu="" tabIndex={-1} overflowWrap="anywhere" onContextMenu={(e) => onDialogMenu(e, menu)}>{file} has unsaved changes.</Text>
  </Modal>;
}

function Conflict({ root, file }: Target) {
  const [local] = useState(() => reviewText(root, file));
  const [disk, setDisk] = useState<string>();
  const [merged, setMerged] = useState(local?.text ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const dismiss = () => useCodeEditor.setState({ conflict: undefined, closing: undefined });
  const read = useCallback(async () => {
    const source = await fetchSource(root, "worktree", file);
    if (source.missing || source.binary || source.truncated) throw new Error("Cannot compare the full file on disk. Your edits are still open.");
    return source.text;
  }, [root, file]);
  useEffect(() => {
    let live = true;
    if (!fileState(root, file)) openCode({ file, line: 1 });
    void read().then((text) => live && setDisk(text), (e: Error) => live && setError(e.message));
    return () => { live = false; };
  }, [root, file, read]);
  const disabled = busy || !local || disk === undefined;
  const resolve = async (action: "reload" | "merge" | "overwrite") => {
    if (disabled) return;
    setBusy(true);
    try {
      const latest = await read();
      if (latest !== disk || !(await resolveConflict(root, file, local.text, disk, action, merged))) {
        setDisk(latest === disk ? await read() : latest);
        setError("The file changed again or could not be saved. Check the latest versions before continuing.");
      }
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const menu = (): MenuEntry[] => [
    { type: "item", value: "merge", label: "Apply merge", disabled, onSelect: () => void resolve("merge") },
    { type: "item", value: "cancel", label: "Cancel", disabled: busy, onSelect: dismiss },
    { type: "item", value: "reload", label: "Reload from disk", disabled, onSelect: () => void resolve("reload") },
    { type: "item", value: "overwrite", label: "Overwrite", disabled, onSelect: () => void resolve("overwrite") },
  ];
  return <Modal open size="xl" resizeId="file-conflict" title="File changed on disk" description={file} initialFocusEl={cancel} onOpenChange={(open) => !open && !busy && dismiss()}
    footer={<Flex wrap="wrap" gap="2">
      <Button ref={cancel} size="sm" variant="ghost" disabled={busy} onClick={dismiss}>Cancel</Button>
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => void resolve("reload")}>Reload from disk</Button>
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => void resolve("overwrite")}>Overwrite</Button>
      <Button size="sm" disabled={disabled} onClick={() => void resolve("merge")}>Apply merge</Button>
    </Flex>}>
    <Box data-menu="" tabIndex={-1} onContextMenu={(e) => onDialogMenu(e, menu)}>
      {error && <Text role="alert" color="diff.removed.fg">{error}</Text>}
      <Text fontSize="sm">Reload replaces your edits. Overwrite saves your original edits. To merge, edit the right side and apply it, then save.</Text>
      <details><summary>Common ancestor</summary><pre style={{ maxHeight: "18vh", overflow: "auto" }}>{local?.base}</pre></details>
      <Flex gap="3" mt="3" fontSize="sm">
        <Box flex="1" minW="0">On disk<pre style={{ height: "max(120px, calc(var(--pv-dialog-h, 36vh + 280px) - 280px))", overflow: "auto", margin: 0 }}>{disk ?? "Loading…"}</pre></Box>
        <Box flex="1" minW="0">Your edits / merge result<textarea aria-label="Merge result" wrap="off" style={{ width: "100%", height: "max(120px, calc(var(--pv-dialog-h, 36vh + 280px) - 280px))", fontFamily: "monospace", border: "1px solid currentColor" }} value={merged} onChange={(e) => setMerged(e.target.value)} /></Box>
      </Flex>
    </Box>
  </Modal>;
}
