import type { PropDef } from "@pervidere/schema";

/**
 * Whether a prop is the component's own (declared in the project) rather than taken from a library
 * or TypeScript's lib (a button's DOM attributes…). The scanner says where each comes from (`from`);
 * snapshots from before that tell by the annotation: one written in the project is its own, and with
 * none written at all (plain JS) every prop is.
 */
export function isOwnProp(p: PropDef, all: PropDef[]): boolean {
  if (all.some((x) => x.from)) return !p.from;
  return !all.some((x) => x.written) || !!p.written || p.name.startsWith("...");
}

/** The props it takes from elsewhere (libraries, lib.dom), a rest left out. */
export const otherProps = (props: PropDef[] | undefined): PropDef[] => (props ?? []).filter((p, _, all) => !isOwnProp(p, all) && !p.name.startsWith("..."));

/**
 * The component's own props, in their order. A rest (`...rest`) is left out when what it collects is
 * known (the props from elsewhere): it's those, behind "Show more".
 */
export function ownProps(props: PropDef[] | undefined): PropDef[] {
  const all = props ?? [];
  const own = all.filter((p) => isOwnProp(p, all));
  return own.length < all.length ? own.filter((p) => !p.name.startsWith("...")) : own;
}
