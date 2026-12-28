import { Button, FormField, HStack, Input, Modal, VStack } from "@pervidere/design-system";
import { cleanTags, tagKey } from "@pervidere/schema/contracts";
import { useRef, useState } from "react";
import { saveTags, type Tagging, useContracts, useContractViews } from "../../lib/contracts.ts";
import { allTags } from "../../lib/contractsView.ts";
import { copyText, groups } from "../menus/menuParts.ts";
import { openMenu } from "../../lib/menuHost.ts";
import "./contracts.css";

const split = (s: string) => s.split(",").filter((x) => x.trim());
const close = () => useContracts.setState({ tagging: undefined });

/** The tags of a contract or a line: typed, or picked from the ones in use. */
export function TagsDialog({ of }: { of: Tagging }) {
  const [text, setText] = useState(of.tags.join(", "));
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const used = allTags(useContractViews());
  const tags = cleanTags(split(text));
  const on = new Set(tags?.map(tagKey));
  const toggle = (t: string) => setText((on.has(tagKey(t)) ? tags!.filter((x) => tagKey(x) !== tagKey(t)) : [...split(text).map((x) => x.trim()), t]).join(", "));
  const save = async () => {
    if (!tags || busy) return;
    setBusy(true);
    if (await saveTags(of, tags)) close();
    else setBusy(false);
  };
  const menu = () =>
    groups(
      [
        { type: "item", value: "save", label: "Save", onSelect: () => void save(), disabled: !tags || busy },
        { type: "item", value: "cancel", label: "Cancel", onSelect: close },
      ],
      [{ type: "item", value: "copy", label: "Copy the tags", onSelect: () => copyText((tags ?? []).join(", "), "the tags"), disabled: !tags?.length }],
    );
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title="Tags"
      description={of.title}
      size="sm"
      initialFocusEl={input}
      footer={
        <HStack>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button colorPalette="accent" loading={busy} disabled={!tags} data-act="save-tags" onClick={() => void save()}>
            Save
          </Button>
        </HStack>
      }
    >
      <VStack align="stretch" gap="3" data-menu="" onContextMenu={(e) => !(e.target instanceof HTMLInputElement) && openMenu(e, menu, "Tags")}>
        <FormField label={of.id ? "Tags of this line" : "Tags of this contract"} hint={of.id ? "With commas between them. The line has its contract's tags too." : "With commas between them. All its lines get them."} error={tags ? undefined : "A tag is a word or a few, up to 40 letters, without # or <"}>
          <Input ref={input} size="sm" data-tags="" placeholder="payments, refunds" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), void save())} />
        </FormField>
        {used.length > 0 && (
          <div className="pv-ct-tags" role="group" aria-label="Tags in use">
            {used.map((t) => (
              <button key={t} type="button" className="pv-ct__tag" aria-pressed={on.has(tagKey(t))} disabled={!tags} onClick={() => toggle(t)}>
                {t}
              </button>
            ))}
          </div>
        )}
      </VStack>
    </Modal>
  );
}
