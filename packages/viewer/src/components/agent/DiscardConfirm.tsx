import { Button, Flex, Modal, Text } from "@pervidere/design-system";
import { useRef } from "react";

/** The one discard question (A10, D1): a thread's finish bar and a parallel step's finish card. Focus starts on Cancel. */
export function DiscardConfirm({ open, title, body, onCancel, onConfirm }: { open: boolean; title: string; body: string; onCancel: () => void; onConfirm: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onCancel()}
      size="sm"
      title={title}
      initialFocusEl={cancel}
      footer={
        <Flex gap="2" justify="flex-end">
          <Button ref={cancel} size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" colorPalette="red" onClick={onConfirm}>
            Discard
          </Button>
        </Flex>
      }
    >
      <Text fontSize="sm">{body}</Text>
    </Modal>
  );
}
