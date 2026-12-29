import { ActionIconButton, type MenuEntry, Popover } from "@pervidere/design-system";
import { IconCheck, IconFlows } from "@pervidere/design-system/icons";
import { type LibraryScope, type LoopGraph, startsByHand } from "@pervidere/schema";
import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from "react";
import { armLoop, useLoop } from "../../lib/agentLoop.ts";
import { showPlace } from "../../lib/libraryPlace.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { stepsOf } from "../../lib/loopGraph.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { type SavedRepeat, savedRepeats } from "../../lib/savedRepeats.ts";
import { shownName } from "../../lib/shownName.ts";
import { plural } from "../../lib/text.ts";
import { useExplorer } from "../../store.ts";
import { flowEntries } from "../flows/flowsMenu.tsx";
import { flowsButtonMenu, repeatMenu } from "./composerMenus.tsx";

/** The flows you start yourself, under the message box: the one picked runs with your next message as its task; picked again, it doesn't. */
export function FlowsMenu({ disabled }: { disabled: boolean }) {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const armed = useLoop((s) => s.armedGraph);
  const [open, setOpen] = useState(false);
  const [, removed] = useState(0);
  const loops = useLoopFiles((s) => (s.root === root ? s.loops : undefined));
  const error = useLoopFiles((s) => (s.root === root ? s.error : undefined));
  const list = useRef<HTMLDivElement>(null);
  const next = useRef<() => void>(undefined);
  useEffect(() => {
    if (open && root) void useLoopFiles.getState().load(root, true);
  }, [open, root]);
  if (!root) return null;
  const flows = (loops ?? []).flatMap((l) => ("graph" in l ? [l] : []));
  const mine = flows.filter((l) => startsByHand(l.graph)).sort((a, b) => shownName(a.graph).localeCompare(shownName(b.graph)));
  const others = flows.length - mine.length;
  const repeats = open ? savedRepeats(root) : [];
  const isArmed = (g: LoopGraph) => !!armed && JSON.stringify(armed) === JSON.stringify(g);
  const pick = (g: LoopGraph, scope?: LibraryScope) => {
    setOpen(false);
    if (isArmed(g)) useLoop.getState().armGraph(undefined);
    else void armLoop(root, g, scope && g, scope);
  };
  const step = (e: KeyboardEvent) => {
    const to = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[role=option]") ?? [])];
    if (!to || !rows.length) return;
    e.preventDefault();
    rows[(rows.indexOf(document.activeElement as HTMLElement) + to + rows.length) % rows.length]?.focus();
  };
  // an entry runs once this menu is gone: closing after it, the menu would close the dialog the entry opens
  const later = (act: () => void) => ((next.current = act), setOpen(false));
  const closing = (entries: MenuEntry[]) => entries.map((x) => (x.type === "item" ? { ...x, onSelect: () => later(x.onSelect) } : x));
  const edit = () => (setOpen(false), showPlace("flow"));
  const buttonMenu = (e: MouseEvent) => openMenu(e, () => flowsButtonMenu(armed, edit), "Flows");
  const repeatEntries = (r: SavedRepeat) => repeatMenu(root, r, later, () => removed((n) => n + 1));
  const row = (g: LoopGraph, note: string, onMenu: (e: MouseEvent) => void, scope?: LibraryScope) => (
    <button key={`${scope}/${g.name}`} type="button" role="option" className="pv-pick__row" data-menu="" aria-selected={isArmed(g)} title={g.description} onClick={() => pick(g, scope)} onContextMenu={onMenu}>
      <IconFlows size={14} aria-hidden />
      <span className="pv-pick__flow">{shownName(g)}</span>
      <span className="pv-pick__note">{note}</span>
      {isArmed(g) && <IconCheck size={14} aria-hidden />}
    </button>
  );
  const none = loops && !mine.length && !repeats.length;
  return (
    <Popover
      open={open && !disabled}
      onOpenChange={setOpen}
      onClosed={() => {
        const act = next.current;
        next.current = undefined;
        act?.();
      }}
      label="Flows"
      placement="top-end"
      width="330px"
      trigger={
        <span className="pv-mrow__icon" onContextMenu={buttonMenu}>
          <ActionIconButton data-menu="" label={armed ? `Run a flow (${shownName(armed)} runs with your next message)` : "Run a flow"} icon={<IconFlows />} size="xs" color={armed ? "accent.fg" : "fg.subtle"} bg={armed ? "bg.muted" : undefined} aria-pressed={!!armed} disabled={disabled} />
        </span>
      }
    >
      <div className="pv-pick" onContextMenu={buttonMenu}>
        <h2>Run a flow with your message</h2>
        <div ref={list} role="listbox" aria-label="Flows you start" onKeyDown={step}>
          {mine.map((l) => row(l.graph, plural(l.steps, "step"), (e) => openMenu(e, () => closing(flowEntries(root, l.graph, l.scope ?? "project")), shownName(l.graph)), l.scope ?? "project"))}
          {repeats.map((r) => row(r.graph, `${plural(stepsOf(r.graph), "step")}, saved repeat`, (e) => openMenu(e, () => repeatEntries(r), r.name)))}
        </div>
        {error && <p role="alert">{error}</p>}
        {!loops && !error && <p role="status">Reading the flows…</p>}
        {none && <p>{others ? "No flow here starts with your message." : "No flows yet."}</p>}
        {others > 0 && (
          <p>
            {plural(others, `${mine.length ? "more " : ""}flow`)} {others === 1 ? "starts" : "start"} only by {others === 1 ? "itself" : "themselves"}. Add a Manual start to one to have it here.
          </p>
        )}
        <footer>
          <button type="button" className="pv-pick__link" onClick={edit}>
            {flows.length ? "Edit flows…" : "Make a flow…"}
          </button>
        </footer>
      </div>
    </Popover>
  );
}
