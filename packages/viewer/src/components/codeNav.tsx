import { ActionIconButton, Button, HStack, Text } from "@pervidere/design-system";
import { IconBack, IconForward, IconFocus } from "@pervidere/design-system/icons";
import type { NodeId } from "@pervidere/schema";
import { useContext } from "react";
import { CodeNavContext } from "./codeNavContext.ts";
import { isDeclarationSite } from "../lib/codeLinks.ts";
import { displayName } from "../lib/displayName.ts";
import { KIND_META } from "../lib/kinds.tsx";
import type { Tok } from "../lib/syntax.ts";
import { useExplorer, diagramOpen } from "../store.ts";
import { openLinked } from "../lib/follow.ts";
import { openFromDiff } from "../lib/codeEditor.ts";

/*
 * Moving through the code diff dialog (its history: store `codeView`). A name in the code that
 * refers to another element is a link: to its diff in the same dialog when it changed, else to its
 * code in the Code view. Back / Forward walk the history.
 */

/** Token kinds that may be a name referring to another element. */
const NAMES = new Set<Tok["k"]>(["type", "fn", "plain", "tag", "name"]);

/**
 * One token of code: a link when it names another element (not a property: `x.name`), the file's
 * own declarations too; not where it's declared (`before`: the token before it, spaces skipped).
 */
export function CodeToken({ tok, prev, before }: { tok: Tok; prev?: Tok; before?: Tok }) {
  const nav = useContext(CodeNavContext);
  const id = nav && NAMES.has(tok.k) && prev?.t !== "." && !isDeclarationSite(before) ? nav.links.get(tok.t) : undefined;
  if (!id || !nav) return <span className={`pv-tok--${tok.k}`}>{tok.t}</span>;
  const n = nav.snapshot.nodes[id];
  const what = n ? `${displayName(n)} (${KIND_META[n.kind].label.toLowerCase()}, ${n.filePath})` : id;
  return (
    <button type="button" className={`pv-tok--${tok.k} pv-code-view__link`} title={`Open ${what}`} onClick={() => openFromDiff(id)}>
      {tok.t}
    </button>
  );
}

/** Back, Forward, and putting the element shown on the diagram. */
export function CodeNavBar({ id }: { id: NodeId }) {
  const view = useExplorer((s) => s.codeView);
  const diagram = useExplorer((s) => diagramOpen(s));
  const { codeStep, showCodeDiff } = useExplorer.getState();
  if (!view) return null;
  const canBack = view.at > 0;
  const canForward = view.at < view.stack.length - 1;
  return (
    <HStack gap="1">
      <ActionIconButton label="Back" icon={<IconBack />} size="xs" variant="outline" disabled={!canBack} onClick={() => codeStep(-1)} />
      <ActionIconButton label="Forward" icon={<IconForward />} size="xs" variant="outline" disabled={!canForward} onClick={() => codeStep(1)} />
      {view.stack.length > 1 && (
        <Text fontSize="xs" color="fg.subtle" fontFamily="mono" px="1">
          {view.at + 1} / {view.stack.length}
        </Text>
      )}
      <Button
        size="xs"
        variant="outline"
        rounded="l2"
        gap="1.5"
        onClick={() => {
          showCodeDiff(undefined);
          openLinked(id);
        }}
      >
        <IconFocus size={13} /> {diagram ? "Show on diagram" : "Show in the view"}
      </Button>
    </HStack>
  );
}
