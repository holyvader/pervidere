import type { FlowEventKind } from "@pervidere/schema";
import type { TestResult } from "@pervidere/schema/tests";
import { useExplorer } from "../store.ts";
import { contractViews, loadContracts, useContracts } from "./contracts.ts";
import { appSignals, EVENT_MS, type FlowEvent, fenced } from "./flowEvents.ts";
import { type LogEvent, maskSecrets, parseLog, signature } from "./logParse.ts";
import { pageProblems } from "./pageProblems.ts";
import { peekDoc, sideViewItems, splitKey } from "./pluginBridge.ts";
import { invokeCommand } from "./pluginHost.ts";
import { usePluginViews, type ViewState } from "./pluginViews.ts";
import { useScripts } from "./scripts.ts";
import { useTests } from "./tests.ts";
import { ticketRows } from "./ticketPick.ts";

/*
 * The events a flow can wait for that the app itself notices: passing tests that fail, a contract line
 * that breaks, errors of the running app, a ticket assigned to you. Each source keeps what it saw last
 * and tells only what is new since; `resync` takes everything up to now as known (a flow just ended).
 * They speak of the open project only.
 */

type Tell = (e: FlowEvent) => void;
interface Source {
  resync: () => Promise<void> | void;
  stop: () => void;
}
const LIST_MAX = 20;
const TEXT_MAX = 6000;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const first = (s: string) => s.split("\n").find((l) => l.trim())?.trim().slice(0, 160) ?? "";

// ── tests ───────────────────────────────────────────────────────────────────────────────────────

/** The tests that failed in a run and passed before it. */
export const newlyFailing = (before: ReadonlySet<string>, results: Record<string, TestResult>, run: string) => Object.values(results).filter((r) => r.run === run && r.status === "failed" && before.has(r.id));
export function testsEvent(failed: readonly TestResult[]): FlowEvent {
  const name = (r: TestResult) => r.titles.join(" › ");
  const more = failed.length - LIST_MAX;
  return {
    on: "testsFailed",
    title: failed.length === 1 ? `"${name(failed[0]!).slice(0, 120)}" started to fail` : `${plural(failed.length, "test")} started to fail`,
    text: `${plural(failed.length, "test")} that passed ${failed.length === 1 ? "fails" : "fail"} now:\n\n${failed
      .slice(0, LIST_MAX)
      .map((r) => `${r.file}${r.line ? `:${r.line}` : ""} — ${name(r)}${r.errors?.[0]?.message ? `\n${fenced(r.errors[0].message.slice(0, 1500))}` : ""}`)
      .join("\n")}${more > 0 ? `\n…and ${more} more` : ""}`,
  };
}
function watchTests(tell: Tell): Source {
  const passing = () => new Set(Object.values(useTests.getState().results).flatMap((r) => (r.status === "passed" ? [r.id] : [])));
  let root = useTests.getState().root;
  let before = passing();
  let ended = useTests.getState().run?.status === "running" ? undefined : useTests.getState().run?.id;
  const off = useTests.subscribe((s) => {
    if (s.root !== root) return void ((root = s.root), (before = passing()), (ended = s.run?.id));
    // the stored results arriving (a reload) come with a run that isn't known: nothing passed before it, so nothing is told
    if (!s.run || s.run.status === "running" || s.run.id === ended) return;
    ended = s.run.id;
    const failed = newlyFailing(before, s.results, s.run.id);
    before = passing();
    if (failed.length) tell(testsEvent(failed));
  });
  return { resync: () => void ((before = passing()), useTests.getState().run?.status !== "running" && (ended = useTests.getState().run?.id)), stop: off };
}

// ── contracts ───────────────────────────────────────────────────────────────────────────────────

const SETTLE_MS = 1000;
interface BrokenLine {
  key: string;
  id: string;
  file: string;
  text: string;
  why: string;
}
function brokenLines(): { broken: Map<string, BrokenLine>; running: Set<string> } {
  const broken = new Map<string, BrokenLine>();
  const running = new Set<string>();
  for (const l of contractViews().flatMap((v) => v.files.flatMap((f) => f.lines))) {
    if (l.state === "running") running.add(l.key);
    if (l.state !== "broken") continue;
    const bad = l.line.imports?.violations.slice(0, 10).map((v) => `- ${v.from}${v.line ? `:${v.line}` : ""} imports ${v.to}`) ?? [];
    const tests = l.line.tests.slice(0, 10).map((t) => `- ${t.file}: ${t.id.split("::").pop()!.split("\0").join(" › ")}`);
    broken.set(l.key, { key: l.key, id: l.line.id, file: l.file, text: l.line.text, why: bad.length ? bad.join("\n") : tests.length ? `Its tests:\n${tests.join("\n")}` : "" });
  }
  return { broken, running };
}
export function contractsEvent(lines: readonly BrokenLine[]): FlowEvent {
  const ids = lines.map((l) => l.id).join(", ");
  return { on: "contractBroken", title: `${ids} broke`, text: `${lines.length === 1 ? "A contract line" : `${lines.length} contract lines`} of the project broke:\n\n${lines.slice(0, LIST_MAX).map((l) => `${l.id} ${l.text} (${l.file})${l.why ? `\n${l.why}` : ""}`).join("\n\n")}\n\nFix the code, not the contract or its tests.` };
}
function watchContracts(tell: Tell): Source {
  const rootOf = () => (useContracts.getState().info ? useContracts.getState().root : undefined);
  let root = rootOf();
  let known = new Set(root ? brokenLines().broken.keys() : []);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = () => {
    const at = rootOf();
    const { broken, running } = brokenLines();
    if (at !== root) {
      // the first answer for a project is how it is
      root = at;
      known = new Set(broken.keys());
      return;
    }
    if (!at) return;
    const fresh = [...broken.values()].filter((l) => !known.has(l.key));
    // a line whose tests run again hasn't changed yet
    known = new Set([...broken.keys(), ...[...known].filter((k) => running.has(k))]);
    if (fresh.length) tell(contractsEvent(fresh));
  };
  // the check and the test results come one after the other
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(look, SETTLE_MS);
  };
  const offs = [useContracts.subscribe((s, p) => s.info !== p.info && soon()), useTests.subscribe((s, p) => (s.results !== p.results || s.run !== p.run) && soon())];
  return {
    resync: async () => {
      await loadContracts();
      clearTimeout(timer);
      root = rootOf();
      known = new Set(brokenLines().broken.keys());
    },
    stop: () => {
      clearTimeout(timer);
      for (const off of offs) off();
    },
  };
}

// ── the running app ─────────────────────────────────────────────────────────────────────────────

const QUIET_MS = 10 * 60_000;
const LOG_SETTLE_MS = 1200;
/** What a log's new part says went wrong: error blocks and error entries; a failed request only when nothing says more. */
export function logErrors(text: string): LogEvent[] {
  const events = parseLog(text);
  const errors = events.filter((e) => (e.kind === "error" || (e.kind === "json" && !!(e.errorType || e.errorMessage))) && e.level === "error");
  return errors.length ? errors : events.filter((e) => e.kind === "request" && e.status >= 500);
}
/** The part of `now` that isn't in `was`: a log only grows, and loses its start when it's long. */
export function logGrown(was: string, now: string): string {
  if (now.startsWith(was)) return now.slice(was.length);
  const tail = was.slice(-500);
  const i = tail ? now.lastIndexOf(tail) : -1;
  return i < 0 ? "" : now.slice(i + tail.length);
}
function watchApp(tell: Tell): Source {
  // an error that keeps coming is one, until it has been quiet for a while
  const heard = new Map<string, number>();
  const isNew = (key: string) => {
    const at = heard.get(key);
    heard.set(key, Date.now());
    return at === undefined || Date.now() - at > QUIET_MS;
  };
  const say = (where: string, headline: string, text: string) => tell({ on: "appError", title: `${where}: ${first(headline)}`, text: `The running app reported an error (${where}):\n${fenced(maskSecrets(text).slice(0, TEXT_MAX))}` });
  const read = new Map<string, string>();
  const since = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // a dev server: a script that serves an address (a check or a build has its own end)
  const servers = () => Object.values(useScripts.getState().runs).filter((r) => r.summary.url);
  const take = (quiet: boolean) => {
    for (const r of servers()) {
      const was = read.get(r.summary.id);
      if (was === r.log) continue;
      read.set(r.summary.id, r.log);
      // a run from before is how it was; one started since is new from its first line
      const found = logErrors(was !== undefined ? logGrown(was, r.log) : quiet || r.summary.startedAt < since ? "" : r.log);
      const fresh = found.filter((e) => isNew(signature(e)));
      if (!quiet && fresh.length) say(r.summary.script, fresh[0]!.kind === "error" ? `${fresh[0]!.errorType ? `${fresh[0]!.errorType}: ` : ""}${fresh[0]!.message}` : fresh[0]!.raw, fresh.map((e) => e.raw).join("\n\n"));
    }
  };
  take(true);
  const off = useScripts.subscribe((s, p) => {
    if (s.runs === p.runs) return;
    // a stack comes in pieces: read once it's still, or every so often while it isn't
    timer ??= setTimeout(() => ((timer = undefined), take(false)), LOG_SETTLE_MS);
  });
  const page = (p: { href: string; text: string; stack?: string }) => {
    if (isNew(`page|${first(p.text)}`)) say("Preview", p.text, `${p.href}\n${p.text}${p.stack && !p.text.includes(p.stack) ? `\n${p.stack}` : ""}`);
  };
  pageProblems.add(page);
  return {
    resync: () => take(true),
    stop: () => {
      off();
      clearTimeout(timer);
      pageProblems.delete(page);
    },
  };
}

// ── tickets ─────────────────────────────────────────────────────────────────────────────────────

/** A list that is yours: filtered to you, answered, not a search's. */
export const isMine = (st: ViewState | undefined) => !!st && !st.busy && !st.search && !st.message && !!st.filters?.some((f) => f.id === "assignee" && f.value === "me");
/** The list's own question (its filters): another one's rows aren't new tickets. */
const askedFor = (st: ViewState) => (st.filters ?? []).map((f) => `${f.id}=${f.value}`).join("&");
function watchTickets(tell: Tell): Source {
  const seen = new Map<string, { asked: string; rows: Set<string> }>();
  const lists = () => sideViewItems().filter((i) => i.running && i.decl.tabs && i.decl.search);
  const look = (quiet: boolean) => {
    for (const i of lists()) {
      const st = usePluginViews.getState().states[i.key];
      // "nothing assigned to you" is a list too: an empty one
      const empty = !!st && !st.busy && !st.search && !!st.message && !st.message.action && !st.rows.length && isMine({ ...st, message: undefined });
      if (!st || (!isMine(st) && !empty)) continue;
      const name = i.plugin.manifest?.name ?? i.plugin.id;
      const rows = ticketRows({ key: i.key, name, running: true }, st.rows);
      const was = seen.get(i.key);
      const asked = askedFor(st);
      const fresh = was?.asked === asked ? rows.filter((r) => !was.rows.has(r.issue.row)) : [];
      seen.set(i.key, { asked, rows: new Set([...(was?.asked === asked ? was.rows : []), ...rows.map((r) => r.issue.row)]) });
      if (quiet || !fresh.length) continue;
      void Promise.all(
        fresh.slice(0, 5).map(async (r) => {
          const doc = await peekDoc(i.key, r.issue.row).catch(() => null);
          return `${r.issue.kicker} ${r.issue.title}${r.issue.url ? `\n${r.issue.url}` : ""}${doc?.body?.trim() ? `\n${fenced(doc.body.trim().slice(0, 3000))}` : ""}`;
        }),
      ).then((texts) => tell({ on: "ticket", title: fresh.length === 1 ? `${fresh[0]!.issue.kicker} is yours: ${fresh[0]!.issue.title}` : `${fresh.length} new tickets are yours`, text: `${fresh.length === 1 ? "A ticket was" : `${fresh.length} tickets were`} assigned to you in ${name}:\n\n${texts.join("\n\n")}${fresh.length > 5 ? `\n\n…and ${fresh.length - 5} more` : ""}` }));
    }
  };
  look(true);
  const off = usePluginViews.subscribe((s, p) => s.states !== p.states && look(false));
  // the plugins read their lists only when asked: asked quietly, never over a search or an open filter
  const timer = setInterval(() => {
    for (const i of lists()) {
      const st = usePluginViews.getState().states[i.key];
      // also one with nothing in it, or that couldn't be reached; not one that waits to be connected
      if (st && (isMine(st) || (!st.busy && !st.search && !!st.message && (!st.message.action || st.message.action === "refresh")))) invokeCommand(splitKey(i.key).plugin, "refresh", false);
    }
  }, EVENT_MS.tickets);
  return { resync: () => look(true), stop: () => (off(), clearInterval(timer)) };
}

const SOURCES: Partial<Record<FlowEventKind, (tell: Tell) => Source>> = { testsFailed: watchTests, contractBroken: watchContracts, appError: watchApp, ticket: watchTickets };

/** App.tsx, once: lib/flowEvents.ts's watcher finds the app's own signals here. */
export function startFlowSignals() {
  appSignals.watch = (_dir, kinds, tell) => {
    const root = useExplorer.getState().snapshot?.rootDir;
    // another project opened meanwhile: its tests and contracts aren't this flow's
    const mine: Tell = (e) => void (useExplorer.getState().snapshot?.rootDir === root && tell(e));
    const on = kinds.flatMap((k) => (SOURCES[k] ? [SOURCES[k](mine)] : []));
    return {
      resync: async () => void (await Promise.all(on.map((s) => s.resync()))),
      stop: () => {
        for (const s of on) s.stop();
      },
    };
  };
}
