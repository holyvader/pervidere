import { useEffect, useMemo, useRef, useState } from "react";
import { FOLDER_PREFIX } from "../../graph/drawn.ts";
import { folderPath } from "../../graph/folder.ts";
import { pinnedTree, renderForest, type StackNode, treeFileChanges } from "../../graph/renderStack.ts";
import { displayName } from "../../lib/displayName.ts";
import { findRanges, isFindKey, paintRanges, OPEN_FIND } from "../../lib/findText.ts";
import { relationFilterOf, useExplorer, diagramShown } from "../../store.ts";
import { FindBar } from "../FindBar.tsx";
import { followInView } from "../../lib/follow.ts";
import { showDetails } from "../../lib/showDetails.ts";

/** Where each view writes an element's name: what's marked on the page. */
const NAME_SCOPES = { diagram: ".react-flow__node .pv-name, .react-flow__node .pv-card__big", calls: ".pv-calls__name", tree: ".pv-rtree__name", code: ".pv-codev__name", preview: ".pv-preview__none" } as const;
/** The element a mark is in is the current one: the selected node, or the row / block marked as shown. */
const CURRENT = '.react-flow__node.selected, [aria-current="true"]';
/** Typing waits this long before going to the first match (moving a view at every key is a lot). */
const TYPE_DELAY = 250;

/**
 * ⌘F in the main area: find an element in the view shown — the diagram's drawn elements, the render
 * stack's entry point, every entry point of the render tree (folded branches too). Enter / ⇧Enter
 * go to the next / previous: on the diagram it's selected and centred; in the stack and tree its
 * details open and the view goes there (the tree opens the branches down to it). The names matching
 * are marked where they're drawn; the current one stronger. Not while the code diff dialog is open: it
 * has its own.
 */
export function ViewFind({ scope }: { scope: "editor" | "diagram" }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState<number>();
  const input = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  // (one in the editor, for its trees; one in the Diagram's panel)
  const viewMode = useExplorer((s) => s.viewMode);
  const mode = scope === "diagram" ? "diagram" : viewMode;
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const graph = useExplorer((s) => s.graph);
  const changedOnly = useExplorer((s) => s.treeChangedOnly);
  const tab = useExplorer((s) => s.treeTab);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useExplorer.getState();
      // ⌥⌘F too: the render tree's Filter (VS Code's tree filter key)
      const treeFilter = scope === "editor" && st.viewMode === "tree" && (e.metaKey || e.ctrlKey) && e.altKey && !e.shiftKey && e.code === "KeyF";
      if (!(isFindKey(e) || treeFilter) || st.codeView || !st.snapshot) return;
      // the area worked in finds: the Diagram's panel, or the editor's Render / Call tree (Code has its own)
      if (scope === "diagram" ? !diagramShown(st) : st.area !== "editor" || st.viewMode === "code") return;
      e.preventDefault();
      setOpen(true);
      input.current?.focus();
      input.current?.select();
    };
    // a view's Filter tool (the render tree's, ⌥⌘F there): the same find, opened from a button
    const onAsk = () => {
      if (scope !== "editor") return;
      setOpen(true);
      requestAnimationFrame(() => (input.current?.focus(), input.current?.select()));
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_FIND, onAsk);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_FIND, onAsk);
    };
  }, [scope]);

  // what can be found in this view, in its order (an element once), with the tags it's written as
  // (`<Link />`, `<SomeContext.Provider />`: a library's or a file's, found by them)
  const candidates = useMemo(() => {
    const tags = new Map<string, Set<string>>();
    if (!open || !snapshot || !index) return { ids: [] as string[], tags };
    const st = useExplorer.getState();
    const filter = relationFilterOf(st).libraries;
    if (mode === "diagram") return { ids: graph.elements.map((e) => e.id), tags };
    const out = new Set<string>();
    const walk = (n: StackNode) => {
      if (n.tag) (tags.get(n.id) ?? tags.set(n.id, new Set()).get(n.id)!).add(n.tag);
      if (snapshot.nodes[n.id]?.kind !== "external" || n.tag) out.add(n.id);
      n.kids.forEach(walk);
    };
    if (mode === "tree") {
      const f = renderForest(snapshot, index, filter);
      // comparing with "Changed only": the entry points the tree lists
      const all = [...f.entries, ...f.rest].filter((e) => !(snapshot.diff && changedOnly) || treeFileChanges(snapshot, e));
      // a pinned start's tab: only in its tree
      const pins = snapshot.rootDir ? (st.treePins[snapshot.rootDir] ?? []) : [];
      const pin = tab && pins.includes(tab) ? pinnedTree(snapshot, index, filter, tab) : undefined;
      (pin ? [pin] : all).forEach(walk);
    } else {
      // the call tree: any component, hook or function of the project (picking one starts the tree there)
      for (const n of Object.values(snapshot.nodes)) if (n.kind === "component" || n.kind === "hook" || n.kind === "function" || n.kind === "serverAction") out.add(n.id);
    }
    return { ids: [...out], tags };
  }, [open, mode, snapshot, index, graph, changedOnly, tab]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !snapshot) return [];
    const label = (id: string) => (id.startsWith(FOLDER_PREFIX) ? folderPath(id).split("/").pop()! : snapshot.nodes[id] ? displayName(snapshot.nodes[id]!) : id);
    const hit = (t: string) => t.toLowerCase().includes(q);
    return candidates.ids.filter((id) => (snapshot.nodes[id]?.kind !== "external" && hit(label(id))) || [...(candidates.tags.get(id) ?? [])].some(hit));
  }, [query, candidates, snapshot]);

  const go = (id: string) => {
    const st = useExplorer.getState();
    if (scope === "diagram") {
      st.inspect(undefined);
      st.select(id);
      st.addNodes([], { focus: id });
    } else {
      showDetails(id);
      followInView(id);
    }
  };
  const step = (by: 1 | -1) => {
    if (!matches.length) return;
    const next = at === undefined ? (by === 1 ? 0 : matches.length - 1) : (at + by + matches.length) % matches.length;
    setAt(next);
    go(matches[next]!);
  };
  // typing: the first match, once the typing stops (a new query only: going somewhere doesn't start over)
  const latest = useRef(matches);
  useEffect(() => {
    latest.current = matches;
  });
  useEffect(() => {
    const t = setTimeout(() => {
      const first = latest.current[0];
      if (!first) return;
      setAt(0);
      go(first);
    }, TYPE_DELAY);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new query (or view) only
  }, [query, mode]);

  // the marks: every matching name drawn, the current element's stronger; again when the view redraws
  useEffect(() => {
    const area = anchor.current?.parentElement;
    if (!open || !area) return;
    let frame = 0;
    const paint = () => {
      frame = 0;
      const ranges = query.trim() ? findRanges(area, query.trim(), NAME_SCOPES[mode]) : [];
      const isCurrent = (r: Range) => !!r.startContainer.parentElement?.closest(CURRENT);
      paintRanges("pv-find", ranges.filter((r) => !isCurrent(r)));
      paintRanges("pv-find-current", ranges.filter(isCurrent));
    };
    paint();
    const watch = new MutationObserver(() => (frame ||= requestAnimationFrame(paint)));
    watch.observe(area, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-current", "class"] });
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
      paintRanges("pv-find", []);
      paintRanges("pv-find-current", []);
    };
  }, [open, query, mode]);

  return (
    <>
      <span ref={anchor} hidden />
      {open && (
        <FindBar
          query={query}
          onQuery={(q) => {
            setQuery(q);
            setAt(undefined);
          }}
          count={matches.length}
          at={at}
          onStep={step}
          onClose={() => setOpen(false)}
          placeholder={mode === "diagram" ? "Find on the diagram" : mode === "calls" ? "Find a component, hook or function" : "Find in the render tree"}
          inputRef={input}
        />
      )}
    </>
  );
}
