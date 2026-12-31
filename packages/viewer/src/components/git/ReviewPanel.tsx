import { useAiName, useEngine } from "../../lib/agent.ts";
import { nameOf, useAssistants } from "../../lib/assistants.ts";
import { ContextMenu, type MenuEntry, Spinner } from "@pervidere/design-system";
import { IconAgent, IconChevronDown, IconChevronRight, IconComment, IconPlay } from "@pervidere/design-system/icons";
import type { AgentEngine, ReviewThread, Snapshot } from "@pervidere/schema";
import { type RefObject, useEffect, useMemo, useState } from "react";
import { type Comparison, setReviewOpen } from "../../lib/compareDialog.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { askClaude, reviewMrFlow, runFlowOn, suggestionsFor } from "../../lib/prClaude.ts";
import { addDraft, clearDrafts, type DraftComment, requestOf, type ReviewEvent, writeReview } from "../../lib/review.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { AssistantSelect } from "../agent/ComposerControls.tsx";
import { reviewPanelEntries } from "./changesMenu.tsx";
import "../review/review.css";

/*
 * The All changes window's Review panel, under the file list while a comparison is shown: the
 * request's comments (open threads first, the drafts kept for the review; a row goes to its line in
 * Code), Submit review (the drafts with Comment / Approve / Request changes, as GitHub's review), and
 * Claude: ask about the change, run a flow on it (Review MR built in), its suggestions as drafts.
 * Everything that posts is one click on a button that says so.
 * Folded to its header at first: a comparison is opened to read it. A pending comment opens it.
 */

const EVENTS: { value: ReviewEvent; label: string; github?: boolean }[] = [
  { value: "comment", label: "Comment" },
  { value: "approve", label: "Approve" },
  { value: "request_changes", label: "Request changes", github: true },
];

export function ReviewPanel({
  comparison,
  snapshot,
  threads,
  drafts,
  loading,
  error,
  menuHost,
  onPick,
}: {
  comparison: Comparison;
  snapshot: Snapshot;
  threads: ReviewThread[];
  drafts: DraftComment[];
  loading: boolean;
  error?: string;
  menuHost: RefObject<HTMLDivElement | null>;
  /** Goes to a thread's or draft's line in Code. */
  onPick: (path: string, id: string) => void;
}) {
  const ai = useAiName();
  const req = requestOf(snapshot);
  const [onlyOpen, setOnlyOpen] = useState(true);
  const open = threads.filter((t) => !t.resolved);
  const shown = useMemo(() => [...threads].filter((t) => !onlyOpen || !t.resolved).sort((a, b) => Number(a.resolved) - Number(b.resolved) || a.path.localeCompare(b.path) || (a.line ?? 0) - (b.line ?? 0)), [threads, onlyOpen]);
  const expanded = comparison.reviewOpen ?? false;
  const pending = drafts.length > 0;
  // a review under way shows (until it's folded by hand), and stays once it's submitted
  useEffect(() => {
    if (pending && comparison.reviewOpen === undefined) setReviewOpen(true);
  }, [pending, comparison.reviewOpen]);
  const title = req ? "Comments and review" : `Ask ${ai}`;
  return (
    <details className="pv-allch__review" open={expanded}>
      <summary
        className="pv-allch__review-head"
        data-menu=""
        title={expanded ? "Fold" : req ? "Read the request's comments, write one or submit a review" : `Ask ${ai} about this change`}
        onClick={(e) => {
          e.preventDefault();
          setReviewOpen(!expanded);
        }}
        onContextMenu={(e) => {
          e.stopPropagation();
          openMenu(e, reviewPanelEntries({ title, open: expanded, toggle: () => setReviewOpen(!expanded), url: req?.url }), title);
        }}
      >
        {expanded ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
        {req ? <IconComment size={13} /> : <IconAgent size={13} />} {title}
        {req && (
          <span className="pv-allch__dim">
            {loading ? <Spinner size="xs" /> : `${open.length} open`}
            {drafts.length ? ` · ${drafts.length} pending` : ""}
          </span>
        )}
      </summary>
      <div className="pv-allch__review-body">
        {req && (
          <>
            {error && <div className="pv-thread__error">{error}</div>}
            <label className="pv-allch__check">
              <input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Unresolved only
            </label>
            <div className="pv-allch__comments" role="list" aria-label="Review comments">
              {drafts.map((d) => (
                <button key={d.id} type="button" role="listitem" className="pv-allch__comment" data-draft="" onClick={() => onPick(d.file, d.id)} title="Pending: Submit review sends it">
                  <span className="pv-allch__comment-where">
                    {d.file.split("/").pop()}:{d.line}
                  </span>
                  <span className="pv-thread__state" data-state={d.fromClaude ? "claude" : "draft"}>
                    {d.fromClaude ? "Suggested" : "Pending"}
                  </span>
                  <span className="pv-allch__comment-body">{d.body}</span>
                </button>
              ))}
              {shown.map((t) => (
                <button key={t.id} type="button" role="listitem" className="pv-allch__comment" data-resolved={t.resolved || undefined} onClick={() => onPick(t.path, t.id)} title={`${t.path}${t.line ? `:${t.line}` : ""}`}>
                  <span className="pv-allch__comment-where">
                    {t.path.split("/").pop()}
                    {t.line ? `:${t.line}` : ""}
                  </span>
                  <span className="pv-thread__state" data-state={t.resolved ? "resolved" : t.outdated ? "outdated" : "open"}>
                    {t.resolved ? "Resolved" : t.outdated ? "Outdated" : "Open"}
                  </span>
                  <span className="pv-allch__comment-body">
                    <b>{t.comments[0]?.author ?? "someone"}</b> {t.comments[0]?.body}
                  </span>
                </button>
              ))}
              {!drafts.length && !shown.length && !loading && <div className="pv-allch__dim pv-allch__comments-none">{threads.length ? "No unresolved comments." : "No comments yet: + on a line in Code writes one."}</div>}
            </div>
            <SubmitReview snapshot={snapshot} drafts={drafts} github={req.provider === "github"} />
          </>
        )}
        <ClaudeBox comparison={comparison} snapshot={snapshot} threads={threads} menuHost={menuHost} />
      </div>
    </details>
  );
}

/** Submit review: the pending comments together with Comment / Approve / Request changes (GitLab: no Request changes). */
function SubmitReview({ snapshot, drafts, github }: { snapshot: Snapshot; drafts: DraftComment[]; github: boolean }) {
  const [body, setBody] = useState("");
  const [event, setEvent] = useState<ReviewEvent>("comment");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean }>();
  const can = event === "approve" || !!body.trim() || drafts.length > 0;
  const submit = async () => {
    setBusy(true);
    setNote(undefined);
    try {
      // nothing pending and a plain comment: a comment on the request, not a review
      if (!drafts.length && event === "comment") await writeReview(snapshot, "general", { body });
      else await writeReview(snapshot, "submit", { event, body, comments: drafts.map(({ id: _id, fromClaude: _c, ...c }) => c) });
      clearDrafts();
      setBody("");
      setNote({ text: event === "approve" ? "Approved." : drafts.length ? `Review submitted (${drafts.length} ${drafts.length === 1 ? "comment" : "comments"}).` : "Comment posted." });
    } catch (e) {
      setNote({ text: (e as Error).message, bad: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="pv-allch__submit">
      <textarea className="pv-thread__input" aria-label="Review summary" placeholder={drafts.length ? "Summary (optional)" : github ? "Leave a comment on the pull request" : "Leave a comment on the merge request"} rows={2} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="pv-thread__actions">
        <select className="pv-allch__select" aria-label="Review outcome" value={event} onChange={(e) => setEvent(e.target.value as ReviewEvent)}>
          {EVENTS.filter((x) => github || !x.github).map((x) => (
            <option key={x.value} value={x.value}>
              {x.label}
            </option>
          ))}
        </select>
        <button type="button" className="pv-thread__btn" data-primary="" disabled={!can || busy} onClick={() => void submit()} title="Posted on the request as you (through gh / glab)">
          {busy ? "Submitting…" : drafts.length ? `Submit review (${drafts.length})` : event === "comment" ? "Comment" : "Submit review"}
        </button>
      </div>
      {note && (
        <div className={note.bad ? "pv-thread__error" : "pv-allch__dim"} role="status">
          {note.text}
        </div>
      )}
    </div>
  );
}

/** Claude on the change: a question (a new thread, Read only), a flow, and its suggestions back as drafts. */
function ClaudeBox({ comparison, snapshot, threads, menuHost }: { comparison: Comparison; snapshot: Snapshot; threads: ReviewThread[]; menuHost: RefObject<HTMLDivElement | null> }) {
  const now = useEngine();
  const [picked, setPicked] = useState<AgentEngine>();
  const engine = picked ?? now;
  const ai = nameOf(engine);
  const several = useAssistants((s) => s.on.length > 1);
  const flows = !!engine;
  const [question, setQuestion] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const [note, setNote] = useState<{ text: string; bad?: boolean }>();
  const loops = useLoopFiles((s) => (s.root === snapshot.rootDir ? s.loops : undefined));
  const req = requestOf(snapshot);
  const fail = (e: Error) => setNote({ text: e.message, bad: true });
  const entries: MenuEntry[] = [
    { type: "item", value: "review-mr", label: "Review MR (built in)", onSelect: () => void runFlowOn(comparison, reviewMrFlow(), threads, engine).catch(fail) },
    ...((loops ?? []).filter((l) => "graph" in l).length ? [{ type: "separator" as const }] : []),
    ...(loops ?? []).flatMap((l): MenuEntry[] => ("graph" in l ? [{ type: "item", value: `loop:${l.scope ?? "project"}:${l.name}`, label: l.name, onSelect: () => void runFlowOn(comparison, l.graph, threads, engine).catch(fail) }] : [])),
  ];
  const importSuggestions = async () => {
    setNote(undefined);
    const known = new Set([...[...(snapshot.diff?.files ?? []), ...(snapshot.diff?.outside ?? [])].map((f) => f.path), ...Object.values(snapshot.nodes).map((n) => n.filePath)]);
    const list = (await suggestionsFor(comparison)).filter((c) => known.has(c.file));
    for (const c of list) addDraft(c, true);
    setNote({ text: list.length ? `${list.length} ${list.length === 1 ? "suggestion" : "suggestions"} added as pending comments: edit, then Submit review.` : `No suggestions from ${ai} yet (a Review MR run, or an answer with a review-comments block).` });
  };
  if (!engine) return null;
  return (
    <div className="pv-allch__claude">
      <div className="pv-allch__review-sub">
        <IconAgent size={12} /> {several ? <AssistantSelect value={engine} onChange={setPicked} /> : ai}
      </div>
      <textarea
        className="pv-thread__input"
        aria-label={`Ask ${ai} about this change`}
        placeholder={`Ask ${ai} about this change…`}
        rows={2}
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && question.trim()) void askClaude(comparison, question, threads, engine).catch(fail);
        }}
      />
      <div className="pv-thread__actions">
        <button type="button" className="pv-thread__btn" data-primary="" disabled={!question.trim()} onClick={() => void askClaude(comparison, question, threads, engine).catch(fail)} title="A new thread, Read only: it reads the change with git, nothing is checked out (⌘Enter)">
          Ask
        </button>
        <button
          type="button"
          className="pv-thread__btn"
          aria-haspopup="menu"
          disabled={!flows}
          onClick={(e) => {
            void useLoopFiles.getState().load(snapshot.rootDir);
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.left, y: r.bottom + 4 });
          }}
          title={flows ? `Run a flow on this change in a new ${ai} thread` : "Every assistant is off (Settings › Plugins)"}
        >
          <IconPlay size={11} /> Run flow <IconChevronDown size={11} />
        </button>
        {req && (
          <button type="button" className="pv-thread__btn" onClick={() => void importSuggestions().catch(fail)} title="Its line comments (Review MR, or an answer here) as pending comments to edit and submit">
            Add {ai}'s suggestions
          </button>
        )}
      </div>
      {note && (
        <div className={note.bad ? "pv-thread__error" : "pv-allch__dim"} role="status">
          {note.text}
        </div>
      )}
      <ContextMenu at={menu ?? null} onClose={() => setMenu(undefined)} entries={entries} container={menuHost} title="Run a flow on this change" />
    </div>
  );
}
