import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { openCode, useCodeEditor } from "../../lib/codeEditor.ts";
import { frontMatter } from "../../lib/frontMatter.ts";
import { useLiveText } from "../../lib/liveText.ts";
import { linkTarget, type MarkdownMode, outlineOf, type PaintCode, renderPage, setMarkdownMode } from "../../lib/markdownPreview.ts";
import { lineOfTop, topOfLine } from "../../lib/markdownScroll.ts";
import { pageAnchors, syncScroll } from "../../lib/markdownSync.ts";
import { openMenu } from "../../lib/menuHost.ts";
import type { GroupSide } from "../../lib/viewModel.ts";
import { markdownPageEntries } from "../menus/markdownMenu.tsx";
import { copyText } from "../menus/menuParts.ts";
import { selectedTextAt } from "../menus/textMenu.tsx";
import "./markdownPreview.css";

// the editor's languages load with the first page; until then its code is plain
let painter: PaintCode | undefined;
let loading: Promise<PaintCode> | undefined;
function usePaint(): PaintCode | undefined {
  const [paint, setPaint] = useState(() => painter);
  useEffect(() => {
    if (paint) return;
    let live = true;
    loading ??= import("../../lib/fenceColours.ts").then((m) => (painter = m.fenceHtml));
    loading.then(
      (p) => live && setPaint(() => p),
      // (the next page asks again)
      () => void (loading = undefined),
    );
    return () => {
      live = false;
    };
  }, [paint]);
  return paint;
}

/** Where each file was read to in each group (its source line), and the last jump each group followed. */
const readTo = new Map<string, number>();
const followed = new Map<GroupSide, number>();

/**
 * A Markdown file's page, alone (Read) or beside its source (Split), as typed: what its `---` block says as
 * a table, the text in one column, its headings at the right where there's room (contracts IDE-78, IDE-79). Its relative
 * images come from the project (the snapshot's version, `sha`). Links: a heading scrolls there, a
 * page opens in the browser, another project file opens in a tab.
 */
export function MarkdownPreview({ file, root, sha, side, mode }: { file: string; root: string; sha: string; side: GroupSide; mode: MarkdownMode }) {
  const text = useLiveText(file);
  const paint = usePaint();
  const front = useMemo(() => (text === undefined ? undefined : frontMatter(text)), [text]);
  const page = useMemo(() => (text === undefined ? undefined : renderPage(front?.body ?? text, { root, file, sha }, paint)), [text, front, root, file, sha, paint]);
  const outline = useMemo(() => outlineOf(page?.headings ?? []), [page]);
  const lines = useMemo(() => text?.split("\n").length ?? 0, [text]);
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<string>();
  const place = `${side}|${root}|${file}`;
  const read = page !== undefined;

  // the heading being read, and the line it's read to
  const onScroll = () => {
    const el = box.current;
    if (!el || !read) return;
    readTo.set(place, lineOfTop(pageAnchors(el, lines), el.scrollTop));
    if (!outline.length) return;
    const edge = el.getBoundingClientRect().top + 80;
    const passed = outline.filter((h) => (heading(h.id)?.getBoundingClientRect().top ?? Infinity) <= edge);
    setAt((passed.at(-1) ?? outline[0])!.id);
  };
  const heading = (id: string) => box.current?.querySelector(`[id="${CSS.escape(id)}"]`) ?? undefined;
  const goTo = (id: string) => heading(id)?.scrollIntoView({ block: "start" });

  // back to where it was read to: another tab in between, or Read turned into Split (the text wraps elsewhere)
  const was = useRef<MarkdownMode>(undefined);
  const synced = useRef<ReturnType<typeof syncScroll>>(undefined);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !read) return;
    const line = readTo.get(place);
    if (line) el.scrollTop = topOfLine(pageAnchors(el, lines), line);
    const pageFirst = was.current === "preview";
    was.current = mode;
    if (mode !== "split") return;
    const sync = syncScroll(el, side, file, pageFirst);
    synced.current = sync;
    return () => {
      sync.stop();
      synced.current = undefined;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `lines` as they are then: typing never moves the page here
  }, [mode, read, place, side, file]);

  // a jump to a line (a search's hit, a problem): Read goes to its place on the page, as the code would
  const jump = useCodeEditor((s) => (s.revealIn?.side === side && s.revealIn.n === s.reveal && s.active === file ? s.reveal : undefined));
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !read || jump === undefined || followed.get(side) === jump) return;
    followed.set(side, jump);
    const line = useCodeEditor.getState().caret[file]?.line ?? 1;
    synced.current?.codeLeads();
    if (mode === "preview" && line > 1) el.scrollTop = topOfLine(pageAnchors(el, lines), line) - el.clientHeight / 3;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per jump
  }, [jump, read]);

  const onClick = (e: MouseEvent) => {
    const el = e.target as HTMLElement;
    const copy = el.closest("[data-copy-code]");
    if (copy) return copyText(codeOf(copy) ?? "", "the code");
    const a = el.closest("a");
    if (!a) return;
    e.preventDefault();
    const to = linkTarget(file, a.getAttribute("href") ?? "");
    if (!to) return;
    if (to.kind === "anchor") goTo(to.id);
    else if (to.kind === "external") window.open(to.url, "_blank", "noopener");
    else openCode({ file: to.file, line: 1 });
  };
  const source = (line: number) => {
    if (mode === "preview") setMarkdownMode(file, "split");
    openCode({ file, line });
  };
  const empty = page && !page.html.trim() && !front;
  return (
    <div
      className="pv-mdprev"
      ref={box}
      data-menu=""
      tabIndex={0}
      role="document"
      aria-label={`Page of ${file}`}
      onScroll={onScroll}
      onClick={onClick}
      onContextMenu={(e) => {
        const el = e.target as HTMLElement;
        const line = Number(el.closest<HTMLElement>("[data-line]")?.dataset.line) || undefined;
        openMenu(e, () =>
          markdownPageEntries(
            { file, text, href: el.closest("a")?.getAttribute("href") ?? undefined, selected: selectedTextAt(el), code: codeOf(el), line },
            { open: (f) => openCode({ file: f, line: 1 }), heading: goTo, source },
          ),
        );
      }}
    >
      {!page ? (
        <p className="pv-mdprev__empty">Reading {file}…</p>
      ) : empty ? (
        <p className="pv-mdprev__empty">Nothing to read yet.</p>
      ) : (
        <div className="pv-mdprev__page">
          <article className="pv-mdprev__text">
            {front && (
              <dl className="pv-mdprev__front" data-line={1}>
                {front.rows.map((r, i) => (
                  <div key={i}>
                    <dt>{r.key}</dt>
                    <dd>{r.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            <div className="pv-mdprev__body" dangerouslySetInnerHTML={{ __html: page.html }} />
          </article>
          {mode === "preview" && outline.length > 0 && (
            <nav className="pv-mdprev__outline" aria-label="On this page">
              <div>On this page</div>
              {outline.map((h) => (
                <a key={h.id} href={`#${encodeURIComponent(h.id)}`} data-level={h.level} aria-current={(at ?? outline[0]!.id) === h.id ? "location" : undefined} title={h.text}>
                  {h.text}
                </a>
              ))}
            </nav>
          )}
        </div>
      )}
    </div>
  );
}

/** The code of the block an element of the page is in. */
const codeOf = (el: Element) => el.closest(".pv-mdprev__code, pre")?.querySelector("code")?.textContent ?? undefined;
