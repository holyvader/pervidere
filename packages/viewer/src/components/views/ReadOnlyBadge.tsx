import { Tooltip } from "@pervidere/design-system";

/** Why a file can't be edited, and what to do to edit it. */
export interface ReadOnlyWhy {
  why: string;
  fix: string;
}

/** A "read only" warning (or another one: `text`); its tooltip says why and what to do. */
export function ReadOnlyBadge({ why, text = "read only" }: { why: ReadOnlyWhy; text?: string }) {
  return (
    <Tooltip
      placement="bottom"
      content={
        <>
          <p style={{ margin: "0 0 4px" }}>{why.why}</p>
          <p style={{ margin: 0 }}>{why.fix}</p>
        </>
      }
    >
      <span className="pv-codev__readonly" tabIndex={0} aria-label={`${text}. ${why.why} ${why.fix}`}>
        ⚠ {text}
      </span>
    </Tooltip>
  );
}
