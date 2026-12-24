import { ActionIconButton, Alert, Box, Button, Flex, FormField, Input, SegmentedControl, TagChip, Text, textPx } from "@pervidere/design-system";
import { IconPlay, IconTrash } from "@pervidere/design-system/icons";
import type { LibraryScope } from "@pervidere/schema";
import { useEffect, useState } from "react";
import { NAME_RE, SCOPE_HINT, SCOPE_OPTIONS, scopeFolder } from "../../lib/agentLibrary.ts";
import { armLoop } from "../../lib/agentLoop.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { loopRowChips, newLoop } from "../../lib/loopGraph.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups } from "../menus/elementMenu.tsx";
import { openMenu } from "../../lib/menuHost.ts";

/*
 * The Library's Loops tab: the project's `.claude/loops/*.json` and the user's `~/.claude/loops`
 * (Open, Run, Delete) and New flow… (a name and where to save it). A new flow is empty: the user
 * designs it.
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
        <Alert status="error" title="Couldn't read the flows">
          {error}
        </Alert>
      </Box>
    );
  const remove = (name: string, scope: LibraryScope) =>
    useLoopFiles
      .getState()
      .remove(name, scope)
      .then(
        () => {
          if (root) useLoopEditor.getState().forget(root, name, scope);
          setDeleting(undefined);
        },
        (e: Error) => setErr(e.message),
      );
  return (
    <Box role="list" aria-label="Flows">
      {(loops ?? []).map((l) => {
        const scope = l.scope ?? "project";
        const id = `${scope}:${l.name}`;
        return (
        <Box
          key={id}
          role="listitem"
          aria-label={l.name}
          px="4"
          py="1.5"
          minH="44px"
          borderBottomWidth="1px"
          borderColor="border.muted"
          onContextMenu={(e) =>
            deleting !== id &&
            openMenu(
              e,
              () =>
                groups(
                  "graph" in l && root
                    ? [
                        { type: "item", value: "open", label: "Open in the flow editor", onSelect: () => useLoopEditor.getState().openLoop(root, l.graph, l.graph, scope) },
                        { type: "item", value: "run", label: "Run", icon: <IconPlay size={14} />, onSelect: () => void armLoop(root, l.graph, l.graph, scope) },
                      ]
                    : [],
                  [
                    { type: "item", value: "copy-name", label: "Copy name", onSelect: () => copyText(l.name, "the name") },
                    { type: "item", value: "copy-path", label: "Copy file path", onSelect: () => copyText(`${scopeFolder(scope)}/loops/${l.name}.json`, "the path") },
                  ],
                  [{ type: "item", value: "delete", label: "Delete…", icon: <IconTrash size={14} />, onSelect: () => (setErr(undefined), setDeleting(id)) }],
                ),
              l.name,
            )
          }
        >
          {deleting === id ? (
            <Box py="1">
              <Text mb="1.5">Delete {l.name}? This removes {scopeFolder(scope)}/loops/{l.name}.json.</Text>
              {err && (
                <Text mb="1.5" color="diff.removed.fg" fontSize={textPx(11.5)}>
                  {err}
                </Text>
              )}
              <Flex gap="2" justify="flex-end">
                <Button size="2xs" variant="outline" onClick={() => setDeleting(undefined)}>
                  Cancel
                </Button>
                <Button size="2xs" colorPalette="red" onClick={() => void remove(l.name, scope)}>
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
                  <TagChip color={scope === "user" ? "kind.hook.fg" : "accent.fg"}>{scope}</TagChip>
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
                  <Button size="xs" variant="ghost" onClick={() => useLoopEditor.getState().openLoop(root, l.graph, l.graph, scope)}>
                    Open
                  </Button>
                  <ActionIconButton label={`Run ${l.name}`} icon={<IconPlay />} size="2xs" color="fg.subtle" onClick={() => void armLoop(root, l.graph, l.graph, scope)} />
                  <ActionIconButton label={`Delete ${l.name}`} icon={<IconTrash />} size="2xs" color="fg.subtle" onClick={() => (setErr(undefined), setDeleting(id))} />
                </>
              )}
            </Flex>
          )}
        </Box>
        );
      })}
      {loops && !loops.length && <Text px="4" py="3" color="fg.muted" fontSize={textPx(12)}>No flows yet. New flow saves one in this project's .claude/loops or in your ~/.claude/loops.</Text>}
    </Box>
  );
}

const NAME_HINT = "Lowercase letters, digits and dashes, starting with a letter or digit.";

/** New flow…: a name and where to save it; the editor opens on an empty flow. */
export function NewLoopForm({ onDone }: { onDone: () => void }) {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const loops = useLoopFiles((s) => s.loops);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<LibraryScope>("project");
  const [nameError, setNameError] = useState<string>();
  const create = () => {
    if (!root) return;
    if (!NAME_RE.test(name)) return setNameError(NAME_HINT);
    if (loops?.some((l) => l.name === name && (l.scope ?? "project") === scope)) return setNameError(`A flow named ${name} already exists in ${scopeFolder(scope)}/loops`);
    useLoopEditor.getState().openLoop(root, newLoop(name), undefined, scope);
    onDone();
  };
  return (
    <Flex as="form" direction="column" gap="3" px="4" py="3" onSubmit={(e) => (e.preventDefault(), create())}>
      <FormField label="Name" required error={nameError} hint={NAME_HINT}>
        <Input size="sm" fontFamily="mono" value={name} onChange={(e) => (setName(e.target.value.trim()), setNameError(undefined))} />
      </FormField>
      <FormField label="Save in" hint={SCOPE_HINT[scope]}>
        <Flex>
          <SegmentedControl label="Save in" value={scope} onValueChange={(v) => (setScope(v as LibraryScope), setNameError(undefined))} options={SCOPE_OPTIONS} />
        </Flex>
      </FormField>
      <Flex gap="2" justify="flex-end">
        <Button size="xs" variant="outline" onClick={onDone}>Cancel</Button>
        <Button size="xs" colorPalette="accent" type="submit">Create</Button>
      </Flex>
    </Flex>
  );
}
