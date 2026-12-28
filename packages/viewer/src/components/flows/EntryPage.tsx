import { ActionIconButton, Alert, Button, EmptyState, Spinner } from "@pervidere/design-system";
import { IconClose, IconPin, IconPinOff, IconTrash } from "@pervidere/design-system/icons";
import { ENGINE_NAME } from "@pervidere/schema";
import { useRef, useState } from "react";
import { useAgent, useEngine } from "../../lib/agent.ts";
import { entryPath, usePlaceLibrary } from "../../lib/agentLibrary.ts";
import { useAssistants } from "../../lib/assistants.ts";
import { draftKey, isPinned, type Page, pageForm, pageKey, placeItems, savedPage, setDraft, togglePin, usePlace } from "../../lib/libraryPlace.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { EntryEditor } from "../agent/EntryEditor.tsx";
import { SourceBadge } from "../agent/SourceBadge.tsx";
import { DeleteEntry } from "./DeleteEntry.tsx";
import { canUse, COPY_LABEL, copyPage, entryEntries, putInChat } from "./entryMenu.tsx";
import { NewFlowForm } from "./NewFlowForm.tsx";

const WORD = { agent: "agent", skill: "skill" } as const;
const close = () => usePlace.setState({ page: undefined });

/** The middle of Agents & flows: an agent or a skill to read, change or make, or a new flow's name. */
export function EntryPage({ root, page }: { root: string; page: Page }) {
  const lib = usePlaceLibrary((s) => s.lib);
  const error = usePlaceLibrary((s) => s.error);
  const engine = usePlaceLibrary((s) => s.engine);
  const several = useAssistants((s) => s.on.length > 1);
  const talking = useEngine();
  const running = useAgent((s) => s.running);
  const pins = usePlace((s) => s.pins);
  const key = draftKey(root, engine, page);
  const draft = usePlace((s) => s.drafts[key]);
  const [deleting, setDeleting] = useState(false);
  // a save closes its form too: the page stays then, unlike after Cancel
  const saved = useRef(false);
  if (page.kind === "flow")
    return (
      <Shell title="New flow" words="A name and where to save it. The flow editor opens next, empty.">
        <NewFlowForm onDone={close} />
      </Shell>
    );
  const items = placeItems(lib, undefined);
  const it = page.at === "new" ? undefined : items.find((x) => x.key === page.key);
  const form = draft ?? pageForm(page, items);
  if (!form)
    return (
      <div className="pv-fl pv-fl--empty">
        {error ? (
          <Alert status="error" title="Couldn't read the agents and skills">
            {error}
          </Alert>
        ) : !lib ? (
          <Spinner size="sm" />
        ) : (
          <EmptyState title={`This ${WORD[page.kind]} is gone`} description={several ? `${ENGINE_NAME[engine]} has none like it here. Pick another from the list.` : "Its file was removed or renamed. Pick another from the list."} />
        )}
      </div>
    );
  const editor = (
    <EntryEditor
      key={key}
      store={usePlaceLibrary}
      form={form}
      disabled={running}
      setForm={(f) => {
        setDraft(key, f);
        if (f) return;
        if (!saved.current) close();
        saved.current = false;
      }}
      onSaved={() => {
        saved.current = true;
        // unless another page was opened meanwhile
        const { page: now } = usePlace.getState();
        if (now && pageKey(now) === pageKey(page)) usePlace.setState({ page: savedPage(form) });
      }}
    />
  );
  if (page.at !== "entry" || !it?.entry)
    return (
      <Shell title={page.at === "copy" && it ? (it.kind === "skill" && it.source === "builtin" ? `Your own ${it.name}` : `Copy of ${it.name}`) : `New ${WORD[page.kind]}`} words={several ? `For ${ENGINE_NAME[engine]}` : undefined}>
        {editor}
      </Shell>
    );
  const e = it.entry;
  const own = e.source !== "builtin";
  const pinned = isPinned(pins, root, it);
  return (
    <Shell
      title={it.name}
      badge={<SourceBadge source={it.source} />}
      words={
        <>
          {several ? `${ENGINE_NAME[engine]}'s ${WORD[page.kind]}` : page.kind === "agent" ? "Agent" : "Skill"} · <span className="pv-fl__name">{own ? entryPath(e) : it.id}</span>
        </>
      }
      menu={() => entryEntries(root, it, running, () => setDeleting(true))}
      actions={
        <>
          <ActionIconButton label={pinned ? "Unpin" : "Pin to the top"} icon={pinned ? <IconPinOff /> : <IconPin />} size="xs" color="fg.subtle" onClick={() => togglePin(root, it)} />
          {own && <ActionIconButton label={`Delete ${it.name}`} icon={<IconTrash />} size="xs" color="fg.subtle" disabled={running} onClick={() => setDeleting(true)} />}
          <Button size="xs" variant="outline" disabled={running} onClick={() => copyPage(it)}>
            {COPY_LABEL(it)}
          </Button>
          {talking && canUse(e, engine) && (
            <Button size="xs" variant="outline" onClick={() => putInChat(page.kind === "skill" ? "skill" : "agent", e)}>
              Use in chat
            </Button>
          )}
        </>
      }
    >
      {deleting && <DeleteEntry root={root} it={it} onDone={(gone) => (setDeleting(false), gone && close())} />}
      {own ? (
        editor
      ) : (
        <div className="pv-lib__read">
          <p>{it.description}</p>
          <h2>{page.kind === "agent" ? "Prompt" : "Instructions"}</h2>
          <p className="pv-lib__text" tabIndex={0}>{form.prompt}</p>
        </div>
      )}
    </Shell>
  );
}

function Shell({ title, badge, words, actions, menu, children }: { title: string; badge?: React.ReactNode; words?: React.ReactNode; actions?: React.ReactNode; menu?: () => ReturnType<typeof entryEntries>; children: React.ReactNode }) {
  return (
    <div className="pv-fl" role="region" aria-label={title}>
      <header className="pv-fl__head" onContextMenu={menu && ((e) => openMenu(e, menu, title))}>
        <div className="pv-fl__title" {...(menu ? { tabIndex: 0, "data-menu": "" } : {})}>
          <h1>
            {title} {badge}
          </h1>
          {words && <p>{words}</p>}
        </div>
        {actions}
        <ActionIconButton label="Close this page" icon={<IconClose />} size="xs" color="fg.subtle" onClick={close} />
      </header>
      <div className="pv-lib__page">{children}</div>
    </div>
  );
}
