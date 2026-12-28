import { Box, Button, Checkbox, Flex, FormField, Input, SegmentedControl, Select, Text, Textarea, textPx } from "@pervidere/design-system";
import { ENGINE_NAME, type LibraryScope } from "@pervidere/schema";
import { useEffect, useState } from "react";
import { MODEL_CHOICES } from "../../lib/agent.ts";
import { type FormState, libraryFolder, libraryHint, LibraryError, type LibraryStore, NAME_RE, SCOPE_OPTIONS, startFrom, useLibrary } from "../../lib/agentLibrary.ts";
import { type EngineModel, loadModels, useAssistants } from "../../lib/assistants.ts";
import { ID_HINT, savedTitle, shownName } from "../../lib/shownName.ts";
import { NameFields } from "./NameFields.tsx";

const MODEL_OPTIONS = [{ value: "", label: "Default" }, ...MODEL_CHOICES.map((m) => ({ value: m, label: m[0]!.toUpperCase() + m.slice(1) }))];

const NONE: EngineModel[] = [];

/** The form of an agent or a skill: a page of Agents & flows, the flow editor's Edit role pane, the contracts skill (`onSaved` before it closes). `store`: whose list it is saved in. */
export function EntryEditor({ form, setForm, disabled, onSaved, store: useStore = useLibrary }: { form: FormState; setForm: (f: FormState | undefined) => void; disabled: boolean; onSaved?: (name: string) => void; store?: LibraryStore }) {
  const [nameError, setNameError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const agent = form.kind === "agent";
  const templates = useStore((s) => s.lib?.skillTemplates);
  const engine = useStore((s) => s.engine);
  const skills = useStore((s) => s.lib?.skills);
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
      await useStore.getState().save({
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
      <Flex className="pv-entry__foot" gap="2" justify="flex-end">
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
