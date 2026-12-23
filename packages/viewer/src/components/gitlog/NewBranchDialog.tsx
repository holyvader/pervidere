import { Button, Checkbox, FormField, HStack, Input, Modal, Text, VStack } from "@pervidere/design-system";
import type { BranchIssue } from "@pervidere/schema/plugins";
import { useEffect, useRef, useState } from "react";
import { checkRefusal, clientRefusal, closeGitWrite, confirmNewBranch, loadSwitchCheck, nameProblem, useGitWrite } from "../../lib/gitWrite.ts";
import { useCodeEditor } from "../../lib/codeEditor.ts";
import { TicketField } from "../tickets/TicketField.tsx";
import { branchFromTicket } from "../projects/projectActions.ts";
import { newBranchDialogMenu, onDialogMenu } from "./gitLogMenus.tsx";
import { RefusalAlert } from "./RefusalAlert.tsx";

export const NAME_HINT = "Letters, digits, / - _ . — no spaces, no “..”, not ending in “/” or “.lock”.";

/**
 * "New branch" (spec F11, design §3): from a commit, a ticket (optional), a name checked live with git's rules, and
 * "Switch to it" (off). Without it only the ref is made; with it every Switch guard applies first.
 */
export function NewBranchDialog({ sha, label }: { sha: string; label: string }) {
  const [name, setName] = useState("");
  /** Named from the ticket until something is typed. */
  const [typed, setTyped] = useState(false);
  const [issue, setIssue] = useState<BranchIssue>();
  const [doSwitch, setSwitch] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const busy = useGitWrite((s) => !!s.busy);
  const check = useGitWrite((s) => s.check);
  const serverRefusal = useGitWrite((s) => s.refusal);
  useCodeEditor((s) => s.dirty); // the unsaved-buffers refusal follows a save (code review N11)
  useEffect(() => {
    if (doSwitch) void loadSwitchCheck({ sha });
  }, [doSwitch, sha]);
  const problem = nameProblem(name);
  const switchRefusal = doSwitch ? (clientRefusal() ?? checkRefusal(check)) : undefined;
  const refusal = serverRefusal ?? switchRefusal;
  const disabled = !name || !!problem || !!switchRefusal || (doSwitch && (check === "loading" || !check));
  const submit = () => {
    if (!disabled && !busy) void confirmNewBranch(name, doSwitch, issue);
  };
  const space = label.indexOf(" ");
  return (
    <Modal
      open
      onOpenChange={(o) => !o && closeGitWrite()}
      title="New branch"
      description={
        <span>
          From <span className="pv-gitlog__mono">{space > 0 ? label.slice(0, space) : label}</span>
          {space > 0 ? label.slice(space) : ""}
        </span>
      }
      size="sm"
      initialFocusEl={input}
      footer={
        <HStack>
          <Button variant="outline" onClick={closeGitWrite}>
            Cancel
          </Button>
          <Button colorPalette="accent" loading={busy} disabled={disabled} onClick={submit} data-git-write-ok="">
            {doSwitch ? "Create and switch" : "Create branch"}
          </Button>
        </HStack>
      }
    >
      <VStack align="stretch" gap="3" data-git-write="new" data-menu="" onContextMenu={(e) => onDialogMenu(e, (t) => newBranchDialogMenu({ sha, name, doSwitch, disabled: disabled || busy, files: refusal?.files, confirm: submit, cancel: closeGitWrite }, t))}>
        <TicketField
          issue={issue}
          onChange={(i) => {
            setIssue(i);
            if (!typed) setName(i ? branchFromTicket(i.kicker, i.title) : "");
          }}
        />
        <FormField label="Name" hint={issue && !typed ? "Named from the ticket. Type to change it." : NAME_HINT} error={problem}>
          <Input
            ref={input}
            size="sm"
            fontFamily="mono"
            data-new-branch-name=""
            placeholder="feature/my-change"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setTyped(!!e.target.value);
              if (useGitWrite.getState().refusal) useGitWrite.setState({ refusal: undefined });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
          />
        </FormField>
        <VStack align="stretch" gap="1">
          <Checkbox checked={doSwitch} onCheckedChange={(on) => setSwitch(on)}>
            Switch to it
          </Checkbox>
          {doSwitch && (
            <Text fontSize="xs" color="fg.subtle" ps="6">
              Your files on disk will change to match it.
            </Text>
          )}
        </VStack>
        {refusal && <RefusalAlert refusal={refusal} />}
      </VStack>
    </Modal>
  );
}
