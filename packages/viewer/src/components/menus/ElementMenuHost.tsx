import { ContextMenu } from "@pervidere/design-system";
import { useMemo } from "react";
import { elementMenuFor } from "../treeMenu.tsx";
import { closeElementMenu, useElementMenu } from "./elementMenuHost.ts";
import { ElementMenuTitle } from "./ElementMenuTitle.tsx";

/** The shared element menu for places without one of their own (elementMenuHost.ts). */
export function ElementMenuHost() {
  const { at, id, container } = useElementMenu();
  const entries = useMemo(() => (at && id ? elementMenuFor(id) : []), [at, id]);
  const ref = useMemo(() => ({ current: container ?? null }), [container]);
  return <ContextMenu at={at ?? null} onClose={closeElementMenu} entries={entries} title={id ? <ElementMenuTitle id={id} /> : undefined} container={container ? ref : undefined} />;
}
