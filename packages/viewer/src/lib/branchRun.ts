import { addOutput, INSTALL_SCRIPT, type RunEvent, type RunSummary, type ScriptsInfo, type Snapshot } from "@pervidere/schema";
import { create } from "zustand";
import { sourceOf } from "./diff.ts";
import { LOCAL_URL } from "./localUrl.ts";

/*
 * "Run this branch" (the comparison band's button): the compared commit checked out in a throwaway
 * clone of the app's own (POST /api/git/run-branch, scanner/src/branchRun.ts), its dependencies
 * installed and its dev server started there through the Scripts API, and Live preview pointed at
 * it. The user's checkout, branch and running dev server are left alone. Exit compare stops it and
 * deletes the clone; ⌃⇧G to the project leaves it running (it belongs to the kept comparison).
 */

/** The scripts that start an app's dev server, in the order they're looked for. */
export const DEV_SCRIPTS = ["dev", "start", "serve", "develop"];

export type BranchRunPhase = "cloning" | "installing" | "starting" | "running" | "failed";

interface BranchRunState {
  phase?: BranchRunPhase;
  /** The commit running, and the project it's of. */
  sha?: string;
  rootDir?: string;
  /** The project folder inside the clone. */
  dir?: string;
  script?: string;
  /** The dev server's address, once it printed one. */
  url?: string;
  /** The last line of output (what it's doing), or why it failed. */
  line?: string;
  error?: string;
  /** The run in progress (install, then the dev server). */
  runId?: string;
  /** The base branch (master) running beside this branch in Live preview (lib/baseCompare.ts), not a comparison's commit. */
  base?: boolean;
}

export const useBranchRun = create<BranchRunState>(() => ({}));

/** The commit a snapshot shows, if it can be run on its own (not the working tree). */
export function runnableSha(s: Snapshot | undefined): string | undefined {
  if (!s || (!s.commit && !(s.diff && !s.diff.session))) return undefined;
  const { sha } = sourceOf(s);
  return sha === "worktree" ? undefined : sha;
}

let follower: AbortController | undefined;
let generation = 0;

const post = async <T>(url: string, body: object): Promise<T> => {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok || data.error) throw new Error(data.error ?? `${res.status}`);
  return data;
};

const lastLine = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);

/** Follows a run's output until it ends (resolves with how it ended); `onText` sees each piece. */
async function follow(id: string, gen: number, onText: (text: string, up?: number) => void): Promise<RunSummary | undefined> {
  follower?.abort();
  const abort = (follower = new AbortController());
  let ended: RunSummary | undefined;
  try {
    const res = await fetch(`/api/scripts/log?id=${encodeURIComponent(id)}&from=0`, { signal: abort.signal });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done || gen !== generation) break;
      rest += decoder.decode(value, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        if (!line) continue;
        const e = JSON.parse(line) as RunEvent | { type: "missing" };
        if (e.type === "out") onText(e.text, e.up);
        else if (e.type === "exit") ended = e.run;
      }
    }
  } catch {
    /* stopped, or the page going away */
  } finally {
    if (follower === abort) follower = undefined;
  }
  return ended;
}

/** Run this branch holds a log stream now (A28: the Scripts console then polls instead of opening a second one). */
export const branchFollowing = () => !!follower;

/** Clones, installs and starts the commit the open comparison (or branch view) shows. */
export async function runBranch(s: Snapshot): Promise<void> {
  const sha = runnableSha(s);
  if (sha) await runCommit(s.rootDir, sha);
}

/** Clones, installs and starts one commit of a project (`base`: master beside this branch, Live preview). */
export async function runCommit(rootDir: string, sha: string, opts: { base?: boolean } = {}): Promise<void> {
  const s = { rootDir };
  const cur = useBranchRun.getState();
  if (cur.sha === sha && cur.rootDir === rootDir && cur.phase && cur.phase !== "failed") return useBranchRun.setState({ base: !!opts.base });
  if (cur.dir) await stopBranchRun();
  const gen = ++generation;
  const live = () => gen === generation;
  const fail = (error: string) => live() && useBranchRun.setState({ phase: "failed", error });
  useBranchRun.setState({ phase: "cloning", sha, rootDir: s.rootDir, dir: undefined, script: undefined, url: undefined, line: "making a copy of the commit", error: undefined, runId: undefined, base: !!opts.base });
  try {
    const { dir } = await post<{ dir: string }>("/api/git/run-branch", { path: s.rootDir, sha });
    if (!live()) return void post("/api/git/run-branch/remove", { dir }).catch(() => {});
    useBranchRun.setState({ dir });
    const info = (await (await fetch(`/api/scripts?path=${encodeURIComponent(dir)}`)).json()) as ScriptsInfo & { error?: string };
    if (info.error) return void fail(info.error);
    const script = DEV_SCRIPTS.find((n) => info.scripts[n]);
    if (!script) return void fail(`No dev script in this commit's package.json (looked for ${DEV_SCRIPTS.join(", ")})`);

    // its dependencies, as this commit's lockfile has them
    useBranchRun.setState({ phase: "installing", script, line: `${info.manager} install` });
    const install = await post<RunSummary>("/api/scripts/run", { path: dir, script: INSTALL_SCRIPT });
    useBranchRun.setState({ runId: install.id });
    let out = "";
    const installed = await follow(install.id, gen, (t, up) => {
      out = addOutput(out, { text: t, up }).slice(-4000);
      if (live()) useBranchRun.setState({ line: lastLine(t) ?? useBranchRun.getState().line });
    });
    if (!live()) return;
    if (installed?.status !== "exited") return void fail(`${info.manager} install failed${lastLine(out) ? `: ${lastLine(out)}` : ""}`);

    useBranchRun.setState({ phase: "starting", line: `${info.manager} run ${script}` });
    const dev = await post<RunSummary>("/api/scripts/run", { path: dir, script });
    useBranchRun.setState({ runId: dev.id, ...(dev.url ? { phase: "running", url: dev.url } : {}) });
    out = "";
    const ended = await follow(dev.id, gen, (t, up) => {
      out = addOutput(out, { text: t, up }).slice(-4000);
      if (!live()) return;
      const url = useBranchRun.getState().url ?? LOCAL_URL.exec(t)?.[0]?.replace("0.0.0.0", "localhost");
      useBranchRun.setState({ line: lastLine(t) ?? useBranchRun.getState().line, ...(url ? { url, phase: "running" } : {}) });
    });
    if (live() && ended && ended.status !== "stopped") fail(`${script} ended${lastLine(out) ? `: ${lastLine(out)}` : ""}`);
  } catch (e) {
    fail((e as Error).message);
  }
}

/** Stops the branch's dev server and deletes its clone (Exit compare, another comparison). */
export async function stopBranchRun(): Promise<void> {
  const { dir } = useBranchRun.getState();
  generation++;
  follower?.abort();
  useBranchRun.setState({ phase: undefined, sha: undefined, rootDir: undefined, dir: undefined, script: undefined, url: undefined, line: undefined, error: undefined, runId: undefined, base: undefined });
  if (dir) await post("/api/git/run-branch/remove", { dir }).catch(() => {});
}
