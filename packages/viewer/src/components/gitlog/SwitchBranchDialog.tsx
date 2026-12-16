import { Button, HStack, Modal, Text, VStack } from "@rae/design-system";
import { closeGitWrite, confirmSwitch, switchRefusalNow, useGitWrite } from "../../lib/gitWrite.ts";
import { useCodeEditor } from "../../lib/codeEditor.ts";
import { useGitLog } from "../../lib/gitLog.ts";
import { onDialogMenu, plural, switchDialogMenu } from "./gitLogMenus.tsx";
import { RefusalAlert } from "./RefusalAlert.tsx";

/**
 * "Switch to feat/search?" (spec F11, design §3): from → to, what happens to the files on disk, how
 * many files differ (/switch-check). A refusal (unsaved buffers, uncommitted changes, ignored files in
 * the way, busy…) replaces the last line and disables Switch. Enter confirms, Esc cancels.
 */
export function SwitchBranchDialog({ branch }: { branch: string }) {
  const from = useGitLog((s) => s.refs?.repo?.branch ?? (s.refs?.head ? s.refs.head.sha.slice(0, 7) : "HEAD"));
  const check = useGitWrite((s) => s.check);
  const busy = useGitWrite((s) => !!s.busy);
  // re-rendered by the stored refusal, the check and the unsaved buffers: saving lifts the refusal (N11)
  useGitWrite((s) => s.refusal);
  useCodeEditor((s) => s.dirty);
  const refusal = switchRefusalNow();
  const blocked = !!refusal || check === "loading" || !check;
  return (
    <Modal
      open
      onOpenChange={(o) => !o && closeGitWrite()}
      title={`Switch to ${branch}?`}
      size="sm"
      footer={
        <HStack>
          <Button variant="outline" onClick={closeGitWrite}>
            Cancel
          </Button>
          <Button colorPalette="accent" loading={busy} disabled={blocked} onClick={() => void confirmSwitch()} data-git-write-ok="">
            Switch
          </Button>
        </HStack>
      }
    >
      <VStack
        align="stretch"
        gap="2"
        data-git-write="switch"
        data-menu=""
        onContextMenu={(e) => onDialogMenu(e, (t) => switchDialogMenu({ branch, from, blocked: blocked || busy, files: refusal?.files, confirm: () => void confirmSwitch(), cancel: closeGitWrite }, t))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !blocked && !busy && !(e.target as HTMLElement).closest("button")) {
            e.preventDefault();
            void confirmSwitch();
          }
        }}
      >
        <Text fontFamily="mono" fontSize="sm" data-switch-from-to="" tabIndex={0}>
          {from} → {branch}
        </Text>
        <Text fontSize="sm">Your files on disk will change to match {branch}.</Text>
        {refusal ? (
          <RefusalAlert refusal={refusal} />
        ) : (
          <Text fontSize="sm" color="fg.muted" data-switch-files="">
            {check === "loading" || !check ? "Counting the files that differ…" : `${plural(check.files, "file")} differ.`}
          </Text>
        )}
      </VStack>
    </Modal>
  );
}
