import { useExplorer, diagramShown } from "../store.ts";

/*
 * ⇧F10 and the Menu key open the right-click menu of what has the keyboard focus (VS Code,
 * JetBrains, DevTools; WAI-ARIA's menu pattern): a tree row, a tab, the editor at its caret. With
 * nothing focused that has one, on the diagram: the selected element's.
 */

function caretRect(el: Element): DOMRect | undefined {
  const cursor = el.closest(".cm-editor")?.querySelector(".cm-cursor-primary, .cm-cursor");
  if (cursor) return cursor.getBoundingClientRect();
  const sel = window.getSelection();
  return sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : undefined;
}

/** A contextmenu event on `target` at a point (as a right-click there would send). */
function openAt(target: Element, x: number, y: number) {
  target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 }));
}

export function onMenuKey(e: KeyboardEvent) {
  if (!((e.key === "F10" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) || e.key === "ContextMenu")) return;
  const doc = ((e.target as Node | null)?.ownerDocument ?? document) as Document;
  const active = doc.activeElement;
  // a menu already open handles its own keys
  if (active?.closest("[role=menu]")) return;
  const inEditor = active?.closest(".cm-editor");
  if (active && active !== doc.body && (inEditor || active.closest("[role=treeitem], [role=tab], [data-menu], .react-flow__node"))) {
    const r = inEditor ? caretRect(active) : active.getBoundingClientRect();
    if (!r) return;
    e.preventDefault();
    openAt(inEditor ? (doc.elementFromPoint(r.left + 1, r.top + r.height / 2) ?? active) : active, inEditor ? r.left + 1 : r.left + Math.min(24, r.width / 2), inEditor ? r.bottom : r.top + r.height / 2);
    return;
  }
  if (doc !== document) return;
  const st = useExplorer.getState();
  if (!diagramShown(st) || !st.selectedId) return;
  const node = document.querySelector(`.react-flow__node[data-id="${CSS.escape(st.selectedId)}"]`);
  if (!node) return;
  const r = node.getBoundingClientRect();
  e.preventDefault();
  openAt(node, r.left + Math.min(24, r.width / 2), r.top + Math.min(16, r.height / 2));
}
