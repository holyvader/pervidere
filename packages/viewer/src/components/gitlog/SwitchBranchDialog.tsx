import { Alert, Button, HStack, Modal, Text, VStack } from "@pervidere/design-system";
import { changesToStash, closeGitWrite, confirmSwitch, listShown, switchRefusalNow, switchTargetLine, useGitWrite } from "../../lib/gitWrite.ts";
import { useCodeEditor } from "../../lib/codeEditor.ts";
import { useGitLog } from "../../lib/gitLog.ts";
import { onDialogMenu, plural, switchDialogMenu } from "./gitLogMenus.tsx";
import { RefusalAlert } from "./RefusalAlert.tsx";

/**
 * "Switch to feat/search?" (spec F11, design §3), "Check out origin/main?" from the top bar's branch
 * picker: from → to, what happens to the files on disk, how many files differ (/switch-check), and for
 * a remote branch which local branch is checked out (made when missing). Uncommitted changes: a warning
 * with the files, and "Stash and switch" instead of Switch (nothing is discarded). A refusal (unsaved
 * buffers, ignored files in the way, busy…) replaces the last line and disables the buttons. Enter
 * confirms, Esc cancels.
 */
export function SwitchBranchDialog({ branch }: { branch: string }) {
  const panelFrom = useGitLog((s) => s.refs?.repo?.branch ?? (s.refs?.head ? s.refs.head.sha.slice(0, 7) : "HEAD"));
  const ask = useGitWrite((s) => (s.ask?.kind === "switch" ? s.ask : undefined));
  const from = ask?.from ?? panelFrom;
  const verb = ask?.leave ? "Check out" : "Switch";
  const check = useGitWrite((s) => s.check);
  const busy = useGitWrite((s) => !!s.busy);
  // re-rendered by the stored refusal, the check and the unsaved buffers: saving lifts the refusal (N11)
  const stored = useGitWrite((s) => s.refusal);
  useCodeEditor((s) => s.dirty);
  const refusal = switchRefusalNow();
  const changes = changesToStash();
  // a dirty refusal from the server (changes made after the check) is shown as the stash offer
  const shownRefusal = refusal?.code === "dirty" ? undefined : refusal;
  const stash = changes.length > 0;
  const blocked = !!shownRefusal || check === "loading" || !check;
  const target = switchTargetLine(branch, check);
  const to = check && check !== "loading" && check.local ? check.local : branch;
  const confirm = () => void confirmSwitch(stash);
  const okLabel = stash ? `Stash and ${verb.toLowerCase()}` : verb;
  const { shown, more } = listShown(changes);
  void stored;
  return (
    <Modal
      open
      onOpenChange={(o) => !o && closeGitWrite()}
      title={ask?.leave ? `Check out ${branch}?` : `Switch to ${branch}?`}
      size="sm"
      footer={
        <HStack>
          <Button variant="outline" onClick={closeGitWrite}>
            Cancel
          </Button>
          <Button colorPalette="accent" loading={busy} disabled={blocked} onClick={confirm} data-git-write-ok="" data-stash={stash || undefined}>
            {okLabel}
          </Button>
        </HStack>
      }
    >
      <VStack
        align="stretch"
        gap="2"
        data-git-write="switch"
        data-menu=""
        onContextMenu={(e) => onDialogMenu(e, (t) => switchDialogMenu({ branch, from, verb: okLabel, blocked: blocked || busy, files: shownRefusal?.files ?? (stash ? changes : undefined), confirm, cancel: closeGitWrite }, t))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !blocked && !busy && !(e.target as HTMLElement).closest("button")) {
            e.preventDefault();
            confirm();
          }
        }}
      >
        <Text fontFamily="mono" fontSize="sm" data-switch-from-to="" tabIndex={0}>
          {from} → {to}
        </Text>
        {target && (
          <Text fontSize="sm" data-switch-target="">
            {target}
          </Text>
        )}
        <Text fontSize="sm">Your files on disk will change to match {to}.</Text>
        {stash && !shownRefusal && (
          <div data-switch-stash="" role="alert">
            <Alert status="warning" title={`You have uncommitted changes in ${plural(changes.length, "file")}:`}>
              <ul className="pv-gitlog__refusal-files">
                {shown.map((f) => (
                  <li key={f} className="pv-gitlog__mono">
                    {f}
                  </li>
                ))}
                {more > 0 && <li>+{more} more</li>}
              </ul>
              <Text fontSize="sm">They'll be stashed first (git stash, nothing is discarded): get them back with git stash pop.</Text>
            </Alert>
          </div>
        )}
        {shownRefusal ? (
          <RefusalAlert refusal={shownRefusal} />
        ) : (
          <Text fontSize="sm" color="fg.muted" data-switch-files="">
            {check === "loading" || !check ? "Counting the files that differ…" : `${plural(check.files, "file")} differ.`}
          </Text>
        )}
      </VStack>
    </Modal>
  );
}
