import type { EditorView } from "@codemirror/view";
import { type Anchor, anchorsOf, lineOfTop, topOfLine } from "./markdownScroll.ts";
import { session } from "./editorSession.ts";
import type { GroupSide } from "./viewModel.ts";

/* The page and the source of a Markdown file in Split, scrolled together (contract IDE-79): the DOM's side of lib/markdownScroll.ts. */

const viewOfSide = (side: GroupSide, file: string): EditorView | undefined => [...session.views].find(([, v]) => v.side === side && v.skey?.endsWith(`|${file}`))?.[0];

/** The page's blocks and where they are now. */
export function pageAnchors(page: HTMLElement, lines: number): Anchor[] {
  const zero = page.getBoundingClientRect().top - page.scrollTop;
  const found = [...page.querySelectorAll<HTMLElement>("[data-line]")].map((el) => ({ line: Number(el.dataset.line), top: el.getBoundingClientRect().top - zero }));
  return anchorsOf(found, { line: lines + 1, top: page.scrollHeight });
}

const atEnd = (el: HTMLElement) => el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 2;

/** The document's height scrolled past the editor's top edge. */
const passed = (view: EditorView) => view.scrollDOM.getBoundingClientRect().top - view.documentTop;

function pageToEditor(page: HTMLElement, view: EditorView) {
  const el = view.scrollDOM;
  if (page.scrollTop <= 0) return void (el.scrollTop = 0);
  if (atEnd(page)) return void (el.scrollTop = el.scrollHeight);
  const doc = view.state.doc;
  const line = lineOfTop(pageAnchors(page, doc.lines), page.scrollTop);
  const block = view.lineBlockAt(doc.line(Math.min(doc.lines, Math.floor(line))).from);
  el.scrollTop += block.top + (line % 1) * block.height - passed(view);
}

function editorToPage(view: EditorView, page: HTMLElement) {
  const el = view.scrollDOM;
  if (el.scrollTop <= 0) return void (page.scrollTop = 0);
  if (atEnd(el)) return void (page.scrollTop = page.scrollHeight);
  const y = passed(view);
  const block = view.lineBlockAtHeight(y);
  const doc = view.state.doc;
  const line = doc.lineAt(block.from).number + (block.height ? Math.max(0, Math.min(0.999, (y - block.top) / block.height)) : 0);
  page.scrollTop = topOfLine(pageAnchors(page, doc.lines), line);
}

const USES = ["wheel", "pointerdown", "keydown", "touchstart"] as const;

/**
 * Ties the two until `stop`. The one in use leads (the last wheeled, pressed or typed in; focus alone doesn't
 * count, the app moves it), so the other's own scroll never answers back. `pageFirst`: it was being read, so
 * the source goes to its place. `codeLeads`: the source is about to jump to a line.
 */
export function syncScroll(page: HTMLElement, side: GroupSide, file: string, pageFirst: boolean): { stop: () => void; codeLeads: () => void } {
  let leads: "page" | "editor" = pageFirst ? "page" : "editor";
  let frame = 0;
  let undo: (() => void) | undefined;
  const tie = (view: EditorView) => {
    const el = view.scrollDOM;
    const run = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (viewOfSide(side, file) !== view) return;
        if (leads === "page") pageToEditor(page, view);
        else editorToPage(view, page);
      });
    };
    const lead = (who: "page" | "editor") => () => void (leads = who);
    const [pageLeads, editorLeads] = [lead("page"), lead("editor")];
    const onPage = () => leads === "page" && run();
    const onEditor = () => leads === "editor" && run();
    for (const e of USES) {
      page.addEventListener(e, pageLeads, { passive: true });
      view.dom.addEventListener(e, editorLeads, { passive: true, capture: true });
    }
    page.addEventListener("scroll", onPage, { passive: true });
    el.addEventListener("scroll", onEditor, { passive: true });
    // (once it is measured: in Read it had no size)
    view.requestMeasure({ read: () => undefined, write: run });
    return () => {
      for (const e of USES) {
        page.removeEventListener(e, pageLeads);
        view.dom.removeEventListener(e, editorLeads, { capture: true });
      }
      page.removeEventListener("scroll", onPage);
      el.removeEventListener("scroll", onEditor);
    };
  };
  // (opened just now: the editor comes once its code is loaded and the text is read)
  const find = () => {
    const view = viewOfSide(side, file);
    if (view) undo = tie(view);
    return !!view;
  };
  const poll = find() ? undefined : setInterval(() => find() && clearInterval(poll), 100);
  return {
    stop: () => {
      clearInterval(poll);
      cancelAnimationFrame(frame);
      undo?.();
    },
    codeLeads: () => void (leads = "editor"),
  };
}
