import { ActionIconButton, Box, chakra, Flex, Link, Text, textPx } from "@rae/design-system";
import { IconClose, IconDebug, IconOpen, IconPlay, IconRestart, IconStop } from "@rae/design-system/icons";
import { useEffect, useLayoutEffect, useRef } from "react";
import { firstScript, isInstall, portOf, type RunView, runWords, scriptLabel, scriptPort, useScripts } from "../../lib/scripts.ts";
import { FreePortButton } from "./FreePort.tsx";
import "./scripts.css";
import { copyText, groups } from "../menus/elementMenu.tsx";
import { openMenu } from "../menus/menuHost.ts";
import { selectedTextAt, selectionGroup } from "../menus/textMenu.tsx";
import { openCode } from "../../lib/codeEditor.ts";
import { useExplorer } from "../../store.ts";

/*
 * The Scripts console: the bottom panel's Scripts tab (components/panel/BottomPanel.tsx). The folder's
 * package.json scripts on the left (state, run / stop), the chosen one's output on the right. Opened
 * from the status bar's Scripts button or a run's chip, by running a script from ⌘K (`>`), or the tab.
 */


/** A run's state as a mark: a green dot (running), ✓ or ✕. */
export function RunMark({ run }: { run?: RunView }) {
  if (!run) return <Box as="span" w="7px" flexShrink={0} />;
  const s = run.summary.status;
  if (s === "running") return <Box as="span" w="7px" h="7px" rounded="full" flexShrink={0} bg="diff.added.solid" title="running" />;
  if (s === "stopped")
    return (
      <Text as="span" fontFamily="mono" fontSize="11px" flexShrink={0} color="fg.subtle" title="stopped">
        ■
      </Text>
    );
  return (
    <Text as="span" fontFamily="mono" fontSize="11px" flexShrink={0} color={s === "exited" ? "diff.added.fg" : "diff.removed.fg"} title={s === "exited" ? "done" : run.summary.signal ? `failed: ended by ${run.summary.signal}` : "failed"}>
      {s === "exited" ? "✓" : "✕"}
    </Text>
  );
}

export function ScriptsConsole() {
  const { open, info, error, runs, selected } = useScripts();
  const { run, stop, restart, show, close, dismiss } = useScripts.getState();
  const sheet = useRef<HTMLElement>(null);

  // Esc closes it (when focus is in it)
  useEffect(() => {
    if (open) sheet.current?.focus({ preventScroll: true });
  }, [open]);

  if (!open) return null;
  const names = Object.keys(info?.scripts ?? {});
  const current = selected && info?.scripts[selected] !== undefined ? selected : firstScript(info?.scripts);
  const view = current ? runs[current] : undefined;
  const running = view?.summary.status === "running";
  const port = current ? scriptPort(info?.scripts[current], view) : undefined;

  return (
    <chakra.section
      ref={sheet}
      tabIndex={-1}
      aria-label="Scripts"
      className="rae-scripts"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
    >
      <nav className="rae-scripts__list" aria-label="package.json scripts">
        <Flex align="center" justify="space-between" px="3" pt="1" pb="2">
          <Text textStyle="panelLabel" color="fg.subtle">
            Scripts
          </Text>
          {info && (
            <Text fontFamily="mono" fontSize={textPx(11)} color="fg.subtle" title={`${info.dir}/package.json`}>
              {info.manager}
            </Text>
          )}
        </Flex>
        {error && (
          <Text px="3" fontSize={textPx(12)} color="fg.muted">
            {error}
          </Text>
        )}
        {names.map((name) => {
          const r = runs[name];
          const on = name === current;
          const install = isInstall(name);
          return (
            <div
              key={name}
              className="rae-scripts__row"
              data-on={on || undefined}
              data-install={install || undefined}
              onContextMenu={(e) => {
                const going = r?.summary.status === "running";
                openMenu(
                  e,
                  () =>
                    groups(
                      [{ type: "item", value: "show", label: "Show output", onSelect: () => show(name) }],
                      going
                        ? [
                            { type: "item", value: "restart", label: "Restart", icon: <IconRestart size={14} />, onSelect: () => void restart(name) },
                            ...(install ? [] : [{ type: "item" as const, value: "restart-debug", label: r?.summary.debug ? "Restart without the debugger" : "Restart with the debugger", icon: <IconDebug size={14} />, onSelect: () => void restart(name, { debug: !r?.summary.debug }) }]),
                            { type: "item", value: "stop", label: "Stop", icon: <IconStop size={14} />, onSelect: () => void stop(name) },
                          ]
                        : [
                            { type: "item", value: "run", label: install ? "Install the dependencies" : "Run", icon: <IconPlay size={14} />, onSelect: () => void run(name) },
                            ...(install ? [] : [{ type: "item" as const, value: "run-debug", label: "Run with the debugger", icon: <IconDebug size={14} />, onSelect: () => void run(name, { debug: true }) }]),
                            ...(r ? [{ type: "item" as const, value: "dismiss", label: "Dismiss this run", icon: <IconClose size={14} />, onSelect: () => void dismiss(name) }] : []),
                          ],
                      [
                        { type: "item", value: "copy-cmd", label: "Copy command", onSelect: () => copyText(info?.scripts[name] ?? name, "the command") },
                        ...(r?.summary.url ? [{ type: "item" as const, value: "copy-url", label: "Copy URL", onSelect: () => copyText(r.summary.url!, "the URL") }] : []),
                        ...(info ? [{ type: "item" as const, value: "pkg", label: "Open package.json", onSelect: () => openPackageJson(info.dir) }] : []),
                      ],
                    ),
                  scriptLabel(name),
                );
              }}
            >
              <button
                type="button"
                className="rae-scripts__pick"
                aria-current={on || undefined}
                title={install ? `Install the dependencies: ${info!.scripts[name]}` : info!.scripts[name]}
                onClick={() => show(name)}
              >
                <RunMark run={r} />
                <span className="rae-scripts__name">{scriptLabel(name)}</span>
                {install && <span className="rae-scripts__port">deps</span>}
                {r?.summary.status === "running" && r.summary.url && <span className="rae-scripts__port">{portOf(r.summary.url)}</span>}
              </button>
              {r?.summary.status === "running" ? (
                <ActionIconButton size="2xs" label={`Stop ${scriptLabel(name)}`} icon={<IconStop />} onClick={() => void stop(name)} />
              ) : (
                <ActionIconButton size="2xs" label={install ? `Install the dependencies (${info!.scripts[name]})` : `Run ${name}`} icon={<IconPlay />} onClick={() => void run(name)} />
              )}
            </div>
          );
        })}
        {info && names.length <= 1 && (
          <Text px="3" pt="2" fontSize={textPx(12)} color="fg.muted">
            This package.json has no scripts of its own.
          </Text>
        )}
      </nav>
      <Flex direction="column" flex="1" minW="0">
        <Flex align="center" gap="2" h="40px" pl="3.5" pr="2" borderBottomWidth="1px" borderColor="border" flexShrink={0}>
          {current ? (
            <>
              <Text fontWeight="semibold" fontSize={textPx(13)}>
                {scriptLabel(current)}
              </Text>
              <Text fontFamily="mono" fontSize={textPx(11.5)} color="fg.subtle" truncate minW="0" title={info?.scripts[current]}>
                {info?.scripts[current]}
              </Text>
              {view && (
                <Text fontFamily="mono" fontSize={textPx(11.5)} color={view.summary.status === "failed" ? "diff.removed.fg" : "fg.muted"} flexShrink={0}>
                  · {runWords(view.summary)}
                  {view.summary.debug && view.summary.status === "running" ? " · debugger on" : ""}
                </Text>
              )}
            </>
          ) : (
            <Text fontSize={textPx(13)} color="fg.muted">
              No script chosen
            </Text>
          )}
          <Box flex="1" />
          {running && view?.summary.url && (
            <Link href={view.summary.url} target="_blank" rel="noreferrer" fontSize={textPx(12)} color="fg.muted" display="inline-flex" alignItems="center" gap="1" flexShrink={0}>
              {view.summary.url.replace(/^https?:\/\//, "").replace(/\/$/, "")} <IconOpen size={12} />
            </Link>
          )}
          {current &&
            (running ? (
              <>
                {!isInstall(current) && (
                  <ActionIconButton
                    size="xs"
                    label={view?.summary.debug ? `Restart ${scriptLabel(current)} without the debugger` : `Restart ${scriptLabel(current)} with the debugger (breakpoints stop in its Node code)`}
                    icon={<IconDebug />}
                    color={view?.summary.debug ? "orange.fg" : undefined}
                    onClick={() => void restart(current, { debug: !view?.summary.debug })}
                  />
                )}
                <ActionIconButton size="xs" label={`Restart ${scriptLabel(current)}`} icon={<IconRestart />} onClick={() => void restart(current)} />
                <ActionIconButton size="xs" label={`Stop ${scriptLabel(current)}`} icon={<IconStop />} onClick={() => void stop(current)} />
              </>
            ) : (
              <>
                {!isInstall(current) && (
                  <ActionIconButton size="xs" label={`Run ${scriptLabel(current)} with the debugger (breakpoints stop in its Node code)`} icon={<IconDebug />} onClick={() => void run(current, { debug: true })} />
                )}
                <ActionIconButton size="xs" label={`${view ? "Run again" : "Run"}: ${scriptLabel(current)}`} icon={view ? <IconRestart /> : <IconPlay />} onClick={() => void run(current)} />
                {view && <ActionIconButton size="xs" label={`Dismiss this run (its output and status go)`} icon={<IconClose />} onClick={() => void dismiss(current)} />}
              </>
            ))}
          {current && !isInstall(current) && port !== undefined && <FreePortButton port={port} />}
        </Flex>
        <RunLog view={view} script={current} />
      </Flex>
    </chakra.section>
  );
}

/** The output, following the end unless scrolled up. */
function RunLog({ view, script }: { view?: RunView; script?: string }) {
  const box = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  const log = view?.log ?? "";
  useLayoutEffect(() => {
    const el = box.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [log, script]);
  return (
    <pre
      ref={box}
      className="rae-scripts__log"
      onContextMenu={(e) =>
        openMenu(e, () =>
          groups(selectionGroup(selectedTextAt(e.target)), [
            { type: "item", value: "copy-all", label: "Copy all output", disabled: !log, onSelect: () => copyText(log, "the output") },
            {
              type: "item",
              value: "select-all",
              label: "Select all",
              disabled: !log,
              onSelect: () => {
                const el = box.current;
                if (!el) return;
                const range = document.createRange();
                range.selectNodeContents(el);
                window.getSelection()?.removeAllRanges();
                window.getSelection()?.addRange(range);
              },
            },
          ]),
        )
      }
      aria-live="off"
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {view ? log || "…" : script ? (isInstall(script) ? "Installs this folder's dependencies. Press ▶ to run it." : `Not run yet. Press ▶ to run "${script}".`) : ""}
    </pre>
  );
}

/** The folder's package.json in Code. */
function openPackageJson(dir: string) {
  const st = useExplorer.getState();
  const root = st.snapshot?.rootDir.replace(/\/$/, "");
  const rel = root && dir.startsWith(`${root}/`) ? `${dir.slice(root.length + 1)}/` : "";
  if (st.viewMode !== "code" && st.beside !== "code") st.setViewMode("code");
  openCode({ file: `${rel}package.json`, line: 1 });
}
