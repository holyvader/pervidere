import type { ContractsCheck, ContractTexts, LinkedTest, ProofResults } from "@pervidere/schema/contracts";
import type { TestRunEvent, TestRunSummary, TestsInfo, TestsState } from "@pervidere/schema/tests";
import { create } from "zustand";
import { codeShown, useExplorer } from "../store.ts";
import { type AgentItem, type AgentState, type GuardTurn, guardHooks, localAsks, threadHooks, type TurnGuard, useAgent } from "./agent.ts";
import { readNdjson } from "./api.ts";
import { useCodeEditor } from "./codeEditor.ts";
import { loadContracts, scopesFor, useContracts } from "./contracts.ts";
import { affectedLines, briefing, checksOf, compareChecks, type ContractEdit, type ContractsItem, editsSince, failedCheck, foldersFor, heldTexts, idsIn, MAX_ROUNDS, resultsOf, sendBackText, testsToRun } from "./contractsTurn.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { getJson, showStartedRun } from "./tests.ts";

/*
 * Contracts around an AI's turn (lib/agent.ts's `send` calls it through `guardHooks`, for every
 * assistant alike): the contracts of the folders it works in go with the message; when the turn ends,
 * the import rules and the linked tests are checked, and what it broke goes back as the next prompt,
 * up to MAX_ROUNDS times. The code is held against the contracts as they were before the turn: a
 * contract the AI edited counts once you accept it. Works in the thread's own folder.
 */

const ON_KEY = "pervidere.contractsAfterTurn";
const TESTS_KEY = "pervidere.contractsRunTests";

/** Settings › Assistants. `tests`: projects whose linked tests run after a turn without asking. */
export const useGuardSettings = create<{ on: boolean; tests: Record<string, true> }>(() => ({ on: readSetting(ON_KEY, true), tests: readSetting<Record<string, true>>(TESTS_KEY, {}) }));
export function setGuardOn(on: boolean) {
  writeSetting(ON_KEY, on ? undefined : false);
  useGuardSettings.setState({ on });
}
export function setRunTests(root: string, always: boolean) {
  const { [root]: _, ...rest } = useGuardSettings.getState().tests;
  const tests = always ? { ...rest, [root]: true as const } : rest;
  writeSetting(TESTS_KEY, Object.keys(tests).length ? tests : undefined);
  useGuardSettings.setState({ tests });
}

const post = <T>(url: string, body: unknown, signal?: AbortSignal) => getJson<T>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
const checkNow = (cwd: string, texts?: Record<string, string>, signal?: AbortSignal) => post<ContractsCheck>("/api/contracts/check", { path: cwd, ...(texts ? { texts } : {}) }, signal);
const testState = (cwd: string, signal?: AbortSignal) => getJson<TestsState>(`/api/tests/state?path=${encodeURIComponent(cwd)}`, signal ? { signal } : undefined);

/** Contract edits of a conversation that nobody accepted or undid. */
const waitingEdits = (items: readonly AgentItem[]): ContractEdit[] => items.flatMap((it) => (it.kind === "contracts" ? (it.edits ?? []).filter((e) => e.state === "waiting") : []));
const patchEdit = (items: AgentItem[], file: string, patch: Partial<ContractEdit>): AgentItem[] => items.map((it) => (it.kind === "contracts" && it.edits?.some((e) => e.file === file && e.state === "waiting") ? { ...it, edits: it.edits.map((e) => (e.file === file && e.state === "waiting" ? { ...e, ...patch } : e)) } : it));

/** What each assistant session was sent already, by folder. */
const briefed = new Map<string, Map<string, string>>();

/** A run's end; when the turn is stopped meanwhile, so is the run. */
async function runEnd(cwd: string, id: string, signal: AbortSignal, mine: boolean) {
  const stop = () => mine && void post("/api/tests/stop", { path: cwd, id }).catch(() => {});
  // stopped while the run was starting: no "abort" comes any more
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const res = await fetch(`/api/tests/events?id=${encodeURIComponent(id)}&from=0`, { signal });
    let run: TestRunSummary | undefined;
    if (res.body) await readNdjson<TestRunEvent>(res.body, (e) => e.type === "exit" && (run = e.run));
    return run;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** Runs linked tests in `cwd`; why some couldn't run, if so (`e2e`: only because they are end-to-end tests). */
async function runLinked(cwd: string, tests: readonly LinkedTest[], signal: AbortSignal): Promise<{ why?: string; e2e?: boolean }> {
  const info = await getJson<TestsInfo>(`/api/tests?path=${encodeURIComponent(cwd)}&refresh=1`, { signal });
  const scopes = scopesFor([{ line: { tests: [...tests] } }], true, info);
  const files = new Set(scopes.flatMap((s) => s.files ?? []));
  let why: string | undefined;
  const out = tests.filter((t) => !files.has(t.file));
  const isE2e = (t: LinkedTest) => !!info.files.find((x) => x.file === t.file)?.e2e;
  let e2e = out.length > 0 && out.every(isE2e);
  const left = out.find((t) => !isE2e(t)) ?? out[0];
  if (left) {
    const f = info.files.find((x) => x.file === left.file);
    why = f?.e2e ? "end-to-end tests run only when you start them" : (info.packages.find((p) => p.dir === f?.package)?.why ?? "their package can't run tests now");
  }
  for (const scope of scopes) {
    for (let waited = 0; ; waited++) {
      signal.throwIfAborted();
      try {
        const run = await post<TestRunSummary>("/api/tests/run", { path: cwd, scope, mode: "run" });
        // the Tests workspace shows it too, when this is the project it's on
        if (useExplorer.getState().snapshot?.rootDir === cwd) showStartedRun(run);
        const end = await runEnd(cwd, run.id, signal, true);
        const bad = end?.status === "stopped" ? "the run was stopped" : end?.status === "crashed" ? (end.note ?? "the test runner crashed") : undefined;
        if (bad) [why, e2e] = [e2e ? bad : (why ?? bad), false];
        break;
      } catch (e) {
        const err = e as Error & { status?: number; body?: { running?: TestRunSummary } };
        if (signal.aborted) throw err;
        // someone else's run goes first
        if (err.status === 409 && waited < 5) {
          if (err.body?.running) await runEnd(cwd, err.body.running.id, signal, false);
          else await new Promise((ok) => setTimeout(ok, 500));
          continue;
        }
        [why, e2e] = [e2e ? err.message : (why ?? err.message), false];
        break;
      }
    }
  }
  return { ...(why ? { why } : {}), ...(e2e ? { e2e } : {}) };
}

/** Asks before running tests: they are code the AI may just have changed. */
async function mayRun(t: GuardTurn, cwd: string, tests: readonly LinkedTest[]): Promise<boolean> {
  if (useGuardSettings.getState().tests[t.key.root]) return true;
  const id = `contracts-${crypto.randomUUID()}`;
  const files = [...new Set(tests.map((x) => x.file))];
  const n = `${tests.length} ${tests.length === 1 ? "test" : "tests"}`;
  t.apply((s) => ({ checking: undefined, items: [...s.items, { kind: "permission", id, tool: "Contract tests", local: true, summary: `Run ${n} to check the contracts`, input: files.join("\n"), state: "waiting" }] }));
  const answer = await new Promise<"yes" | "always" | "no">((ok) => {
    localAsks.set(id, ok);
    t.signal.addEventListener("abort", () => ok("no"), { once: true });
  });
  localAsks.delete(id);
  if (answer === "always") setRunTests(t.key.root, true);
  t.apply((s) => ({ items: s.items.map((it) => (it.kind === "permission" && it.id === id ? { ...it, state: answer === "no" ? "denied" : "allowed" } : it)) }));
  return answer !== "no";
}

const pathsNow = (t: GuardTurn): string[] => {
  const ex = useExplorer.getState();
  const open = t.onScreen && codeShown(ex) ? useCodeEditor.getState().active : undefined;
  return [...t.refs.map((r) => r.path), ...t.cur().changed, ...(open ? [open] : [])];
};

/** The project before a turn, or a flow: what its contracts said and what already failed. */
interface Before {
  cwd: string;
  before: ContractsCheck;
  /** The contracts the code is held against. */
  held: ContractTexts;
  was: ProofResults;
}
/** Undefined: no contracts. */
async function readBefore(t: GuardTurn): Promise<Before | undefined> {
  const cwd = threadHooks.cwdOf(t.key.root, t.key.thread);
  let before = await checkNow(cwd, undefined, t.signal);
  const waiting = waitingEdits(t.cur().items);
  const held = heldTexts(before.texts, waiting);
  if (waiting.length) before = { ...(await checkNow(cwd, held, t.signal)), texts: before.texts };
  if (!before.info.folders.length) return undefined;
  return { cwd, before, held, was: resultsOf(await testState(cwd, t.signal)) };
}
/** Contracts changed on disk that the conversation doesn't show yet. */
function newEdits(t: GuardTurn, held: ContractTexts, now: ContractsCheck): ContractEdit[] {
  return editsSince(held, now.texts).filter((e) => {
    const old = waitingEdits(t.cur().items).find((x) => x.file === e.file);
    // edited again since it was shown: the same question, with the newer text
    if (old && old.after !== e.after) t.apply((s) => ({ items: patchEdit(s.items, e.file, { after: e.after }) }));
    return !old;
  });
}
/** Holds the code against the contracts: runs the tests its changes concern (`may`: why not, if so), then compares. */
async function prove(t: GuardTurn, b: Before, now: ContractsCheck, wanted: ReadonlySet<string>, dirs: readonly string[], may: (tests: readonly LinkedTest[]) => Promise<string | undefined>) {
  let is = resultsOf(await testState(b.cwd, t.signal));
  const todo = testsToRun(affectedLines(b.before, now, wanted), now, is);
  let unrun: { why?: string; e2e?: boolean } = {};
  if (todo.length) {
    const refused = await may(todo);
    t.signal.throwIfAborted();
    if (refused) unrun = { why: refused };
    else {
      t.apply(() => ({ checking: `Running ${todo.length} ${todo.length === 1 ? "test" : "tests"} for the contracts…` }));
      unrun = await runLinked(b.cwd, todo, t.signal);
      // the code may have moved while they ran
      now = await checkNow(b.cwd, b.held, t.signal);
      is = resultsOf(await testState(b.cwd, t.signal));
    }
  }
  return { now, unrun, ...compareChecks(b.before, b.was, now, is, wanted, dirs) };
}

async function start(t: GuardTurn): Promise<TurnGuard | undefined> {
  if (!useGuardSettings.getState().on) return undefined;
  const b = await readBefore(t);
  if (!b) return undefined;
  const { cwd, before, held } = b;
  const { folders } = before.info;
  const dirs = foldersFor(folders, t.text, pathsNow(t));
  const brief = briefing(folders, dirs, (t.session && briefed.get(t.session)) || new Map(), t.text);
  const wanted = idsIn(t.text);
  let round = 0;
  let stamp = before.stamp;
  let refused: string | undefined;

  const check = async (): Promise<string | undefined> => {
    const first = await checkNow(cwd, held, t.signal);
    const fresh = newEdits(t, held, first);
    const still = first.stamp === stamp;
    if (still && !round && !fresh.length) return undefined;
    round++;
    t.apply(() => ({ checking: "Checking the contracts…" }));
    const { now, unrun, missing, ...found } = await prove(t, b, first, wanted, dirs, async (tests) => {
      if (refused === undefined && !(await mayRun(t, cwd, tests))) refused = "you chose not to run them";
      return refused;
    });
    const sent = found.broken.length > 0 && round <= MAX_ROUNDS && (round === 1 || !still);
    stamp = now.stamp;
    const item: ContractsItem = { kind: "contracts", id: crypto.randomUUID(), round, ...found, ...(sent ? { sent } : {}), ...(missing ? { unrun: { tests: missing, why: unrun.why ?? "they gave no result" } } : {}), ...(fresh.length ? { edits: fresh } : {}) };
    t.apply((s) => ({ checking: undefined, items: [...s.items, item] }));
    if (cwd === useExplorer.getState().snapshot?.rootDir) void loadContracts();
    return sent ? sendBackText(found.broken, checksOf(now)) : undefined;
  };
  return {
    ...(brief ? { add: brief.text, ...(brief.sent.lines || brief.sent.reasons ? { sent: brief.sent } : {}) } : {}),
    delivered: (session) => brief && session && void briefed.set(session, brief.now),
    check: async () => {
      try {
        return await check();
      } catch (e) {
        if (t.signal.aborted) {
          t.apply((s) => ({ items: [...s.items, { kind: "note", text: "You stopped it before the contracts were checked." }] }));
          return undefined;
        }
        t.apply((s) => ({ items: [...s.items, failedCheck("after", (e as Error).message)] }));
        return undefined;
      } finally {
        t.apply(() => ({ checking: undefined }));
      }
    },
  };
}
/** The project is known to have no contracts: then there's nothing to miss. */
const hasNone = (root: string) => {
  const c = useContracts.getState();
  return c.root === root && !!c.info && !c.info.folders.length;
};
/** A start that fails never holds the message back, but the conversation says the contracts aren't watched. */
guardHooks.start = (t) =>
  start(t).catch((e: Error) => {
    if (!t.signal.aborted && !hasNone(t.key.root)) t.apply((s) => ({ items: [...s.items, failedCheck("before", e.message)] }));
    return undefined;
  });

/** A contract the AI changed: from now on the checks use it. */
export function acceptEdit(file: string, item: string) {
  const key = threadHooks.of(item);
  const accept = (s: AgentState) => ({ items: patchEdit(s.items, file, { state: "accepted" }) });
  if (key) threadHooks.update(key.root, key.thread, accept);
  else useAgent.setState(accept);
}

/** Puts a contract back as it was before the AI changed it. */
export async function undoEdit(e: ContractEdit, item: string) {
  const key = threadHooks.of(item);
  if (!key) return;
  try {
    await post("/api/contracts/restore", { path: threadHooks.cwdOf(key.root, key.thread), file: e.file, text: e.before, now: e.after });
    threadHooks.update(key.root, key.thread, (s) => ({ items: patchEdit(s.items, e.file, { state: "undone" }) }));
    void loadContracts();
  } catch (err) {
    useExplorer.getState().notify((err as Error).message, "failed");
  }
}

/** A flow's contracts step (lib/agentLoop.ts): how it went. `unknown`: nobody can tell, so the flow can't go on. */
export type FlowCheck = { state: "held" } | { state: "broken"; ids: string[]; text: string } | { state: "unknown"; why: string };
/**
 * The contracts around a flow: read once at its start, so that a step that edits one, or breaks a line and
 * leaves it, is held against what was promised before. An edit you accept on the way counts from then on.
 * Undefined: the project has none. Works with "Check contracts after each turn" off: the step was put there.
 */
export async function flowContracts(t: GuardTurn): Promise<{ check: () => Promise<FlowCheck> } | undefined> {
  const b = await readBefore(t);
  if (!b) return undefined;
  const wanted = idsIn(t.text);
  const accepted = () => t.cur().items.flatMap((it) => (it.kind === "contracts" ? (it.edits ?? []).filter((e) => e.state === "accepted") : []));
  const before = new Set(accepted());
  return {
    check: async () => {
      try {
        t.apply(() => ({ checking: "Checking the contracts…" }));
        for (const e of accepted()) {
          if (before.has(e)) continue;
          if (e.after === null) delete b.held[e.file];
          else b.held[e.file] = e.after;
        }
        const first = await checkNow(b.cwd, b.held, t.signal);
        const fresh = newEdits(t, b.held, first);
        const { now, unrun, missing, ...found } = await prove(t, b, first, wanted, [], async (tests) => ((await mayRun(t, b.cwd, tests)) ? undefined : "you chose not to run them"));
        const why = unrun.why ?? "they gave no result";
        t.apply((s) => ({ items: [...s.items, { kind: "contracts", id: crypto.randomUUID(), round: 1, ...found, ...(missing ? { unrun: { tests: missing, why } } : {}), ...(fresh.length ? { edits: fresh } : {}) }] }));
        if (b.cwd === useExplorer.getState().snapshot?.rootDir) void loadContracts();
        if (found.broken.length) return { state: "broken", ids: found.broken.map((x) => x.id), text: sendBackText(found.broken, checksOf(now)) };
        // end-to-end tests never run by themselves: the card says so, and the flow goes on
        if (missing && !unrun.e2e) return { state: "unknown", why: `${missing} ${missing === 1 ? "test" : "tests"} not run: ${why}` };
        return { state: "held" };
      } finally {
        t.apply(() => ({ checking: undefined }));
      }
    },
  };
}
