import type { MenuEntry } from "@pervidere/design-system";
import { IconRoute } from "@pervidere/design-system/icons";
import { impactOf } from "../graph/impact.ts";
import { useExplorer } from "../store.ts";

/** "Show all routes" (Files view), or "Show the routes this diff affects" (Changes view); asks first when many. */
const I = 14;

export function routesEntry(changesView: boolean): MenuEntry | null {
  const st = useExplorer.getState();
  const { snapshot: s, index } = st;
  if (!s || !index) return null;
  const all = Object.values(s.nodes).filter((n) => n.kind === "route").map((n) => n.id);
  if (!all.length) return null;
  const drawn = new Set(st.graph.elements.map((e) => e.id));
  if (changesView && s.diff) {
    const affected = impactOf(s, index).routes.map((r) => r.id);
    const fresh = affected.filter((x) => !drawn.has(x));
    return {
      type: "item",
      value: "routes-affected",
      label: affected.length ? "Show the routes this diff affects" : "No route is affected",
      icon: <IconRoute size={I} />,
      hint: affected.length ? `${fresh.length} of ${affected.length}` : undefined,
      disabled: !fresh.length,
      onSelect: () => st.requestAdd(fresh, "The routes this diff affects"),
    };
  }
  const fresh = all.filter((x) => !drawn.has(x));
  return {
    type: "item",
    value: "routes-all",
    label: "Show all routes",
    icon: <IconRoute size={I} />,
    hint: `${fresh.length} of ${all.length}`,
    disabled: !fresh.length,
    onSelect: () => st.requestAdd(fresh, "All routes"),
  };
}
