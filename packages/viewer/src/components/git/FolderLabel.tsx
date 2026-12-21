/**
 * A folder's path cut in the middle: the last folder always shows, the start gives way (an ellipsis).
 * Its parent lays it out as a row (`display: flex; min-width: 0`). The All changes window's folder
 * headers and the Changes view's rows (AC2) use it.
 */
export function FolderLabel({ dir }: { dir: string }) {
  if (!dir) return <span className="rae-allch__folder-tail">/</span>;
  const cut = dir.lastIndexOf("/");
  return (
    <>
      {cut > 0 && <span className="rae-allch__folder-head">{dir.slice(0, cut + 1)}</span>}
      <span className="rae-allch__folder-tail">{dir.slice(cut + 1)}</span>
    </>
  );
}
