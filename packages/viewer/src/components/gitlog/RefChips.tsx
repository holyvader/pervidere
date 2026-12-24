import type { GitRefLabel, GitRequest } from "@pervidere/schema";
import { IconPullRequest, IconTag } from "@pervidere/design-system/icons";
import { refPills, type RefPill } from "../../lib/gitLogModel.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { refPillMenu, requestChipMenu, requestNumber } from "./gitLogMenus.tsx";
import { laneColor, pillLabel } from "./gitLogView.ts";

/*
 * A commit's ref pills (design §4): the checked-out branch bold with a dot in its lane colour, local
 * branches, remote ones dashed (a local + remote pair as one "main ⇄ origin"), tags with the tag
 * icon; past 3, "+N" with all of them in the tooltip. Then the request chips of branches on it.
 */

const MAX = 3;

export function RefChips({ refs, color, requests }: { refs?: readonly GitRefLabel[]; color: number; requests?: readonly GitRequest[] }) {
  const pills = refPills(refs);
  if (!pills.length && !requests?.length) return null;
  const shown = pills.slice(0, MAX);
  const rest = pills.slice(MAX);
  return (
    <>
      {shown.map((p) => (
        <Pill key={`${p.kind}:${p.name}`} p={p} color={color} />
      ))}
      {rest.length > 0 && (
        <span className="pv-gitlog__pill-more" title={rest.map(pillLabel).join(", ")}>
          +{rest.length}
        </span>
      )}
      {requests?.map((r) => <RequestChip key={`${r.provider}${r.number}`} r={r} />)}
    </>
  );
}

function Pill({ p, color }: { p: RefPill; color: number }) {
  const label = pillLabel(p);
  return (
    <span
      className="pv-gitlog__pill"
      data-kind={p.kind}
      data-detached={(p.kind === "head" && p.detached) || undefined}
      data-ref={label}
      title={p.kind === "head" ? (p.detached ? "HEAD (detached)" : `${label} (checked out)`) : p.kind === "tag" ? `tag ${p.name}` : label}
      onContextMenu={(e) => openMenu(e, refPillMenu(p))}
    >
      {p.kind === "head" && !p.detached && <span className="pv-gitlog__pill-dot" style={{ background: laneColor(color) }} />}
      {p.kind === "tag" && <IconTag size={10} />}
      <span className="pv-gitlog__pill-label">{label}</span>
    </span>
  );
}

export function RequestChip({ r, differs }: { r: GitRequest; differs?: boolean }) {
  const n = requestNumber(r);
  return (
    <span
      className="pv-gitlog__pill"
      data-kind="pr"
      data-state={r.state ?? "open"}
      data-request={n}
      tabIndex={0}
      data-menu=""
      title={[[`${r.provider === "gitlab" ? "Merge request" : "Pull request"} ${n}`, r.state ?? "open", r.title, r.author ? `by ${r.author}` : ""].filter(Boolean).join(" · "), differs ? `The branch here differs from the ${r.provider === "gitlab" ? "MR" : "PR"}'s head` : ""].filter(Boolean).join("\n")}
      onContextMenu={(e) => openMenu(e, requestChipMenu(r))}
    >
      <IconPullRequest size={10} />
      {n}
      {differs && <span className="pv-gitlog__differs" title="The branch here differs from the request's head" />}
    </span>
  );
}
