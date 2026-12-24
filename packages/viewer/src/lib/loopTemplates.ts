import type { LoopEdge, LoopGraph, LoopNode } from "@pervidere/schema";
import type { EntryForm } from "./agentLibrary.ts";
import { arrangeLoop, newLoop } from "./loopGraph.ts";

/*
 * Templates for New loop… (the Library's Loops tab): the owner's two pipelines (the idea-pipeline and
 * review-loop skills) and the goal's small example, as data; and the roles they need (TEMPLATE_ROLES),
 * created in .claude/agents only with the user's consent, never over an existing file.
 * Steps the skills run in parallel are parallel groups (the reviews; the tester and the implementation
 * reviewer). "Parallel developers" shows parallel writers: two developers, each in its own copy, merged in
 * order, a resolver when their changes clash. Simplified on purpose (spec §5): the handoff folder is inside the project; the templates end
 * at an opened PR and never merge.
 */

export interface TemplateRole {
  name: string;
  description: string;
  model?: string;
  prompt: string;
}

const FILE_ONLY = "Write only your handoff file; change no project file.";
const OWN_SERVER = "When you need the running app, start your own dev server on a free port and stop it (by its PID) before you finish.";

export const TEMPLATE_ROLES: TemplateRole[] = [
  { name: "inventor", model: "fable", description: "Writes the feature spec: MVP features with acceptance criteria, a budget and a cut order.", prompt: `You are the inventor. Turn the goal into a full spec a developer can build in one PR (about 3,000 lines): a summary, MVP features F0..Fn (story, placement, data flow, files, numbered acceptance criteria), LATER, schema / API, test plan, risks. F0 is a test harness so every criterion is checkable headlessly. Compare with the market leaders. Verify every library claim against the real .d.ts. From round 2, answer the latest review item by item in "Responses to review" (FIXED / DISAGREE + reason).` },
  { name: "idea-reviewer", model: "opus", description: "Reviews a spec against the goal and the code, and decides its open questions.", prompt: `You are the idea reviewer. Check that the spec covers every part of the goal, that every code or SDK claim is true (cite file:line), that it fits the budget, that its criteria are testable, that it adds no security regression (new write endpoints need path containment, name validation, symlink refusal, the existing API gates) and no duplicate UI. Decide open questions yourself and list binding developer amendments. Put the verdict line first in your file too. From round 2, check only earlier items and new claims. ${FILE_ONLY}` },
  { name: "designer", model: "opus", description: "Designs the UI in the real app: placement, components, states, copy, keyboard, a11y.", prompt: `You are the designer. Run the real app and screenshot it. Write placement, design-system components, states, copy, tokens, motion, keyboard (check the keymap for conflicts) and a11y, plus binding amendments D1..Dn that add no scope; for live UI a calm budget. Publish a page with the mockups when a tool for that is available and put its link first in your file; otherwise list the screenshots. ${OWN_SERVER} ${FILE_ONLY}` },
  { name: "developer", model: "opus", description: "Implements the spec: F0 first, then the headline; tests, typecheck and lint clean.", prompt: `You are the developer. Precedence: spec < reviewer amendments < design < owner feedback. Build F0 first, then the headline, never cutting it. Unit tests for every pure module and endpoint rule, an e2e driven by the harness; typecheck, lint and tests clean. Logical commits, never push. On a fix round, reproduce each bug first, fix the root cause, and add a test that fails before and passes after. Verify a reported bug before fixing it. ${OWN_SERVER}` },
  { name: "code-reviewer", model: "opus", description: "Reviews the diff for bugs before the tester starts.", prompt: `You are the code reviewer. Read git diff origin/main..HEAD and the dev report, run typecheck, lint and the unit tests yourself, and look for wrong logic, unhandled errors, missing checks, races, security gaps and spec / design mismatches. List blocker / should-fix / nit with file:line. In round 1, ask for changes for blockers or should-fix items; later only for blockers. ${FILE_ONLY}` },
  { name: "tester", model: "opus", description: "Tests the real app headlessly with real keystrokes and reports PASS / FAIL with evidence.", prompt: `You are the tester. Write your own Playwright scripts against a scratch copy, with real keystrokes and clicks (never dispatch or insertText). Cover every acceptance criterion, security with curl and regressions; reproduce each bug twice. Report PASS / FAIL per item with the exact observed text, and bugs ranked with repro steps. Ask for changes when there is a bug. ${OWN_SERVER} ${FILE_ONLY}` },
  { name: "implementation-reviewer", model: "opus", description: "Reviews the finished diff and writes the owner's summary and the PR body.", prompt: `You are the implementation reviewer. Review git diff origin/main..HEAD for correctness, security, parity between the servers, the project's rules and conformance to the spec and design (blocker / should-fix / nit with file:line). Then write a Summary for the owner and the PR body with the final test numbers. Ask for changes for blockers or should-fix items. ${FILE_ONLY}` },
  { name: "resolver", model: "opus", description: "Integrates work whose changes clashed at a parallel step's merge.", prompt: `You are the resolver. Your prompt names each step whose changes conflicted, its branch and the base it started from. For each, read \`git diff <base> <branch>\` with that base (never \`<base>...<branch>\`: the branch starts from a snapshot of uncommitted files), bring its intent into the project by editing files (never git merge, checkout or stash), run the tests, then say what you took. Don't push or merge the branch itself.` },
  { name: "pm", description: "Product review against the market leaders; decides whether another iteration is needed.", prompt: `You are the PM. In a review, compare the target with the market leaders (VS Code, WebStorm or the closest) and say what is missing or worse: a ranked list of must-fix, should and nice-to-have, under 300 words; don't read the other reviewers' files. In a verdict, list must-fix items only and up to 8 follow-ups. When told this is the last allowed round, only regressions or broken core behaviour block. ${FILE_ONLY}` },
  { name: "business-reviewer", description: "Reviews user value and what matters for adoption.", prompt: `You are the business reviewer. Look at user value and what matters for adoption: a ranked list of must-fix, should and nice-to-have, under 300 words. Don't read the other reviewers' files. ${FILE_ONLY}` },
  { name: "performance-reviewer", description: "Reviews latency, request counts and caps, measuring where it can.", prompt: `You are the performance reviewer. Look at latency, request counts and caps, and measure where you can: a ranked list of must-fix, should and nice-to-have, under 300 words. Don't read the other reviewers' files. ${OWN_SERVER} ${FILE_ONLY}` },
];

type Agent = Extract<LoopNode, { kind: "agent" }>;
const agent = (id: string, role: string, instructions: string, extra: Partial<Agent> = {}): LoopNode => ({ id, kind: "agent", label: id, agent: role, instructions, x: 0, y: 0, ...extra });
const group = (id: string, join: "all" | "any" = "all"): LoopNode => ({ id, kind: "parallel", label: id, join, x: 0, y: 0 });
const human = (id: string, instructions: string): LoopNode => ({ id, kind: "human", label: id, instructions, x: 0, y: 0 });
const END: LoopNode = { id: "done", kind: "end", label: "done", x: 0, y: 0 };
/** Connections from `[from, to, when?, max?]`. */
const wire = (list: [string, string, LoopEdge["when"]?, number?][]): LoopEdge[] => list.map(([from, to, when = "always", max], i) => ({ id: `c${i + 1}`, from, to, when, ...(max ? { max } : {}) }));
const SETUP = (handoff: string, more: string) =>
  `Read the repo's skills (.claude/skills) and the code for the task's area. Check the branch is from the latest main and install the dependencies. Create the folder ${handoff} and add the line \`.handoff/\` to the file printed by \`git rev-parse --git-path info/exclude\` if it isn't there yet; never touch .gitignore. ${more}`;

function ideaPipeline(name: string): LoopGraph {
  const h = ".handoff/idea-pipeline";
  return {
    ...newLoop(name),
    version: 2,
    description: "Idea to PR: inventor ↔ idea reviewer, owner checkpoints, designer, developer ↔ code reviewer, tester and implementation reviewer in parallel, fix rounds, PR.",
    handoff: h,
    start: "setup",
    nodes: [
      agent("setup", "", SETUP(h, "Report in five lines.")),
      agent("inventor", "inventor", "Write the full spec for the task (see your role). From round 2, answer the latest review in a \"Responses to review\" section.", { fresh: true, writes: "spec-v{round}.md" }),
      agent("idea-review", "idea-reviewer", "Review the latest spec in the handoff folder against the task and the code. Put the verdict line first in your file too.", { fresh: true, writes: "review-v{round}.md", verdict: { pass: "APPROVED", fail: "NEEDS CHANGES" } }),
      human("checkpoint-1", "The idea is approved by the reviewer. Read the latest spec and review in the handoff folder. Approve to start the design, or say what must change."),
      agent("designer", "designer", "Design the feature in the real app (see your role).", { fresh: true, writes: "design.md" }),
      human("checkpoint-2", "Read design.md (and its page, if linked). Approve to start the developer, or say what must change."),
      agent("developer", "developer", "Build the feature from the spec, the review's amendments and the design (see your role). On a later round, fix the code review's blockers and should-fix items, a fails-first test per bug.", { writes: "dev-report.md" }),
      agent("code-review", "code-reviewer", "Review the developer's diff and dev report (see your role).", { fresh: true, writes: "code-review.md" }),
      group("checks"),
      agent("tester", "tester", "Round 1: test every acceptance criterion in the real app (see your role). Later rounds: run the original repros twice, a regression sweep, and the \"fails before\" claim for two bugs in a separate worktree. Rewrite the test report with the final numbers.", { fresh: true, writes: "test-report.md", group: "checks" }),
      agent("impl-review", "implementation-reviewer", "Review the whole diff (see your role). The tester runs beside you: write the Summary and the PR body without test numbers; open-pr adds them from test-report.md.", { fresh: true, writes: "impl-review.md", group: "checks" }),
      agent("fix", "developer", "Fix round: reproduce each bug in the test report or review first, fix the root cause, add a test that fails before and passes after. Append to the dev report.", { writes: "dev-report.md" }),
      agent("open-pr", "", "Merge the latest origin/main, run the tests again, push the branch and open the PR with the Summary from impl-review.md and the final test numbers from test-report.md; assign the owner. Never merge."),
      END,
    ],
    edges: wire([
      ["setup", "inventor"],
      ["inventor", "idea-review"],
      ["idea-review", "checkpoint-1", "pass"],
      ["idea-review", "inventor", "fail", 2],
      ["checkpoint-1", "designer", "pass"],
      ["checkpoint-1", "inventor", "fail"],
      ["designer", "checkpoint-2"],
      ["checkpoint-2", "developer", "pass"],
      ["checkpoint-2", "designer", "fail"],
      ["developer", "code-review"],
      ["code-review", "developer", "fail", 2],
      ["code-review", "checks"],
      ["checks", "fix", "fail", 2],
      ["checks", "open-pr"],
      ["fix", "checks"],
      ["open-pr", "done"],
    ]),
  };
}

function reviewLoop(name: string): LoopGraph {
  const h = ".handoff/review-loop";
  return {
    ...newLoop(name),
    version: 2,
    description: "PM, business and performance reviews in parallel, developer, tester, PM verdict; up to 4 iterations, then a PR.",
    handoff: h,
    start: "setup",
    nodes: [
      agent("setup", "", SETUP(h, "Reproduce the starting point in the real app and note the root cause."), { writes: "start.md" }),
      group("reviews"),
      agent("pm-review", "pm", "Review the task's area (see your role). Don't read the other reviewers' files.", { fresh: true, writes: "review-pm.md", group: "reviews" }),
      agent("business-review", "business-reviewer", "Review the task's area (see your role). Don't read the other reviewers' files.", { fresh: true, writes: "review-business.md", group: "reviews" }),
      agent("performance-review", "performance-reviewer", "Review the task's area (see your role). Don't read the other reviewers' files.", { fresh: true, writes: "review-performance.md", group: "reviews" }),
      agent("developer", "developer", 'Merge the three reviews and the PM\'s last verdict. Verify a reported bug before fixing it. Fix all must-fix items and the best should-items, a unit test per fix; run the tests, typecheck and lint; commit as "<area>, iteration N: …".', { writes: "dev-notes.md" }),
      agent("tester", "tester", "Drive the real app headlessly with real keystrokes: PASS / FAIL per changed item with the exact observed text. Re-test the starting point. Change no project file.", { fresh: true, writes: "test-report.md" }),
      agent("pm-verdict", "pm", "Give the verdict on this iteration: must-fix items only, and up to 8 follow-ups (see your role).", { fresh: true, writes: "verdict.md", verdict: { pass: "DONE", fail: "NOT DONE" } }),
      agent("finish", "", "Run the full test suite, the e2e smoke test and lint. Push the branch and open a PR: what changed, how it was tested, the follow-ups. Never merge."),
      END,
    ],
    edges: wire([
      ["setup", "reviews"],
      ["reviews", "developer"],
      ["developer", "tester"],
      ["tester", "pm-verdict"],
      ["pm-verdict", "reviews", "fail", 3],
      ["pm-verdict", "finish"],
      ["finish", "done"],
    ]),
  };
}

function parallelDevelopers(name: string): LoopGraph {
  const h = ".handoff/parallel-devs";
  const area = (who: string, file: string) => `Build the work area plan.md gives ${who}, and only that area. You work in your own copy of the project: edit with relative paths; dependencies aren't installed in it. Write what you did to your handoff file (${file}).`;
  return {
    ...newLoop(name),
    version: 3,
    description: "A planner splits the task in two; two developers build in parallel, each in its own copy; a resolver if their changes clash; code review ↔ fix.",
    handoff: h,
    start: "setup",
    nodes: [
      agent("setup", "", SETUP(h, "Report in five lines.")),
      agent("planner", "", "Split the task into two work areas that touch disjoint files, for developer-a and developer-b: for each, the goal, the files it owns and how to test it. Change no project file.", { writes: "plan.md" }),
      group("build"),
      agent("developer-a", "developer", area("developer-a", "dev-a.md"), { tree: true, writes: "dev-a.md", group: "build" }),
      agent("developer-b", "developer", area("developer-b", "dev-b.md"), { tree: true, writes: "dev-b.md", group: "build" }),
      agent("resolve", "resolver", "Some of the developers' changes clashed at the merge: integrate the work your prompt names (see your role)."),
      agent("code-review", "code-reviewer", "Review the developers' diff and their handoff files (see your role).", { fresh: true, writes: "code-review.md" }),
      agent("fix", "developer", "Fix the code review's blockers and should-fix items, a test that fails before and passes after per bug."),
      END,
    ],
    edges: wire([
      ["setup", "planner"],
      ["planner", "build"],
      ["build", "resolve", "fail", 2],
      ["build", "code-review"],
      ["resolve", "code-review"],
      ["code-review", "fix", "fail", 2],
      ["code-review", "done"],
      ["fix", "code-review"],
    ]),
  };
}

function devReviewTest(name: string, scripts: readonly string[]): LoopGraph {
  const script = scripts.includes("test") ? "test" : scripts.includes("typecheck") ? "typecheck" : (scripts[0] ?? "test");
  return {
    ...newLoop(name),
    description: "The developer, the built-in reviewer and your test script.",
    start: "developer",
    nodes: [agent("developer", "", "Do the task."), agent("reviewer", "reviewer", "Review the developer's changes.", { readOnly: true, fresh: true }), { id: "tester", kind: "script", label: "tester", script, x: 0, y: 0 }, END],
    edges: wire([
      ["developer", "reviewer"],
      ["reviewer", "tester", "pass"],
      ["reviewer", "developer", "fail"],
      ["tester", "developer", "fail"],
      ["tester", "done", "pass"],
    ]),
  };
}

/** The shortest flow around the contracts step: to run as it is, or to build on. */
function keepContracts(name: string): LoopGraph {
  return {
    ...newLoop(name),
    version: 4,
    description: "The developer works until the project's contracts hold.",
    start: "developer",
    nodes: [agent("developer", "", "Do the task. Keep every line of the project's contracts true; from round 2, fix what the contracts step says is broken, in the code."), { id: "contracts", kind: "contracts", label: "Contracts", x: 0, y: 0 }, END],
    edges: wire([
      ["developer", "contracts"],
      ["contracts", "developer", "fail"],
      ["contracts", "done", "pass"],
    ]),
  };
}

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

export type TemplateId = "empty" | "idea-pipeline" | "parallel-devs" | "review-loop" | "dev-review-test" | "contracts" | "review-mr";
export const TEMPLATES: { id: TemplateId; label: string; summary: string; make: (name: string, scripts: readonly string[]) => LoopGraph }[] = [
  { id: "empty", label: "Empty", summary: "No steps yet: draw your own.", make: (name) => newLoop(name) },
  { id: "idea-pipeline", label: "Idea pipeline", summary: "12 steps, 2 checkpoints: inventor ↔ idea reviewer, designer, developer ↔ code reviewer, then tester and implementation reviewer in parallel, fix rounds, PR.", make: (n) => arrangeLoop(ideaPipeline(n)) },
  { id: "parallel-devs", label: "Parallel developers", summary: "7 steps: setup, a planner, two developers in parallel, each in its own copy, a resolver if their changes clash, then code review ↔ fix.", make: (n) => arrangeLoop(parallelDevelopers(n)) },
  { id: "review-loop", label: "Review loop", summary: "8 steps: setup, then PM, business and performance reviews in parallel, developer, tester, PM verdict; up to 4 iterations, then a PR.", make: (n) => arrangeLoop(reviewLoop(n)) },
  { id: "review-mr", label: "Review MR", summary: "5 steps: correctness, security and tests reviews of a pull request in parallel, then line comments you post from All changes.", make: (n) => arrangeLoop(reviewMr(n)) },
  { id: "contracts", label: "Developer → contracts", summary: "2 steps: the developer works until the project's contracts hold.", make: (n) => arrangeLoop(keepContracts(n)) },
  { id: "dev-review-test", label: "Developer → reviewer → tester", summary: "3 steps: the developer, the built-in reviewer and your test script.", make: (n, s) => arrangeLoop(devReviewTest(n, s)) },
];

/** The template roles a graph uses that aren't usable Library agents, in the order the steps use them. */
export function missingRoles(g: LoopGraph, agents: readonly string[]): string[] {
  const out: string[] = [];
  for (const n of g.nodes) if (n.kind === "agent" && n.agent && !agents.includes(n.agent) && TEMPLATE_ROLES.some((r) => r.name === n.agent) && !out.includes(n.agent)) out.push(n.agent);
  return out;
}
export const roleForm = (r: TemplateRole, scope: EntryForm["scope"] = "project"): EntryForm => ({ kind: "agent", create: true, scope, name: r.name, description: r.description, prompt: r.prompt, ...(r.model ? { model: r.model } : {}) });

/**
 * Creates the missing roles one after another (A27). What decides success is the Library read again
 * afterwards, not a save's status: a 409 is "already exists" only if the role is there now.
 */
export async function createRoles(names: string[], deps: { save: (f: EntryForm) => Promise<void>; reload: () => Promise<readonly string[]>; scope?: EntryForm["scope"] }): Promise<{ name: string; message: string }[]> {
  const errors: Record<string, string> = {};
  for (const name of names) {
    const role = TEMPLATE_ROLES.find((r) => r.name === name);
    if (!role) continue;
    try {
      await deps.save(roleForm(role, deps.scope));
    } catch (e) {
      errors[name] = (e as Error).message;
    }
  }
  const agents = await deps.reload();
  return names.filter((n) => !agents.includes(n)).map((name) => ({ name, message: errors[name] ?? "not created" }));
}
