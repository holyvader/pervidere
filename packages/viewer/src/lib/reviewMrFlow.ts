import type { LoopEdge, LoopGraph, LoopNode } from "@pervidere/schema";
import { newLoop } from "./loopGraph.ts";

/*
 * The flow behind the Review button of a pull / merge request (lib/prClaude.ts). The app offers no
 * ready-made flows and no roles: New flow starts empty, and the user designs it.
 */

type Agent = Extract<LoopNode, { kind: "agent" }>;
const agent = (id: string, role: string, instructions: string, extra: Partial<Agent> = {}): LoopNode => ({ id, kind: "agent", label: id, agent: role, instructions, x: 0, y: 0, ...extra });
const group = (id: string): LoopNode => ({ id, kind: "parallel", label: id, join: "all", x: 0, y: 0 });
const END: LoopNode = { id: "done", kind: "end", label: "done", x: 0, y: 0 };
/** Connections from `[from, to]`. */
const wire = (list: [string, string][]): LoopEdge[] => list.map(([from, to], i) => ({ id: `c${i + 1}`, from, to, when: "always" }));

/** Where the Review MR flow's steps write; its last step's comments.json comes back to the All changes window as drafts. */
export const REVIEW_MR_HANDOFF = ".handoff/review-mr";
export const REVIEW_MR_COMMENTS = `${REVIEW_MR_HANDOFF}/comments.json`;
const PR_ONLY = "The pull request isn't checked out: read it with read-only git only (`git diff <base> <head> -- <file>`, `git show <head>:<file>`, the shas are in the task). Never check out, switch, stash or change project files; write only your handoff file.";

/**
 * Review MR: three reviewers in parallel (correctness, security, tests and readability), each reading
 * the request's diff with read-only git, then one step that merges their findings into line comments
 * (comments.json: `[{ file, line, side, body }]`), which the All changes window offers as drafts to
 * edit and post. Nothing is posted by Claude.
 */
export function reviewMr(name: string): LoopGraph {
  const h = REVIEW_MR_HANDOFF;
  const reviewer = (focus: string) => `Review the pull request in the task for ${focus}. ${PR_ONLY} List findings with file:line (the head's line numbers, paths relative to the project folder), most important first, under 400 words.`;
  return {
    ...newLoop(name),
    version: 2,
    description: "Correctness, security and tests reviews of a pull / merge request in parallel, then line comments to post (as drafts in All changes).",
    handoff: h,
    start: "setup",
    nodes: [
      agent("setup", "", `Create the folder ${h} if it's missing and add the line \`.handoff/\` to the file printed by \`git rev-parse --git-path info/exclude\` if it isn't there yet; never touch .gitignore. Change nothing else. Answer in one line.`),
      group("reviews"),
      agent("correctness", "", reviewer("bugs and wrong logic: edge cases, error handling, races, broken behaviour"), { fresh: true, writes: "correctness.md", group: "reviews" }),
      agent("security", "", reviewer("security: injection, unsafe input, secrets, permissions, unsafe defaults"), { fresh: true, writes: "security.md", group: "reviews" }),
      agent("tests", "", reviewer("tests and readability: missing tests, unclear names, dead code, duplication"), { fresh: true, writes: "tests.md", group: "reviews" }),
      agent(
        "comments",
        "",
        `Merge the three reviews in the handoff folder into review comments on lines of the pull request (drop duplicates and weak points; at most 25). ${PR_ONLY} Write them to your handoff file as JSON only: [{"file": "<path relative to the project folder>", "line": <head line>, "side": "new", "body": "<the comment, Markdown>"}] (side "old" with the base's line for a removed line). Then sum up the review in five lines.`,
        { fresh: true, writes: "comments.json" },
      ),
      END,
    ],
    edges: wire([
      ["setup", "reviews"],
      ["reviews", "comments"],
      ["comments", "done"],
    ]),
  };
}
