import type { GraphNode } from "@pervidere/schema";
import { type CSSProperties, type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { type CodePos, openCode, openPalette, useCodeEditor } from "../../lib/codeEditor.ts";
import { openLinked } from "../../lib/follow.ts";
import { fuzzyMatches, fuzzyScore, symbolScore, wordMatches, WORDS, wordScore } from "../../lib/fuzzy.ts";
import { listCommands } from "../../lib/commands.ts";
import { recentCommands, usedCommand } from "../../lib/recentCommands.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { hasCode } from "../../lib/nodeDiff.ts";
import { fileQuery, insideProject, opensInCode, quickOpenFiles, quickOpenMarks } from "../../lib/codeFiles.ts";
import { useExplorer, editorShown, showEditor } from "../../store.ts";
import { openElementMenu } from "../menus/elementMenuHost.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { paletteAreaEntries, paletteRowEntries } from "../menus/paletteMenu.tsx";
import { sourceOf } from "../../lib/diff.ts";
import { fetchIgnoredFiles, isIgnored } from "../../lib/projectFiles.ts";
import { useProjectFiles } from "../../lib/useProjectFiles.ts";
import { pluginLanguages, useLanguagesVersion } from "../../lib/pluginLanguages.ts";

const LIMIT = 60;
/** One past the last is the first again. */
const wrap = (i: number, last: number) => (i > last ? 0 : i);
const baseName = (file: string) => file.slice(file.lastIndexOf("/") + 1);

/** Show a file or element in the view shown: Code opens it at `pos`, another view shows the element. */
function reach(id: string | undefined, pos: CodePos) {
  // the editor (any of the file's views) opens the file at `pos` and keeps its view; the Diagram or
  // the Live preview shows the element (a file the scan didn't model opens in the editor)
  if (editorShown(useExplorer.getState()) || !id) {
    showEditor();
    openCode(pos);
  } else openLinked(id);
}

/** A line asked for (`client.ts:398`, `:42`) is code: the file's Code view there, also from its Render or Call tree. */
function reachLine(pos: CodePos) {
  showEditor();
  useExplorer.getState().setFileView("code");
  openCode(pos);
}

/** Where the picker goes: under the Search icon, as a dropdown of it. */
function underSearch(): CSSProperties | undefined {
  const r = document.querySelector("[data-search-button]")?.getBoundingClientRect();
  return r && { top: r.bottom + 6, right: document.documentElement.clientWidth - r.right };
}

interface Item {
  key: string;
  label: string;
  detail?: string;
  /** Its kind's icon, in its colour (VS Code's file and symbol icons). */
  kind?: GraphNode["kind"];
  /** At the row's right: a command's key. */
  hint?: string;
  /** At the row's right, quieter: why a file isn't in the tree ("not imported", A16; "ignored"). */
  note?: string;
  /** The letters to bold in the label and in the dimmed detail (a file found by its folders); else the label's fuzzy match. */
  marks?: { name: number[]; dir: number[] };
  run: () => void;
  /** Its right-click menu (CLAUDE.md: every row has one): an element's shared menu, else the palette's own. */
  menu: (e: ReactMouseEvent | MouseEvent) => void;
}

/**
 * Quick open, in every view (VS Code's): under the title bar's Search
 * icon, opened by it or the keys (QuickOpen.tsx): ⌘P a file (by name, its path too; the open tabs first
 * while empty; `client.ts:398` or a whole path with its line opens it there; `#` a symbol in the project, `@` in the file shown, `:` a line), ⌘T a symbol in
 * the project, ⌃G a line (`42` or `42:7`), ⇧⌘O a symbol of the file shown (in source order).
 * ↑ ↓ Enter, Esc closes. What's picked is shown in the view you're in (`reach`): the Code view opens
 * it at its line; the others show the element there (`openLinked`). A line is code: it opens Code.
 */
/** `onEscape`: Esc closes it; the focus goes back first (QuickOpen.tsx). */
export function CodePalette({ file, onEscape }: { file: string | undefined; onEscape: () => void }) {
  const palette = useCodeEditor((s) => s.palette);
  // a new picker each time one opens: nothing typed in the last one carries over
  // ⇧⌘P: quick open with `>` typed (VS Code's), so erasing it goes back to files
  return palette ? <Picker key={palette} palette={palette === "commands" ? "files" : palette} initial={palette === "commands" ? ">" : ""} file={file} onEscape={onEscape} /> : null;
}

function Picker({ file, palette: opened, initial, onEscape }: { file: string | undefined; onEscape: () => void; palette: "files" | "line" | "symbols" | "project" | "recent"; initial: string }) {
  const tabs = useCodeEditor((s) => s.tabs);
  const recent = useCodeEditor((s) => s.recent);
  const shown = useCodeEditor((s) => s.active);
  const snapshot = useExplorer((s) => s.snapshot);
  const [typed, setQuery] = useState(initial);
  // VS Code's prefixes in the file picker: `#` a symbol in the project, `@` in this file, `:` a line,
  // `>` a command; and ours, `/` a route
  const prefix = opened === "files" ? ({ "#": "project", "@": "symbols", ":": "line", ">": "commands", "/": "routes" } as const)[typed[0] as "#" | "@" | ":" | ">" | "/"] : undefined;
  const palette = prefix ?? opened;
  // (a route is typed with its slash: `/blog`)
  const query = prefix === "routes" ? typed : prefix ? typed.slice(1) : typed;
  const [at, setAt] = useState(0);
  // right under the title bar's Search icon, its right edge on the icon's
  const [under] = useState(underSearch);
  const list = useRef<HTMLDivElement>(null);

  const languages = useLanguagesVersion();
  const files = useMemo(() => (snapshot && languages >= 0 ? Object.values(snapshot.nodes).filter((n) => n.kind === "module" && opensInCode(n) && insideProject(n.filePath)) : []), [snapshot, languages]);
  // files of plugin languages the project doesn't import (A16): not in the snapshot, listed after its files
  const [extra, setExtra] = useState<string[]>([]);
  // and every other file of the project the tree lists (package.json, a README, configs)
  const listing = useProjectFiles(snapshot);
  const project = listing?.files;
  const root = snapshot?.rootDir;
  // and what .gitignore ignores (.env.local, generated code): the working tree's, a commit has none
  const [ignored, setIgnored] = useState<string[]>([]);
  const worktree = snapshot ? sourceOf(snapshot).sha === "worktree" : false;
  useEffect(() => {
    if (!root || !worktree || opened !== "files") return;
    let live = true;
    void fetchIgnoredFiles(root)
      .then((found) => live && setIgnored(found))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [root, worktree, opened]);
  useEffect(() => {
    const exts = [...new Set(pluginLanguages().flatMap((l) => l.extensions))].slice(0, 20);
    if (!root || opened !== "files" || !exts.length || languages < 0) return;
    let live = true;
    void fetch(`/api/code/files?path=${encodeURIComponent(root)}&ext=${encodeURIComponent(exts.join(","))}`)
      .then((r) => r.json())
      .then((b: { files?: unknown }) => live && Array.isArray(b.files) && setExtra(b.files.filter((f): f is string => typeof f === "string")))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [root, opened, languages]);
  const fileIds = useMemo(() => new Map(files.map((n) => [n.filePath, n.id])), [files]);
  const symbols = useMemo(() => {
    if (!snapshot || !file) return [] as GraphNode[];
    return Object.values(snapshot.nodes)
      .filter((n) => n.kind !== "module" && n.filePath === file && n.loc && hasCode(n))
      .sort((a, b) => a.loc!.line - b.loc!.line);
  }, [snapshot, file]);

  const commands = useMemo(() => (palette === "commands" ? listCommands() : []), [palette]);
  const routes = useMemo(() => (snapshot && palette === "routes" ? Object.values(snapshot.nodes).filter((n) => n.kind === "route" && n.route) : []), [snapshot, palette]);

  const declarations = useMemo(() => {
    if (!snapshot || palette !== "project") return [] as GraphNode[];
    return Object.values(snapshot.nodes).filter((n) => n.kind !== "module" && n.kind !== "external" && n.kind !== "route" && n.loc && hasCode(n) && insideProject(n.filePath));
  }, [snapshot, palette]);

  const items = useMemo((): Item[] => {
    const close = () => openPalette(undefined);
    if (palette === "files" || palette === "recent") {
      // `client.ts:398`: the file at that line (a line is code: it opens Code)
      const { query: name, line, col } = fileQuery(query);
      const place = line === undefined ? undefined : `line ${line}${col === undefined ? "" : `, column ${col + 1}`}`;
      const row = (f: string, about?: string): Item => {
        const id = fileIds.get(f);
        const open = (el?: string) => (close(), line === undefined ? reach(el, { file: f, line: 1 }) : reachLine({ file: f, line, col }));
        return {
          key: f,
          label: baseName(f),
          kind: "module" as const,
          detail: f.slice(0, -baseName(f).length - 1),
          note: [place, about].filter(Boolean).join(" · ") || undefined,
          marks: quickOpenMarks(f, name),
          run: () => open(id),
          menu: (e) => (id ? openElementMenu(e, id) : openMenu(e, paletteRowEntries({ kind: "file", path: f, open: () => open() }))),
        };
      };
      // ⌘E: the files shown lately, the last first; the one on screen isn't somewhere to go
      if (palette === "recent") {
        const q = name;
        const there = recent.filter((f) => f !== shown && (!listing || listing.files.includes(f) || fileIds.has(f) || isIgnored(listing, f)));
        const found = q ? there.map((f) => ({ f, s: Math.max(fuzzyScore(baseName(f), q) * 2, fuzzyScore(f, q)) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).map((x) => x.f) : there;
        return found.slice(0, LIMIT).map((f) => row(f, tabs.includes(f) ? "open" : undefined));
      }
      return quickOpenFiles(
        files.map((n) => n.filePath),
        tabs,
        // the last plugin language went off while the palette is open: none of them any more
        pluginLanguages().length ? extra : [],
        name,
        project,
        ignored,
      )
        .slice(0, LIMIT)
        .map((r) => row(r.file, r.note));
    }
    if (palette === "symbols") {
      const q = query.trim();
      const found = q ? symbols.filter((n) => fuzzyScore(n.name, q) >= 0).sort((a, b) => fuzzyScore(b.name, q) - fuzzyScore(a.name, q)) : symbols;
      return found.slice(0, LIMIT).map((n) => ({
        key: n.id,
        label: n.name,
        kind: n.kind,
        detail: `${KIND_META[n.kind].label.toLowerCase()} · :${n.loc!.line}`,
        run: () => (close(), file && reach(n.id, { file, line: n.loc!.line, col: n.loc!.col - 1 })),
        menu: (e) => openElementMenu(e, n.id),
      }));
    }
    if (palette === "project") {
      const q = query.trim();
      const found = q
        ? declarations
            .map((n) => ({ n, s: symbolScore(n.name, n.filePath, q) }))
            .filter((x) => x.s >= 0)
            .sort((a, b) => b.s - a.s)
            .map((x) => x.n)
        : declarations.slice().sort((a, b) => a.name.localeCompare(b.name));
      return found.slice(0, LIMIT).map((n) => ({
        key: n.id,
        label: n.name,
        kind: n.kind,
        detail: `${KIND_META[n.kind].label.toLowerCase()} · ${n.filePath}:${n.loc!.line}`,
        run: () => (close(), reach(n.id, { file: n.filePath, line: n.loc!.line, col: n.loc!.col - 1 })),
        menu: (e) => openElementMenu(e, n.id),
      }));
    }
    if (palette === "commands") {
      const q = query.trim();
      const used = recentCommands();
      // the ones run lately first (VS Code's); with a query, only among equal matches
      const lately = (id: string) => (used.includes(id) ? used.length - used.indexOf(id) : 0);
      const found = q
        ? commands.map((c) => ({ c, s: wordScore(c.label, q) + (lately(c.id) ? 1 + lately(c.id) / 100 : 0), hit: wordScore(c.label, q) >= 0 })).filter((x) => x.hit).sort((a, b) => b.s - a.s).map((x) => x.c)
        : commands.slice().sort((a, b) => lately(b.id) - lately(a.id));
      // letters scattered over a label count only when no command has the words
      const words = found.some((c) => q && wordScore(c.label, q) >= WORDS);
      const listed = words ? found.filter((c) => wordScore(c.label, q) >= WORDS) : found;
      const go = (c: (typeof commands)[number]) => (close(), usedCommand(c.id), c.run());
      return listed.map((c) => ({ key: c.id, label: c.label, detail: c.detail, hint: c.keys, note: !q && lately(c.id) ? "recent" : undefined, marks: { name: q ? wordMatches(c.label, q) : [], dir: [] }, run: () => go(c), menu: (e) => openMenu(e, paletteRowEntries({ kind: "command", label: c.label, run: () => go(c) })) }));
    }
    if (palette === "routes") {
      const q = query.trim();
      const url = (n: GraphNode) => n.route!.url || "/";
      const found = (q && q !== "/" ? routes.filter((n) => fuzzyScore(url(n), q) >= 0).sort((a, b) => fuzzyScore(url(b), q) - fuzzyScore(url(a), q)) : routes.slice().sort((a, b) => url(a).localeCompare(url(b))));
      return found.slice(0, LIMIT).map((n) => ({
        key: n.id,
        label: url(n),
        kind: "route" as const,
        detail: n.route!.kind === "api" ? "api" : n.route!.kind === "segment" ? "layout" : undefined,
        run: () => (close(), reach(n.id, { file: n.filePath, line: n.loc?.line ?? 1 })),
        menu: (e) => openElementMenu(e, n.id),
      }));
    }
    if (palette === "line") {
      const m = /^:?(\d+)(?::(\d+))?$/.exec(query.trim());
      if (!m || !file) return [];
      const line = Number(m[1]);
      const col = m[2] ? Number(m[2]) - 1 : undefined;
      const label = `Go to line ${line}${col !== undefined ? `, column ${col + 1}` : ""}`;
      const run = () => (close(), reachLine({ file, line, col }));
      return [{ key: "line", label, run, menu: (e) => openMenu(e, paletteRowEntries({ kind: "line", label, run })) }];
    }
    return [];
  }, [palette, query, files, fileIds, tabs, symbols, declarations, file, commands, routes, extra, listing, project, ignored, recent, shown]);

  const pick = Math.min(at, Math.max(items.length - 1, 0));
  const placeholder = opened === "files" ? "Go to file or file:line…  (# symbol, @ in this file, : line, / route, > command)" : opened === "recent" ? "Recent files…" : palette === "symbols" ? "Go to symbol in this file…" : palette === "project" ? "Go to symbol in the project…" : "Line number (or line:column)…";
  return (
    <div className="pv-codev__palette pv-quickopen" style={under} role="dialog" aria-label={placeholder}>
      <input
        // eslint-disable-next-line jsx-a11y/no-autofocus -- a picker opened by a key: typing goes there
        autoFocus
        className="pv-codev__palette-input"
        placeholder={placeholder}
        value={typed}
        onChange={(e) => (setQuery(e.target.value), setAt(0))}
        onBlur={() => openPalette(undefined)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            onEscape();
            openPalette(undefined);
          }
          // (⌘E again: the next one, as in IDEs)
          else if (e.key === "ArrowDown" || (opened === "recent" && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e")) setAt((e.key === "ArrowDown" ? Math.min : wrap)(pick + 1, items.length - 1));
          else if (e.key === "ArrowUp") setAt(Math.max(pick - 1, 0));
          else if (e.key === "Enter") items[pick]?.run();
          else if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") {
            // ⇧F10 / the Menu key: the highlighted row's menu (the focus stays in the field; lib/menuKey.ts would take the diagram's)
            e.nativeEvent.stopPropagation();
            const r = list.current?.querySelector(`[data-i="${pick}"]`)?.getBoundingClientRect();
            if (r && items[pick]) items[pick].menu(new MouseEvent("contextmenu", { clientX: r.left + 24, clientY: r.top + r.height / 2 }));
          } else return;
          e.preventDefault();
          list.current?.querySelector(`[data-i="${e.key === "ArrowDown" ? pick + 1 : pick - 1}"]`)?.scrollIntoView({ block: "nearest" });
        }}
      />
      <div
        className="pv-codev__palette-list"
        ref={list}
        role="listbox"
        // a right / middle press keeps the field's focus, so the picker is still there for the contextmenu event
        onMouseDown={(e) => e.button !== 0 && e.preventDefault()}
        // a row opens its own (it stops the event); the list's empty space and the "No … matches" line: the pickers
        onContextMenu={(e) => openMenu(outsidePalette(e), paletteAreaEntries((mode) => openPalette(mode), () => openPalette(undefined)))}
      >
        {items.map((it, i) => (
          <div
            key={it.key}
            role="option"
            aria-selected={i === pick}
            data-i={i}
            className="pv-codev__palette-item"
            // before the input's blur closes the picker
            onMouseDown={(e) => (e.preventDefault(), e.button === 0 && it.run())}
            onContextMenu={(e) => (e.stopPropagation(), it.menu(outsidePalette(e)))}
            onMouseMove={() => i !== pick && setAt(i)}
          >
            {it.kind && <PaletteIcon kind={it.kind} />}
            <span className="pv-codev__palette-label">
              <Marked text={it.label} q={query.trim()} at={it.marks?.name} />
            </span>
            {it.detail && <span className="pv-codev__palette-detail">{it.marks ? <Marked text={it.detail} q="" at={it.marks.dir} /> : it.detail}</span>}
            {it.note && <span className="pv-codev__palette-detail">{it.note}</span>}
            {it.hint && <kbd className="pv-codev__palette-hint">{it.hint}</kbd>}
          </div>
        ))}
        {!items.length && (
          <div className="pv-codev__palette-empty">
            {palette === "commands" ? "No command matches" : palette === "routes" ? (routes.length ? "No route matches" : "This project has no routes") : palette === "line" ? (file ? "Type a line number" : "Open a file first") : palette === "symbols" ? (symbols.length ? "No symbol matches" : "This file declares no elements") : palette === "project" ? "No symbol matches" : palette === "recent" ? (recent.length > 1 ? "No recent file matches" : "The files you open are listed here") : "No file matches"}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The right-click as if it weren't in the palette: the menu takes the focus, the field's blur closes
 * the palette, and a menu rendered inside it (as menus in a dialog are, `dialogOf`) would go with it.
 */
function outsidePalette(e: ReactMouseEvent): MouseEvent {
  return { clientX: e.clientX, clientY: e.clientY, target: document.body, preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation() } as unknown as MouseEvent;
}

function PaletteIcon({ kind }: { kind: GraphNode["kind"] }) {
  const Icon = KIND_META[kind].icon;
  return (
    <span className="pv-codev__palette-icon" data-kind={kind} aria-hidden>
      <Icon size={14} />
    </span>
  );
}

/** The text with the letters the query matched in bold (VS Code's quick open); `at` gives them when already known. */
function Marked({ text, q, at: given }: { text: string; q: string; at?: number[] }) {
  const at = given ? new Set(given) : q ? new Set(fuzzyMatches(text, q)) : undefined;
  if (!at?.size) return <>{text}</>;
  return <>{[...text].map((ch, i) => (at.has(i) ? <b key={i}>{ch}</b> : ch))}</>;
}
