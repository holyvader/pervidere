import type { ContractsCheck, LinkedTest } from "@pervidere/schema/contracts";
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

/** Runs linked tests in `cwd`; why some couldn't run, if so. */
async function runLinked(cwd: string, tests: readonly LinkedTest[], signal: AbortSignal): Promise<string | undefined> {
  const info = await getJson<TestsInfo>(`/api/tests?path=${encodeURIComponent(cwd)}&refresh=1`, { signal });
  const scopes = scopesFor([{ line: { tests: [...tests] } }], true, info);
  const files = new Set(scopes.flatMap((s) => s.files ?? []));
  let why: string | undefined;
  const left = tests.find((t) => !files.has(t.file));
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
        if (end?.status === "stopped") why ??= "the run was stopped";
        else if (end?.status === "crashed") why ??= end.note ?? "the test runner crashed";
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
        why ??= err.message;
        break;
      }
    }
  }
  return why;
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

async function start(t: GuardTurn): Promise<TurnGuard | undefined> {
  if (!useGuardSettings.getState().on) return undefined;
  const cwd = threadHooks.cwdOf(t.key.root, t.key.thread);
  let before = await checkNow(cwd, undefined, t.signal);
  const waiting = waitingEdits(t.cur().items);
  const held = heldTexts(before.texts, waiting);
  if (waiting.length) before = { ...(await checkNow(cwd, held, t.signal)), texts: before.texts };
  const { folders } = before.info;
  if (!folders.length) return undefined;
  const was = resultsOf(await testState(cwd, t.signal));
  const dirs = foldersFor(folders, t.text, pathsNow(t));
  const brief = briefing(folders, dirs, (t.session && briefed.get(t.session)) || new Map());
  const wanted = idsIn(t.text);
  let round = 0;
  let stamp = before.stamp;
  let refused: string | undefined;

  const check = async (): Promise<string | undefined> => {
    let now = await checkNow(cwd, held, t.signal);
    const fresh = editsSince(held, now.texts).filter((e) => {
      const old = waitingEdits(t.cur().items).find((x) => x.file === e.file);
      // edited again since it was shown: the same question, with the newer text
      if (old && old.after !== e.after) t.apply((s) => ({ items: patchEdit(s.items, e.file, { after: e.after }) }));
      return !old;
    });
    const still = now.stamp === stamp;
    if (still && !round && !fresh.length) return undefined;
    round++;
    t.apply(() => ({ checking: "Checking the contracts…" }));
    let is = resultsOf(await testState(cwd, t.signal));
    const todo = testsToRun(affectedLines(before, now, wanted), now, is);
    let why: string | undefined;
    if (todo.length) {
      if (refused === undefined && !(await mayRun(t, cwd, todo))) refused = "you chose not to run them";
      t.signal.throwIfAborted();
      if (refused) why = refused;
      else {
        t.apply(() => ({ checking: `Running ${todo.length} ${todo.length === 1 ? "test" : "tests"} for the contracts…` }));
        why = await runLinked(cwd, todo, t.signal);
        // the code may have moved while they ran
        now = await checkNow(cwd, held, t.signal);
        is = resultsOf(await testState(cwd, t.signal));
      }
    }
    const { missing, ...found } = compareChecks(before, was, now, is, wanted, dirs);
    const sent = found.broken.length > 0 && round <= MAX_ROUNDS && (round === 1 || !still);
    stamp = now.stamp;
    const item: ContractsItem = { kind: "contracts", id: crypto.randomUUID(), round, ...found, ...(sent ? { sent } : {}), ...(missing ? { unrun: { tests: missing, why: why ?? "they gave no result" } } : {}), ...(fresh.length ? { edits: fresh } : {}) };
    t.apply((s) => ({ checking: undefined, items: [...s.items, item] }));
    if (cwd === useExplorer.getState().snapshot?.rootDir) void loadContracts();
    return sent ? sendBackText(found.broken, checksOf(now)) : undefined;
  };
  return {
    ...(brief ? { add: brief.text, ...(brief.sent.lines ? { sent: brief.sent } : {}) } : {}),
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
export const acceptEdit = (file: string) => useAgent.setState((s: AgentState) => ({ items: patchEdit(s.items, file, { state: "accepted" }) }));

/** Puts a contract back as it was before the AI changed it. */
export async function undoEdit(e: ContractEdit) {
  const key = threadHooks.key();
  if (!key) return;
  try {
    await post("/api/contracts/restore", { path: threadHooks.cwdOf(key.root, key.thread), file: e.file, text: e.before, now: e.after });
    threadHooks.update(key.root, key.thread, (s) => ({ items: patchEdit(s.items, e.file, { state: "undone" }) }));
    void loadContracts();
  } catch (err) {
    useExplorer.getState().notify((err as Error).message);
  }
}
