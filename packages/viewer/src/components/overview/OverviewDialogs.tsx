import { Alert, Button, Checkbox, FormField, HStack, type MenuEntry, Modal, Spinner, Text, Textarea, VStack } from "@pervidere/design-system";
import type { GitStatusFile } from "@pervidere/schema";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { commitFiles, fetchGitStatus, revertFile } from "../../lib/api.ts";
import { refOf } from "../../lib/commitDialog.ts";
import { requestRefresh } from "../../lib/gitLog.ts";
import { refreshGitStatus } from "../../lib/gitStatus.ts";
import type { OverviewCard, OverviewUnit } from "../../lib/overview.ts";
import { forgetChanges } from "../../lib/overviewChanges.ts";
import type { PanelRow } from "../../lib/projectsPanel.ts";
import { useExplorer } from "../../store.ts";
import { onDialogMenu } from "../gitlog/gitLogMenus.tsx";
import { copyText, groups } from "../menus/menuParts.ts";
import { doRemove, refreshNow, unsavedOf, viaOf } from "../projects/projectActions.ts";

/*
 * What the Overview asks before it changes several projects at once: the commit in all of a ticket's
 * projects, and removing their worktrees. Each names the projects, any can be left out, and what went
 * wrong in one is said beside it while the others go on.
 */

export const useOverviewDialogs = create<{ commit?: OverviewUnit; remove?: OverviewUnit; revert?: { row: PanelRow; file: GitStatusFile } }>(() => ({}));

export function OverviewDialogs() {
  const { commit, remove, revert } = useOverviewDialogs();
  return (
    <>
      {commit && <CommitMany key={commit.key} unit={commit} />}
      {remove && <RemoveMany key={remove.key} unit={remove} />}
      {revert && <RevertFile key={`${revert.row.dir}\n${revert.file.path}`} {...revert} />}
    </>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const nameOf = (c: OverviewCard, all: readonly OverviewCard[]) => (all.some((x) => x !== c && x.name === c.name) ? `${c.name} · ${c.row.branch ?? c.row.dir}` : c.name);

interface Said {
  text: string;
  failed?: boolean;
}
function PickRow({ on, disabled, onChange, name, said, busy }: { on: boolean; disabled?: boolean; onChange: (on: boolean) => void; name: string; said?: Said; busy?: boolean }) {
  return (
    <div className="pv-ov__pickrow" data-pick={name}>
      <Checkbox checked={on} disabled={disabled} onCheckedChange={onChange}>
        {name}
      </Checkbox>
      <span data-tone={said?.failed ? "failed" : undefined}>{busy ? <Spinner size="xs" /> : said?.text}</span>
    </div>
  );
}

/** What can be committed in a project, or why nothing can. */
interface Ready {
  files?: GitStatusFile[];
  said: Said;
}
async function readyIn(row: PanelRow): Promise<Ready> {
  const unsaved = unsavedOf(row.dir).length;
  if (unsaved) return { said: { text: `${plural(unsaved, "file")} not saved in the editor`, failed: true } };
  try {
    const s = await fetchGitStatus(row.dir, "head");
    if (s.error) return { said: { text: s.error, failed: true } };
    return s.files.length ? { files: s.files, said: { text: plural(s.files.length, "file") } } : { said: { text: "Nothing to commit" } };
  } catch (e) {
    return { said: { text: (e as Error).message, failed: true } };
  }
}

function CommitMany({ unit }: { unit: OverviewUnit }) {
  const [cards] = useState(() => unit.cards.filter((c) => !c.row.discarding));
  const kicker = unit.ticket?.issue.kicker;
  const [message, setMessage] = useState(kicker ? `${kicker} ` : "");
  const [ready, setReady] = useState<Record<string, Ready>>({});
  const [off, setOff] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    let live = true;
    for (const c of cards) void readyIn(c.row).then((r) => live && setReady((s) => ({ ...s, [c.key]: r })));
    return () => {
      live = false;
    };
  }, [cards]);
  const close = () => !busy && useOverviewDialogs.setState({ commit: undefined });
  const going = cards.filter((c) => ready[c.key]?.files && !off[c.key]);
  const text = message.trim();
  const written = !!text && text !== kicker;
  const reading = cards.some((c) => !ready[c.key]);
  const go = async () => {
    if (!written || !going.length || busy) return;
    setError(undefined);
    let failed = 0;
    for (const c of going) {
      setBusy(c.key);
      try {
        const files = ready[c.key]!.files!;
        const { sha } = await commitFiles(c.row.dir, files.map(refOf), text, true);
        setReady((s) => ({ ...s, [c.key]: { said: { text: `Committed ${sha.slice(0, 7)}` } } }));
      } catch (e) {
        failed++;
        setReady((s) => ({ ...s, [c.key]: { ...s[c.key]!, said: { text: (e as Error).message, failed: true } } }));
      }
    }
    setBusy(undefined);
    forgetChanges(going.map((c) => c.row.dir));
    refreshNow();
    void refreshGitStatus();
    requestRefresh("write");
    if (failed) return setError(`${plural(failed, "project")} didn't commit. The others did.`);
    useOverviewDialogs.setState({ commit: undefined });
    useExplorer.getState().notify(`Committed in ${plural(going.length, "project")}`, "done");
  };
  const menu = (): MenuEntry[] =>
    groups([{ type: "item", value: "commit", label: "Commit", disabled: !written || !going.length || !!busy, onSelect: () => void go() }], [{ type: "item", value: "copy", label: "Copy the message", disabled: !text, onSelect: () => copyText(text, "the message") }], [{ type: "item", value: "cancel", label: "Cancel", disabled: !!busy, onSelect: close }]);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={`Commit in the projects of ${kicker}`}
      description="One message, a commit in each project you leave ticked. Nothing is pushed."
      size="sm"
      initialFocusEl={box}
      footer={
        <HStack>
          <Button variant="outline" disabled={!!busy} onClick={close}>
            Cancel
          </Button>
          <Button colorPalette="accent" loading={!!busy} disabled={!written || !going.length || reading} onClick={() => void go()} data-commit-many="">
            Commit in {plural(going.length, "project")}
          </Button>
        </HStack>
      }
    >
      <VStack align="stretch" gap="3" data-menu="" onContextMenu={(e) => onDialogMenu(e, menu)}>
        <FormField label="Message">
          <Textarea ref={box} size="sm" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && (e.preventDefault(), void go())} />
        </FormField>
        <div className="pv-ov__rows">
          {cards.map((c) => (
            <PickRow key={c.key} name={nameOf(c, cards)} on={!!ready[c.key]?.files && !off[c.key]} disabled={!ready[c.key]?.files || !!busy} onChange={(on) => setOff((s) => ({ ...s, [c.key]: !on }))} said={ready[c.key]?.said} busy={!ready[c.key] || busy === c.key} />
          ))}
        </div>
        {error && <Alert status="error" title={error} />}
      </VStack>
    </Modal>
  );
}

function RemoveMany({ unit }: { unit: OverviewUnit }) {
  const [cards, setCards] = useState(unit.cards);
  const [off, setOff] = useState<Record<string, boolean>>({});
  const [said, setSaid] = useState<Record<string, Said>>({});
  /** Refused once for what isn't committed there: the next go throws it away. */
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [branches, setBranches] = useState(false);
  const [busy, setBusy] = useState<string>();
  const cancel = useRef<HTMLButtonElement>(null);
  const close = () => !busy && useOverviewDialogs.setState({ remove: undefined });
  const going = cards.filter((c) => !off[c.key]);
  const force = going.some((c) => dirty[c.key]);
  const go = async () => {
    if (!going.length || busy) return;
    const gone = new Set<string>();
    for (const c of going) {
      setBusy(c.key);
      const r = await doRemove({ row: c.row, withBranch: branches, via: c.group ? viaOf(c.group) : c.row.dir }, !!dirty[c.key]);
      if (r.dirty) {
        setDirty((s) => ({ ...s, [c.key]: true }));
        // kept unless it is ticked again on purpose
        setOff((s) => ({ ...s, [c.key]: true }));
      }
      if (r.dirty || r.error) setSaid((s) => ({ ...s, [c.key]: { text: r.dirty ? "Has changes that aren't committed" : r.error!, failed: true } }));
      else gone.add(c.key);
    }
    setBusy(undefined);
    if (gone.size === going.length) return useOverviewDialogs.setState({ remove: undefined });
    setCards((s) => s.filter((c) => !gone.has(c.key)));
  };
  const menu = (): MenuEntry[] => groups([{ type: "item", value: "cancel", label: "Cancel", disabled: !!busy, onSelect: close }], [{ type: "item", value: "remove", label: "Remove", disabled: !going.length || !!busy, onSelect: () => void go() }]);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={`Remove the worktrees of ${unit.ticket?.issue.kicker}?`}
      size="sm"
      initialFocusEl={cancel}
      footer={
        <HStack>
          <Button ref={cancel} variant="outline" disabled={!!busy} onClick={close}>
            Cancel
          </Button>
          <Button variant="outline" color="diff.removed.fg" loading={!!busy} disabled={!going.length} onClick={() => void go()} data-remove-many="">
            {force ? "Remove anyway" : `Remove ${plural(going.length, "worktree")}`}
          </Button>
        </HStack>
      }
    >
      <VStack align="stretch" gap="3" data-menu="" onContextMenu={(e) => onDialogMenu(e, menu)}>
        <Text fontSize="sm">This deletes their folders. One with changes that aren't committed is kept until you tick it again.</Text>
        <div className="pv-ov__rows">
          {cards.map((c) => (
            <PickRow key={c.key} name={nameOf(c, cards)} on={!off[c.key]} disabled={!!busy} onChange={(on) => setOff((s) => ({ ...s, [c.key]: !on }))} said={said[c.key] ?? { text: c.row.branch ?? "" }} busy={busy === c.key} />
          ))}
        </div>
        <Checkbox checked={branches} disabled={!!busy} onCheckedChange={setBranches}>
          Delete their branches too (one that isn't merged is kept)
        </Checkbox>
        {force && <Alert status="warning" title="What isn't committed there is thrown away." />}
      </VStack>
    </Modal>
  );
}

function RevertFile({ row, file }: { row: PanelRow; file: GitStatusFile }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const cancel = useRef<HTMLButtonElement>(null);
  const close = () => useOverviewDialogs.setState({ revert: undefined });
  const name = file.path.slice(file.path.lastIndexOf("/") + 1);
  const isNew = file.status === "untracked" || file.status === "added";
  const go = async () => {
    if (unsavedOf(row.dir).includes(file.path)) return setError(`${name} has changes that aren't saved in the editor: save or close it first`);
    setBusy(true);
    try {
      const r = await revertFile(row.dir, file.path, file.status === "renamed" ? file.from : undefined);
      useExplorer.getState().notify(`${name} ${isNew ? "deleted" : "reverted"}${r.backup ? ` (backup commit ${r.backup.slice(0, 7)})` : ""}`, "done");
      forgetChanges([row.dir]);
      void refreshGitStatus();
      requestRefresh("write");
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const menu = (): MenuEntry[] => groups([{ type: "item", value: "copy", label: "Copy path", onSelect: () => copyText(file.path, "path") }], [{ type: "item", value: "cancel", label: "Cancel", onSelect: close }], [{ type: "item", value: "revert", label: isNew ? "Delete" : "Revert", disabled: busy, onSelect: () => void go() }]);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={isNew ? `Delete ${name}?` : `Revert ${name}?`}
      description={file.path}
      size="sm"
      initialFocusEl={cancel}
      footer={
        <HStack>
          <Button ref={cancel} variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button variant="outline" color="diff.removed.fg" loading={busy} onClick={() => void go()} data-revert-ok="">
            {isNew ? "Delete" : "Revert"}
          </Button>
        </HStack>
      }
    >
      <VStack align="stretch" gap="2" data-menu="" onContextMenu={(e) => onDialogMenu(e, menu)}>
        <Text fontSize="sm">{isNew ? "The file is new, so it goes from the folder." : "It goes back to how it was at the last commit."} A backup commit keeps what it was.</Text>
        {error && <Alert status="error" title={error} />}
      </VStack>
    </Modal>
  );
}
