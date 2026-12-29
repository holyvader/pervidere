import { Button, Flex, FormField, SegmentedControl } from "@pervidere/design-system";
import type { LibraryScope } from "@pervidere/schema";
import { useEffect, useState } from "react";
import { NAME_RE, SCOPE_HINT, SCOPE_OPTIONS, scopeFolder } from "../../lib/agentLibrary.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { newLoop, repeatLoop } from "../../lib/loopGraph.ts";
import { useScripts } from "../../lib/scripts.ts";
import { ID_HINT, savedTitle } from "../../lib/shownName.ts";
import { useExplorer } from "../../store.ts";
import { type Naming, NameFields } from "../agent/NameFields.tsx";

/** The script a check starts with: the project's types, else its tests. */
const checkScript = (names: string[]) => ["typecheck", "test"].find((n) => names.includes(n)) ?? names[0] ?? "";
const FROM = [{ value: "empty", label: "Empty" }, { value: "check", label: "Fix until a check passes" }];

/** New flow…: a name, what it starts from and where to save it; the editor opens on it, not saved yet. */
export function NewFlowForm({ onDone }: { onDone: () => void }) {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const loops = useLoopFiles((s) => s.loops);
  const [naming, setNaming] = useState<Naming>({ title: "", name: "" });
  const { name } = naming;
  const [scope, setScope] = useState<LibraryScope>("project");
  const [from, setFrom] = useState("empty");
  const scripts = useScripts((s) => s.info?.scripts);
  useEffect(() => {
    if (root) void useScripts.getState().load(root);
  }, [root]);
  const [nameError, setNameError] = useState<string>();
  const create = () => {
    if (!root) return;
    if (!NAME_RE.test(name)) return setNameError(name ? ID_HINT : "Write an ID: lowercase letters, digits and dashes.");
    if (loops?.some((l) => l.name === name && (l.scope ?? "project") === scope)) return setNameError(`A flow with the ID ${name} already exists in ${scopeFolder(scope)}/loops`);
    useLoopEditor.getState().openLoop(root, from === "check" ? repeatLoop(name, { script: checkScript(Object.keys(scripts ?? {})) }, savedTitle(naming.title, name)) : newLoop(name, savedTitle(naming.title, name)), undefined, scope);
    onDone();
  };
  return (
    <Flex as="form" direction="column" gap="3" px="4" py="3" onSubmit={(e) => (e.preventDefault(), create())}>
      <NameFields value={naming} create idError={nameError} onChange={(v) => (setNaming(v), setNameError(undefined))} />
      <FormField label="Start from" hint={from === "check" ? "An assistant works on your message, a script says whether it is done, and it goes back while it isn't. Change any step in the editor" : "You draw the steps yourself"}>
        <Flex>
          <SegmentedControl label="Start from" value={from} onValueChange={setFrom} options={FROM} />
        </Flex>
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
