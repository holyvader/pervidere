import { ContextMenu, type MenuEntry, Spinner } from "@rae/design-system";
import { IconAgent, IconChevronDown, IconComment, IconPlay } from "@rae/design-system/icons";
import type { ReviewThread, Snapshot } from "@rae/schema";
import { type RefObject, useMemo, useState } from "react";
import type { Comparison } from "../../lib/compareDialog.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { askClaude, reviewMrFlow, runFlowOn, suggestionsFor } from "../../lib/prClaude.ts";
import { addDraft, clearDrafts, type DraftComment, requestOf, type ReviewEvent, writeReview } from "../../lib/review.ts";
import "../review/review.css";

/*
 * The All changes window's Review panel, under the file list while a comparison is shown: the
 * request's comments (open threads first, the drafts kept for the review; a row goes to its line in
 * Code), Submit review (the drafts with Comment / Approve / Request changes, as GitHub's review), and
 * Claude: ask about the change, run a flow on it (Review MR built in), its suggestions as drafts.
 * Everything that posts is one click on a button that says so.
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
  const req = requestOf(snapshot);
  const [onlyOpen, setOnlyOpen] = useState(true);
  const open = threads.filter((t) => !t.resolved);
  const shown = useMemo(() => [...threads].filter((t) => !onlyOpen || !t.resolved).sort((a, b) => Number(a.resolved) - Number(b.resolved) || a.path.localeCompare(b.path) || (a.line ?? 0) - (b.line ?? 0)), [threads, onlyOpen]);
  return (
    <details className="rae-allch__review" open>
      <summary className="rae-allch__review-head">
        <IconComment size={13} /> {req ? "Review" : "Claude"}
        {req && (
          <span className="rae-allch__dim">
            {loading ? <Spinner size="xs" /> : `${open.length} open`}
            {drafts.length ? ` · ${drafts.length} pending` : ""}
          </span>
        )}
      </summary>
      <div className="rae-allch__review-body">
        {req && (
          <>
            {error && <div className="rae-thread__error">{error}</div>}
            <label className="rae-allch__check">
              <input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Unresolved only
            </label>
            <div className="rae-allch__comments" role="list" aria-label="Review comments">
              {drafts.map((d) => (
                <button key={d.id} type="button" role="listitem" className="rae-allch__comment" data-draft="" onClick={() => onPick(d.file, d.id)} title="Pending: Submit review sends it">
                  <span className="rae-allch__comment-where">
                    {d.file.split("/").pop()}:{d.line}
                  </span>
                  <span className="rae-thread__state" data-state={d.fromClaude ? "claude" : "draft"}>
                    {d.fromClaude ? "Claude" : "Pending"}
                  </span>
                  <span className="rae-allch__comment-body">{d.body}</span>
                </button>
              ))}
              {shown.map((t) => (
                <button key={t.id} type="button" role="listitem" className="rae-allch__comment" data-resolved={t.resolved || undefined} onClick={() => onPick(t.path, t.id)} title={`${t.path}${t.line ? `:${t.line}` : ""}`}>
                  <span className="rae-allch__comment-where">
                    {t.path.split("/").pop()}
                    {t.line ? `:${t.line}` : ""}
                  </span>
                  <span className="rae-thread__state" data-state={t.resolved ? "resolved" : t.outdated ? "outdated" : "open"}>
                    {t.resolved ? "Resolved" : t.outdated ? "Outdated" : "Open"}
                  </span>
                  <span className="rae-allch__comment-body">
                    <b>{t.comments[0]?.author ?? "someone"}</b> {t.comments[0]?.body}
                  </span>
                </button>
              ))}
              {!drafts.length && !shown.length && !loading && <div className="rae-allch__dim rae-allch__comments-none">{threads.length ? "No unresolved comments." : "No comments yet: + on a line in Code writes one."}</div>}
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
    <div className="rae-allch__submit">
      <textarea className="rae-thread__input" aria-label="Review summary" placeholder={drafts.length ? "Summary (optional)" : "Leave a comment on the request"} rows={2} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="rae-thread__actions">
        <select className="rae-allch__select" aria-label="Review outcome" value={event} onChange={(e) => setEvent(e.target.value as ReviewEvent)}>
          {EVENTS.filter((x) => github || !x.github).map((x) => (
            <option key={x.value} value={x.value}>
              {x.label}
            </option>
          ))}
        </select>
        <button type="button" className="rae-thread__btn" data-primary="" disabled={!can || busy} onClick={() => void submit()} title="Posted on the request as you (through gh / glab)">
          {busy ? "Submitting…" : drafts.length ? `Submit review (${drafts.length})` : event === "comment" ? "Comment" : "Submit review"}
        </button>
      </div>
      {note && (
        <div className={note.bad ? "rae-thread__error" : "rae-allch__dim"} role="status">
          {note.text}
        </div>
      )}
    </div>
  );
}

/** Claude on the change: a question (a new thread, Read only), a flow, and its suggestions back as drafts. */
function ClaudeBox({ comparison, snapshot, threads, menuHost }: { comparison: Comparison; snapshot: Snapshot; threads: ReviewThread[]; menuHost: RefObject<HTMLDivElement | null> }) {
  const [question, setQuestion] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const [note, setNote] = useState<{ text: string; bad?: boolean }>();
  const loops = useLoopFiles((s) => (s.root === snapshot.rootDir ? s.loops : undefined));
  const req = requestOf(snapshot);
  const fail = (e: Error) => setNote({ text: e.message, bad: true });
  const entries: MenuEntry[] = [
    { type: "item", value: "review-mr", label: "Review MR (built in)", onSelect: () => void runFlowOn(comparison, reviewMrFlow(), threads).catch(fail) },
    ...((loops ?? []).filter((l) => "graph" in l).length ? [{ type: "separator" as const }] : []),
    ...(loops ?? []).flatMap((l): MenuEntry[] => ("graph" in l ? [{ type: "item", value: `loop:${l.scope ?? "project"}:${l.name}`, label: l.name, onSelect: () => void runFlowOn(comparison, l.graph, threads).catch(fail) }] : [])),
  ];
  const importSuggestions = async () => {
    setNote(undefined);
    const known = new Set([...(snapshot.diff?.files ?? []).map((f) => f.path), ...Object.values(snapshot.nodes).map((n) => n.filePath)]);
    const list = (await suggestionsFor(comparison)).filter((c) => known.has(c.file));
    for (const c of list) addDraft(c, true);
    setNote({ text: list.length ? `${list.length} ${list.length === 1 ? "suggestion" : "suggestions"} added as pending comments: edit, then Submit review.` : "No suggestions from Claude yet (a Review MR run, or an answer with a review-comments block)." });
  };
  return (
    <div className="rae-allch__claude">
      <div className="rae-allch__review-sub">
        <IconAgent size={12} /> Claude
      </div>
      <textarea
        className="rae-thread__input"
        aria-label="Ask Claude about this change"
        placeholder="Ask Claude about this change…"
        rows={2}
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && question.trim()) void askClaude(comparison, question, threads).catch(fail);
        }}
      />
      <div className="rae-thread__actions">
        <button type="button" className="rae-thread__btn" data-primary="" disabled={!question.trim()} onClick={() => void askClaude(comparison, question, threads).catch(fail)} title="A new Claude thread, Read only: it reads the change with git, nothing is checked out (⌘Enter)">
          Ask
        </button>
        <button
          type="button"
          className="rae-thread__btn"
          aria-haspopup="menu"
          onClick={(e) => {
            void useLoopFiles.getState().load(snapshot.rootDir);
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.left, y: r.bottom + 4 });
          }}
          title="Run a flow on this change in a new Claude thread"
        >
          <IconPlay size={11} /> Run flow <IconChevronDown size={11} />
        </button>
        {req && (
          <button type="button" className="rae-thread__btn" onClick={() => void importSuggestions().catch(fail)} title="Claude's line comments (Review MR, or an answer here) as pending comments to edit and submit">
            Add Claude's suggestions
          </button>
        )}
      </div>
      {note && (
        <div className={note.bad ? "rae-thread__error" : "rae-allch__dim"} role="status">
          {note.text}
        </div>
      )}
      <ContextMenu at={menu ?? null} onClose={() => setMenu(undefined)} entries={entries} container={menuHost} title="Run a flow on this change" />
    </div>
  );
}
