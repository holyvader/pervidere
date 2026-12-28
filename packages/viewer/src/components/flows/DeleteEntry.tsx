import { Button, Flex, Text } from "@pervidere/design-system";
import { useState } from "react";
import { entryPath, usePlaceLibrary } from "../../lib/agentLibrary.ts";
import { draftKey, type PlaceItem, setDraft } from "../../lib/libraryPlace.ts";

/** Asks before an agent's or a skill's file goes, where Delete was pressed. */
export function DeleteEntry({ root, it, onDone }: { root: string; it: PlaceItem; onDone: (gone: boolean) => void }) {
  const [err, setErr] = useState<string>();
  const e = it.entry!;
  const kind = it.kind === "skill" ? "skill" : "agent";
  const remove = () => {
    const { engine, remove: del } = usePlaceLibrary.getState();
    void del(kind, e.id ?? e.name, e.source === "user" ? "user" : "project").then(
      () => {
        setDraft(draftKey(root, engine, { kind, at: "entry", key: it.key }), undefined);
        onDone(true);
      },
      (x: Error) => setErr(x.message),
    );
  };
  return (
    <div className="pv-lib__delete">
      <Text mb="1.5">
        Delete {it.name}? This removes {entryPath(e)}.
      </Text>
      {err && (
        <Text mb="1.5" color="diff.removed.fg" role="alert">
          {err}
        </Text>
      )}
      <Flex gap="2" justify="flex-end">
        <Button size="2xs" variant="outline" onClick={() => onDone(false)}>
          Cancel
        </Button>
        <Button size="2xs" colorPalette="red" onClick={remove}>
          Delete
        </Button>
      </Flex>
    </div>
  );
}
