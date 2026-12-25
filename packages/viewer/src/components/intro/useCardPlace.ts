import { type CSSProperties, type RefObject, useLayoutEffect, useState } from "react";
import { useAgent } from "../../lib/agent.ts";
import { useAssistants } from "../../lib/assistants.ts";
import { useLite } from "../../lib/claudeLite.ts";
import { foldIntro, useIntro } from "../../lib/intro.ts";
import { type CardPlace, placeCard, type Rect } from "../../lib/introSteps.ts";
import { usePanel } from "../../lib/panel.ts";
import { useViewLayout } from "../../lib/viewContainers.ts";
import { useExplorer } from "../../store.ts";

/* Where the tour's card stands, measured on screen: off the message boxes, and off the live preview while a step is about its page. */

const MESSAGE_BOX = "[data-message-box]";
const PREVIEW = ".pv-preview";
const rectOf = (el: Element): Rect => {
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
};
/** On screen: not a hidden view's, nor in a folded sidebar; a dialog's is over the card anyway. */
const seen = (el: Element) => el.checkVisibility({ visibilityProperty: true }) && !el.closest("[inert], [role=dialog]");
const rects = (all: Iterable<Element>) => [...all].filter(seen).map(rectOf).filter((r) => r.w > 0 && r.h > 0);

/** Its whole height, without what its place cuts off. */
function wholeHeight(card: HTMLElement): number {
  const body = card.querySelector<HTMLElement>(".pv-intro__body, .pv-intro__rows");
  return card.offsetHeight + (body ? body.scrollHeight - body.clientHeight : 0);
}

const same = (a: CardPlace | undefined, b: CardPlace | undefined) => a?.spot === b?.spot && a?.x === b?.x && a?.bottom === b?.bottom && a?.maxHeight === b?.maxHeight;

/**
 * `shows`: what the card shows; something else starts from the usual place again. In between it moves only
 * when a message box or the preview reaches it (placeCard). `page`: the step is about the preview's page.
 */
export function useCardPlace(card: RefObject<HTMLElement | null>, { shows, page, loading }: { shows: string; page: boolean; loading: boolean }): { spot?: string; style: CSSProperties } {
  const [place, setPlace] = useState<CardPlace>();
  useLayoutEffect(() => {
    const el = card.current;
    const column = el?.parentElement;
    if (!el || !column) return;
    let now: CardPlace | undefined;
    let wasLite: boolean | undefined;
    let frame = 0;
    const watched = new Set<Element>();
    const measure = () => {
      const s = useExplorer.getState();
      const { on, panel } = useLite.getState();
      const project = !!s.snapshot && !loading;
      const lite = on && !panel && project && useAssistants.getState().on.length > 0;
      const bottomPanel = usePanel.getState();
      const boxes = document.querySelectorAll(MESSAGE_BOX);
      const pages = page ? document.querySelectorAll(PREVIEW) : [];
      const pageRects = rects(pages);
      const at = placeCard({
        win: { w: window.innerWidth, h: window.innerHeight },
        column: rectOf(column),
        // a workspace covers the bottom panel
        panelH: bottomPanel.open && project && !s.pluginSpace ? bottomPanel.height : 0,
        lite,
        card: { w: el.offsetWidth, h: wholeHeight(el) },
        boxes: rects(boxes),
        pages: pageRects,
        // (lite mode turned on or off: from its usual place)
        current: wasLite === lite ? now?.spot : undefined,
      });
      wasLite = lite;
      if (!same(at, now) || !now) setPlace(at);
      now = at;
      // the ones on screen now are followed as they grow, the hidden ones until they show
      const all = [column, el, ...boxes, ...pages];
      for (const x of watched) {
        if (all.includes(x)) continue;
        sizes.unobserve(x);
        watched.delete(x);
      }
      for (const x of all) {
        if (watched.has(x)) continue;
        sizes.observe(x);
        watched.add(x);
      }
      // "Open the Live preview" with nowhere to stand but over it: out of the way, the chip goes on
      const { room } = useIntro.getState();
      if (page && room && pageRects.length) {
        useIntro.setState({ room: undefined });
        if (at?.covers && Date.now() - room < 1500) foldIntro();
      }
    };
    const soon = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const sizes = new ResizeObserver(soon);
    measure();
    const stops = [
      useExplorer.subscribe((s, p) => (s.panels !== p.panels || s.dockMax !== p.dockMax || s.previewOut !== p.previewOut || s.pluginSpace !== p.pluginSpace || s.treeView !== p.treeView || s.treeOpen !== p.treeOpen || s.detailsOpen !== p.detailsOpen || s.snapshot !== p.snapshot) && soon()),
      useAgent.subscribe((s, p) => (s.open !== p.open || s.historyOpen !== p.historyOpen || s.libraryOpen !== p.libraryOpen) && soon()),
      useIntro.subscribe((s, p) => s.room !== p.room && soon()),
      usePanel.subscribe(soon),
      useLite.subscribe(soon),
      useAssistants.subscribe(soon),
      useViewLayout.subscribe(soon),
    ];
    // a message box that came up some other way is there by the time you write in it
    window.addEventListener("focusin", soon);
    window.addEventListener("resize", soon);
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      window.removeEventListener("focusin", soon);
      window.removeEventListener("resize", soon);
      for (const stop of stops) stop();
    };
  }, [card, shows, page, loading]);
  if (!place) return { style: { visibility: "hidden" } };
  return { spot: place.spot, style: { bottom: place.bottom, maxHeight: place.maxHeight, ...(place.spot === "beside" ? { left: place.x } : {}) } };
}
