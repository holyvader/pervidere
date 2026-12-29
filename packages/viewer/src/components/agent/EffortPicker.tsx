import { Popover } from "@pervidere/design-system";
import { IconCheck } from "@pervidere/design-system/icons";
import { type KeyboardEvent, useRef, useState } from "react";
import { type Effort, useAgent, useEngine } from "../../lib/agent.ts";
import { readAi, useAiVersion } from "../../lib/aiSettings.ts";
import { nameOf } from "../../lib/assistants.ts";
import { EFFORT_NAME, effortBars, effortChoices, effortFor, effortsOf } from "../../lib/effort.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { useExplorer } from "../../store.ts";
import { effortMenu } from "./composerMenus.tsx";

/** How hard the assistant thinks, for this conversation: five rising bars and the level's name (the bars alone where there's little room). */
export function EffortPicker({ disabled }: { disabled: boolean }) {
  const engine = useEngine() ?? "claude";
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const picked = useAgent((s) => s.effort);
  useAiVersion((s) => s.n);
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  if (!effortsOf(engine).length) return null;
  const settings = root ? readAi(root).effort : undefined;
  const now = effortFor(engine, picked);
  const level = now ?? effortFor(engine, settings);
  const name = level ? EFFORT_NAME[level] : "Effort";
  const choices = effortChoices(engine, nameOf(engine), settings);
  const pick = (e: Effort | undefined) => (useAgent.getState().setEffort(e), setOpen(false));
  const step = (e: KeyboardEvent) => {
    const to = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!to) return;
    e.preventDefault();
    const rows = [...list.current!.querySelectorAll<HTMLElement>("[role=option]")];
    rows[(rows.indexOf(document.activeElement as HTMLElement) + to + rows.length) % rows.length]?.focus();
  };
  const menu = () => effortMenu(choices, now, pick);
  return (
    <Popover
      open={open && !disabled}
      onOpenChange={setOpen}
      label="Effort"
      placement="top-start"
      width="310px"
      trigger={
        <button type="button" className="pv-mrow__effort" data-menu="" disabled={disabled} aria-pressed={open} aria-label={`Effort: ${level ? name : "Default"}`} title={`Effort: ${level ? name : "Default"}. How long the assistant thinks before it answers`} onContextMenu={(e) => openMenu(e, menu, "Effort")}>
          <Bars lit={effortBars(level)} />
          <span className="pv-mrow__name">{name}</span>
        </button>
      }
    >
      <div className="pv-pick" onContextMenu={(e) => openMenu(e, menu, "Effort")}>
        <h2>Effort</h2>
        <div ref={list} role="listbox" aria-label="Effort" onKeyDown={step}>
          {choices.map((c) => (
            <button key={c.name} type="button" role="option" className="pv-pick__row" aria-selected={c.value === now} onClick={() => pick(c.value)}>
              <Bars lit={c.bars} />
              <span className="pv-pick__level">{c.name}</span>
              <span className="pv-pick__note">{c.note}</span>
              {c.value === now && <IconCheck size={14} aria-hidden />}
            </button>
          ))}
        </div>
        <p>
          Kept for this conversation. New ones start from{" "}
          <button type="button" className="pv-pick__link" onClick={() => (setOpen(false), useExplorer.getState().setSettingsOpen(true, "Assistants"))}>
            AI settings
          </button>
          .
        </p>
      </div>
    </Popover>
  );
}

function Bars({ lit }: { lit: number }) {
  return (
    <span className="pv-bars" aria-hidden>
      {[0, 1, 2, 3, 4].map((i) => (
        <i key={i} data-lit={i < lit || undefined} />
      ))}
    </span>
  );
}
