import { Box, Button, HStack, Modal, Text, VStack } from "@pervidere/design-system";
import { useMemo } from "react";
import { cancelDelete, confirmDelete, useDeleteAsk } from "../lib/deleteFile.ts";
import { usersOfFile } from "../lib/fileUsers.ts";
import { useExplorer } from "../store.ts";

/** How many users are listed before "and N more". */
const LISTED = 12;

/** The folder a file is in ("" at the root). */
const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** "Delete repo.ts?": what uses the file (their imports break), and where it goes (the Trash). */
export function DeleteFileDialog() {
  const id = useDeleteAsk((s) => s.id);
  const busy = useDeleteAsk((s) => s.busy);
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const node = id ? snapshot?.nodes[id] : undefined;
  const users = useMemo(() => (snapshot && index && id ? usersOfFile(snapshot, index, id) : []), [snapshot, index, id]);
  return (
    <Modal
      open={!!node}
      onOpenChange={(o) => !o && cancelDelete()}
      title={`Delete ${node?.name ?? "the file"}?`}
      description={node && folderOf(node.filePath) ? <span title={node.filePath}>{folderOf(node.filePath)}</span> : undefined}
      size="md"
      footer={
        <HStack>
          <Button variant="outline" onClick={cancelDelete}>
            Cancel
          </Button>
          <Button colorPalette="red" loading={busy} onClick={() => void confirmDelete()}>
            Delete
          </Button>
        </HStack>
      }
    >
      {node && (
        <VStack align="stretch" gap="3">
          {users.length ? (
            <>
              <Text>
                <b>
                  {users.length} file{users.length === 1 ? "" : "s"}
                </b>{" "}
                use{users.length === 1 ? "s" : ""} it:
              </Text>
              <Box borderWidth="1px" borderColor="border.muted" rounded="l2" bg="bg.subtle" maxH="240px" overflow="auto" py="1">
                {users.slice(0, LISTED).map((u) => (
                  <Box key={u.file} px="3" py="1.5" minW="0">
                    <Text fontFamily="mono" fontSize="sm" truncate>
                      {u.file.slice(u.file.lastIndexOf("/") + 1)}
                    </Text>
                    {folderOf(u.file) && (
                      <Text fontSize="xs" color="fg.subtle" truncate title={u.file}>
                        {folderOf(u.file)}
                      </Text>
                    )}
                  </Box>
                ))}
                {users.length > LISTED && (
                  <Text px="3" py="1" fontSize="sm" color="fg.muted">
                    and {users.length - LISTED} more
                  </Text>
                )}
              </Box>
            </>
          ) : (
            <Text>No other file in the project uses it.</Text>
          )}
        </VStack>
      )}
    </Modal>
  );
}
