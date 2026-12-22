import type { GraphNode } from "@pervidere/schema";
import { otherProps, ownProps } from "./props.ts";

/**
 * A component's props, counted: its own (written in the project) and the ones it inherits from a
 * library type or TypeScript's lib (`ButtonProps extends ButtonHTMLAttributes<…>`: 2 own + 200), as
 * `isOwnProp` tells them apart.
 */
export function propsCount(n: GraphNode): { own: string[]; inherited: string[] } | undefined {
  if (n.kind !== "component" || !n.props?.length) return undefined;
  const name = (p: { name: string; optional: boolean }) => p.name + (p.optional ? "?" : "");
  return {
    own: ownProps(n.props).map(name),
    inherited: otherProps(n.props).map(name),
  };
}

/** The chip on a component's card: "2 props", "1 prop", "2 + 39 props". */
export function propsChipLabel(c: { own: string[]; inherited: string[] }): string {
  const total = c.own.length + c.inherited.length;
  return `${c.inherited.length ? `${c.own.length} + ${c.inherited.length}` : c.own.length} ${total === 1 ? "prop" : "props"}`;
}
