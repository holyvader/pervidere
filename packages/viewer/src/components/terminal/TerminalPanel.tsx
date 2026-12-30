import { ActionIconButton, Button, useAppThemes, useTextSize } from "@pervidere/design-system";
import { IconClear, IconClose, IconPlus } from "@pervidere/design-system/icons";
import { useEffect, useRef } from "react";
import { useEditorPrefs } from "../../lib/editorPrefs.ts";
import { keyHint } from "../../lib/keymap.ts";
import { hidePanel } from "../../lib/panel.ts";
import { activeOf, closeTerminal, endedText, newTerminal, pickTerminal, startTerminals, takeFocusWish, terminalNames, terminalsOf, useTerminals } from "../../lib/terminal.ts";
import { useExplorer } from "../../store.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { scriptScreenMenu, type TerminalActions, terminalAreaMenu, terminalMenu, terminalTabMenu } from "./terminalMenus.tsx";
import "../tabs.css";
import "./terminal.css";

// xterm.js comes with the first terminal shown, not with the app
export const screens = () => import("./terminalScreens.ts");
export type Screens = Awaited<ReturnType<typeof screens>>;

const closeAll = async (ids: string[]) => {
  // one with a program running asks, and stops the rest
  for (const id of ids) {
    await closeTerminal(id);
    if (useTerminals.getState().closing) return;
  }
};

/**
 * The bottom panel's Terminal tab: the project's shells (lib/terminal.ts), a tab each. The first look at
 * it in a project opens a shell in the project's folder. ⌃` shows it and hides it again.
 */
export function TerminalPanel() {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const { terminals, active, known, closing } = useTerminals();
  const own = terminalsOf(terminals, root);
  const shown = activeOf({ terminals, active }, root);
  const names = terminalNames(own);
  useEffect(startTerminals, []);

  // nothing here yet: a shell, as the tab is what was asked for. (Closing the last one hides the panel.)
  const opened = useRef<string>(undefined);
  const none = known && !own.length;
  useEffect(() => {
    if (!none || !root || opened.current === root) return;
    opened.current = root;
    void newTerminal();
  }, [none, root]);

  const actions = (loaded?: Screens): TerminalActions => ({
    openLink: (l) => shown && loaded?.openLink(shown.id, l),
    copy: () => shown && loaded?.copySelection(shown.id),
    paste: () => shown && void loaded?.pasteInto(shown.id),
    selectAll: () => shown && loaded?.selectAll(shown.id),
    clear: () => shown && loaded?.clearScreen(shown.id),
    open: () => void newTerminal(),
    close: (ids) => void closeAll(ids),
  });
  const asked = closing && own.find((t) => t.id === closing.id);

  return (
    <div className="pv-term">
      <div className="pv-term__bar" onContextMenu={(e) => openMenu(e, terminalAreaMenu(actions(), hidePanel), "Terminal")}>
        <div role="tablist" aria-label="Terminals" className="pv-tabstrip pv-term__tabs">
          {own.map((t) => {
            const name = names.get(t.id)!;
            const on = t.id === shown?.id;
            return (
              <div
                key={t.id}
                role="tab"
                tabIndex={on ? 0 : -1}
                aria-selected={on}
                className="pv-ttab"
                data-terminal={t.id}
                title={`${t.cwd}${t.exitCode === undefined ? "" : `\n${endedText(t.exitCode)}`}`}
                onClick={() => pickTerminal(t)}
                onAuxClick={(e) => e.button === 1 && void closeAll([t.id])}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                  const next = own[own.indexOf(t) + step];
                  if (step && next) {
                    useTerminals.setState((s) => ({ active: { ...s.active, [next.project]: next.id } }));
                    (e.currentTarget.parentElement?.querySelector(`[data-terminal="${next.id}"]`) as HTMLElement | null)?.focus();
                  } else if (e.key === "Enter" || e.key === " ") pickTerminal(t);
                  else if (e.key === "Delete" || e.key === "Backspace") void closeAll([t.id]);
                  else return;
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onContextMenu={(e) => openMenu(e, terminalTabMenu(t, own, actions()), name)}
              >
                <span className={t.exitCode === undefined ? "pv-ttab__name" : "pv-ttab__name pv-term__ended"}>{name}</span>
                <button
                  type="button"
                  className="pv-ttab__end"
                  tabIndex={-1}
                  aria-label={`Close ${name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void closeAll([t.id]);
                  }}
                >
                  <IconClose size={12} />
                </button>
              </div>
            );
          })}
        </div>
        <ActionIconButton label={`New terminal (${keyHint("newTerminal")})`} icon={<IconPlus />} size="2xs" color="fg.subtle" onClick={() => void newTerminal()} />
        <span className="pv-term__space" />
        {shown && <ActionIconButton label={keyHint("terminalClear") ? `Clear (${keyHint("terminalClear")})` : "Clear"} icon={<IconClear />} size="2xs" color="fg.subtle" onClick={() => void screens().then((s) => s.clearScreen(shown.id))} />}
      </div>
      {asked && (
        <div
          role="alertdialog"
          aria-label="Close the terminal?"
          className="pv-term__ask"
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            useTerminals.setState({ closing: undefined });
            pickTerminal(asked);
          }}
        >
          <span>
            <code>{closing.program}</code> is running in {names.get(asked.id)}. Closing the terminal ends it.
          </span>
          <Button size="2xs" variant="ghost" autoFocus onClick={() => (useTerminals.setState({ closing: undefined }), pickTerminal(asked))}>
            Keep it
          </Button>
          <Button size="2xs" variant="outline" color="diff.removed.fg" onClick={() => void closeTerminal(asked.id, true)}>
            End {closing.program} and close
          </Button>
        </div>
      )}
      {shown ? (
        <TerminalScreen key={shown.id} id={shown.id} onMenu={(e, s) => openMenu(e, () => terminalMenu(shown, s.menuState(shown.id), actions(s)), names.get(shown.id))} />
      ) : (
        <div className="pv-term__none" data-menu="" onContextMenu={(e) => openMenu(e, terminalAreaMenu(actions(), hidePanel), "Terminal")}>
          {known && (
            <Button size="xs" variant="outline" onClick={() => void newTerminal()}>
              New terminal
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** Clears a terminal's screen from outside it. */
export const clearTerminalScreen = (id: string) => void screens().then((s) => s.clearScreen(id));

/** A script's own screen, in the Scripts tab: what it prints as it draws it, and what's typed goes to it. */
export function ScriptScreen({ id, name, ended, onEvents, onClear }: { id: string; name: string; ended: boolean; onEvents: () => void; onClear: () => void }) {
  useEffect(startTerminals, []);
  const menu = (s: Screens) =>
    scriptScreenMenu(ended, s.menuState(id), { openLink: (l) => s.openLink(id, l), copy: () => s.copySelection(id), paste: () => void s.pasteInto(id), selectAll: () => s.selectAll(id), clear: onClear, events: onEvents });
  return (
    <div className="pv-term pv-term--script" role="group" aria-label={`${name}: its screen`}>
      <TerminalScreen key={id} id={id} onMenu={(e, s) => openMenu(e, () => menu(s), name)} />
    </div>
  );
}

/** One terminal's screen, put in the panel while it's the one shown; it lives on without the panel. */
export function TerminalScreen({ id, onMenu }: { id: string; onMenu: (e: React.MouseEvent, s: Screens) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const loaded = useRef<Screens>(undefined);
  const asked = useTerminals((s) => s.asked);
  const theme = useAppThemes().active;
  const textSize = useTextSize();
  const { fontFamily, fontSize } = useEditorPrefs();

  useEffect(() => {
    const host = box.current;
    if (!host) return;
    let gone = false;
    let watch: ResizeObserver | undefined;
    let el: HTMLElement | undefined;
    void screens().then((s) => {
      if (gone) return;
      loaded.current = s;
      const screen = s.screenOf(id, host);
      el = screen.el;
      host.append(el);
      // (hidden while the theme changed)
      s.restyle(host);
      if (takeFocusWish(id)) screen.term.focus();
      let frame = 0;
      watch = new ResizeObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(screen.fit);
      });
      watch.observe(host);
    });
    return () => {
      gone = true;
      watch?.disconnect();
      el?.remove();
    };
  }, [id]);

  useEffect(() => {
    if (loaded.current && takeFocusWish(id)) loaded.current.focusScreen(id);
  }, [id, asked]);

  // a frame later: the theme's CSS variables are set by an effect further up, after this one
  useEffect(() => {
    const frame = requestAnimationFrame(() => box.current && loaded.current?.restyle(box.current));
    return () => cancelAnimationFrame(frame);
  }, [theme, textSize, fontFamily, fontSize]);

  return <div ref={box} className="pv-term__box" data-menu="" onContextMenu={(e) => (loaded.current ? onMenu(e, loaded.current) : e.preventDefault())} />;
}
