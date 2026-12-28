import { ActionIconButton, Alert, Box, Button, Checkbox, Flex, FormField, Input, SegmentedControl, Select, Spinner, Switch, TagChip, Text, Textarea, textPx } from "@pervidere/design-system";
import { IconBack, IconCopy, IconEdit, IconPlus, IconTrash } from "@pervidere/design-system/icons";
import { type AgentDef, type AgentEngine, ENGINE_NAME, type LibraryScope, type SkillDef } from "@pervidere/schema";
import { useEffect, useState } from "react";
import { MODEL_CHOICES, useAgent } from "../../lib/agent.ts";
import { copiedText, entryPath, type FormState, formOf, libraryFolder, libraryHint, LibraryError, NAME_RE, SCOPE_OPTIONS, startFrom, useLibrary } from "../../lib/agentLibrary.ts";
import { type EngineModel, loadModels, useAssistants } from "../../lib/assistants.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups } from "../menus/menuParts.ts";
import { ID_HINT, savedTitle, shownName } from "../../lib/shownName.ts";
import { NameFields } from "./NameFields.tsx";
import { SourceBadge } from "./SourceBadge.tsx";
import { LoopList, NewLoopForm } from "./LoopList.tsx";
import type { MenuEntry } from "@pervidere/design-system";
import { openMenu } from "../../lib/menuHost.ts";

/*
 * Agents & skills (the assistant panel's header button; opens like History, with a back arrow): the
 * agents and skills the assistant in use reads, as the files it reads them from; the menu gives one to another assistant. Project and user entries can be
 * edited, moved between the two (Save in) and deleted; built-in ones duplicated. Skills have a switch (off: the
 * project's deny-list, sent as `skillsOff`) and Use (puts `/<name> ` in the composer).
 */

type Tab = "agents" | "skills" | "loops";

const MODEL_OPTIONS = [{ value: "", label: "Default" }, ...MODEL_CHOICES.map((m) => ({ value: m, label: m[0]!.toUpperCase() + m.slice(1) }))];

const NONE: EngineModel[] = [];

/** "Add to Codex": an entry given to another assistant that's on, in that one's own files. */
const copyEntries = (kind: "agent" | "skill", e: AgentDef | SkillDef, disabled: boolean): MenuEntry[] => {
  const { engine } = useLibrary.getState();
  if (e.source === "builtin") return [];
  const { source } = e;
  const give = (to: AgentEngine) => {
    const say = useExplorer.getState().notify;
    void useLibrary.getState().copyTo(kind, e.id ?? e.name, source, to).then((left) => say(copiedText(shownName(e), to, left)), (err: Error) => say(err.message));
  };
  return useAssistants.getState().on.filter((x) => x !== engine).map((to) => ({ type: "item", value: `to-${to}`, label: `Add to ${ENGINE_NAME[to]}`, disabled: disabled || !!e.invalid, onSelect: () => give(to) }));
};

export function Library() {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const lib = useLibrary((s) => s.lib);
  const loading = useLibrary((s) => s.loading);
  const error = useLibrary((s) => s.error);
  const engine = useLibrary((s) => s.engine);
  const running = useAgent((s) => s.running);
  const [form, setForm] = useState<FormState>();
  const [making, setMaking] = useState(false);
  // the tab is set by whoever opens the Library (showLibrary's tab): nothing is written to a store during render (N6)
  const tab: Tab = useAgent((s) => s.libraryTab);
  const setTab = (libraryTab: Tab) => useAgent.setState({ libraryTab });
  useEffect(() => {
    if (root) void useLibrary.getState().load(root, true);
  }, [root]);
  // another assistant's list: a form open for the one before isn't its
  const [of, setOf] = useState(engine);
  if (of !== engine) {
    setOf(engine);
    setForm(undefined);
  }

  const startNew = () => setForm({ kind: tab === "agents" ? "agent" : "skill", create: true, scope: "project", title: "", name: "", description: "", prompt: "", model: "", toolsText: "", locked: [] });
  const edit = (e: AgentDef | SkillDef, create: boolean) => setForm(formOf(e, create));

  return (
    <Flex direction="column" flex="1" minH="0" aria-label="Agents and skills" role="region">
      <Flex align="center" gap="2" px="3" py="2" borderBottomWidth="1px" borderColor="border.muted" flexShrink={0}>
        <ActionIconButton label={form || making ? "Back to the list" : "Back to the conversation"} icon={<IconBack />} size="2xs" color="fg.subtle" onClick={() => (form ? setForm(undefined) : making ? setMaking(false) : useAgent.getState().showLibrary(false))} />
        <Text fontWeight="medium" flex="1" truncate>
          {form ? (form.create ? `New ${form.kind}` : `Edit ${form.title || form.name}`) : making ? "New flow" : engine === "claude" ? "Agents & skills" : `${ENGINE_NAME[engine]}: agents & skills`}
        </Text>
        {!form && !making && (
          <>
            <SegmentedControl
              label="Show"
              value={tab}
              onValueChange={(v) => setTab(v as Tab)}
              options={[
                { value: "agents", label: "Agents" },
                { value: "skills", label: "Skills" },
                { value: "loops", label: "Flows" },
              ]}
            />
            <Button size="2xs" variant="outline" disabled={running && tab !== "loops"} onClick={() => (tab === "loops" ? setMaking(true) : startNew())}>
              <IconPlus size={12} /> {tab === "agents" ? "New agent" : tab === "skills" ? "New skill" : "New flow"}
            </Button>
          </>
        )}
      </Flex>
      <Box flex="1" minH="0" overflowY="auto">
        {form ? (
          <EntryEditor form={form} setForm={setForm} disabled={running} />
        ) : making ? (
          <NewLoopForm onDone={() => setMaking(false)} />
        ) : tab === "loops" ? (
          <LoopList />
        ) : error ? (
          <Box p="3">
            <Alert status="error" title="Couldn't read the agents and skills">
              <Text mb="2">{error}</Text>
              <Button size="xs" variant="outline" onClick={() => root && void useLibrary.getState().load(root, true)}>
                Try again
              </Button>
            </Alert>
          </Box>
        ) : !lib ? (
          <Flex justify="center" py="6">{loading && <Spinner size="sm" />}</Flex>
        ) : (
          <>
            {lib.truncated && (
              <Text px="4" pt="2" fontSize={textPx(11)} color="fg.subtle">
                Showing the first 200
              </Text>
            )}
            {tab === "agents" ? <AgentList agents={lib.agents} onEdit={edit} disabled={running} /> : <SkillList skills={lib.skills} onEdit={edit} disabled={running} />}
          </>
        )}
      </Box>
    </Flex>
  );
}

function Row({ name, id, description, source, invalid, children, confirm, menu }: { name: string; /** Its id, when it is called something else. */ id?: string; description: string; source: AgentDef["source"]; invalid?: string; children: React.ReactNode; confirm?: React.ReactNode; menu?: () => MenuEntry[] }) {
  return (
    <Box role="listitem" aria-label={name} onContextMenu={menu && !confirm ? (e) => openMenu(e, menu, name) : undefined} px="4" py="1.5" minH="44px" borderBottomWidth="1px" borderColor="border.muted" _last={{ borderBottomWidth: 0 }}>
      {confirm ?? (
        <Flex align="center" gap="2">
          <Box flex="1" minW="0">
            <Flex align="center" gap="2">
              <Text fontSize={textPx(13)} fontWeight="medium" truncate>
                {name}
              </Text>
              {id && (
                <Text fontFamily="mono" fontSize={textPx(11.5)} color="fg.subtle" truncate minW="0" title={id}>
                  {id}
                </Text>
              )}
              <SourceBadge source={source} />
              {invalid && (
                <Text as="span" fontSize={textPx(11)} color="diff.removed.fg" title={invalid} flexShrink={0}>
                  unusable name
                </Text>
              )}
            </Flex>
            <Text fontSize={textPx(11.5)} color="fg.muted" truncate title={invalid ?? description}>
              {invalid ?? (description || "No description")}
            </Text>
          </Box>
          {children}
        </Flex>
      )}
    </Box>
  );
}

/** `id`: the file (agents) or folder (skills) it was listed from, which is what goes. */
function DeleteConfirm({ kind, name, id, file, scope, onCancel }: { kind: "agent" | "skill"; name: string; id: string; file: string; scope: LibraryScope; onCancel: () => void }) {
  const [err, setErr] = useState<string>();
  return (
    <Box py="1">
      <Text mb="1.5">
        Delete {name}? This removes {file}.
      </Text>
      {err && (
        <Text mb="1.5" color="diff.removed.fg" fontSize={textPx(11.5)}>
          {err}
        </Text>
      )}
      <Flex gap="2" justify="flex-end">
        <Button size="2xs" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="2xs" colorPalette="red" onClick={() => void useLibrary.getState().remove(kind, id, scope).then(onCancel, (e: Error) => setErr(e.message))}>
          Delete
        </Button>
      </Flex>
    </Box>
  );
}

function AgentList({ agents, onEdit, disabled }: { agents: AgentDef[]; onEdit: (e: AgentDef, create: boolean) => void; disabled: boolean }) {
  const [deleting, setDeleting] = useState<string>();
  const own = agents.filter((a) => a.source !== "builtin");
  const engine = useLibrary((s) => s.engine);
  return (
    <Box role="list" aria-label="Agents">
      {agents.map((a) => (
        <Row
          key={`${a.source}:${a.id ?? a.name}`}
          menu={() =>
            groups(
              a.source !== "builtin" ? [{ type: "item", value: "edit", label: "Edit", icon: <IconEdit size={14} />, disabled, onSelect: () => onEdit(a, false) }] : [],
              [{ type: "item", value: "dup", label: "Duplicate", icon: <IconCopy size={14} />, disabled, onSelect: () => onEdit(a, true) }, ...copyEntries("agent", a, disabled)],
              [
                { type: "item", value: "copy-name", label: "Copy name", onSelect: () => copyText(shownName(a), "the name") },
                ...(a.title ? [{ type: "item" as const, value: "copy-id", label: "Copy ID", onSelect: () => copyText(a.name, "the ID") }] : []),
                ...(a.source !== "builtin" ? [{ type: "item" as const, value: "copy-path", label: "Copy file path", onSelect: () => copyText(entryPath(a), "the path") }] : []),
              ],
              a.source !== "builtin" ? [{ type: "item", value: "delete", label: "Delete…", icon: <IconTrash size={14} />, disabled, onSelect: () => setDeleting(`${a.source}:${a.id ?? a.name}`) }] : [],
            )
          }
          name={shownName(a)}
          id={a.title && a.name}
          description={a.description}
          source={a.source}
          invalid={a.invalid}
          confirm={a.source !== "builtin" && deleting === `${a.source}:${a.id ?? a.name}` ? <DeleteConfirm kind="agent" name={shownName(a)} id={a.id ?? a.name} file={entryPath(a)} scope={a.source} onCancel={() => setDeleting(undefined)} /> : undefined}>
          {a.source !== "builtin" ? (
            <>
              <ActionIconButton label={`Edit ${shownName(a)}`} icon={<IconEdit />} size="2xs" color="fg.subtle" disabled={disabled} onClick={() => onEdit(a, false)} />
              <ActionIconButton label={`Delete ${shownName(a)}`} icon={<IconTrash />} size="2xs" color="fg.subtle" disabled={disabled} onClick={() => setDeleting(`${a.source}:${a.id ?? a.name}`)} />
            </>
          ) : (
            <ActionIconButton label={`Duplicate ${shownName(a)}`} icon={<IconCopy />} size="2xs" color="fg.subtle" disabled={disabled} onClick={() => onEdit(a, true)} />
          )}
        </Row>
      ))}
      {!own.length && (
        <Text px="4" py="3" color="fg.muted" fontSize={textPx(12)}>
          No agents of your own yet. New agent saves one in this project's {libraryFolder(engine, "agent", "project")} or in your {libraryFolder(engine, "agent", "user")}.
        </Text>
      )}
    </Box>
  );
}

function SkillList({ skills, onEdit, disabled }: { skills: SkillDef[]; onEdit: (e: SkillDef, create: boolean) => void; disabled: boolean }) {
  const [deleting, setDeleting] = useState<string>();
  const off = useAgent((s) => s.skillsOff);
  const engine = useLibrary((s) => s.engine);
  return (
    <Box role="list" aria-label="Skills">
      {skills.map((sk) => {
        const key = `${sk.source}:${sk.id ?? sk.name}`;
        const { source } = sk;
        return (
          <Row
            key={key}
            menu={() =>
              groups(
                [
                  { type: "item", value: "use", label: "Use", disabled: !!sk.invalid, onSelect: () => useAgent.getState().insertText(`/${sk.name} `) },
                  { type: "item", value: "toggle", label: off.includes(sk.name) ? "Turn on" : "Turn off", disabled: !!sk.invalid, onSelect: () => useAgent.getState().setSkillOff(sk.name, !off.includes(sk.name)) },
                ],
                source === "builtin"
                  ? [{ type: "item", value: "own", label: "Replace with your own", icon: <IconEdit size={14} />, disabled, onSelect: () => onEdit(sk, true) }]
                  : [
                      { type: "item", value: "edit", label: "Edit", icon: <IconEdit size={14} />, disabled, onSelect: () => onEdit(sk, false) },
                      { type: "item", value: "dup", label: "Duplicate", icon: <IconCopy size={14} />, disabled, onSelect: () => onEdit(sk, true) },
                      ...copyEntries("skill", sk, disabled),
                    ],
                [
                  { type: "item", value: "copy-name", label: "Copy name", onSelect: () => copyText(shownName(sk), "the name") },
                  ...(sk.title ? [{ type: "item" as const, value: "copy-id", label: "Copy ID", onSelect: () => copyText(sk.name, "the ID") }] : []),
                  ...(source === "builtin" ? [] : [{ type: "item" as const, value: "copy-path", label: "Copy file path", onSelect: () => copyText(entryPath(sk), "the path") }]),
                ],
                source === "builtin" ? [] : [{ type: "item", value: "delete", label: "Delete…", icon: <IconTrash size={14} />, disabled, onSelect: () => setDeleting(key) }],
              )
            }
            name={shownName(sk)}
            id={sk.title && sk.name}
            description={sk.description}
            source={source}
            invalid={sk.invalid}
            confirm={source !== "builtin" && deleting === key ? <DeleteConfirm kind="skill" name={shownName(sk)} id={sk.id ?? sk.name} file={entryPath(sk)} scope={source} onCancel={() => setDeleting(undefined)} /> : undefined}
          >
            {/* a name the servers refuse can't be switched off (it would break every turn) or used */}
            <Switch size="xs" checked={!off.includes(sk.name)} disabled={!!sk.invalid} label={`Use skill ${shownName(sk)}`} onCheckedChange={(on) => useAgent.getState().setSkillOff(sk.name, !on)} />
            <Button size="2xs" variant="ghost" disabled={!!sk.invalid} onClick={() => useAgent.getState().insertText(`/${sk.name} `)} aria-label={`Use ${shownName(sk)}`}>
              Use
            </Button>
            {source === "builtin" ? (
              <ActionIconButton label={`Replace ${shownName(sk)} with your own`} icon={<IconEdit />} size="2xs" color="fg.subtle" disabled={disabled} onClick={() => onEdit(sk, true)} />
            ) : (
              <>
                <ActionIconButton label={`Edit ${shownName(sk)}`} icon={<IconEdit />} size="2xs" color="fg.subtle" disabled={disabled} onClick={() => onEdit(sk, false)} />
                <ActionIconButton label={`Delete ${shownName(sk)}`} icon={<IconTrash />} size="2xs" color="fg.subtle" disabled={disabled} onClick={() => setDeleting(key)} />
              </>
            )}
          </Row>
        );
      })}
      {!skills.some((s) => s.source !== "builtin") && (
        <Text px="4" py="3" color="fg.muted" fontSize={textPx(12)}>
          No skills of your own yet. New skill saves one in this project's {libraryFolder(engine, "skill", "project")} or in your {libraryFolder(engine, "skill", "user")}.
        </Text>
      )}
    </Box>
  );
}

/** The Library's agent / skill form; also the loop editor's Edit role pane (`onSaved` before it closes). */
export function EntryEditor({ form, setForm, disabled, onSaved }: { form: FormState; setForm: (f: FormState | undefined) => void; disabled: boolean; onSaved?: (name: string) => void }) {
  const [nameError, setNameError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const agent = form.kind === "agent";
  const templates = useLibrary((s) => s.lib?.skillTemplates);
  const engine = useLibrary((s) => s.engine);
  const skills = useLibrary((s) => s.lib?.skills);
  const called = new Map((skills ?? []).map((s) => [s.name, shownName(s)]));
  const has = new Set((skills ?? []).filter((s) => !s.invalid).map((s) => s.name));
  const skillNames = [...new Set([...has, ...(form.skills ?? [])])];
  const known = useAssistants((s) => s.models[engine]?.list) ?? NONE;
  useEffect(() => {
    if (agent) void loadModels(engine);
  }, [agent, engine]);
  const models = engine === "claude" ? MODEL_OPTIONS : [{ value: "", label: "Default" }, ...known.map((m) => ({ value: m.id, label: m.label })), ...(form.model && !known.some((m) => m.id === form.model) ? [{ value: form.model, label: form.model }] : [])];
  const [from, setFrom] = useState("");
  const set = (patch: Partial<FormState>) => setForm({ ...form, ...patch });
  const save = async () => {
    // an edit keeps the file's name (read-only); only a new entry's must be one the app can write
    if (form.create && !NAME_RE.test(form.name)) return setNameError(form.name ? ID_HINT : "Write an ID: lowercase letters, digits and dashes.");
    setNameError(undefined);
    setSaveError(undefined);
    setSaving(true);
    try {
      const tools = form.toolsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      await useLibrary.getState().save({
        kind: form.kind,
        create: form.create,
        scope: form.scope ?? "project",
        ...(form.from && !form.create ? { from: form.from } : {}),
        ...(form.id !== undefined ? { id: form.id } : {}),
        name: form.name,
        title: savedTitle(form.title, form.name),
        description: form.description,
        prompt: form.prompt,
        ...(agent ? { model: form.locked.includes("model") ? undefined : form.model, ...(engine === "codex" ? { readOnly: !!form.readOnly } : form.locked.includes("tools") ? {} : { tools }), ...(form.locked.includes("skills") ? {} : { skills: form.skills ?? [] }) } : {}),
      });
      onSaved?.(form.name);
      setForm(undefined);
    } catch (e) {
      const status = e instanceof LibraryError ? e.status : 0;
      if (status === 409) setNameError(`${form.kind === "agent" ? "An agent" : "A skill"} with the ID ${form.name} already exists ${form.scope === "user" ? `in your ${libraryFolder(engine, form.kind, "user")}` : "in this project"}.`);
      else if (status === 404) setSaveError(`This ${form.kind} no longer exists.`);
      else setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const scope: LibraryScope = form.scope ?? "project";
  const moving = !form.create && !!form.from && form.from !== scope;
  const lockedModel = form.locked.includes("model");
  const lockedTools = form.locked.includes("tools");
  return (
    <Flex
      as="form"
      direction="column"
      gap="3"
      px="4"
      py="3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {!agent && form.create && !!templates?.length && (
        <FormField label="Start from" hint="Fills in the fields below. What you typed yourself stays, and nothing is saved until you press Save.">
          <Select
            size="sm"
            label="Start from"
            value={from}
            onValueChange={(v) => {
              setForm(startFrom(form, templates.find((t) => t.name === v), templates.find((t) => t.name === from)));
              setFrom(v);
            }}
            options={[{ value: "", label: "Empty" }, ...templates.map((t) => ({ value: t.name, label: t.label }))]}
          />
        </FormField>
      )}
      <NameFields value={form} create={form.create} idError={nameError} onChange={({ title, name, ownId }) => (setNameError(undefined), set({ title, name, ownId }))} />
      <FormField label="Save in" hint={moving ? `Save moves it from ${libraryFolder(engine, form.kind, form.from)} to ${libraryFolder(engine, form.kind, scope)}.` : libraryHint(engine, form.kind, scope)}>
        <Flex>
          <SegmentedControl label="Save in" value={scope} onValueChange={(v) => set({ scope: v as LibraryScope })} options={SCOPE_OPTIONS} />
        </Flex>
      </FormField>
      <FormField label="Description" required={engine !== "claude"} hint={engine === "claude" ? undefined : `${ENGINE_NAME[engine]} leaves out one that doesn't say what it's for.`}>
        <Input size="sm" value={form.description} onChange={(e) => set({ description: e.target.value.replace(/[\r\n]+/g, " ") })} />
      </FormField>
      {agent && (
        <FormField label="Model" locked={lockedModel}>
          {lockedModel ? <Input size="sm" fontFamily="mono" value={form.model ?? ""} readOnly /> : <Select size="sm" label="Model" value={form.model ?? ""} onValueChange={(v) => set({ model: v })} options={models} />}
        </FormField>
      )}
      {agent && engine === "codex" && (
        <FormField label="Access" locked={form.locked.includes("access")} hint={form.locked.includes("access") ? "Set in the file (sandbox_mode)." : "Read only: it can't change files, whatever the mode."}>
          <Flex>
            <SegmentedControl
              label="Access"
              value={form.readOnly ? "read" : "mode"}
              onValueChange={(v) => !form.locked.includes("access") && set({ readOnly: v === "read" })}
              options={[
                { value: "mode", label: "As the mode says" },
                { value: "read", label: "Read only" },
              ]}
            />
          </Flex>
        </FormField>
      )}
      {agent && engine !== "codex" && (
        <FormField label="Tools" locked={lockedTools} hint={`Comma-separated, e.g. ${engine === "gemini" ? "read_file, grep_search" : "Read, Grep"}. Empty: all tools.`}>
          <Input size="sm" fontFamily="mono" value={form.toolsText} readOnly={lockedTools} onChange={(e) => set({ toolsText: e.target.value })} />
        </FormField>
      )}
      {/* not a FormField: that is one control's, and every box in it would answer to the same label */}
      {agent && (
        <Box role="group" aria-label="Skills">
          <Text mb="1.5" fontSize={textPx(12)} fontWeight="medium" color="fg.muted">
            Skills
          </Text>
          <Flex direction="column" gap="1" maxH="180px" overflowY="auto">
            {skillNames.map((n) => (
              <Checkbox key={n} size="sm" disabled={form.locked.includes("skills")} checked={!!form.skills?.includes(n)} onCheckedChange={(on) => set({ skills: on ? [...(form.skills ?? []), n] : (form.skills ?? []).filter((x) => x !== n) })}>
                {has.has(n) ? called.get(n) : `${n} (missing)`}
              </Checkbox>
            ))}
          </Flex>
          <Text mt="1.5" fontSize={textPx(11.5)} color="fg.muted">
            {form.locked.includes("skills") ? "Set in the file." : "It uses them whenever its work calls for them."}
          </Text>
        </Box>
      )}
      <FormField label={agent ? "Prompt" : "Instructions"}>
        <Textarea size="sm" rows={10} value={form.prompt} onChange={(e) => set({ prompt: e.target.value })} />
      </FormField>
      {saveError && (
        <Text color="diff.removed.fg" fontSize={textPx(12)} role="alert">
          {saveError}
        </Text>
      )}
      <Flex gap="2" justify="flex-end">
        <Button size="xs" variant="outline" onClick={() => setForm(undefined)}>
          Cancel
        </Button>
        <Button size="xs" colorPalette="accent" type="submit" loading={saving} disabled={disabled}>
          Save
        </Button>
      </Flex>
    </Flex>
  );
}
