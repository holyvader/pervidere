import type { AgentEvent, HeldTurn } from "@pervidere/schema";

/*
 * Turns that outlive the page that started them. A turn's events are streamed to the page and kept here
 * until it ends; when the page goes away (a window reload) the turn goes on, and the page asks for what it
 * missed (POST /api/agent/attach {turn, after}: the events after the `after`-th, then the live ones). Nobody
 * back within TURN_GRACE_MS (the window was closed): the turn is stopped, as is one the page can't take back
 * (sent without `turn`: a flow's step or lane, whose flow runs in the page). Both servers use it.
 */

/** How long a turn goes on (or its end is kept) without a page. */
export const TURN_GRACE_MS = 60_000;

/** Where a turn's events go: the response being streamed. */
export interface TurnSink {
  write: (line: string) => void;
  end: () => void;
}

interface Held extends HeldTurn {
  lines: string[];
  sink?: TurnSink;
  ended: boolean;
  abort: AbortController;
  graceMs: number;
  timer?: ReturnType<typeof setTimeout>;
}
const held = new Map<string, Held>();

const TURN_ID = /^[\w-]{8,64}$/;

/** A turn's id from the page (none, or not one: the turn ends with its page). */
export const turnIdOf = (body: unknown): string | undefined => {
  const id = (body as { turn?: unknown } | null | undefined)?.turn;
  return typeof id === "string" && TURN_ID.test(id) && !held.has(id) ? id : undefined;
};

/** The turns a page can take back (GET /api/agent). */
export const heldTurns = (): HeldTurn[] => [...held.values()].map(({ id, root, thread, sink }) => ({ id, root, thread, ...(sink ? { attached: true } : {}) }));

/** The page went away: the turn waits for it, up to its grace. */
function leave(t: Held, sink: TurnSink) {
  if (t.sink !== sink) return;
  t.sink = undefined;
  clearTimeout(t.timer);
  t.timer = setTimeout(() => {
    held.delete(t.id);
    t.abort.abort();
  }, t.graceMs);
  t.timer.unref?.();
}

/**
 * Runs a turn, streamed to `sink` (ended with it). `id`: it can be taken back (`attachTurn`). Returns what to
 * call when the page went away.
 */
export function streamTurn(o: { id?: string; root: string; thread?: string; sink: TurnSink; run: (emit: (e: AgentEvent) => void, signal: AbortSignal) => Promise<void>; graceMs?: number }): () => void {
  const abort = new AbortController();
  if (!o.id) {
    let gone = false;
    void o.run((e) => gone || o.sink.write(`${JSON.stringify(e)}\n`), abort.signal).finally(() => gone || o.sink.end());
    return () => {
      gone = true;
      abort.abort();
    };
  }
  const t: Held = { id: o.id, root: o.root, thread: o.thread ?? "main", lines: [], sink: o.sink, ended: false, abort, graceMs: o.graceMs ?? TURN_GRACE_MS };
  held.set(t.id, t);
  void o
    .run((e) => {
      const line = `${JSON.stringify(e)}\n`;
      t.lines.push(line);
      t.sink?.write(line);
    }, abort.signal)
    .finally(() => {
      t.ended = true;
      // without a page its end waits for the grace too: the page may be on its way back
      if (!t.sink) return;
      held.delete(t.id);
      t.sink.end();
    });
  return () => leave(t, o.sink);
}

/** A page back for its turn: what came after its first `after` events, then the rest live. Undefined: no such turn, or a page has it. */
export function attachTurn(id: unknown, after: unknown, sink: TurnSink): (() => void) | undefined {
  const t = typeof id === "string" ? held.get(id) : undefined;
  if (!t || t.sink) return undefined;
  clearTimeout(t.timer);
  // an empty line first: a server sends its headers with the first write, and a waiting question may have nothing new
  sink.write("\n");
  for (const line of t.lines.slice(typeof after === "number" && after > 0 ? Math.floor(after) : 0)) sink.write(line);
  if (t.ended) {
    held.delete(t.id);
    sink.end();
    return () => {};
  }
  t.sink = sink;
  return () => leave(t, sink);
}
