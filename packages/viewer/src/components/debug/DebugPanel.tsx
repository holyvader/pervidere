import type { DebugConsoleEntry, DebugFrame, DebugStatus, LiveValue } from "@rae/schema";
import { consoleFormat, plainConsoleText } from "../../lib/consoleFormat.ts";
import { parseLog } from "../../lib/logParse.ts";
import { LinkText, LogEventRow } from "../output/LogEvents.tsx";
import { ActionIconButton, SegmentedControl, Select } from "@rae/design-system";
import { IconChevronDown, IconChevronRight, IconClear, IconClose, IconDebug, IconLogpoint, IconServer, IconPause, IconResume, IconStepInto, IconStepOut, IconStepOver, IconTests } from "@rae/design-system/icons";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { openCode } from "../../lib/codeEditor.ts";
import {
  addWatch,
  type ConsoleFilter,
  clearConsole,
  debugCommand,
  debugServer,
  evaluateInConsole,
  followDebugger,
  loadRef,
  pausedWhere,
  removeAllBreakpoints,
  removeBreakpoint,
  removeWatch,
  selectFrame,
  setAllEnabled,
  setBreakpoint,
  serverScript,
  setPauseOnExceptions,
  shortSite,
  useDebugger,
} from "../../lib/debugger.ts";
import { scriptLinkFile, useScripts } from "../../lib/scripts.ts";
import { useTests } from "../../lib/tests.ts";
import { debugRunMenu, showRunInTests } from "../tests/testsMenu.tsx";
import { debugRunLine } from "../../lib/testsView.ts";
import { useExplorer } from "../../store.ts";
import { usePreviewDebug } from "../../lib/previewDebug.ts";
import { ValueRow, ValueText } from "./ValueTree.tsx";
import "./debug.css";
import { copyText, groups } from "../menus/elementMenu.tsx";
import { openMenu } from "../menus/menuHost.ts";
import { selectedTextAt, selectionGroup } from "../menus/textMenu.tsx";

/*
 * The bottom panel's Debug tab (DevTools' Sources sidebar + Console, VS Code's Run and Debug):
 * the toolbar (F8 resume / pause, F10 step over, F11 into, ⇧F11 out), then Scope, Watch, Call
 * stack and Breakpoints on the left, the page's console (its own logs and the logpoints', told
 * apart by a badge) with an input on the right.
 */
export function DebugPanel() {
  const status = useDebugger((s) => s.status);
  const error = useDebugger((s) => s.error);
  // (re-rendered while a server's pause is pending)
  useDebugger((s) => s.pausing);
  const preview = useDebugger((s) => s.preview);
  const on = usePreviewDebug((s) => s.on);
  const paused = status?.paused;
  // the server's state shows as soon as the tab does (a pause from another window, a debug run)
  useEffect(() => followDebugger(), []);
  return (
    <div className="rae-dbg">
      <div className="rae-dbg__side">
        <Toolbar status={status} />
        <StatusLine status={status} error={error} on={on} preview={preview} />
        <ServerLine status={status} />
        <TestRunLine />
        <div className="rae-dbg__sections">
          {/* VS Code's order: the variables first, the stack after */}
          {paused && <Scope />}
          <Watch />
          {paused && <CallStack frames={paused.frames} asyncFrom={paused.asyncFrom} />}
          <Breakpoints />
        </div>
      </div>
      <Console />
    </div>
  );
}

function Toolbar({ status }: { status?: DebugStatus }) {
  const paused = !!status?.paused;
  // the page, or a paused server process (a server pauses at breakpoints, not by the button)
  const can = !!status?.attached || paused;
  const anyRuntime = !!status?.attached || !!status?.servers?.length;
  return (
    <div className="rae-dbg__toolbar" role="toolbar" aria-label="Debugger">
      {paused ? (
        <ActionIconButton label="Resume (F8)" icon={<IconResume />} size="2xs" color="green.fg" disabled={!can} onClick={() => debugCommand("resume")} />
      ) : (
        <ActionIconButton label="Pause (F8)" icon={<IconPause />} size="2xs" disabled={!anyRuntime} onClick={() => debugCommand("pause")} />
      )}
      <ActionIconButton label="Step over (F10)" icon={<IconStepOver />} size="2xs" disabled={!paused} onClick={() => debugCommand("stepOver")} />
      <ActionIconButton label="Step into (F11)" icon={<IconStepInto />} size="2xs" disabled={!paused} onClick={() => debugCommand("stepInto")} />
      <ActionIconButton label="Step out (Shift+F11)" icon={<IconStepOut />} size="2xs" disabled={!paused} onClick={() => debugCommand("stepOut")} />
      <span className="rae-dbg__spacer" />
      <Select
        size="xs"
        label="Pause on exceptions"
        value={status?.pauseOnExceptions ?? "none"}
        disabled={!anyRuntime}
        options={[
          { value: "none", label: "Exceptions: don't stop" },
          { value: "uncaught", label: "Exceptions: uncaught" },
          { value: "all", label: "Exceptions: all" },
        ]}
        onValueChange={(v) => setPauseOnExceptions(v as DebugStatus["pauseOnExceptions"])}
      />
    </div>
  );
}

function StatusLine({ status, error, on, preview }: { status?: DebugStatus; error?: string; on: boolean; preview?: string }) {
  let text: ReactNode;
  let tone = "";
  if (status?.paused) {
    const f = status.paused.frames[useDebugger.getState().frame];
    text = (
      <>
        {pausedWhere(status.paused)}
        {f?.file ? ` in ${f.name} (${shortSite(f.file, f.line)})` : ""}
      </>
    );
    tone = "paused";
  } else if (useDebugger.getState().pausing) {
    text = "Pausing: the server stops as soon as it runs code (load a page of it).";
    tone = "paused";
  } else if (status && !status.available) {
    text = `Page: ${status.why ?? "breakpoints, logpoints and stepping in the page need the desktop app (values in the live preview work here too)."}`;
    tone = "muted";
  } else if (!on) text = "Page: turn Debug on in the live preview to stop the page at breakpoints.";
  else if (!preview) text = "Page: open the live preview: breakpoints stop the page shown there.";
  else if (error && !status?.attached) {
    text = error;
    tone = "error";
  } else if (status?.attached) text = "Page: running. Set a breakpoint in the Code view's gutter (left of the line numbers).";
  else text = "Page: connecting to the preview…";
  return (
    <p className={`rae-dbg__status${tone ? ` rae-dbg__status--${tone}` : ""}`} role="status">
      {text}
    </p>
  );
}

/**
 * The dev server's side (option C): its Node processes stop at the same breakpoints once it runs
 * with the debugger (the inspector on). One button (re)starts it so.
 */
function ServerLine({ status }: { status?: DebugStatus }) {
  // re-rendered as runs start and stop
  useScripts((s) => s.runs);
  useScripts((s) => s.info);
  const server = serverScript();
  if (!server) return null;
  const processes = status?.servers ?? [];
  const project = processes.filter((p) => p.scripts > 0).length;
  if (server.running && server.debug)
    return (
      <div className="rae-dbg__server" role="status">
        <IconServer size={12} />
        <span className="rae-dbg__servertext">
          Server: <code>{server.script}</code> runs with the debugger
          {!processes.length ? ": starting…" : project ? ": ready" : ": ready once a page loads your server code"}
        </span>
        <button type="button" className="rae-dbg__link" onClick={() => void debugServer(false)} title={`Stops ${server.script} and starts it again without Node's inspector`}>
          Restart without debugger
        </button>
      </div>
    );
  return (
    <div className="rae-dbg__server">
      <IconServer size={12} />
      <span className="rae-dbg__servertext">Server components, route handlers and actions stop at breakpoints too once the dev server runs with the debugger.</span>
      <button type="button" className="rae-dbg__btn" onClick={() => void debugServer(true)} title={`${server.running ? "Restart" : "Start"} ${server.script} with Node's inspector on`}>
        <IconDebug size={12} /> {server.running ? `Restart ${server.script} with debugger` : `Start ${server.script} with debugger`}
      </button>
    </div>
  );
}

/** A debug test run that's over (spec F7): said here, where its pauses were; Show in Tests goes to its results. */
function TestRunLine() {
  const run = useTests((s) => s.run);
  const line = debugRunLine(run);
  if (!line || !run) return null;
  return (
    <div className="rae-dbg__server" role="status" data-testrun="" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => debugRunMenu(run))}>
      <IconTests size={12} />
      <span className="rae-dbg__servertext">{line}</span>
      <button type="button" className="rae-dbg__link" onClick={() => showRunInTests(run)}>
        Show in Tests
      </button>
    </div>
  );
}

/** A file the scanner found to be server-only (a server component, a route handler, `"use server"`, server-only imports). */
function isServerFile(file: string): boolean {
  const snap = useExplorer.getState().snapshot;
  if (!snap) return false;
  for (const n of Object.values(snap.nodes)) if (n.filePath === file && n.moduleType === "server") return true;
  return false;
}

function Section({ title, count, actions, children, defaultOpen = true }: { title: string; count?: number; actions?: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="rae-dbg__section">
      <header className="rae-dbg__head">
        <button type="button" className="rae-dbg__headbtn" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
          {title}
          {count !== undefined && <span className="rae-dbg__count">{count}</span>}
        </button>
        {open && actions}
      </header>
      {open && <div className="rae-dbg__body">{children}</div>}
    </section>
  );
}

function CallStack({ frames, asyncFrom }: { frames: DebugFrame[]; asyncFrom?: number }) {
  const selected = useDebugger((s) => s.frame);
  const [showLib, setShowLib] = useState(false);
  // runs of library frames fold into one row (DevTools' "ignore list"), unless shown
  const rows: ({ kind: "frame"; f: DebugFrame; i: number } | { kind: "fold"; n: number; at: number } | { kind: "async" })[] = [];
  frames.forEach((f, i) => {
    if (asyncFrom !== undefined && i === asyncFrom) rows.push({ kind: "async" });
    const last = rows[rows.length - 1];
    if (f.library && !showLib && i !== selected) {
      if (last?.kind === "fold") last.n++;
      else rows.push({ kind: "fold", n: 1, at: i });
    } else rows.push({ kind: "frame", f, i });
  });
  return (
    <Section title="Call stack" count={frames.length}>
      <ul className="rae-dbg__list" aria-label="Call stack">
        {rows.map((r) =>
          r.kind === "async" ? (
            <li key="async" className="rae-dbg__sep">
              async
            </li>
          ) : r.kind === "fold" ? (
            <li key={`fold${r.at}`}>
              <button type="button" className="rae-dbg__fold" onClick={() => setShowLib(true)}>
                {r.n} library frame{r.n === 1 ? "" : "s"}
              </button>
            </li>
          ) : (
            <li
              key={`f${r.i}`}
              onContextMenu={(e) =>
                openMenu(
                  e,
                  groups(
                    [
                      { type: "item", value: "go", label: "Go to frame", disabled: !r.f.id, onSelect: () => selectFrame(r.i) },
                      ...(r.f.file ? [{ type: "item" as const, value: "code", label: "Open in Code", onSelect: () => openCode({ file: r.f.file!, line: r.f.line ?? 1 }) }] : []),
                    ],
                    [
                      { type: "item", value: "copy-frame", label: "Copy frame", onSelect: () => copyText(`${r.f.name} (${r.f.file ? `${r.f.file}:${r.f.line}` : r.f.url})`, "the frame") },
                      { type: "item", value: "copy-stack", label: "Copy call stack", onSelect: () => copyText(frames.map((f) => `at ${f.name} (${f.file ? `${f.file}:${f.line}` : f.url})`).join("\n"), "the call stack") },
                    ],
                    [{ type: "item", value: "lib", label: showLib ? "Fold library frames" : "Show library frames", onSelect: () => setShowLib(!showLib) }],
                  ),
                  r.f.name,
                )
              }
            >
              <button
                type="button"
                className="rae-dbg__frame"
                aria-current={r.i === selected || undefined}
                disabled={!r.f.id}
                onClick={() => selectFrame(r.i)}
                title={r.f.file ? `${r.f.file}:${r.f.line}` : r.f.url}
              >
                <span className="rae-dbg__fname">{r.f.name}</span>
                <span className="rae-dbg__fsite">{r.f.file ? shortSite(r.f.file, r.f.line) : (r.f.url.split("/").pop() ?? "")}</span>
              </button>
            </li>
          ),
        )}
      </ul>
      {showLib && (
        <button type="button" className="rae-dbg__fold" onClick={() => setShowLib(false)}>
          Fold library frames
        </button>
      )}
    </Section>
  );
}

const SCOPE_NAMES: Record<string, string> = { local: "Local", closure: "Closure", block: "Block", script: "Script", module: "Module", global: "Global", catch: "Catch", with: "With", eval: "Eval" };

function Scope() {
  const frame = useDebugger((s) => s.status?.paused?.frames[s.frame]);
  if (!frame) return null;
  // Local opens (as DevTools), else the first scope that isn't the global one
  const local = frame.scopes.findIndex((sc) => sc.type === "local");
  const openScope = local >= 0 ? local : frame.scopes.findIndex((sc) => sc.type !== "global");
  return (
    <Section title="Scope">
      <div role="tree" aria-label="Scope" className="rae-live__tree">
        {frame.self && frame.self.t !== "undefined" && <ValueRow key={`${frame.id}this`} inst={0} path={{ section: "this", keys: [] }} label="this" value={frame.self} depth={0} load={loadRef} />}
        {frame.scopes.map((sc, i) => (
          <ValueRow
            key={`${frame.id}:${i}`}
            inst={0}
            path={{ section: sc.type === "global" ? "window" : "", keys: [] }}
            label={`${SCOPE_NAMES[sc.type] ?? sc.type}${sc.name && sc.type === "closure" ? ` (${sc.name})` : ""}`}
            value={sc.value}
            depth={0}
            defaultOpen={i === openScope}
            load={scopeLoad}
          />
        ))}
      </div>
    </Section>
  );
}

/** A scope's variables, sorted as DevTools does (`this` first, then by name). */
const scopeLoad = async (v: LiveValue): Promise<LiveValue | null> => {
  const r = await loadRef(v);
  if (r?.t === "object") r.entries.sort((a, b) => a[0].localeCompare(b[0]));
  return r;
};

function Watch() {
  const watches = useDebugger((s) => s.watches);
  const values = useDebugger((s) => s.watchValues);
  const paused = useDebugger((s) => !!s.status?.paused);
  const [text, setText] = useState("");
  return (
    <Section title="Watch" count={watches.length || undefined}>
      <ul className="rae-dbg__list" aria-label="Watch expressions">
        {watches.map((w) => {
          const v = values[w];
          return (
            <li
              key={w}
              className="rae-dbg__watch"
              onContextMenu={(e) =>
                openMenu(e, [
                  { type: "item", value: "copy", label: "Copy expression", onSelect: () => copyText(w, "the expression") },
                  { type: "item", value: "remove", label: "Remove watch", onSelect: () => removeWatch(w) },
                ])
              }
            >
              {v?.value ? (
                <div className="rae-live__tree rae-dbg__grow">
                  <ValueRow inst={0} path={{ section: w, keys: [] }} label={w} value={v.value} depth={0} load={loadRef} />
                </div>
              ) : (
                <span className="rae-dbg__grow rae-live__row">
                  <span className="rae-live__k">{w}</span>
                  <span className="rae-live__colon">:</span>
                  <span className={v?.error ? "rae-dbg__err" : "rae-dbg__muted"}>{v?.error ?? (paused ? "…" : "not available (not paused)")}</span>
                </span>
              )}
              <ActionIconButton label={`Remove ${w}`} icon={<IconClose />} size="2xs" color="fg.subtle" onClick={() => removeWatch(w)} />
            </li>
          );
        })}
      </ul>
      <input
        className="rae-dbg__input"
        aria-label="Add a watch expression"
        placeholder="Add an expression to watch…"
        spellCheck={false}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && text.trim()) {
            addWatch(text);
            setText("");
          }
        }}
      />
    </Section>
  );
}

function Breakpoints() {
  const list = useDebugger((s) => s.breakpoints);
  const bindings = useDebugger((s) => s.status?.bindings);
  const attached = useDebugger((s) => !!s.status?.attached);
  // re-rendered as the dev server starts and stops
  useScripts((s) => s.runs);
  const server = serverScript();
  const serverDebug = !!server?.running && server.debug;
  const bound = useMemo(() => new Map(bindings?.map((b) => [b.id, b]) ?? []), [bindings]);
  const sorted = useMemo(() => [...list].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line), [list]);
  return (
    <Section
      title="Breakpoints"
      count={list.length || undefined}
      actions={
        list.length > 0 && (
          <span className="rae-dbg__actions">
            <button type="button" className="rae-dbg__link" onClick={() => setAllEnabled(!list.every((b) => b.enabled))}>
              {list.every((b) => b.enabled) ? "Disable all" : "Enable all"}
            </button>
            <button type="button" className="rae-dbg__link" onClick={removeAllBreakpoints}>
              Remove all
            </button>
          </span>
        )
      }
    >
      {list.length === 0 ? (
        <p className="rae-dbg__muted rae-dbg__pad">None yet. Click left of a line number in the Code view; right-click there for a condition or a logpoint.</p>
      ) : (
        <ul className="rae-dbg__list" aria-label="Breakpoints">
          {sorted.map((b) => {
            const bind = bound.get(b.id);
            const line = bind?.line ?? b.line;
            return (
              <li
                key={b.id}
                className="rae-dbg__bp"
                onContextMenu={(e) =>
                  !(e.target as HTMLElement).closest("input") &&
                  openMenu(
                    e,
                    groups(
                      [{ type: "item", value: "go", label: "Go to line", onSelect: () => openCode({ file: b.file, line }) }],
                      [
                        { type: "item", value: "toggle", label: b.enabled ? "Disable" : "Enable", onSelect: () => setBreakpoint(b.file, b.line, { enabled: !b.enabled }) },
                        { type: "item", value: "all", label: list.every((x) => x.enabled) ? "Disable all" : "Enable all", onSelect: () => setAllEnabled(!list.every((x) => x.enabled)) },
                      ],
                      [{ type: "item", value: "copy", label: "Copy path:line", onSelect: () => copyText(`${b.file}:${line}`, "path and line") }],
                      [
                        { type: "item", value: "remove", label: "Remove", onSelect: () => removeBreakpoint(b.id) },
                        { type: "item", value: "remove-all", label: "Remove all", onSelect: removeAllBreakpoints },
                      ],
                    ),
                    shortSite(b.file, line),
                  )
                }
              >
                <input type="checkbox" className="rae-dbg__check" checked={b.enabled} onChange={(e) => setBreakpoint(b.file, b.line, { enabled: e.target.checked })} aria-label={`Enabled: ${shortSite(b.file, line)}`} />
                <button type="button" className="rae-dbg__bpsite" onClick={() => openCode({ file: b.file, line })} title={`${b.file}:${line}`}>
                  {b.log && <IconLogpoint size={12} className="rae-dbg__lpicon" aria-label="Logpoint" />}
                  <span>{shortSite(b.file, line)}</span>
                  {(b.log || b.condition) && <code className="rae-dbg__bpexpr">{b.log ?? `when ${b.condition}`}</code>}
                  {attached && b.enabled && bind && !bind.bound && !(serverDebug && isServerFile(b.file)) && <span className="rae-dbg__muted"> not in the page yet</span>}
                  {!!bind?.hits && <span className="rae-dbg__count">{bind.hits}×</span>}
                </button>
                <ActionIconButton label={`Remove ${shortSite(b.file, line)}`} icon={<IconClose />} size="2xs" color="fg.subtle" onClick={() => removeBreakpoint(b.id)} />
                {b.enabled && !serverDebug && server && isServerFile(b.file) && (
                  // server code only stops once the dev server runs with the debugger: say so where it's set
                  <button type="button" className="rae-dbg__link rae-dbg__bpfix" onClick={() => void debugServer(true)} title={`${b.file} runs on the server: it stops once ${server.script} runs with the debugger`}>
                    Server code: {server.running ? "restart" : "start"} {server.script} with debugger
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

/** A `path:line` link in a console message (LinkText, a parsed stack), or undefined. */
function consoleLinkAt(target: EventTarget): { file: string; line: number; col?: number } | undefined {
  const link = (target as HTMLElement).closest<HTMLElement>("[data-log-file]");
  return link ? { file: link.dataset.logFile!, line: Number(link.dataset.logLine), ...(link.dataset.logCol ? { col: Number(link.dataset.logCol) } : {}) } : undefined;
}

/** Opens a console link in Code: a path inside the project (relative ones are from its root). */
function openConsoleLink(at: { file: string; line: number; col?: number }) {
  const root = useExplorer.getState().snapshot?.rootDir;
  const rel = scriptLinkFile(at.file, root, root);
  if (!rel) return useExplorer.getState().notify(`${at.file} is outside the project: the Code view opens the project's own files`);
  const st = useExplorer.getState();
  if (st.viewMode !== "code" && st.beside !== "code") st.setViewMode("code");
  openCode({ file: rel, line: at.line, ...(at.col ? { col: at.col } : {}) });
}

/**
 * A console message's arguments: the format string read (`%c` styles, `%s` `%d` `%o`…), links in
 * its text; a message that is one structured log line, a stack or a request (a server's JSON
 * logger, an error's stack) drawn as an output event that opens in place.
 */
function ConsoleArgs({ args }: { args: LiveValue[] }) {
  const [open, setOpen] = useState(false);
  const segs = consoleFormat(args);
  const plain = plainConsoleText(segs);
  const parsed = plain !== undefined && plain.length < 200_000 ? parseLog(plain, { group: true }).filter((x) => x.kind !== "text" || x.raw.trim()) : undefined;
  if (parsed && parsed.length === 1 && parsed[0]!.kind !== "text") {
    return (
      <span className="rae-dbg__args rae-dbg__parsed">
        <LogEventRow e={parsed[0]!} ekey="0" open={open} onToggle={() => setOpen(!open)} root={useExplorer.getState().snapshot?.rootDir} />
      </span>
    );
  }
  return (
    <span className="rae-dbg__args">
      <span className="rae-dbg__fmt">
        {segs.map((sg, i) =>
          "text" in sg ? (
            <span key={i} className="rae-dbg__str" style={sg.style}>
              <LinkText text={sg.text} />
            </span>
          ) : sg.value.t === "string" ? (
            <span key={i} className="rae-dbg__str">
              {sg.value.v}
            </span>
          ) : sg.value.t === "more" && sg.value.ref ? (
            <span key={i} className="rae-live__tree rae-dbg__inline">
              <ValueRow inst={0} path={{ section: "", keys: [] }} label="" value={sg.value} depth={0} load={loadRef} />
            </span>
          ) : (
            <ValueText key={i} value={sg.value} />
          ),
        )}
      </span>
    </span>
  );
}

/** Rows the console draws (the latest); the rest are kept, counted. */
const SHOWN_MAX = 300;

const LEVEL_LABEL: Record<DebugConsoleEntry["level"], string> = { log: "", info: "info", warn: "warning", error: "error", debug: "debug", result: "" };

function Console() {
  const entries = useDebugger((s) => s.console);
  const filter = useDebugger((s) => s.filter);
  const paused = useDebugger((s) => s.status?.paused?.frames[s.frame]);
  const attached = useDebugger((s) => !!s.status?.attached || !!s.status?.paused);
  const verbose = useDebugger((s) => s.verbose);
  const [text, setText] = useState("");
  const [past, setPast] = useState<string[]>([]);
  const [at, setAt] = useState(-1);
  // console.debug (the dev server's own chatter) only with Verbose, as DevTools' default levels
  const shown = entries.filter(
    (e) => (verbose || e.level !== "debug") && (filter === "all" || (filter === "logpoints" ? !!e.logpoint : filter === "server" ? e.source === "server" && !e.logpoint : !e.logpoint && e.source !== "server")),
  );
  const logpoints = entries.filter((e) => e.logpoint).length;
  const fromServer = entries.some((e) => e.source === "server");
  return (
    <div className="rae-dbg__console">
      <div className="rae-dbg__ctools">
        <SegmentedControl
          label="Show"
          value={filter}
          onValueChange={(v) => useDebugger.setState({ filter: v as ConsoleFilter })}
          options={[
            { value: "all", label: "All" },
            { value: "page", label: "Page" },
            ...(fromServer || filter === "server" ? [{ value: "server", label: "Server" }] : []),
            { value: "logpoints", label: `Logpoints${logpoints ? ` (${logpoints})` : ""}` },
          ]}
        />
        <span className="rae-dbg__spacer" />
        <label className="rae-dbg__verbose">
          <input type="checkbox" checked={verbose} onChange={(e) => useDebugger.setState({ verbose: e.target.checked })} /> Verbose
        </label>
        <ActionIconButton label="Clear the console" icon={<IconClear />} size="2xs" color="fg.subtle" onClick={clearConsole} />
      </div>
      <ol
        className="rae-dbg__log"
        aria-label="Console"
        onClick={(e) => {
          const at = consoleLinkAt(e.target);
          if (at && !window.getSelection()?.toString()) openConsoleLink(at);
        }}
        onContextMenu={(e) => {
          const li = (e.target as HTMLElement).closest<HTMLElement>(".rae-dbg__entry");
          const at = consoleLinkAt(e.target);
          openMenu(e, () =>
            groups(
              at
                ? [
                    { type: "item", value: "open-at", label: "Open at line", onSelect: () => openConsoleLink(at) },
                    { type: "item", value: "copy-line", label: "Copy path:line", onSelect: () => copyText(`${at.file}:${at.line}`, "path and line") },
                  ]
                : [],
              selectionGroup(selectedTextAt(e.target)),
              li ? [{ type: "item", value: "copy-entry", label: "Copy message", onSelect: () => copyText((li.textContent ?? "").trim(), "the message") }] : [],
              [
                { type: "item", value: "copy-all", label: "Copy console", disabled: !shown.length, onSelect: () => copyText(shown.map((x) => (document.querySelector(`[data-seq="${x.seq}"]`)?.textContent ?? "").trim()).filter(Boolean).join("\n"), "the console") },
                { type: "item", value: "clear", label: "Clear console", onSelect: clearConsole },
              ],
            ),
          );
        }}
      >
        {shown.length === 0 && (
          <li className="rae-dbg__muted rae-dbg__pad">
            {filter === "logpoints" ? "No logpoint has logged yet." : filter === "server" ? "Nothing logged by your server code yet." : "The page's console.log, warnings and errors show here, with your logpoints (and your server code's, when it runs with the debugger)."}
          </li>
        )}
        {shown.length > SHOWN_MAX && <li className="rae-dbg__muted rae-dbg__pad">{shown.length - SHOWN_MAX} earlier entries not shown</li>}
        {shown.slice(-SHOWN_MAX).map((e) => (
          <li key={e.seq} data-seq={e.seq} className={`rae-dbg__entry rae-dbg__entry--${e.level}${e.logpoint ? " rae-dbg__entry--lp" : ""}`}>
            {e.source === "server" && (
              <span className="rae-dbg__srvbadge" title="Logged on the dev server (Node), not in the page">
                server
              </span>
            )}
            {e.logpoint && (
              <span className="rae-dbg__lpbadge" title="Logged by your logpoint, not by the app's code">
                <IconLogpoint size={11} /> logpoint
              </span>
            )}
            {LEVEL_LABEL[e.level] && <span className="rae-dbg__sr">{LEVEL_LABEL[e.level]}: </span>}
            <ConsoleArgs args={e.args} />
            {e.at && (
              <button type="button" className="rae-dbg__at" onClick={() => openCode({ file: e.at!.file, line: e.at!.line })} title={`${e.at.file}:${e.at.line}`}>
                {shortSite(e.at.file, e.at.line)}
              </button>
            )}
          </li>
        ))}
      </ol>
      <input
        className="rae-dbg__input rae-dbg__prompt"
        aria-label={paused ? `Evaluate in ${paused.name}` : "Evaluate in the page"}
        placeholder={!attached ? "Evaluate (when the preview is attached, or the server is paused)" : paused ? `› evaluate in ${paused.name}…` : "› evaluate in the page…"}
        disabled={!attached}
        spellCheck={false}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && text.trim()) {
            void evaluateInConsole(text);
            setPast((p) => [...p.filter((x) => x !== text), text].slice(-50));
            setAt(-1);
            setText("");
          } else if (e.key === "ArrowUp" && past.length) {
            e.preventDefault();
            const i = at < 0 ? past.length - 1 : Math.max(0, at - 1);
            setAt(i);
            setText(past[i]!);
          } else if (e.key === "ArrowDown" && at >= 0) {
            e.preventDefault();
            const i = at + 1;
            if (i >= past.length) {
              setAt(-1);
              setText("");
            } else {
              setAt(i);
              setText(past[i]!);
            }
          }
        }}
      />
    </div>
  );
}
