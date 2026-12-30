import type { ComponentPropsWithRef, ReactNode } from "react";
import "./itemRow.css";

export interface ItemRowProps extends Omit<ComponentPropsWithRef<"div">, "title"> {
  icon?: ReactNode;
  /** Line 1: what it is called. The only thing that gives way when the row is narrow. */
  title: ReactNode;
  /** Line 1, at its right end: what needs you now (it runs, asks, failed). Good news is the icon's colour, no word. */
  now?: ReactNode;
  /** Line 2, always in this order: the ticket, the branch or the file, what changed, when. Falsy ones are left out. */
  facts?: readonly ReactNode[];
  /** Line 2, at its right end: the pull request. */
  end?: ReactNode;
}

/**
 * A row for a thing that has a state of its own and is picked among several (a worktree, a script that
 * runs, a pull request, a contract's rule, a flow, an agent): two lines, never a third. What doesn't fit
 * is in a card the cursor can go into (`Tooltip` with `stays`). Everything else is a one-line row.
 */
export function ItemRow({ icon, title, now, facts = [], end, className, children, ...rest }: ItemRowProps) {
  const shown = facts.filter((f) => f !== undefined && f !== null && f !== false && f !== "");
  return (
    <div {...rest} className={className ? `pv-item ${className}` : "pv-item"}>
      {icon && <span className="pv-item__icon">{icon}</span>}
      <div className="pv-item__body">
        <div className="pv-item__l1">
          <div className="pv-item__title">{title}</div>
          {now && <div className="pv-item__now">{now}</div>}
        </div>
        {(shown.length > 0 || end) && (
          <div className="pv-item__l2">
            <div className="pv-item__facts">
              {shown.map((f, i) => (
                <span key={i} className="pv-item__fact">
                  {f}
                </span>
              ))}
            </div>
            {end && <div className="pv-item__end">{end}</div>}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}
