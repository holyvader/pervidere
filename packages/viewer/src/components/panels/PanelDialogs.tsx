import { Alert, Button, Flex, FormField, Input, Modal, SegmentedControl, Spinner, Text, Textarea } from "@pervidere/design-system";
import type { AgentEngine, LibraryScope } from "@pervidere/schema";
import { PANEL_LIMITS, PANEL_SOURCES, PANEL_SWITCHES } from "@pervidere/schema/panels";
import { sourcesOn, useCatalogue } from "../../lib/panelCatalogue.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { useRef, useState } from "react";
import { useEngine } from "../../lib/agent.ts";
import { SCOPE_HINT, SCOPE_OPTIONS } from "../../lib/agentLibrary.ts";
import { nameOf, useAssistants } from "../../lib/assistants.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { addReady, readyPanels, changePanel, deletePanel, entryOf, makePanel, openPanelDialog, type PanelKey, renamePanel, stopMaking, usePanels } from "../../lib/panels.ts";
import { PLACE_LABEL, type Place } from "../../lib/viewLayout.ts";
import { AssistantSelect } from "../agent/ComposerControls.tsx";
import { copyText } from "../menus/menuParts.ts";
import { ReadyPanels } from "./ReadyPanels.tsx";

/*
 * The dialogs of custom panels, one host in App: New panel… and Change… (what you ask an assistant for, who
 * does it, where it is saved), Rename… and Delete…. The assistant answers with a recipe the app checks; what
 * the dialog shows of a failure is the server's sentence. Right-click: the dialog's own menu.
 */

const EXAMPLE = "My open merge requests, the ones waiting for my review, and how many tests fail.";

export function PanelDialogs() {
  const dialog = usePanels((s) => s.dialog);
  if (!dialog) return null;
  if (dialog.mode === "new") return <AskDialog key="new" at={dialog.at} />;
  if (dialog.mode === "change") return <AskDialog key={`change:${dialog.key}`} change={dialog.key} />;
  return dialog.mode === "rename" ? <RenameDialog key={dialog.key} panel={dialog.key} /> : <DeleteDialog key={dialog.key} panel={dialog.key} />;
}

const close = () => {
  stopMaking();
  openPanelDialog(undefined);
};

function AskDialog({ change, at }: { change?: PanelKey; at?: Place }) {
  const entry = entryOf(change);
  const title = entry && "panel" in entry ? entry.panel.title : undefined;
  const making = usePanels((s) => s.making);
  const failed = usePanels((s) => s.failed);
  const current = useEngine();
  const on = useAssistants((s) => s.on);
  const [engine, setEngine] = useState<AgentEngine | undefined>(current);
  const by = engine && on.includes(engine) ? engine : on[0];
  const [ask, setAsk] = useState("");
  const [scope, setScope] = useState<LibraryScope>("project");
  // a ready-made panel picked on its card: alone it is added as it is, with words the assistant starts from it
  const [picked, setPicked] = useState<string>();
  const [wrong, setWrong] = useState<string>();
  const pickedTitle = readyPanels().find((r) => r.id === picked)?.title;
  const adds = !change && !!picked && !ask.trim();
  const field = useRef<HTMLTextAreaElement>(null);
  const go = () => {
    if (adds) return void addReady(picked!, scope).then(setWrong);
    if (!by || !ask.trim() || making) return;
    setWrong(undefined);
    void (change ? changePanel(change, ask, by) : makePanel(ask, scope, by, picked));
  };
  // the app's own sources, then those of the plugins that are on (the same list the assistant is told)
  useCatalogue();
  usePlugins((s) => s.consents);
  const can = [...PANEL_SOURCES, ...sourcesOn()];
  const sources = can.map((s) => (s.plugin ? s.title : s.title.toLowerCase())).join(", ");
  const menu = (e: MouseEvent) => {
    if (e.target instanceof HTMLTextAreaElement) return;
    openMenu(e, () => [
      { type: "item", value: "example", label: "Use the example", disabled: !!making, onSelect: () => setAsk(EXAMPLE) },
      { type: "item", value: "copy", label: "Copy what a panel can show", onSelect: () => copyText([...can.map((s) => `${s.title}: ${s.says}`), ...PANEL_SWITCHES.map((x) => `Switch, Settings › ${x.section}: ${x.label}`)].join("\n"), "the list") },
      ...(failed ? [{ type: "item" as const, value: "copy-error", label: "Copy the message", onSelect: () => copyText(failed, "the message") }] : []),
    ]);
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={change ? `Change ${title ?? "panel"}` : "New panel"}
      description={change ? `Say what should be different. ${nameOf(by)} rewrites the panel; nothing else changes.` : `Say what you want to see. ${nameOf(by)} writes the panel as a recipe the app draws: it holds no code and reads only the app's own data.${at ? ` It opens in the place you clicked: ${PLACE_LABEL[at].toLowerCase()}.` : ""}`}
      size="md" resizeId="panel"
      initialFocusEl={field}
      onContextMenu={menu}
      footer={
        making ? (
          <Flex w="full" align="center" gap="2.5" role="status" color="fg.muted">
            <Spinner size="xs" />
            <Text flex="1" minW="0" truncate title={making.ask}>
              {making.by} is {change ? "changing" : "making"} it
            </Text>
            <Button size="sm" variant="outline" onClick={stopMaking}>
              Stop
            </Button>
          </Flex>
        ) : (
          <Flex w="full" align="center" gap="2" justify="flex-end">
            <AssistantSelect value={by} onChange={setEngine} boxed />
            <Button size="sm" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button size="sm" colorPalette="accent" disabled={!adds && (!by || !ask.trim())} onClick={go}>
              {change ? "Change panel" : adds ? `Add “${pickedTitle}”` : "Make panel"}
            </Button>
          </Flex>
        )
      }
    >
      <Flex as="form" direction="column" gap="3" aria-label={change ? "Change panel" : "New panel"} onSubmit={(e) => (e.preventDefault(), go())}>
        {!by && <Alert status="info" title="No assistant is on">{change ? "Turn one on in Settings, under Plugins, to change a panel." : "Turn one on in Settings, under Plugins, to ask for a panel. The ready-made ones below need none."}</Alert>}
        <FormField label={change ? "What should change?" : "What should it show?"} hint={`It can show ${sources}, switches from Settings and buttons for the app's commands. Turn on Jira or Linear in Settings › Plugins to list their tickets.`}>
          <Textarea
            ref={field}
            rows={4}
            maxLength={PANEL_LIMITS.ask}
            value={ask}
            disabled={!!making || !by}
            placeholder={change ? "Add the branches I worked on this week, newest first." : EXAMPLE}
            onChange={(e) => setAsk(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && (e.preventDefault(), go())}
          />
        </FormField>
        {!change && (
          <FormField label="Or start from one" hint={picked ? (ask.trim() ? `The assistant starts from ${pickedTitle} and changes it as you wrote.` : `${pickedTitle} is added as it is. Write above what should differ and an assistant changes it.`) : "A ready-made panel is added as it is, with no assistant; you can change it afterwards."}>
            <ReadyPanels picked={picked} onPick={(id) => (setPicked(id), setWrong(undefined))} />
          </FormField>
        )}
        {!change && (
          <FormField label="Save in" hint={SCOPE_HINT[scope]}>
            <Flex>
              <SegmentedControl label="Save in" value={scope} onValueChange={(v) => setScope(v as LibraryScope)} options={SCOPE_OPTIONS} />
            </Flex>
          </FormField>
        )}
        {(wrong ?? failed) && !making && (
          <Text role="alert" color="diff.removed.fg" fontSize="body" css={{ overflowWrap: "anywhere" }}>
            {wrong ?? failed}
          </Text>
        )}
      </Flex>
    </Modal>
  );
}

function RenameDialog({ panel }: { panel: PanelKey }) {
  const entry = entryOf(panel);
  const was = entry && "panel" in entry ? entry.panel.title : "";
  const [title, setTitle] = useState(was);
  const [error, setError] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  const go = async () => {
    const t = title.trim();
    if (!t) return setError("Write a title.");
    if (t === was) return openPanelDialog(undefined);
    setError(await renamePanel(panel, t));
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && openPanelDialog(undefined)}
      title="Rename panel"
      size="sm"
      initialFocusEl={field}
      onContextMenu={(e: MouseEvent) => void (!(e.target instanceof HTMLInputElement) && openMenu(e, () => [{ type: "item", value: "copy", label: "Copy the title", onSelect: () => copyText(was, "the title") }]))}
      footer={
        <Flex w="full" gap="2" justify="flex-end">
          <Button size="sm" variant="outline" onClick={() => openPanelDialog(undefined)}>
            Cancel
          </Button>
          <Button size="sm" colorPalette="accent" disabled={!title.trim()} onClick={() => void go()}>
            Rename
          </Button>
        </Flex>
      }
    >
      <Flex as="form" direction="column" aria-label="Rename panel" onSubmit={(e) => (e.preventDefault(), void go())}>
        <FormField label="Title" error={error} hint="Only the title changes: the panel keeps its file and its place.">
          <Input ref={field} size="sm" value={title} maxLength={PANEL_LIMITS.title} onChange={(e) => (setTitle(e.target.value), setError(undefined))} />
        </FormField>
      </Flex>
    </Modal>
  );
}

function DeleteDialog({ panel }: { panel: PanelKey }) {
  const entry = entryOf(panel);
  const [error, setError] = useState<string>();
  const name = entry && "panel" in entry ? entry.panel.title : (entry?.name ?? "this panel");
  const file = entry ? `${entry.scope === "user" ? "~/" : ""}.claude/panels/${entry.name}.json` : "";
  return (
    <Modal
      open
      onOpenChange={(o) => !o && openPanelDialog(undefined)}
      title={`Delete ${name}?`}
      description={`Its file, ${file}, is removed. ${entry?.scope === "project" ? "Whoever has this project loses the panel with the next pull." : "It goes from every project of yours."}`}
      size="sm"
      onContextMenu={(e: MouseEvent) => openMenu(e, () => [{ type: "item", value: "copy", label: "Copy the file's path", onSelect: () => copyText(file, "the path") }])}
      footer={
        <Flex w="full" gap="2" justify="flex-end">
          <Button size="sm" variant="outline" onClick={() => openPanelDialog(undefined)}>
            Cancel
          </Button>
          <Button size="sm" colorPalette="red" onClick={async () => setError(await deletePanel(panel))}>
            Delete
          </Button>
        </Flex>
      }
    >
      {error && (
        <Text role="alert" color="diff.removed.fg" fontSize="body">
          {error}
        </Text>
      )}
    </Modal>
  );
}
