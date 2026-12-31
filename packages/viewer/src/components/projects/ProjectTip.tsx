import { ActionIconButton, Tooltip } from "@pervidere/design-system";
import { IconCopy } from "@pervidere/design-system/icons";
import type { MouseEvent, ReactElement } from "react";
import { openMenu } from "../../lib/menuHost.ts";
import { copyText } from "../menus/menuParts.ts";
import type { Tip } from "./panelRows.ts";

/* The Projects list's card: the name in bold, then a line a fact; labels and the start of paths are dim.
   It holds what a row's two lines have no room for, and stays while the cursor is on it: its links work
   and have their own right-click menu; the rest of the card has its row's (`onMenu`). */

export function ProjectTip({ tip, still, onMenu, children }: { tip: Tip; /** Only read (the top bar's list closes at a press outside it). */ still?: boolean; onMenu?: (e: MouseEvent) => void; children: ReactElement }) {
  return (
    <Tooltip placement="right" stays={!still} content={<TipBody tip={tip} still={still} onMenu={onMenu} />}>
      {children}
    </Tooltip>
  );
}

function TipBody({ tip, still, onMenu }: { tip: Tip; still?: boolean; onMenu?: (e: MouseEvent) => void }) {
  return (
    <div className="pv-ptip" onContextMenu={onMenu}>
      <div className="pv-ptip__head">
        {tip.ticket &&
          (tip.openTicket && !still ? (
            <button type="button" className="pv-link pv-proj__ticket" data-origin={tip.origin} onClick={tip.openTicket} onContextMenu={tip.ticketMenu && ((e) => openMenu(e, tip.ticketMenu!, tip.ticket))}>
              {tip.ticket}
            </button>
          ) : (
            <span className="pv-proj__ticket" data-origin={tip.origin}>{tip.ticket}</span>
          ))}
        <span className="pv-ptip__title">{tip.title}</span>
        {tip.version && <span className="pv-ptip__dim">{tip.version}</span>}
      </div>
      <dl className="pv-ptip__facts">
        {tip.facts.map((f, i) => (
          <div key={i} className="pv-ptip__fact">
            <dt className="pv-ptip__dim">{f.label}</dt>
            <dd data-tone={f.tone} className={f.code ? "pv-proj__mono" : undefined}>
              {f.lead && <span className="pv-ptip__dim">{f.lead}</span>}
              {f.open && !still ? (
                <button type="button" className="pv-link" onClick={f.open} onContextMenu={f.menu && ((e) => openMenu(e, f.menu!, f.value))}>
                  {f.value}
                </button>
              ) : (
                f.value
              )}
              {f.tail && <span className="pv-ptip__dim">{f.tail}</span>}
              {f.copy && !still && <ActionIconButton label={`Copy the ${f.label.toLowerCase()}`} tooltip="native" icon={<IconCopy size={12} />} size="2xs" className="pv-ptip__copy" onClick={() => copyText(f.copy!, f.label.toLowerCase())} />}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
