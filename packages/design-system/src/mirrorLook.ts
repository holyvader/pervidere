import { useEnvironmentContext } from "@chakra-ui/react";

/** The window this is drawn in. */
export const useOwnWindow = (): Window => useEnvironmentContext().getWindow();

const LOOK = "link[rel=stylesheet], style:not([data-emotion])";

/** Keeps `win` looking as this window: its stylesheets and the theme on <html>, now and as they change. Returns stop. */
export function mirrorLook(win: Window): () => void {
  const to = win.document;
  const copies = new Map<Element, Element>();
  const attributes = () => {
    const from = document.documentElement;
    for (const a of [...to.documentElement.attributes]) if (!from.hasAttribute(a.name)) to.documentElement.removeAttribute(a.name);
    for (const a of from.attributes) if (to.documentElement.getAttribute(a.name) !== a.value) to.documentElement.setAttribute(a.name, a.value);
  };
  const sheets = () => {
    const now = [...document.head.querySelectorAll(LOOK)];
    for (const [src, copy] of copies)
      if (!now.includes(src)) {
        copy.remove();
        copies.delete(src);
      }
    let after: Element | null = null;
    for (const src of now) {
      let copy = copies.get(src);
      if (!copy) {
        copy = to.importNode(src, true);
        copies.set(src, copy);
        // in the same order, before the styles the components add
        if (after) after.after(copy);
        else to.head.prepend(copy);
      } else if (src.tagName === "STYLE" && copy.textContent !== src.textContent) copy.textContent = src.textContent;
      after = copy;
    }
  };
  attributes();
  sheets();
  const onHtml = new MutationObserver(attributes);
  onHtml.observe(document.documentElement, { attributes: true });
  const onHead = new MutationObserver(sheets);
  onHead.observe(document.head, { childList: true, subtree: true, characterData: true });
  return () => {
    onHtml.disconnect();
    onHead.disconnect();
  };
}
