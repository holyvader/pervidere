/**
 * A backend row's closed body in the call tree, in the look of the project's own rows (CallTreeView's
 * `pv-calls__folded`): a click opens the row and goes no further, so the row doesn't open its code (CONN-14).
 */
export function Folded({ toggle }: { toggle: () => void }) {
  return (
    <button
      type="button"
      className="pv-calls__folded"
      title="Show what it calls"
      onClick={(e) => {
        e.stopPropagation();
        toggle();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {"{…}"}
    </button>
  );
}
