import type { LoopGraph, ReviewThread, Snapshot } from "@pervidere/schema";
import { currentEngine, pickAssistant, useAgent } from "./agent.ts";
import { armLoop, runGraph } from "./agentLoop.ts";
import { everyFile } from "./allChanges.ts";
import { fetchSource } from "./api.ts";
import { closeCompareDialog, type Comparison, useCompareDialog } from "./compareDialog.ts";
import { REVIEW_MR_COMMENTS, reviewMr } from "./reviewMrFlow.ts";
import { arrangeLoop } from "./loopGraph.ts";
import { type LineComment, parseSuggestions } from "./review.ts";
import { shownName } from "./shownName.ts";
import { convOf, createThread } from "./threads.ts";

/*
 * Claude on a pull / merge request or branch compared in the All changes window: Ask Claude (a new
 * thread, Read only, the request as context) and Run flow (Review MR or a flow of the Library, in a
 * new thread). The request is never checked out: Claude is told the two commits and reads them with
 * read-only git. What Claude suggests as line comments comes back as drafts (`suggestionsFor`), never
 * posted by Claude.
 */

/** Most threads listed in the context, and their first comment's length. */
const THREADS_MAX = 30;
const SNIPPET = 200;

/** What Claude is told about a comparison: what it is, its two commits, its files and open threads. Pure. */
export function prContext(s: Snapshot, threads: readonly ReviewThread[] = []): string {
  const d = s.diff;
  if (!d) return "";
  const req = d.head.request;
  const what = req ? `${req.provider === "gitlab" ? "Merge request !" : "Pull request #"}${req.number}${req.title ? ` "${req.title}"` : ""}${req.author ? ` by ${req.author}` : ""}${req.url ? ` (${req.url})` : ""}` : `Branch ${d.head.ref}`;
  const files = everyFile(d.files, d.outside);
  const lines = [
    `${what}, into ${d.base.ref.replace(/^origin\//, "")}.`,
    `Base commit (${d.against === "merge-base" ? "where it branched off" : "the base's tip"}): ${d.compared}`,
    `Head commit: ${d.head.sha}`,
    `Project folder: ${s.rootDir}`,
    "",
    "It is NOT checked out: read it with read-only git only, e.g. `git diff " + d.compared.slice(0, 12) + " " + d.head.sha.slice(0, 12) + " -- <file>` and `git show " + d.head.sha.slice(0, 12) + ":<file>`. Never check out, switch, stash or edit files for this.",
    "",
    `Changed files (${files.length}), relative to the project folder:`,
    ...files.slice(0, 200).map((f) => `- ${f.status} ${f.path}${f.from ? ` (from ${f.from})` : ""} +${f.additions} −${f.deletions}`),
  ];
  const open = threads.filter((t) => !t.resolved);
  if (open.length) {
    lines.push("", `Unresolved review threads (${open.length}):`);
    for (const t of open.slice(0, THREADS_MAX)) {
      const c = t.comments[0];
      const body = (c?.body ?? "").replace(/\s+/g, " ").slice(0, SNIPPET);
      lines.push(`- ${t.path}${t.line ? `:${t.line}` : ""}${t.side === "old" ? " (base)" : ""} ${c?.author ?? ""}: ${body}`);
    }
  }
  lines.push(
    "",
    "If you suggest review comments on lines, end your answer with them in a fenced block tagged review-comments, JSON only:",
    '```review-comments\n[{"file": "<path relative to the project folder>", "line": <head line>, "side": "new", "body": "<comment>"}]\n```',
  );
  return lines.join("\n");
}

const titleOf = (c: Comparison) => (c.label.length > 48 ? `${c.label.slice(0, 47)}…` : c.label);

/** Remembers a Claude thread started on the comparison (its suggestions are read back from it). */
function remember(root: string, thread: string) {
  const c = useCompareDialog.getState().comparison;
  if (c) useCompareDialog.setState({ comparison: { ...c, claude: [...(c.claude ?? []), { root, thread }] } });
}

/**
 * Ask Claude: a new thread about the comparison, Read only, the question and the context sent at
 * once. The window closes to show the Claude panel (the comparison is kept: Changes › Compare opens it again).
 */
export async function askClaude(c: Comparison, question: string, threads: readonly ReviewThread[], by = currentEngine()): Promise<void> {
  const s = c.snapshot;
  if (!s || !question.trim()) return;
  const t = await createThread(`${titleOf(c)}: ${question.trim().slice(0, 40)}`);
  if (by) pickAssistant(by);
  remember(t.rootDir, t.id);
  const a = useAgent.getState();
  a.setOpen(true);
  closeCompareDialog();
  void a.send(`${question.trim()}\n\n---\n${prContext(s, threads)}`, { mode: "ask" });
}

/** The Review MR flow, laid out (the template, as the Library's New flow makes it). */
export const reviewMrFlow = (): LoopGraph => arrangeLoop(reviewMr("Review MR"));

/**
 * Run flow: a new thread runs `graph` (Review MR, or a flow of the Library) with the comparison as its
 * task. Its findings come back with `suggestionsFor`.
 */
export async function runFlowOn(c: Comparison, graph: LoopGraph, threads: readonly ReviewThread[], by = currentEngine()): Promise<boolean> {
  const s = c.snapshot;
  if (!s) return false;
  const t = await createThread(`${shownName(graph)}: ${titleOf(c)}`);
  if (by) pickAssistant(by);
  remember(t.rootDir, t.id);
  if (!(await armLoop(s.rootDir, graph))) return false;
  closeCompareDialog();
  void runGraph(graph, `Review this change.\n\n${prContext(s, threads)}`);
  return true;
}

/**
 * Line comments Claude suggested for the comparison: the Review MR flow's comments.json (in the
 * project's handoff folder), then the review-comments blocks of the threads started on it, each once.
 */
export async function suggestionsFor(c: Comparison): Promise<LineComment[]> {
  const out: LineComment[] = [];
  const seen = new Set<string>();
  const add = (list: LineComment[]) => {
    for (const x of list) {
      const k = `${x.file}:${x.side}:${x.line}:${x.body}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(x);
    }
  };
  const file = await fetchSource(c.dir, "worktree", REVIEW_MR_COMMENTS).catch(() => undefined);
  if (file && !file.missing && !file.binary) add(parseSuggestions(file.text));
  for (const t of c.claude ?? []) {
    const items = convOf(t.root, t.thread)?.items ?? [];
    for (const it of items) if (it.kind === "text") add(parseSuggestions(it.text));
  }
  return out;
}
