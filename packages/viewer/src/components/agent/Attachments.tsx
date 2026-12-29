import { ActionIconButton, Box, Button, EmptyState, Flex, Modal, Spinner, Text, textPx } from "@pervidere/design-system";
import { IconAttachment, IconAudio, IconChevronLeft, IconChevronRight, IconClose, IconDownload, IconFile, IconImage, IconVideo } from "@pervidere/design-system/icons";
import { type DragEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { aiName, useAgent } from "../../lib/agent.ts";
import { type AgentFile, dragHasFiles, fileUrl, filesOf, sizeText } from "../../lib/agentFiles.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { groups } from "../menus/menuParts.ts";
import { attachmentMenu, closePreview, fileTitle, previewFile, saveCopy, usePreview } from "./attachmentMenu.tsx";
import "./attachments.css";
import { BOX_BUTTON } from "./boxButton.ts";

/*
 * Images and files with a message (lib/agentFiles.ts): the composer's chips (a thumbnail or the kind's
 * icon, name, size, ×), what a sent message shows (thumbnails, chips), the drop zone over the panel,
 * and the preview dialog (← / → between a message's files).
 */

const KIND_ICON: Record<AgentFile["kind"], ReactNode> = {
  image: <IconImage size={13} />,
  pdf: <IconFile size={13} />,
  video: <IconVideo size={13} />,
  audio: <IconAudio size={13} />,
  text: <IconFile size={13} />,
  file: <IconAttachment size={13} />,
};

/** Mounted once in the Claude panel: the preview of an attachment. */
export function FilePreviewHost() {
  const list = usePreview((s) => s.list);
  const at = usePreview((s) => s.at);
  const f = list[at];
  if (!f) return null;
  return <FilePreview key={f.id} f={f} list={list} at={at} />;
}

function FilePreview({ f, list, at }: { f: AgentFile; list: AgentFile[]; at: number }) {
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState<string>();
  const src = fileUrl(f);
  const go = (d: number) => list.length > 1 && usePreview.setState({ at: (at + d + list.length) % list.length });
  useEffect(() => {
    if (list.length < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if ((e.target as HTMLElement | null)?.closest("video, audio, input, textarea, [contenteditable]")) return;
      e.preventDefault();
      usePreview.setState({ at: (at + (e.key === "ArrowLeft" ? -1 : 1) + list.length) % list.length });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at, list.length]);
  // a text file: its first 200 KB
  useEffect(() => {
    if (f.kind !== "text" || !src) return;
    let live = true;
    fetch(src)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((t) => live && setText(t.length > 200_000 ? `${t.slice(0, 200_000)}\n…` : t))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [f.kind, src]);
  const shown = !!src && !failed && (f.kind === "image" || f.kind === "video" || f.kind === "audio" || f.kind === "text");
  return (
    <Modal
      open
      onOpenChange={(o) => !o && closePreview()}
      size="cover"
      title={f.name}
      description={`${f.type || "Unknown type"} · ${sizeText(f.size)}${list.length > 1 ? ` · ${at + 1} of ${list.length}` : ""}`}
      flush
      height="min(860px, 88vh)"
      onContextMenu={(e) => openMenu(e, () => groups(attachmentMenu(f, { inPreview: true }), [{ type: "item", value: "close", label: "Close preview", onSelect: closePreview }]), f.name)}
      footer={
        <>
          {list.length > 1 && (
            <>
              <Button size="xs" variant="outline" onClick={() => go(-1)}>
                <IconChevronLeft size={13} /> Previous
              </Button>
              <Button size="xs" variant="outline" onClick={() => go(1)}>
                Next <IconChevronRight size={13} />
              </Button>
            </>
          )}
          <span style={{ flex: 1 }} />
          <Button size="xs" variant="outline" onClick={() => saveCopy(f)} disabled={!src}>
            <IconDownload size={12} /> Save a copy…
          </Button>
        </>
      }
    >
      <div className="pv-afile" data-kind={f.kind} data-testid="attachment-preview">
        {!shown ? (
          <EmptyState icon={KIND_ICON[f.kind]} title={src && !failed ? "No preview for this file" : "This file isn't here any more"} description={src && !failed ? `${aiName()} got it with the message. Save a copy to open it in another app.` : "Sent files are kept for 30 days."} />
        ) : f.kind === "image" ? (
          <img src={src} alt={f.name} onError={() => setFailed(true)} />
        ) : f.kind === "video" ? (
          <video src={src} controls preload="metadata" onError={() => setFailed(true)} />
        ) : f.kind === "audio" ? (
          <audio src={src} controls preload="metadata" onError={() => setFailed(true)} />
        ) : text === undefined ? (
          <Spinner size="sm" />
        ) : (
          <pre>{text}</pre>
        )}
      </div>
    </Modal>
  );
}

// ── Chips ────────────────────────────────────────────────────────────────────────────────────────

/** One attachment as a chip: thumbnail or icon, name, size; click previews; × (composer) removes. */
export function FileChip({ f, list, onRemove }: { f: AgentFile; list: readonly AgentFile[]; onRemove?: () => void }) {
  return (
    <Flex
      as="span"
      align="center"
      gap="1.5"
      maxW="100%"
      h="26px"
      pl="1"
      pr={onRemove ? "0.5" : "2"}
      rounded="l1"
      bg="bg.subtle"
      color="fg"
      borderWidth="1px"
      borderColor="border.muted"
      fontSize={textPx(11.5)}
      title={fileTitle(f)}
      data-attachment={f.id}
      data-menu
      tabIndex={0}
      cursor="pointer"
      onClick={() => previewFile(f, list)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          previewFile(f, list);
        } else if ((e.key === "Delete" || e.key === "Backspace") && onRemove) {
          e.preventDefault();
          onRemove();
        }
      }}
      onContextMenu={(e) => openMenu(e, () => attachmentMenu(f, { list, onRemove }), f.name)}
    >
      {f.thumb ? (
        <img className="pv-achip__thumb" src={f.thumb} alt="" />
      ) : (
        <Flex w="20px" h="20px" align="center" justify="center" color="fg.muted" flexShrink={0}>
          {KIND_ICON[f.kind]}
        </Flex>
      )}
      <Text as="span" truncate minW="0">
        {f.name}
      </Text>
      <Text as="span" color="fg.subtle" flexShrink={0}>
        {sizeText(f.size)}
      </Text>
      {onRemove && (
        <ActionIconButton
          label={`Don't attach ${f.name}`}
          icon={<IconClose />}
          size="2xs"
          minW="18px"
          h="18px"
          color="fg.subtle"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        />
      )}
    </Flex>
  );
}

/** The composer's attachments (and the ones still being read). */
export function ComposerFiles() {
  const files = useAgent((s) => s.files);
  const reading = useAgent((s) => s.filesReading);
  if (!files.length && !reading) return null;
  const { removeFile } = useAgent.getState();
  return (
    <Flex gap="1" wrap="wrap" mb="2" role="group" aria-label="Attached files">
      {files.map((f) => (
        <FileChip key={f.id} f={f} list={files} onRemove={() => removeFile(f.id)} />
      ))}
      {reading > 0 && (
        <Flex as="span" align="center" gap="1.5" h="26px" px="2" rounded="l1" borderWidth="1px" borderStyle="dashed" borderColor="border.emphasized" fontSize={textPx(11.5)} color="fg.subtle">
          <Spinner size="xs" /> Reading {reading === 1 ? "a file" : `${reading} files`}…
        </Flex>
      )}
    </Flex>
  );
}

/** A sent message's attachments: images as thumbnails, the rest as chips. */
export function SentFiles({ files }: { files: AgentFile[] }) {
  const images = files.filter((f) => f.thumb);
  const rest = files.filter((f) => !f.thumb);
  return (
    <Flex direction="column" gap="1.5" mt="1.5" whiteSpace="normal">
      {images.length > 0 && (
        <Flex gap="1.5" wrap="wrap">
          {images.map((f) => (
            <Box
              key={f.id}
              as="button"
              p="0"
              rounded="l2"
              overflow="hidden"
              borderWidth="1px"
              borderColor="border.muted"
              cursor="zoom-in"
              title={fileTitle(f)}
              aria-label={`Preview ${f.name}`}
              data-attachment={f.id}
              data-menu
              onClick={() => previewFile(f, files)}
              onContextMenu={(e) => openMenu(e, () => attachmentMenu(f, { list: files }), f.name)}
            >
              <img className="pv-asent__thumb" src={f.thumb} alt={f.name} />
            </Box>
          ))}
        </Flex>
      )}
      {rest.length > 0 && (
        <Flex gap="1" wrap="wrap">
          {rest.map((f) => (
            <FileChip key={f.id} f={f} list={files} />
          ))}
        </Flex>
      )}
    </Flex>
  );
}

// ── Dropping files on the panel ──────────────────────────────────────────────────────────────────

/** Wraps the conversation and composer: files dragged over it show a drop target; dropped, they're attached. */
export function FileDropZone({ children, disabled }: { children: ReactNode; disabled?: boolean }) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const enter = (e: DragEvent) => {
    if (disabled || !dragHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    depth.current++;
    setOver(true);
  };
  const leave = (e: DragEvent) => {
    if (!dragHasFiles(e.dataTransfer)) return;
    depth.current = Math.max(0, depth.current - 1);
    if (!depth.current) setOver(false);
  };
  return (
    <Flex
      direction="column"
      flex="1"
      minH="0"
      position="relative"
      onDragEnter={enter}
      onDragLeave={leave}
      onDragOver={(e) => {
        if (disabled || !dragHasFiles(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(e) => {
        if (disabled || !dragHasFiles(e.dataTransfer)) return;
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        void useAgent.getState().addFiles(filesOf(e.dataTransfer));
      }}
    >
      {children}
      {over && (
        <Flex className="pv-adrop" position="absolute" inset="2" zIndex="2" align="center" justify="center" direction="column" gap="1.5" pointerEvents="none" data-testid="attach-drop">
          <IconImage size={22} />
          <Text fontWeight="medium">Drop to attach for {aiName()}</Text>
          <Text fontSize={textPx(11.5)} color="fg.muted">
            Images, PDFs, videos, any file · up to 10, 20 MB each
          </Text>
        </Flex>
      )}
    </Flex>
  );
}

/** The paperclip: picks files to attach (a hidden file input). */
export function AttachButton({ disabled }: { disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <ActionIconButton label="Attach images or files (or drop / paste them)" title="Shared with the assistant on send. Copies in the app’s agent-attachments folder are cleaned up after 30 days." icon={<IconAttachment />} {...BOX_BUTTON} variant="ghost" color="fg.subtle" disabled={disabled} onClick={() => input.current?.click()} />
      <input
        ref={input}
        type="file"
        multiple
        hidden
        data-testid="attach-input"
        onChange={(e) => {
          const list = [...(e.currentTarget.files ?? [])];
          e.currentTarget.value = "";
          void useAgent.getState().addFiles(list);
        }}
      />
    </>
  );
}
