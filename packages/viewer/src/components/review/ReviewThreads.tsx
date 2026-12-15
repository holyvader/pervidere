import type { ReviewThread, Snapshot } from "@rae/schema";
import { type RefObject, useState } from "react";
import { Popover } from "@rae/design-system";
import { IconComment } from "@rae/design-system/icons";
import { openRequestPage } from "../../lib/openPage.ts";
import { ago, useReview } from "../../lib/review.ts";
import { useExplorer } from "../../store.ts";
import "./review.css";
import { copyText, groups } from "../menus/elementMenu.tsx";
import { openMenu } from "../menus/menuHost.ts";
import { isEditable, selectedTextAt, selectionGroup } from "../menus/textMenu.tsx";

/** Long comments are cut here; the rest is on the host's page. */
const BODY_MAX = 700;

const hostName = (url?: string) => (url?.includes("/-/merge_requests/") ? "GitLab" : "GitHub");

/** What a thread can do when its request can be written to (the All changes window): reply, resolve. */
export interface ThreadActions {
  reply: (thread: ReviewThread, body: string) => Promise<void>;
  resolve: (thread: ReviewThread, resolved: boolean) => Promise<void>;
}

/** One review thread: where it is, its state, each comment, a link to it on the host; with `actions`, Reply and Resolve. */
export function ReviewThreadView({ thread: t, where, actions, flash }: { thread: ReviewThread; where?: boolean; actions?: ThreadActions; flash?: boolean }) {
  const link = t.comments.find((c) => c.url)?.url;
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"reply" | "resolve">();
  const [error, setError] = useState<string>();
  const act = async (what: "reply" | "resolve", fn: () => Promise<void>) => {
    setBusy(what);
    setError(undefined);
    try {
      await fn();
      if (what === "reply") {
        setText("");
        setReplying(false);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <article
      className="rae-thread"
      data-resolved={t.resolved || undefined}
      data-flash={flash || undefined}
      data-thread={t.id}
      onContextMenu={(e) => {
        if (isEditable(e.target)) return;
        const text = selectedTextAt(e.target);
        const body = t.comments.map((c) => `${c.author ?? "someone"}: ${c.body}`).join("\n\n");
        openMenu(e, () =>
          groups(
            selectionGroup(text),
            actions ? [
              { type: "item", value: "reply", label: "Reply", disabled: replying, onSelect: () => setReplying(true) },
              { type: "item", value: "resolve", label: t.resolved ? "Unresolve" : "Resolve", disabled: !!busy, onSelect: () => void act("resolve", () => actions.resolve(t, !t.resolved)) },
            ] : [],
            [
              { type: "item", value: "copy-thread", label: "Copy comments", onSelect: () => copyText(body, "the comments") },
              ...(t.path ? [{ type: "item" as const, value: "copy-where", label: "Copy path:line", onSelect: () => copyText(`${t.path}${t.line ? `:${t.line}` : ""}`, "path and line") }] : []),
              ...(link ? [{ type: "item" as const, value: "copy-link", label: "Copy link", onSelect: () => copyText(link, "the link") }] : []),
            ],
            link ? [{ type: "item", value: "open-host", label: `Open on ${hostName(link)}`, onSelect: () => void openRequestPage(link).catch((er: Error) => useExplorer.getState().notify(er.message)) }] : [],
          ),
        );
      }}
    >
      <header className="rae-thread__head">
        {where && (
          <span className="rae-thread__where">
            {t.path}
            {t.line ? `:${t.line}` : ""}
            {t.side === "old" ? " (base)" : ""}
          </span>
        )}
        <span className="rae-thread__state" data-state={t.resolved ? "resolved" : "open"}>
          {t.resolved ? "Resolved" : "Unresolved"}
        </span>
        {t.outdated && <span className="rae-thread__state" data-state="outdated">Outdated</span>}
      </header>
      {t.comments.map((c, i) => (
        <div key={i} className="rae-thread__comment">
          <div className="rae-thread__meta">
            <span className="rae-thread__avatar" aria-hidden>
              {(c.author ?? "?").slice(0, 2).toUpperCase()}
            </span>
            <b>{c.author ?? "someone"}</b>
            <span>{ago(c.createdAt)}</span>
          </div>
          <div className="rae-thread__body">{c.body.length > BODY_MAX ? `${c.body.slice(0, BODY_MAX)}…` : c.body}</div>
        </div>
      ))}
      {actions && replying && (
        <div className="rae-thread__compose">
          <textarea
            className="rae-thread__input"
            aria-label="Reply"
            placeholder="Reply…"
            rows={3}
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) void act("reply", () => actions.reply(t, text));
              if (e.key === "Escape") {
                e.stopPropagation();
                setReplying(false);
              }
            }}
          />
          <div className="rae-thread__actions">
            <button type="button" className="rae-thread__btn" data-primary="" disabled={!text.trim() || !!busy} onClick={() => void act("reply", () => actions.reply(t, text))}>
              {busy === "reply" ? "Posting…" : "Reply"}
            </button>
            <button type="button" className="rae-thread__btn" onClick={() => setReplying(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && (
        <div className="rae-thread__error" role="alert">
          {error}
        </div>
      )}
      <div className="rae-thread__actions">
        {actions && !replying && (
          <button type="button" className="rae-thread__btn" onClick={() => setReplying(true)}>
            Reply
          </button>
        )}
        {actions && (
          <button type="button" className="rae-thread__btn" disabled={!!busy} onClick={() => void act("resolve", () => actions.resolve(t, !t.resolved))}>
            {busy === "resolve" ? "…" : t.resolved ? "Unresolve" : "Resolve"}
          </button>
        )}
        {link && (
          <button
            type="button"
            className="rae-thread__link"
            onClick={() => void openRequestPage(link).catch((e: Error) => useExplorer.getState().notify(e.message))}
          >
            Open on {hostName(link)} ↗
          </button>
        )}
      </div>
    </article>
  );
}

/**
 * A badge on a card, row or file header: how many review threads are on it (filled while any is
 * unresolved). A click opens them in a popover (ReviewPopover). Plain HTML: drawn per node.
 */
export function ReviewBadge({ id, count, open }: { id: string; count: number; open: number }) {
  if (!count) return null;
  const label = `${count} review ${count === 1 ? "thread" : "threads"}${open ? `, ${open} unresolved` : ", all resolved"}`;
  return (
    <button
      type="button"
      className="rae-review-badge nodrag nopan"
      data-open={open > 0 || undefined}
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        useReview.getState().setOpen({ id, x: r.left, y: r.bottom + 4, dialog: !!e.currentTarget.closest(".rae-allch") });
      }}
    >
      <IconComment size={11} />
      {count}
    </button>
  );
}

/** The threads of the badge clicked, in a popover at it (`dialog`: the All changes window's own, with `actions`). */
export function ReviewPopover({ snapshot, dialog, actions, container }: { snapshot: Snapshot | undefined; dialog?: boolean; actions?: ThreadActions; container?: RefObject<HTMLElement | null> }) {
  const open = useReview((s) => (s.open && !!s.open.dialog === !!dialog ? s.open : undefined));
  const threads = useReview((s) => (open ? s.byNode.get(open.id) : undefined));
  const name = open ? snapshot?.nodes[open.id]?.name : undefined;
  return (
    <Popover open={!!open && !!threads} onOpenChange={(o) => !o && useReview.getState().setOpen(undefined)} at={open} placement="bottom-start" label={`Review comments on ${name ?? "this element"}`} container={container} width="420px" height="min(480px, calc(100dvh - 120px))">
      <div className="rae-threads">
        <div className="rae-threads__title">
          Review comments on <b>{name}</b>
        </div>
        {threads?.map((t) => <ReviewThreadView key={t.id} thread={t} where actions={actions} />)}
      </div>
    </Popover>
  );
}
