import { Button, HStack, Input, Modal, Text, VStack } from "@pervidere/design-system";
import { useEffect, useRef, useState } from "react";
import { baseName, cancelFileAsk, confirmFileAsk, type FileAsk, useFileAsk } from "../lib/fileOps.ts";

const TITLES = { "new-file": "New file", "new-folder": "New folder", rename: "Rename", delete: "Delete" } as const;

/** The file tree's prompts: a name for a new file / folder or a rename, or "Delete x?" (lib/fileOps.ts). */
export function FileActionDialog() {
  const ask = useFileAsk((s) => s.ask);
  if (!ask) return null;
  // (a fresh prompt each time: its own typed name)
  return <FileAskPrompt key={`${ask.kind}:${ask.target.path}`} ask={ask} />;
}

function FileAskPrompt({ ask }: { ask: FileAsk }) {
  const [name, setName] = useState(ask.kind === "rename" ? baseName(ask.target.path) : "");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // a rename selects the name without its extension (Finder's and VS Code's)
    if (ask.kind !== "rename") return;
    const t = setTimeout(() => {
      const el = input.current;
      if (!el) return;
      const dot = ask.target.folder ? -1 : el.value.lastIndexOf(".");
      el.setSelectionRange(0, dot > 0 ? dot : el.value.length);
    }, 30);
    return () => clearTimeout(t);
  }, [ask.kind, ask.target]);
  const del = ask.kind === "delete";
  const what = baseName(ask.target.path);
  const where = ask.kind === "new-file" || ask.kind === "new-folder" ? ask.target.path || "the project's root" : ask.target.path.includes("/") ? ask.target.path.slice(0, ask.target.path.lastIndexOf("/")) : undefined;
  const submit = () => void confirmFileAsk(name);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && cancelFileAsk()}
      title={del ? `Delete ${what}${ask.target.folder ? " and everything in it" : ""}?` : ask.kind === "rename" ? `Rename ${what}` : TITLES[ask.kind]}
      description={where ? <span title={where}>{ask.kind === "new-file" || ask.kind === "new-folder" ? `In ${where}` : where}</span> : undefined}
      size="sm"
      initialFocusEl={del ? undefined : input}
      footer={
        <HStack>
          <Button variant="outline" onClick={cancelFileAsk}>
            Cancel
          </Button>
          <Button colorPalette={del ? "red" : "accent"} loading={ask.busy} onClick={submit} data-file-ask-ok="">
            {del ? (navigator.platform.startsWith("Mac") ? "Move to Trash" : "Delete") : ask.kind === "rename" ? "Rename" : "Create"}
          </Button>
        </HStack>
      }
    >
      <VStack align="stretch" gap="2">
        {del ? (
          <Text>{navigator.platform.startsWith("Mac") ? "It goes to the Trash, so you can put it back from there." : "It is removed from the disk."}</Text>
        ) : (
          <Input
            ref={input}
            size="sm"
            fontFamily="mono"
            aria-label={TITLES[ask.kind]}
            data-file-ask-name=""
            value={name}
            placeholder={ask.kind === "new-folder" ? "folder or a/b/c" : ask.kind === "new-file" ? "name.ext or folder/name.ext" : undefined}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
          />
        )}
        {ask.error && (
          <Text fontSize="sm" color="fg.error" role="alert">
            {ask.error}
          </Text>
        )}
      </VStack>
    </Modal>
  );
}
