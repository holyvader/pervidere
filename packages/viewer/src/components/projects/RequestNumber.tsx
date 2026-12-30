import { IconPullRequest } from "@pervidere/design-system/icons";
import type { HostRequestRow } from "@pervidere/schema";
import { requestWord } from "../../lib/branchRequests.ts";
import { mrMark, mrNoun } from "../../lib/mergeRequests.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { requestNumberMenu } from "./requestMenu.tsx";
import "./projects.css";

/**
 * A branch's pull / merge request: its number, the page behind it. `chip` in the top bar, else plain
 * at the right edge of a Projects row (there the row is the keyboard's stop: its menu has the same).
 */
export function RequestNumber({ r, dir, chip }: { r: HostRequestRow; /** The project folder on that branch. */ dir: string; chip?: boolean }) {
  const word = requestWord(r);
  const noun = mrNoun(r.provider);
  const name = `${noun[0]!.toUpperCase()}${noun.slice(1)} ${mrMark(r)}`;
  return (
    <a
      className={chip ? "pv-req pv-req--chip" : "pv-req"}
      href={r.url}
      rel="noreferrer"
      data-request={r.number}
      data-state={word || "open"}
      data-menu={chip ? "" : undefined}
      tabIndex={chip ? undefined : -1}
      aria-label={`${name}${word ? `, ${word}` : ""}${r.title ? `: ${r.title}` : ""}`}
      title={[`${name}${r.title ? ` · ${r.title}` : ""}`, r.baseBranch ? `Into ${r.baseBranch}` : "", "Click to open it in the browser"].filter(Boolean).join("\n")}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (r.url) openInBrowser(r.url);
      }}
      onKeyDown={(e) => e.key === "Enter" && e.stopPropagation()}
      onContextMenu={(e) => openMenu(e, () => requestNumberMenu(r, dir), `${mrMark(r)}${r.title ? ` ${r.title}` : ""}`)}
    >
      {chip && <IconPullRequest size={13} aria-hidden />}
      {mrMark(r)}
      {(word || !chip) && <span className="pv-req__word">{word || "open"}</span>}
    </a>
  );
}
