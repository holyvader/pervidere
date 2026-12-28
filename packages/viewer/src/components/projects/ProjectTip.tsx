import { Tooltip } from "@pervidere/design-system";
import type { ReactElement } from "react";
import type { Tip } from "./panelRows.ts";

/* The Projects list's tooltip: the name in bold, then a line a fact; labels and the start of paths are dim. */

export function ProjectTip({ tip, children }: { tip: Tip; children: ReactElement }) {
  return (
    <Tooltip placement="right" content={<TipBody tip={tip} />}>
      {children}
    </Tooltip>
  );
}

function TipBody({ tip }: { tip: Tip }) {
  return (
    <div className="pv-ptip">
      <div className="pv-ptip__head">
        {tip.ticket && <span className="pv-proj__badge" data-origin={tip.origin}>{tip.ticket}</span>}
        <span className="pv-ptip__title">{tip.title}</span>
        {tip.version && <span className="pv-ptip__dim">{tip.version}</span>}
      </div>
      <dl className="pv-ptip__facts">
        {tip.facts.map((f) => (
          <div key={f.label} className="pv-ptip__fact">
            <dt className="pv-ptip__dim">{f.label}</dt>
            <dd data-tone={f.tone} className={f.code ? "pv-proj__mono" : undefined}>
              {f.lead && <span className="pv-ptip__dim">{f.lead}</span>}
              {f.value}
              {f.tail && <span className="pv-ptip__dim">{f.tail}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
