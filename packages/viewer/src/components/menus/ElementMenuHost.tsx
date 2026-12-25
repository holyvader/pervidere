import { ContextMenu, useOwnWindow } from "@pervidere/design-system";
import { useMemo } from "react";
import { elementMenuFor } from "../treeMenu.tsx";
import { closeElementMenu, useElementMenu } from "./elementMenuHost.ts";
import { ElementMenuTitle } from "./ElementMenuTitle.tsx";

/** The shared element menu for places without one of their own (elementMenuHost.ts). */
export function ElementMenuHost() {
  const { at, id, container, doc } = useElementMenu();
  // one host in each window (the live preview may have its own)
  const own = useOwnWindow().document;
  const mine = !doc || doc === own;
  const entries = useMemo(() => (mine && at && id ? elementMenuFor(id) : []), [mine, at, id]);
  const ref = useMemo(() => ({ current: container ?? null }), [container]);
  return <ContextMenu at={mine ? (at ?? null) : null} onClose={closeElementMenu} entries={entries} title={id ? <ElementMenuTitle id={id} /> : undefined} container={container ? ref : undefined} />;
}
