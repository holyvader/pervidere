import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCopy, IconDiff, IconExternal, IconPullRequest } from "@pervidere/design-system/icons";
import { currentEngine } from "../../lib/agent.ts";
import type { HostRequestRow } from "@pervidere/schema";
import { openGitWorkspace } from "../../lib/gitWorkspace.ts";
import { openChatRequest } from "../../lib/chatRemote.ts";
import { loadMergeRequests, mrMark, mrNoun } from "../../lib/mergeRequests.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { useExplorer } from "../../store.ts";
import { askReview } from "../gitlog/mrActions.ts";
import { copyText, groups, I, later } from "../menus/menuParts.ts";
import { openRow } from "./projectActions.ts";

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });

/** Its project first: the Git workspace and Claude's threads are the open project's. */
async function inProject(dir: string, then: () => Promise<void>) {
  if (useExplorer.getState().snapshot?.rootDir !== dir) await openRow({ dir, state: "open" });
  if (useExplorer.getState().snapshot?.rootDir === dir) await then();
}

/** Opening a branch's request: in the browser, and in the app (only the open ones are listed there). */
export function openRequestEntries(r: HostRequestRow, dir: string): MenuEntry[] {
  return [
    ...(r.state === "open" && r.url ? [item("request-compare", `Open ${mrMark(r)} in Compare`, later(() => void inProject(dir, () => openChatRequest({ provider: r.provider, number: r.number, url: r.url! }))), { icon: <IconDiff size={I} /> })] : []),
    ...(r.url ? [item("request-browser", `Open ${mrMark(r)} in the browser`, () => openInBrowser(r.url!), { icon: <IconExternal size={I} /> })] : []),
    ...(r.state === "open" ? [item("request-show", `Show ${mrMark(r)} in ${mrNoun(r.provider) === "merge request" ? "Merge" : "Pull"} requests`, later(() => void inProject(dir, () => openGitWorkspace({ request: r.number }))), { icon: <IconPullRequest size={I} /> })] : []),
  ];
}

/** The number's own menu: open │ Copy ▸ link · number · title · branch │ Ask Claude to review. */
export function requestNumberMenu(r: HostRequestRow, dir: string): MenuEntry[] {
  return groups(
    openRequestEntries(r, dir),
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        entries: [
          ...(r.url ? [item("copy:link", "Link", () => copyText(r.url!, "the link"))] : []),
          item("copy:number", `Number (${mrMark(r)})`, () => copyText(mrMark(r), "the number")),
          ...(r.title ? [item("copy:title", "Title", () => copyText(r.title!, "the title"))] : []),
          ...(r.headBranch ? [item("copy:branch", "Branch name", () => copyText(r.headBranch!, "the branch name"))] : []),
        ],
      },
    ],
    r.state === "open"
      ? [
          item(
            "ask-review",
            "Ask Claude to review",
            () => {
              // (who is asked is known only while the entry runs)
              const by = currentEngine();
              later(() =>
                void inProject(dir, async () => {
                  await loadMergeRequests(dir);
                  await askReview(r, by);
                }),
              )();
            },
            { icon: <IconAgent size={I} /> },
          ),
        ]
      : [],
  );
}
