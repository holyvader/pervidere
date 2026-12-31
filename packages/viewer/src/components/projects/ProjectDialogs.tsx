import { Alert, Button, Checkbox, FormField, HStack, Input, Modal, Text, VStack } from "@pervidere/design-system";
import type { MenuEntry } from "@pervidere/design-system";
import { type BranchIssue, pluginBranchError } from "@pervidere/schema/plugins";
import { useRef, useState } from "react";
import { createWorktree } from "../../lib/projectsPanel.ts";
import { useAgent, useAiName } from "../../lib/agent.ts";
import { useExplorer } from "../../store.ts";
import { onDialogMenu } from "../gitlog/gitLogMenus.tsx";
import { copyText, groups } from "../menus/menuParts.ts";
import { TicketField } from "../tickets/TicketField.tsx";
import { CloseProjectConfirm } from "./CloseProjectConfirm.tsx";
import { tilde } from "./panelRows.ts";
import { branchFromTicket, doRemove, type NewWorktreeAsk, openRow, refreshNow, type RemoveAsk, useProjectDialogs } from "./projectActions.ts";

/** The Projects panel's dialogs: New worktree (also Start work from a ticket) and Remove worktree. */
export function ProjectDialogs() {
  const create = useProjectDialogs((s) => s.create);
  const remove = useProjectDialogs((s) => s.remove);
  return (
    <>
      {create && <NewWorktreeDialog key={`${create.dir}\n${create.issue?.row ?? ""}`} ask={create} />}
      {remove && <RemoveWorktreeDialog key={remove.row.tree} ask={remove} />}
      <CloseProjectConfirm />
    </>
  );
}


function NewWorktreeDialog({ ask }: { ask: NewWorktreeAsk }) {
  const [issue, setIssue] = useState(ask.issue);
  const [name, setName] = useState(() => ask.name || (ask.issue ? branchFromTicket(ask.issue.kicker, ask.issue.title) : ""));
  /** Named from the ticket until something is typed. */
  const [typed, setTyped] = useState(!!ask.name && !ask.issue);
  const pick = (i: BranchIssue | undefined) => {
    setIssue(i);
    if (!typed) setName(i ? branchFromTicket(i.kicker, i.title) : "");
  };
  const [base, setBase] = useState("");
  const ai = useAiName();
  const [claude, setClaude] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const problem = name ? pluginBranchError(name) : undefined;
  const close = (created: boolean, r?: { dir?: string; branch?: string }) => {
    useProjectDialogs.setState({ create: undefined });
    ask.done?.({ created, ...(r ?? {}) });
  };
  const submit = async () => {
    if (!name || problem || busy) return;
    setBusy(true);
    setError(undefined);
    const r = await createWorktree(ask.dir, name, { base: base.trim() || undefined, issue });
    setBusy(false);
    if (r.error || !r.dir) return setError(r.error ?? "Couldn't create the worktree");
    useExplorer.getState().notify(`Made a worktree on \`${name}\``, "done");
    close(true, { dir: r.dir, branch: name });
    refreshNow();
    await openRow({ dir: r.dir, state: "closed" });
    if (claude) {
      const a = useAgent.getState();
      if (!a.open) a.setOpen(true);
      if (issue) a.insertText(`Work on ${issue.kicker}: ${issue.title}${issue.url ? `\n${issue.url}` : ""}\n\n`);
    }
  };
  const menu = (): MenuEntry[] =>
    groups(
      [{ type: "item", value: "create", label: "Create and open", disabled: !name || !!problem || busy, onSelect: () => void submit() }],
      [{ type: "item", value: "copy-name", label: "Copy branch name", disabled: !name, onSelect: () => copyText(name, "branch name") }],
      [{ type: "item", value: "cancel", label: "Cancel", onSelect: () => close(false) }],
    );
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close(false)}
      title={ask.issue && issue ? `New worktree for ${issue.kicker}` : "New worktree"}
      description={ask.issue && issue ? `${issue.title}${ask.from ? ` · from ${ask.from}` : ""}` : `From ${tilde(ask.dir)}`}
      size="sm"
      initialFocusEl={input}
      footer={
        <HStack>
          <Button variant="outline" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button colorPalette="accent" loading={busy} disabled={!name || !!problem} onClick={() => void submit()} data-worktree-ok="">
            Create and open
          </Button>
        </HStack>
      }
    >
      <VStack align="stretch" gap="3" data-worktree-dialog="" data-menu="" onContextMenu={(e) => onDialogMenu(e, menu)}>
        <TicketField issue={issue} onChange={pick} />
        <FormField label="Branch" hint={issue && !typed ? "Named from the ticket. Type to change it." : "A new branch, in its own folder. The checkout you have open isn't touched."} error={problem}>
          <Input
            ref={input}
            size="sm"
            fontFamily="mono"
            data-worktree-branch=""
            value={name}
            placeholder="feature/my-change"
            onChange={(e) => (setName(e.target.value), setTyped(!!e.target.value))}
            onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), void submit())}
          />
        </FormField>
        <FormField label="Start from" hint="A branch or commit. Empty: origin's default branch, else the current commit.">
          <Input size="sm" fontFamily="mono" value={base} placeholder="origin/main" onChange={(e) => setBase(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), void submit())} />
        </FormField>
        {ai && (
          <Checkbox checked={claude} onCheckedChange={setClaude}>
            Open {ai} there{issue ? " with the ticket" : ""}
          </Checkbox>
        )}
        {error && <Alert status="error" title={error} />}
      </VStack>
    </Modal>
  );
}

function RemoveWorktreeDialog({ ask }: { ask: RemoveAsk }) {
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string>();
  const cancel = useRef<HTMLButtonElement>(null);
  const close = () => useProjectDialogs.setState({ remove: undefined });
  const go = async () => {
    setBusy(true);
    const r = await doRemove(ask, dirty);
    setBusy(false);
    if (r.dirty) return (setError(undefined), setDirty(true));
    if (r.error) return setError(r.error);
    close();
  };
  const what = ask.withBranch && ask.row.branch ? `the worktree and the branch ${ask.row.branch}` : "the worktree";
  const menu = (): MenuEntry[] =>
    groups(
      [{ type: "item", value: "copy-path", label: "Copy path", onSelect: () => copyText(ask.row.tree, "path") }],
      [{ type: "item", value: "cancel", label: "Cancel", onSelect: close }],
      [{ type: "item", value: "remove", label: dirty ? "Remove anyway" : "Remove", disabled: busy, onSelect: () => void go() }],
    );
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={`Remove ${ask.row.badge && ask.row.issue ? `${ask.row.badge} ` : ""}${ask.row.title}?`}
      description={ask.row.tree}
      size="sm"
      initialFocusEl={cancel}
      footer={
        <HStack>
          <Button ref={cancel} variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button variant="outline" color="diff.removed.fg" loading={busy} onClick={() => void go()} data-worktree-remove="">
            {dirty ? "Remove anyway" : "Remove"}
          </Button>
        </HStack>
      }
    >
      <VStack align="stretch" gap="2" data-menu="" onContextMenu={(e) => onDialogMenu(e, menu)}>
        <Text fontSize="sm">
          This deletes {what}. {ask.withBranch ? "A branch that isn't merged is kept." : "The branch stays."}
        </Text>
        {dirty && <Alert status="warning" title="It has uncommitted changes. Removing it throws them away." />}
        {error && <Alert status="error" title={error} />}
      </VStack>
    </Modal>
  );
}
