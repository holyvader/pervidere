import { Button, FormField, Input, Popover, SearchInput, SearchSelect, Select, Spinner, TagChip } from "@pervidere/design-system";
import { IconClose, IconFilter } from "@pervidere/design-system/icons";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { projectFiles } from "../../lib/allChanges.ts";
import { clearFilter, clearFilters, clearGoTo, FAVORITES_KEY, goTo, goToCommit, setFilters, useGitLog } from "../../lib/gitLog.ts";
import { CALM, dateError, filterChips, type DatePreset, type GitLogFilters, hidesGraph, shortSha } from "../../lib/gitLogModel.ts";
import { readSetting } from "../../lib/settings.ts";
import { useExplorer } from "../../store.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { customDatesMenu, filterChipMenu, GRAPH_HIDDEN_TEXT, gotoRowMenu, graphHiddenMenu, onDialogMenu, pathOptionMenu } from "./gitLogMenus.tsx";
import { branchFilterOptions, checkPath } from "./gitLogView.ts";

/*
 * The log's filter bar (spec F5): Go to (a sha or its first characters, a branch, a tag), then
 * Branch · Author · Date · Path · Text, the active filters as chips (✕ each, Clear all) and the
 * "Graph hidden while filtering" note. Narrow (< 560 px) the filters fold into a "Filters ▾" popover.
 * Text and author are debounced (300 ms); a newer request replaces an older one (lib/gitLog.ts).
 */

export function LogFilters() {
  const filters = useGitLog((s) => s.filters);
  const filtered = useGitLog((s) => s.filtered);
  // the fields start from the store's values again when a filter changed elsewhere
  const epoch = useGitLog((s) => s.epoch);
  const [more, setMore] = useState(false);
  const chips = filterChips(filters);
  const hidden = hidesGraph(filters) || filtered;
  return (
    <div className="pv-gitlog__filters" role="toolbar" aria-label="Log filters">
      <GoTo />
      <div className="pv-gitlog__wide">
        <Fields key={epoch} />
      </div>
      <span className="pv-gitlog__narrow">
        <Popover
          open={more}
          onOpenChange={setMore}
          label="Filters"
          placement="bottom-start"
          width="320px"
          trigger={
            <button type="button" className="pv-gitlog__fbtn" data-on={chips.length > 0 || undefined}>
              <IconFilter size={12} /> Filters ▾
            </button>
          }
        >
          <div className="pv-gitlog__fpop">
            <Fields key={epoch} stacked />
          </div>
        </Popover>
      </span>
      {chips.length > 0 && (
        <span className="pv-gitlog__chips" aria-label="Active filters">
          {chips.map((c) => (
            <span key={c.key} tabIndex={0} data-menu="" data-chip={c.key} onContextMenu={(e) => openMenu(e, filterChipMenu(c.key))} style={{ display: "inline-flex", alignItems: "center" }}>
              <TagChip color="selection.solid" mono={c.key.startsWith("ref:") || c.key === "file"}>
                {c.label}
                <button type="button" aria-label={`Clear ${c.label}`} onClick={() => clearFilter(c.key)} style={{ all: "unset", cursor: "pointer", display: "inline-flex" }}>
                  <IconClose size={11} />
                </button>
              </TagChip>
            </span>
          ))}
          <Button size="2xs" variant="ghost" onClick={clearFilters}>
            Clear all
          </Button>
        </span>
      )}
      {hidden && (
        <span className="pv-gitlog__graphnote" tabIndex={0} data-menu="" data-graph-note="" onContextMenu={(e) => openMenu(e, graphHiddenMenu())}>
          <IconFilter size={12} /> {GRAPH_HIDDEN_TEXT}
        </span>
      )}
    </div>
  );
}

// ── Go to ───────────────────────────────────────────────────────────────────────────────────────

function GoTo() {
  const goto = useGitLog((s) => s.goto);
  const [text, setText] = useState("");
  const [hi, setHi] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const matches = goto.state === "ambiguous" ? (goto.matches ?? []) : [];
  const pickMatch = (i: number) => {
    const m = matches[i];
    if (!m) return;
    clearGoTo();
    void goToCommit(m.commit.sha);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const stop = () => (e.preventDefault(), e.stopPropagation());
    if (e.key === "Enter") {
      stop();
      if (matches.length) return pickMatch(hi);
      setHi(0);
      return void goTo(text);
    }
    if (e.key === "ArrowDown" && matches.length) return stop(), setHi((h) => Math.min(matches.length - 1, h + 1));
    if (e.key === "ArrowUp" && matches.length) return stop(), setHi((h) => Math.max(0, h - 1));
    if (e.key === "Escape") {
      stop();
      if (goto.state !== "idle") return clearGoTo();
      field.current?.closest(".pv-gitlog")?.querySelector<HTMLElement>(".pv-gitlog__grid")?.focus();
    }
  };
  return (
    <div className="pv-gitlog__goto" data-goto="">
      <SearchInput ref={field} size="xs" value={text} placeholder="Hash, branch or tag" aria-label="Go to a commit: hash, branch or tag" onValueChange={(v) => (setText(v), goto.state !== "idle" && goto.state !== "resolving" && clearGoTo())} onKeyDown={onKey} />
      {goto.state === "resolving" && <span className="pv-gitlog__spin"><Spinner size="xs" /></span>}
      {goto.state === "none" && (
        <div className="pv-gitlog__goto-msg" role="status">
          No commit, branch or tag matches “{goto.text}”
        </div>
      )}
      {matches.length > 0 && (
        <div className="pv-gitlog__goto-list" role="listbox" aria-label="Several matches: pick one">
          <header>Several matches: pick one</header>
          {matches.map((m, i) => (
            <div
              key={`${m.kind}:${m.name ?? m.commit.sha}`}
              role="option"
              aria-selected={i === hi}
              className="pv-gitlog__goto-row"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pickMatch(i)}
              onContextMenu={(e) => openMenu(e, gotoRowMenu(m.commit.sha, () => pickMatch(i)))}
            >
              {m.kind === "commit" ? (
                <>
                  <span className="pv-gitlog__mono">{shortSha(m.commit.sha)}</span>
                  <span>
                    {m.commit.subject} · {m.commit.author}
                  </span>
                </>
              ) : (
                <span>
                  {m.kind === "tag" ? "tag" : m.kind === "remote" ? "remote branch" : "branch"} <span className="pv-gitlog__mono">{m.name}</span>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      <span className="pv-gitlog__live" role="status" aria-live="polite">
        {goto.state === "none" ? "No commit matches" : ""}
      </span>
    </div>
  );
}

// ── the filters ─────────────────────────────────────────────────────────────────────────────────

const DATES: { value: "" | DatePreset; label: string }[] = [
  { value: "", label: "Any date" },
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "custom", label: "Custom…" },
];

let textTimer: ReturnType<typeof setTimeout> | undefined;
/** Typing in a text filter: applied after a 300 ms pause (F5.13). */
function debounced(patch: Partial<GitLogFilters>) {
  if (textTimer) clearTimeout(textTimer);
  textTimer = setTimeout(() => ((textTimer = undefined), setFilters(patch, { typing: true })), CALM.textDebounceMs);
}
/** A filter set elsewhere (a chip's ✕, a menu) drops a pending typed one. */
useGitLog.subscribe((s, prev) => {
  if (s.epoch !== prev.epoch && textTimer) {
    clearTimeout(textTimer);
    textTimer = undefined;
  }
});

function Fields({ stacked }: { stacked?: boolean }) {
  const refs = useGitLog((s) => s.refs);
  const dir = useGitLog((s) => s.dir);
  const filters = useGitLog((s) => s.filters);
  const favourites = useMemo(() => (dir ? readSetting<string[]>(FAVORITES_KEY(dir), []) : []), [dir]);
  const options = useMemo(() => branchFilterOptions(refs, favourites), [refs, favourites]);
  const [author, setAuthor] = useState(filters.author ?? "");
  const [grep, setGrep] = useState(filters.grep ?? "");
  const [custom, setCustom] = useState(false);
  const wrap = (label: string, el: React.ReactNode) => (stacked ? <FormField label={label}>{el}</FormField> : el);
  return (
    <>
      {wrap(
        "Branch",
        <span style={{ width: stacked ? "100%" : 150, display: "inline-block" }} data-branch-filter="">
          <SearchSelect
            size="xs"
            label="Branch filter"
            value=""
            placeholder={filters.refs.length ? `${filters.refs.length} selected` : "All branches"}
            options={options}
            emptyText="No branch or tag matches"
            // a favourite's option carries "fav:" (one value per option)
            onValueChange={(picked) => {
              const v = picked.replace(/^fav:/, "");
              setFilters({ refs: v === "" ? [] : filters.refs.includes(v) ? filters.refs : [...filters.refs, v] });
            }}
          />
        </span>,
      )}
      {wrap(
        "Author",
        <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
          <Input
            size="xs"
            width={stacked ? "100%" : "130px"}
            placeholder="Author"
            aria-label="Author"
            data-author-filter=""
            value={author}
            onChange={(e) => {
              setAuthor(e.target.value);
              debounced({ author: e.target.value || undefined });
            }}
          />
          {refs?.me && (
            <button
              type="button"
              className="pv-gitlog__fbtn"
              title={`Me: ${refs.me}`}
              onClick={() => {
                setAuthor(refs.me!);
                setFilters({ author: refs.me });
              }}
            >
              Me
            </button>
          )}
        </span>,
      )}
      {wrap(
        "Date",
        <span style={{ display: "inline-flex" }}>
          <Popover
            open={custom}
            onOpenChange={setCustom}
            label="Custom dates"
            placement="bottom-start"
            width="280px"
            trigger={
              <span style={{ width: stacked ? "100%" : 120, display: "inline-block" }} data-date-filter="">
                <Select
                  size="xs"
                  label="Date"
                  value={filters.datePreset ?? ""}
                  options={DATES}
                  onValueChange={(v) => (v === "custom" ? setCustom(true) : setFilters({ datePreset: (v || undefined) as DatePreset | undefined, since: undefined, until: undefined }))}
                />
              </span>
            }
          >
            <CustomDates onDone={() => setCustom(false)} />
          </Popover>
        </span>,
      )}
      {wrap("Path", <PathField stacked={stacked} />)}
      {wrap(
        "Text",
        <Input
          size="xs"
          width={stacked ? "100%" : "140px"}
          placeholder="Text in messages"
          aria-label="Text in commit messages"
          data-text-filter=""
          value={grep}
          onChange={(e) => {
            setGrep(e.target.value);
            debounced({ grep: e.target.value || undefined });
          }}
        />,
      )}
    </>
  );
}

function CustomDates({ onDone }: { onDone: () => void }) {
  const f = useGitLog((s) => s.filters);
  const [since, setSince] = useState(f.since ?? "");
  const [until, setUntil] = useState(f.until ?? "");
  const error = dateError(since || undefined, until || undefined);
  const canApply = !error && (!!since || !!until);
  const apply = () => {
    setFilters({ datePreset: "custom", since: since || undefined, until: until || undefined });
    onDone();
  };
  return (
    <div
      className="pv-gitlog__fpop"
      data-custom-dates=""
      data-menu=""
      tabIndex={-1}
      // its own menu (the date fields keep the browser's); never the panel's behind it (code review N3)
      onContextMenu={(e) => {
        e.stopPropagation();
        onDialogMenu(e, () => customDatesMenu({ apply, cancel: onDone, canApply }));
      }}
    >
      <FormField label="From" error={error === "The start is after the end" ? error : undefined}>
        <Input size="xs" type="date" value={since} onChange={(e) => setSince(e.target.value)} aria-label="From" />
      </FormField>
      <FormField label="To" error={error && error !== "The start is after the end" ? error : undefined}>
        <Input size="xs" type="date" value={until} onChange={(e) => setUntil(e.target.value)} aria-label="To" />
      </FormField>
      <div className="pv-gitlog__fieldrow">
        <Button
          size="xs"
          colorPalette="accent"
          disabled={!canApply}
          onClick={apply}
        >
          Apply
        </Button>
        <Button size="xs" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function PathField({ stacked }: { stacked?: boolean }) {
  const file = useGitLog((s) => s.filters.file);
  const dir = useGitLog((s) => s.dir);
  const root = useGitLog((s) => s.refs?.repo?.root);
  const snapshot = useExplorer((s) => s.snapshot);
  const [text, setText] = useState(file ?? "");
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const all = useMemo(() => {
    const files = snapshot ? projectFiles(snapshot) : [];
    const dirs = new Set<string>();
    for (const f of files) for (let i = f.indexOf("/"); i > 0; i = f.indexOf("/", i + 1)) dirs.add(f.slice(0, i));
    return [...[...dirs].sort(), ...files];
  }, [snapshot]);
  const q = text.trim().toLowerCase();
  const list = open && q ? all.filter((p) => p.toLowerCase().includes(q)).slice(0, 8) : [];
  const apply = (value: string) => {
    const r = checkPath(value, dir, root);
    setError(r.error);
    setOpen(false);
    if (r.error) return;
    const isDir = !!r.path && all.some((p) => p.startsWith(`${r.path}/`));
    setFilters({ file: r.path, follow: r.path ? !isDir : undefined });
  };
  return (
    <span style={{ position: "relative", display: "inline-flex", flexDirection: "column", width: stacked ? "100%" : 150 }}>
      <Input
        size="xs"
        placeholder="Path"
        aria-label="Path"
        aria-invalid={!!error || undefined}
        data-path-filter=""
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setError(undefined);
          setOpen(true);
          setHi(0);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            const v = list[hi] && open ? list[hi]! : text;
            setText(v);
            apply(v);
          } else if (e.key === "ArrowDown" && list.length) {
            e.preventDefault();
            e.stopPropagation();
            setHi((h) => Math.min(list.length - 1, h + 1));
          } else if (e.key === "ArrowUp" && list.length) {
            e.preventDefault();
            e.stopPropagation();
            setHi((h) => Math.max(0, h - 1));
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {error && (
        <span className="pv-gitlog__goto-msg" role="alert" data-path-error="">
          {error}
        </span>
      )}
      {list.length > 0 && (
        <div className="pv-gitlog__goto-list pv-gitlog__complete" role="listbox" aria-label="Paths">
          {list.map((p, i) => (
            <div
              key={p}
              role="option"
              aria-selected={i === hi}
              data-menu=""
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setText(p);
                apply(p);
              }}
              onContextMenu={(e) => {
                e.stopPropagation();
                openMenu(
                  e,
                  pathOptionMenu(p, all.some((x) => x.startsWith(`${p}/`)), () => {
                    setText(p);
                    apply(p);
                  }),
                );
              }}
            >
              {p}
            </div>
          ))}
        </div>
      )}
    </span>
  );
}
