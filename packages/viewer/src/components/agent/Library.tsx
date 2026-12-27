import { ActionIconButton, Alert, Box, Button, Flex, FormField, Input, SegmentedControl, Select, Spinner, Switch, TagChip, Text, Textarea, textPx } from "@pervidere/design-system";
import { IconBack, IconCopy, IconEdit, IconPlus, IconTrash } from "@pervidere/design-system/icons";
import type { AgentDef, LibraryScope, SkillDef } from "@pervidere/schema";
import { useEffect, useState } from "react";
import { MODEL_CHOICES, useAgent } from "../../lib/agent.ts";
import { type FormState, formOf, LibraryError, NAME_RE, SCOPE_HINT, SCOPE_OPTIONS, scopeFolder, startFrom, useLibrary } from "../../lib/agentLibrary.ts";
import { useExplorer } from "../../store.ts";
import { LoopList, NewLoopForm } from "./LoopList.tsx";
import type { MenuEntry } from "@pervidere/design-system";
import { copyText, groups } from "../menus/elementMenu.tsx";
import { openMenu } from "../../lib/menuHost.ts";

/*
 * Agents & skills (the Claude panel's header button; opens like History, with a back arrow): the
 * agents and skills Claude Code reads, as the files it reads them from. Project and user entries can be
 * edited, moved between the two (Save in) and deleted; built-in ones duplicated. Skills have a switch (off: the
 * project's deny-list, sent as `skillsOff`) and Use (puts `/<name> ` in the composer).
 */

type Tab = "agents" | "skills" | "loops";
const SOURCE_COLOR: Record<string, string> = { builtin: "kind.module.fg", project: "accent.fg", user: "kind.hook.fg" };
const SOURCE_LABEL: Record<string, string> = { builtin: "built-in", project: "project", user: "user" };

const MODEL_OPTIONS = [{ value: "", label: "Default" }, ...MODEL_CHOICES.map((m) => ({ value: m, label: m[0]!.toUpperCase() + m.slice(1) }))];

export function Library() {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const lib = useLibrary((s) => s.lib);
  const loading = useLibrary((s) => s.loading);
  const error = useLibrary((s) => s.error);
  const running = useAgent((s) => s.running);
  const [form, setForm] = useState<FormState>();
  const [making, setMaking] = useState(false);
  // the tab is set by whoever opens the Library (showLibrary's tab): nothing is written to a store during render (N6)
  const tab: Tab = useAgent((s) => s.libraryTab);
  const setTab = (libraryTab: Tab) => useAgent.setState({ libraryTab });
  useEffect(() => {
    if (root) void useLibrary.getState().load(root, true);
  }, [root]);

  const startNew = () => setForm({ kind: tab === "agents" ? "agent" : "skill", create: true, scope: "project", name: "", description: "", prompt: "", model: "", toolsText: "", locked: [] });
  const edit = (e: AgentDef | SkillDef, create: boolean) => setForm(formOf(e, create));

  return (
    <Flex direction="column" flex="1" minH="0" aria-label="Agents and skills" role="region">
      <Flex align="center" gap="2" px="3" py="2" borderBottomWidth="1px" borderColor="border.muted" flexShrink={0}>
        <ActionIconButton label={form || making ? "Back to the list" : "Back to the conversation"} icon={<IconBack />} size="2xs" color="fg.subtle" onClick={() => (form ? setForm(undefined) : making ? setMaking(false) : useAgent.getState().showLibrary(false))} />
        <Text fontWeight="medium" flex="1" truncate>
          {form ? (form.create ? `New ${form.kind}` : `Edit ${form.name}`) : making ? "New flow" : "Agents & skills"}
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

function Row({ name, description, source, invalid, children, confirm, menu }: { name: string; description: string; source: string; invalid?: string; children: React.ReactNode; confirm?: React.ReactNode; menu?: () => MenuEntry[] }) {
  return (
    <Box role="listitem" aria-label={name} onContextMenu={menu && !confirm ? (e) => openMenu(e, menu, name) : undefined} px="4" py="1.5" minH="44px" borderBottomWidth="1px" borderColor="border.muted" _last={{ borderBottomWidth: 0 }}>
      {confirm ?? (
        <Flex align="center" gap="2">
          <Box flex="1" minW="0">
            <Flex align="center" gap="2">
              <Text fontFamily="mono" fontSize={textPx(12)} truncate>
                {name}
              </Text>
              <TagChip color={SOURCE_COLOR[source] ?? "fg.muted"}>{SOURCE_LABEL[source] ?? source}</TagChip>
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
function DeleteConfirm({ kind, name, id, scope, onCancel }: { kind: "agent" | "skill"; name: string; id: string; scope: LibraryScope; onCancel: () => void }) {
  const [err, setErr] = useState<string>();
  const file = `${scopeFolder(scope)}/${kind === "agent" ? `agents/${id}.md` : `skills/${id}/SKILL.md`}`;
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
  return (
    <Box role="list" aria-label="Agents">
      {agents.map((a) => (
        <Row
          key={`${a.source}:${a.id ?? a.name}`}
          menu={() =>
            groups(
              a.source !== "builtin" ? [{ type: "item", value: "edit", label: "Edit", icon: <IconEdit size={14} />, disabled, onSelect: () => onEdit(a, false) }] : [],
              [{ type: "item", value: "dup", label: "Duplicate", icon: <IconCopy size={14} />, disabled, onSelect: () => onEdit(a, true) }],
              [
                { type: "item", value: "copy-name", label: "Copy name", onSelect: () => copyText(a.name, "the name") },
                ...(a.source !== "builtin" ? [{ type: "item" as const, value: "copy-path", label: "Copy file path", onSelect: () => copyText(`${scopeFolder(a.source as LibraryScope)}/agents/${a.id ?? a.name}.md`, "the path") }] : []),
              ],
              a.source !== "builtin" ? [{ type: "item", value: "delete", label: "Delete…", icon: <IconTrash size={14} />, disabled, onSelect: () => setDeleting(`${a.source}:${a.id ?? a.name}`) }] : [],
            )
          }
          name={a.name}
          description={a.description}
          source={a.source}
          invalid={a.invalid}
          confirm={a.source !== "builtin" && deleting === `${a.source}:${a.id ?? a.name}` ? <DeleteConfirm kind="agent" name={a.name} id={a.id ?? a.name} scope={a.source} onCancel={() => setDeleting(undefined)} /> : undefined}>
          {a.source !== "builtin" ? (
            <>
              <ActionIconButton label={`Edit ${a.name}`} icon={<IconEdit />} size="2xs" color="fg.subtle" disabled={disabled} onClick={() => onEdit(a, false)} />
              <ActionIconButton label={`Delete ${a.name}`} icon={<IconTrash />} size="2xs" color="fg.subtle" disabled={disabled} onClick={() => setDeleting(`${a.source}:${a.id ?? a.name}`)} />
            </>
          ) : (
            <ActionIconButton label={`Duplicate ${a.name}`} icon={<IconCopy />} size="2xs" color="fg.subtle" disabled={disabled} onClick={() => onEdit(a, true)} />
          )}
        </Row>
      ))}
      {!own.length && (
        <Text px="4" py="3" color="fg.muted" fontSize={textPx(12)}>
          No agents of your own yet. New agent saves one in this project's .claude/agents or in your ~/.claude/agents.
        </Text>
      )}
    </Box>
  );
}

function SkillList({ skills, onEdit, disabled }: { skills: SkillDef[]; onEdit: (e: SkillDef, create: boolean) => void; disabled: boolean }) {
  const [deleting, setDeleting] = useState<string>();
  const off = useAgent((s) => s.skillsOff);
  return (
    <Box role="list" aria-label="Skills">
      {skills.map((sk) => (
        <Row
          key={`${sk.source}:${sk.id ?? sk.name}`}
          menu={() =>
            groups(
              [
                { type: "item", value: "use", label: "Use", disabled: !!sk.invalid, onSelect: () => useAgent.getState().insertText(`/${sk.name} `) },
                { type: "item", value: "toggle", label: off.includes(sk.name) ? "Turn on" : "Turn off", disabled: !!sk.invalid, onSelect: () => useAgent.getState().setSkillOff(sk.name, !off.includes(sk.name)) },
              ],
              [
                { type: "item", value: "edit", label: "Edit", icon: <IconEdit size={14} />, disabled, onSelect: () => onEdit(sk, false) },
                { type: "item", value: "dup", label: "Duplicate", icon: <IconCopy size={14} />, disabled, onSelect: () => onEdit(sk, true) },
              ],
              [
                { type: "item", value: "copy-name", label: "Copy name", onSelect: () => copyText(sk.name, "the name") },
                { type: "item", value: "copy-path", label: "Copy file path", onSelect: () => copyText(`${scopeFolder(sk.source)}/skills/${sk.id ?? sk.name}/SKILL.md`, "the path") },
              ],
              [{ type: "item", value: "delete", label: "Delete…", icon: <IconTrash size={14} />, disabled, onSelect: () => setDeleting(`${sk.source}:${sk.id ?? sk.name}`) }],
            )
          }
          name={sk.name}
          description={sk.description}
          source={sk.source}
          invalid={sk.invalid}
          confirm={deleting === `${sk.source}:${sk.id ?? sk.name}` ? <DeleteConfirm kind="skill" name={sk.name} id={sk.id ?? sk.name} scope={sk.source} onCancel={() => setDeleting(undefined)} /> : undefined}>
          {/* a name the servers refuse can't be switched off (it would break every turn) or used */}
          <Switch size="xs" checked={!off.includes(sk.name)} disabled={!!sk.invalid} label={`Use skill ${sk.name}`} onCheckedChange={(on) => useAgent.getState().setSkillOff(sk.name, !on)} />
          <Button size="2xs" variant="ghost" disabled={!!sk.invalid} onClick={() => useAgent.getState().insertText(`/${sk.name} `)} aria-label={`Use ${sk.name}`}>
            Use
          </Button>
          <ActionIconButton label={`Edit ${sk.name}`} icon={<IconEdit />} size="2xs" color="fg.subtle" disabled={disabled} onClick={() => onEdit(sk, false)} />
          <ActionIconButton label={`Delete ${sk.name}`} icon={<IconTrash />} size="2xs" color="fg.subtle" disabled={disabled} onClick={() => setDeleting(`${sk.source}:${sk.id ?? sk.name}`)} />
        </Row>
      ))}
      {!skills.length && (
        <Text px="4" py="3" color="fg.muted" fontSize={textPx(12)}>
          No skills yet. New skill saves one in this project's .claude/skills or in your ~/.claude/skills.
        </Text>
      )}
    </Box>
  );
}

const NAME_HINT = "Lowercase letters, digits and dashes, starting with a letter or digit.";

/** The Library's agent / skill form; also the loop editor's Edit role pane (`onSaved` before it closes). */
export function EntryEditor({ form, setForm, disabled, onSaved }: { form: FormState; setForm: (f: FormState | undefined) => void; disabled: boolean; onSaved?: (name: string) => void }) {
  const [nameError, setNameError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const agent = form.kind === "agent";
  const templates = useLibrary((s) => s.lib?.skillTemplates);
  const [from, setFrom] = useState("");
  const set = (patch: Partial<FormState>) => setForm({ ...form, ...patch });
  const save = async () => {
    // an edit keeps the file's name (read-only); only a new entry's must be one the app can write
    if (form.create && !NAME_RE.test(form.name)) return setNameError(NAME_HINT);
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
        description: form.description,
        prompt: form.prompt,
        ...(agent ? { model: form.locked.includes("model") ? undefined : form.model, ...(form.locked.includes("tools") ? {} : { tools }) } : {}),
      });
      onSaved?.(form.name);
      setForm(undefined);
    } catch (e) {
      const status = e instanceof LibraryError ? e.status : 0;
      if (status === 409) setNameError(`An ${form.kind} named ${form.name} already exists ${form.scope === "user" ? "in your ~/.claude" : "in this project"}.`);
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
      <FormField label="Name" required error={nameError} hint={form.create ? NAME_HINT : undefined} readOnly={!form.create}>
        <Input size="sm" fontFamily="mono" value={form.name} readOnly={!form.create} onChange={(e) => set({ name: e.target.value.trim() })} />
      </FormField>
      <FormField label="Save in" hint={moving ? `Save moves it from ${scopeFolder(form.from)} to ${scopeFolder(scope)}.` : SCOPE_HINT[scope]}>
        <Flex>
          <SegmentedControl label="Save in" value={scope} onValueChange={(v) => set({ scope: v as LibraryScope })} options={SCOPE_OPTIONS} />
        </Flex>
      </FormField>
      <FormField label="Description">
        <Input size="sm" value={form.description} onChange={(e) => set({ description: e.target.value.replace(/[\r\n]+/g, " ") })} />
      </FormField>
      {agent && (
        <FormField label="Model" locked={lockedModel}>
          {lockedModel ? <Input size="sm" fontFamily="mono" value={form.model ?? ""} readOnly /> : <Select size="sm" label="Model" value={form.model ?? ""} onValueChange={(v) => set({ model: v })} options={MODEL_OPTIONS} />}
        </FormField>
      )}
      {agent && (
        <FormField label="Tools" locked={lockedTools} hint="Comma-separated, e.g. Read, Grep. Empty: all tools.">
          <Input size="sm" fontFamily="mono" value={form.toolsText} readOnly={lockedTools} onChange={(e) => set({ toolsText: e.target.value })} />
        </FormField>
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
