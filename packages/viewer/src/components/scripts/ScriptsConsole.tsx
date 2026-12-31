import { ActionIconButton, Box, Button, chakra, FilterField, FilterRow, Flex, Text } from "@pervidere/design-system";
import { IconClear, IconDebug, IconMore, IconPlay, IconRescan, IconRestart, IconStop } from "@pervidere/design-system/icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { usePersistentState } from "../../lib/settings.ts";
import { type OutputView, OutputToolbar, StructuredLog } from "../output/StructuredLog.tsx";
import { firstScript, isInstall, onScreen, portOf, portTaken, runFor, type RunView, runWords, scriptLabel, scriptLinkFile, scriptPort, useScripts } from "../../lib/scripts.ts";
import { failureOf, usePackages } from "../../lib/packages.ts";
import { PackagesFailureCard } from "../packages/PackagesList.tsx";
import { wishFocus } from "../../lib/terminal.ts";
import { clearTerminalScreen, ScriptScreen } from "../terminal/TerminalPanel.tsx";
import { FreePortDialog, freePortHint } from "./FreePort.tsx";
import { RunLog } from "./RunLog.tsx";
import { isClearKey } from "./runLogMenu.tsx";
import { scriptRowMenu } from "./scriptsMenu.tsx";
import { keyHint } from "../../lib/keymap.ts";
import "./scripts.css";
import { openMenu, openMenuBelow } from "../../lib/menuHost.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { useExplorer, showCode } from "../../store.ts";

/*
 * The Scripts console: the bottom panel's Scripts tab (components/panel/BottomPanel.tsx). The folder's
 * package.json scripts on the left (state, run / stop), the chosen one's output on the right. Opened
 * from the status bar's Scripts button or a run's chip, by running a script from ⌘K (`>`), or the tab.
 */


/** A run's state as a mark: a green dot (running), ✓ or ✕. */
export function RunMark({ run }: { run?: RunView }) {
  if (!run) return <Box as="span" w="7px" flexShrink={0} />;
  const s = run.summary.status;
  if (s === "running") return <Box as="span" w="7px" h="7px" rounded="full" flexShrink={0} bg={run.summary.asks ? "diff.changed.fg" : "diff.added.solid"} title={run.summary.asks ? "waiting for your answer" : "running"} />;
  if (s === "stopped")
    return (
      <Text as="span" fontFamily="mono" fontSize="note" flexShrink={0} color="fg.subtle" title="stopped">
        ■
      </Text>
    );
  return (
    <Text as="span" fontFamily="mono" fontSize="note" flexShrink={0} color={s === "exited" ? "diff.added.fg" : "diff.removed.fg"} title={s === "exited" ? "done" : run.summary.signal ? `failed: ended by ${run.summary.signal}` : "failed"}>
      {s === "exited" ? "✓" : "✕"}
    </Text>
  );
}

export function ScriptsConsole() {
  const { open, dir, info, error, runs, selected, screens } = useScripts();
  const { run, stop, restart, show, close, dismiss, showScreen } = useScripts.getState();
  const clearLog = (name: string) => {
    const s = useScripts.getState().runs[name]?.summary;
    useScripts.getState().clearLog(name);
    if (s?.terminal) clearTerminalScreen(s.id);
  };
  const actions = { show, run: (n: string, o?: { debug?: boolean }) => void run(n, o), restart: (n: string, o?: { debug?: boolean }) => void restart(n, o), stop: (n: string) => void stop(n), dismiss: (n: string) => void dismiss(n), clearLog };
  const packages = usePackages(useShallow(({ on, start, info, ignored, never, notNow }) => ({ on, start, info, ignored, never, notNow })));
  const sheet = useRef<HTMLElement>(null);
  // the output's view (design A): Raw and Group repeats are kept, the filter is this console's
  const [raw, setRaw] = usePersistentState<boolean>("pervidere.scripts.raw", false);
  const [group, setGroup] = usePersistentState<boolean>("pervidere.scripts.group", true);
  const [filters, setFilters] = useState<Omit<OutputView, "group">>({ query: "", kind: "all", hidden: new Set() });
  const outView: OutputView = { ...filters, group };
  const setView = (v: Partial<OutputView>) => {
    if (v.group !== undefined) setGroup(v.group);
    const { group: _g, ...rest } = v;
    if (Object.keys(rest).length) setFilters((f) => ({ ...f, ...rest }));
  };

  const [query, setQuery] = useState("");
  const [freeing, setFreeing] = useState<number>();

  // Esc closes it (when focus is in it)
  useEffect(() => {
    if (open) sheet.current?.focus({ preventScroll: true });
  }, [open]);

  const picked = selected && info?.scripts[selected] !== undefined ? selected : firstScript(info?.scripts);
  const pickedRun = picked ? runs[picked] : undefined;
  const screenOn = open && onScreen(pickedRun, screens);
  // a question on screen takes the keyboard from the console (the ▶ just pressed), never from an editor or a chat
  useEffect(() => {
    const at = document.activeElement;
    if (screenOn && (!at || at === document.body || sheet.current?.contains(at))) wishFocus();
  }, [screenOn, pickedRun?.summary.id]);

  const failure = useMemo(() => (open ? failureOf(pickedRun, dir, packages) : undefined), [open, pickedRun, dir, packages]);
  if (!open) return null;
  const names = Object.keys(info?.scripts ?? {});
  const listed = names.filter((n) => scriptLabel(n).toLowerCase().includes(query.trim().toLowerCase()));
  const current = picked;
  const view = pickedRun;
  const running = view?.summary.status === "running";
  const port = current && !isInstall(current) ? scriptPort(info?.scripts[current], view) : undefined;
  const taken = view ? portTaken(view.log) : undefined;
  const menuOf = (name: string, freeable?: number) =>
    scriptRowMenu(name, { command: info?.scripts[name], run: runs[name], install: isInstall(name), port: freeable }, { ...actions, freePort: setFreeing, ...(info ? { openPackageJson: () => openPackageJson(info.dir) } : {}) });

  return (
    <chakra.section
      ref={sheet}
      tabIndex={-1}
      aria-label="Scripts"
      className="pv-scripts"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        } else if (current && isClearKey(e.nativeEvent)) {
          e.preventDefault();
          e.stopPropagation();
          clearLog(current);
        }
      }}
    >
      <nav className="pv-scripts__list" aria-label="package.json scripts">
        <FilterRow>
          <FilterField label="Find a script" placeholder="Find a script" value={query} onValueChange={setQuery} onKeyDown={(e) => (e.key === "Escape" && query ? (e.stopPropagation(), setQuery("")) : e.key === "Enter" && listed[0] && show(listed[0]))} />
        </FilterRow>
        <div className="pv-scripts__rows">
        {error && (
          <Text px="3" fontSize="note" color="fg.muted">
            {error}
          </Text>
        )}
        {info && names.length > 1 && !listed.length && (
          <Text px="3" pt="2" fontSize="note" color="fg.muted">
            No script has “{query.trim()}” in its name.
          </Text>
        )}
        {listed.map((name) => {
          const r = runs[name];
          const on = name === current;
          const install = isInstall(name);
          return (
            <div
              key={name}
              className="pv-scripts__row"
              data-on={on || undefined}
              data-install={install || undefined}
              onContextMenu={(e) => openMenu(e, () => menuOf(name), scriptLabel(name))}
            >
              {r?.summary.status === "running" ? (
                <span className="pv-scripts__mark">
                  <RunMark run={r} />
                </span>
              ) : (
                <ActionIconButton size="2xs" className="pv-scripts__run" label={install ? `Install the dependencies (${info!.scripts[name]})` : `Run ${name}`} icon={install ? <IconRescan /> : <IconPlay />} onClick={() => void run(name)} />
              )}
              <button
                type="button"
                className="pv-scripts__pick"
                aria-current={on || undefined}
                title={install ? `Install the dependencies: ${info!.scripts[name]}` : info!.scripts[name]}
                onClick={() => show(name)}
              >
                <span className="pv-scripts__name">{scriptLabel(name)}</span>
                {r?.summary.asks && <span className="pv-scripts__asks">asks</span>}
                {r && r.summary.status !== "running" && <RunMark run={r} />}
                {r?.summary.status === "running" && r.summary.url && <span className="pv-scripts__port">{portOf(r.summary.url)}</span>}
                {install && !r && <span className="pv-scripts__port">{info!.manager}</span>}
              </button>
              {r?.summary.status === "running" && <ActionIconButton size="2xs" label={`Stop ${scriptLabel(name)}`} icon={<IconStop />} onClick={() => void stop(name)} />}
            </div>
          );
        })}
        {info && names.length <= 1 && (
          <Text px="3" pt="2" fontSize="note" color="fg.muted">
            This package.json has no scripts of its own.
          </Text>
        )}
        </div>
      </nav>
      <Flex direction="column" flex="1" minW="0">
        <div className="pv-scripts__bar" role="toolbar" aria-label="Script" data-menu="" onContextMenu={(e) => current && openMenu(e, () => menuOf(current, port), scriptLabel(current))}>
          {current ? (
            <>
              {view && <RunMark run={view} />}
              <span className="pv-scripts__title" title={info?.scripts[current]}>
                {scriptLabel(current)}
              </span>
              {view ? (
                <span className="pv-scripts__state" data-status={view.summary.status}>
                  {running && !view.summary.asks ? runFor(view.summary) : runWords(view.summary)}
                  {view.summary.debug && running ? " · debugger on" : ""}
                </span>
              ) : (
                <span className="pv-scripts__state pv-scripts__command">{info?.scripts[current]}</span>
              )}
              {running && view?.summary.url && (
                <a className="pv-link pv-scripts__url" href={view.summary.url} target="_blank" rel="noreferrer">
                  {view.summary.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                </a>
              )}
            </>
          ) : (
            <span className="pv-scripts__state">No script chosen</span>
          )}
          <Box flex="1" />
          {current && taken !== undefined && !running && (
            <Button size="2xs" variant="outline" title={freePortHint(taken)} onClick={() => setFreeing(taken)}>
              Free port {taken}
            </Button>
          )}
          {current && (
            <>
              {!isInstall(current) && (
                <ActionIconButton
                  size="xs"
                  label={!running ? `Run ${scriptLabel(current)} with the debugger (breakpoints stop in its Node code)` : view?.summary.debug ? `Restart ${scriptLabel(current)} without the debugger` : `Restart ${scriptLabel(current)} with the debugger (breakpoints stop in its Node code)`}
                  icon={<IconDebug />}
                  color={running && view?.summary.debug ? "orange.fg" : undefined}
                  onClick={() => (running ? void restart(current, { debug: !view?.summary.debug }) : void run(current, { debug: true }))}
                />
              )}
              {running ? (
                <>
                  <ActionIconButton size="xs" label={`Restart ${scriptLabel(current)}`} icon={<IconRestart />} onClick={() => void restart(current)} />
                  <ActionIconButton size="xs" label={`Stop ${scriptLabel(current)}`} icon={<IconStop />} color="diff.removed.fg" onClick={() => void stop(current)} />
                </>
              ) : (
                <ActionIconButton size="xs" label={`${view ? "Run again" : "Run"}: ${scriptLabel(current)}`} icon={view ? <IconRestart /> : <IconPlay />} onClick={() => void run(current)} />
              )}
              {view && <ActionIconButton size="xs" label={`Clear the output (${keyHint("clearOutput")})`} icon={<IconClear />} disabled={!view.log} onClick={() => clearLog(current)} />}
              <ActionIconButton size="xs" label="More" icon={<IconMore />} aria-haspopup="menu" onClick={(e) => openMenuBelow(e.currentTarget, menuOf(current, port), scriptLabel(current))} />
            </>
          )}
        </div>
        {freeing !== undefined && <FreePortDialog port={freeing} onClose={() => setFreeing(undefined)} />}
        {failure && <PackagesFailureCard f={failure} />}
        {(() => {
          const log = view?.log ?? "";
          const clear = current && view ? () => clearLog(current) : undefined;
          const onLink = (file: string, line: number, col?: number) => {
            const rel = scriptLinkFile(file, info?.dir, useExplorer.getState().snapshot?.rootDir);
            if (!rel) return useExplorer.getState().notify(`${file} is outside the project: the Code view opens the project's own files`, "warning");
            openInCode(rel, line, col);
          };
          const empty = view ? "…" : current ? (isInstall(current) ? "Installs this folder's dependencies. Press ▶ to run it." : `Not run yet. Press ▶ to run "${current}".`) : "";
          return (
            <>
              {view && <OutputToolbar log={log} view={outView} onView={setView} raw={raw} onRaw={setRaw} screen={view.summary.terminal && { on: screenOn, asks: !!view.summary.asks, set: (on) => showScreen(view.summary.id, on) }} />}
              {screenOn && view ? (
                <ScriptScreen id={view.summary.id} name={scriptLabel(current!)} ended={!running} onEvents={() => showScreen(view.summary.id, false)} onClear={() => clear?.()} />
              ) : raw || !view ? (
                <RunLog log={log} label="Script output" resetKey={current} onClear={clear} onLink={onLink} empty={empty} />
              ) : (
                <StructuredLog log={log} view={outView} onView={setView} root={useExplorer.getState().snapshot?.rootDir} resetKey={current} label="Script output" empty={empty} onLink={onLink} onClear={clear} onShowRaw={() => setRaw(true)} />
              )}
            </>
          );
        })()}
      </Flex>
    </chakra.section>
  );
}

/** A project file in Code, at a line (the folder's package.json, a link in the output). */
function openInCode(file: string, line: number, col?: number) {
  showCode();
  openCode({ file, line, ...(col ? { col } : {}) });
}

/** The folder's package.json in Code. */
function openPackageJson(dir: string) {
  const root = useExplorer.getState().snapshot?.rootDir.replace(/\/$/, "");
  const rel = root && dir.startsWith(`${root}/`) ? `${dir.slice(root.length + 1)}/` : "";
  openInCode(`${rel}package.json`, 1);
}
