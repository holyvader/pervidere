import type { HostRequestRow } from "@pervidere/schema";
import { requestWord } from "../../lib/branchRequests.ts";
import { openChatRequest } from "../../lib/chatRemote.ts";
import { mrMark, mrNoun } from "../../lib/mergeRequests.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { requestNumberMenu } from "./requestMenu.tsx";
import "./projects.css";

/**
 * A branch's pull / merge request: its number and its state. `chip` in the top bar (an open one opens
 * in Compare, ⌥-click its page), else at the right edge of a Projects row, with the page behind it
 * (there the row is the keyboard's stop: its menu has the same).
 */
export function RequestNumber({ r, dir, chip }: { r: HostRequestRow; /** The project folder on that branch. */ dir: string; chip?: boolean }) {
  const word = requestWord(r);
  const noun = mrNoun(r.provider);
  // a merged or closed one has nothing left to compare
  const compares = !!chip && r.state === "open" && !!r.url;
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
      title={[`${name}${r.title ? ` · ${r.title}` : ""}`, r.baseBranch ? `Into ${r.baseBranch}` : "", compares ? "Click to compare it here; ⌥-click opens it in the browser" : "Click to open it in the browser"].filter(Boolean).join("\n")}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (compares && !e.altKey) void openChatRequest({ provider: r.provider, number: r.number, url: r.url! });
        else if (r.url) openInBrowser(r.url);
      }}
      onKeyDown={(e) => e.key === "Enter" && e.stopPropagation()}
      onContextMenu={(e) => openMenu(e, () => requestNumberMenu(r, dir), `${mrMark(r)}${r.title ? ` ${r.title}` : ""}`)}
    >
      {mrMark(r)}
      <span className="pv-req__word">{word || "open"}</span>
    </a>
  );
}
