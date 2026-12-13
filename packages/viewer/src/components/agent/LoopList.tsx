import { ActionIconButton, Alert, Box, Button, Checkbox, Flex, FormField, Input, Select, TagChip, Text, textPx } from "@rae/design-system";
import { IconPlay, IconTrash } from "@rae/design-system/icons";
import { useEffect, useState } from "react";
import { NAME_RE, useLibrary } from "../../lib/agentLibrary.ts";
import { armLoop, usableAgents } from "../../lib/agentLoop.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { loopRowChips } from "../../lib/loopGraph.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { createRoles, missingRoles, TEMPLATES, type TemplateId } from "../../lib/loopTemplates.ts";
import { useScripts } from "../../lib/scripts.ts";
import { useExplorer } from "../../store.ts";

/*
 * The Library's Loops tab: the project's `.claude/loops/*.json` (Open, Run, Delete) and New loop…
 * (a name, a template, and consent for the template's missing roles).
 */

export function LoopList() {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const loops = useLoopFiles((s) => s.loops);
  const error = useLoopFiles((s) => s.error);
  const [deleting, setDeleting] = useState<string>();
  const [err, setErr] = useState<string>();
  useEffect(() => {
    if (root) void useLoopFiles.getState().load(root, true);
  }, [root]);
  if (error)
    return (
      <Box p="3">
        <Alert status="error" title="Couldn't read the loops">
          {error}
        </Alert>
      </Box>
    );
  const remove = (name: string) =>
    useLoopFiles
      .getState()
      .remove(name)
      .then(
        () => {
          if (root) useLoopEditor.getState().forget(root, name);
          setDeleting(undefined);
        },
        (e: Error) => setErr(e.message),
      );
  return (
    <Box role="list" aria-label="Loops">
      {(loops ?? []).map((l) => (
        <Box key={l.name} role="listitem" aria-label={l.name} px="4" py="1.5" minH="44px" borderBottomWidth="1px" borderColor="border.muted">
          {deleting === l.name ? (
            <Box py="1">
              <Text mb="1.5">Delete {l.name}? This removes .claude/loops/{l.name}.json.</Text>
              {err && (
                <Text mb="1.5" color="diff.removed.fg" fontSize={textPx(11.5)}>
                  {err}
                </Text>
              )}
              <Flex gap="2" justify="flex-end">
                <Button size="2xs" variant="outline" onClick={() => setDeleting(undefined)}>
                  Cancel
                </Button>
                <Button size="2xs" colorPalette="red" onClick={() => void remove(l.name)}>
                  Delete
                </Button>
              </Flex>
            </Box>
          ) : (
            <Flex align="center" gap="2">
              <Box flex="1" minW="0">
                <Flex align="center" gap="2">
                  <Text fontFamily="mono" fontSize={textPx(12)} truncate>
                    {l.name}
                  </Text>
                  {"graph" in l &&
                    loopRowChips(l.graph, l.steps).map((c) => (
                      <TagChip key={c} color="fg.muted">
                        {c}
                      </TagChip>
                    ))}
                </Flex>
                <Text fontSize={textPx(11.5)} color={"invalid" in l ? "diff.removed.fg" : "fg.muted"} truncate>
                  {"invalid" in l ? `Can't read this file: ${l.invalid}` : l.graph.description || "No description"}
                </Text>
              </Box>
              {"graph" in l && root && (
                <>
                  <Button size="xs" variant="ghost" onClick={() => useLoopEditor.getState().openLoop(root, l.graph, l.graph)}>
                    Open
                  </Button>
                  <ActionIconButton label={`Run ${l.name}`} icon={<IconPlay />} size="2xs" color="fg.subtle" onClick={() => void armLoop(root, l.graph, l.graph)} />
                  <ActionIconButton label={`Delete ${l.name}`} icon={<IconTrash />} size="2xs" color="fg.subtle" onClick={() => (setErr(undefined), setDeleting(l.name))} />
                </>
              )}
            </Flex>
          )}
        </Box>
      ))}
      {loops && !loops.length && <Text px="4" py="3" color="fg.muted" fontSize={textPx(12)}>No loops yet. New loop saves one in .claude/loops.</Text>}
    </Box>
  );
}

const NAME_HINT = "Lowercase letters, digits and dashes, starting with a letter or digit.";

/** New loop…: a name, Start from, and (for a template) consent to create its missing roles. */
export function NewLoopForm({ onDone }: { onDone: () => void }) {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const lib = useLibrary((s) => s.lib);
  const scripts = useScripts((s) => s.info?.scripts);
  const loops = useLoopFiles((s) => s.loops);
  const [name, setName] = useState("");
  const [from, setFrom] = useState<TemplateId>("empty");
  const [consent, setConsent] = useState(true);
  const [nameError, setNameError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // the roles on disk now decide which ones are missing, not a list read earlier
  useEffect(() => {
    if (root) void useLibrary.getState().load(root, true);
  }, [root]);
  const template = TEMPLATES.find((t) => t.id === from)!;
  const preview = template.make(name || "x", Object.keys(scripts ?? {}));
  const missing = missingRoles(preview, (lib?.agents ?? []).filter((a) => !a.invalid).map((a) => a.name));
  const create = async () => {
    if (!root) return;
    if (!NAME_RE.test(name)) return setNameError(NAME_HINT);
    if (loops?.some((l) => l.name === name)) return setNameError(`A loop named ${name} already exists`);
    setBusy(true);
    const graph = template.make(name, Object.keys(useScripts.getState().info?.scripts ?? {}));
    // read the roles again: what to create is decided by the files there now (A27)
    if (consent) await useLibrary.getState().load(root, true);
    const need = consent ? missingRoles(graph, usableAgents()) : [];
    let failed: { name: string; message: string }[] = [];
    if (need.length) failed = await createRoles(need, { save: (f) => useLibrary.getState().save(f), reload: async () => (await useLibrary.getState().load(root, true), usableAgents()) });
    setBusy(false);
    useLoopEditor.getState().openLoop(root, graph);
    if (failed.length) useLoopEditor.setState({ roleErrors: failed });
    onDone();
  };
  return (
    <Flex as="form" direction="column" gap="3" px="4" py="3" onSubmit={(e) => (e.preventDefault(), void create())}>
      <FormField label="Name" required error={nameError} hint={NAME_HINT}>
        <Input size="sm" fontFamily="mono" value={name} onChange={(e) => (setName(e.target.value.trim()), setNameError(undefined))} />
      </FormField>
      <FormField label="Start from" hint={template.summary}>
        <Select size="sm" label="Start from" value={from} onValueChange={(v) => setFrom(v as TemplateId)} options={TEMPLATES.map((t) => ({ value: t.id, label: t.label }))} />
      </FormField>
      {missing.length > 0 && (
        <Box>
          <Checkbox checked={consent} onCheckedChange={setConsent}>Create these roles in .claude/agents: {missing.join(", ")}</Checkbox>
          <Text fontSize={textPx(11.5)} color="fg.muted" mt="1">A role that already exists is kept as it is.</Text>
        </Box>
      )}
      <Flex gap="2" justify="flex-end">
        <Button size="xs" variant="outline" onClick={onDone}>Cancel</Button>
        <Button size="xs" colorPalette="accent" type="submit" loading={busy}>Create</Button>
      </Flex>
    </Flex>
  );
}
