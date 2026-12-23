import { BrandMark } from "@pervidere/design-system";
import type { ReactNode } from "react";
import "./watermark.css";

/**
 * An empty editor's watermark (VS Code's): the mark, faint, and a few things to do with their keys,
 * centred in the view. For a view with nothing open: the diagram, the Code view, the live preview.
 * Its rows are the view's key hints, which live here and in tooltips rather than in the status bar.
 * `lead`: what to do first, above the keys.
 */
export function Watermark({ rows, lead, children }: { rows: [label: ReactNode, keys?: string][]; lead?: ReactNode; children?: ReactNode }) {
  return (
    <div className="pv-watermark">
      <BrandMark size={96} />
      {lead && <div className="pv-watermark__lead">{lead}</div>}
      <dl className="pv-watermark__rows">
        {rows.map(([label, keys], i) => (
          <div key={i} className="pv-watermark__row" data-alone={!keys || undefined}>
            <dt>{label}</dt>
            {keys && <dd>{keys.split(" ").map((k) => <kbd key={k}>{k}</kbd>)}</dd>}
          </div>
        ))}
      </dl>
      {children}
    </div>
  );
}
