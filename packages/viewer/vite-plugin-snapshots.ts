import { NOT_JSON, appSent } from "@pervidere/schema/say";
import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { Plugin } from "vite";
import { codeRequest } from "../scanner/src/codeNav.ts";
import { contractsBodyMax, contractsGate, contractsRequest } from "../scanner/src/contractsRoutes.ts";
import { MCP_BODY_MAX, mcpRequest } from "../scanner/src/mcp/routes.ts";
import { gitReviewRequest, REVIEW_BODY_MAX } from "../scanner/src/reviewWrite.ts";
import { gitBranchBodyMax, GIT_BRANCH_ROUTES, GIT_WRITE_BODY_MAX, GIT_WRITE_ROUTES, GIT_COMMIT_BODY_MAX, GIT_COMMIT_ROUTES, gitBranchRequest, gitCommitRequest, gitWriteRequest, gitFetch, gitLogRequest, gitOverview, gitPull, isBranchName, gitRequests, gitReviewThreads, gitSource, gitStatus, gitTools, parseDiffRequest, refreshTools } from "../scanner/src/gitRoutes.ts";
import { followTerminals } from "../scanner/src/terminal.ts";
import { terminalRequest } from "../scanner/src/terminalApi.ts";
import { dismissRun, followRun, listRuns, listScripts, runScript, stopRun } from "../scanner/src/scripts.ts";
import { followTestRun, TESTS_BODY_MAX, testsEvents, testsGate, testsRequest } from "../scanner/src/tests.ts";
import { testsWatchStream } from "../scanner/src/testsWatch.ts";
import { PreviewLogins, previewLoginsApi } from "../scanner/src/previewLogins.ts";
import { checkTarget, startPreview } from "../scanner/src/preview/proxy.ts";
import { debugRequest, followDebug } from "../scanner/src/debugger/index.ts";
import { freePort, portListeners } from "../scanner/src/ports.ts";
import { appUpdateRequest } from "../scanner/src/appUpdate.ts";
import { agentRunning, agentStatusFor, answerPermission, engineModels, parseAgentRequest, resolveTurn, runAgent, stopAgent, suggestionFor, threadRunning } from "../scanner/src/agent.ts";
import { sweepForks } from "../scanner/src/forks.ts";
import { resolveThread, historyTarget, isIndexedRoot, isProjectOrThread, sweepThreads, type ThreadsCtx, threadsRootFor, worktreesRootFor } from "../scanner/src/threads.ts";
import type { RefreshResult } from "../scanner/src/refresh.ts";
import { discardAndRefresh, getBaseline, parseDiscardFiles, parseDiscardSnapshot, refreshWithDiff } from "../scanner/src/sessionDiff.ts";
import { attachTurn, streamTurn, turnIdOf, type TurnSink } from "../scanner/src/heldTurns.ts";
import { libraryRequest } from "../scanner/src/agentLibrary.ts";
import { BACKENDS_BODY_MAX, backendsRequest, readAsBackend } from "../scanner/src/backends.ts";
import { sweepAttachments, ATTACHMENT_HEADERS, attachmentFile } from "../scanner/src/agentAttachments.ts";
import { LOOPS_BODY_MAX, loopsRequest } from "../scanner/src/agentLoops.ts";
import { FLOW_DRAFT_BODY_MAX, flowDraftRequest } from "../scanner/src/flowDraft.ts";
import { PANELS_BODY_MAX, panelsRequest } from "../scanner/src/panels.ts";
import { THEME_BODY_MAX, themeDraftRequest } from "../scanner/src/themeDraft.ts";
import { FLOW_FILES_BODY_MAX, flowFilesRequest } from "../scanner/src/flowFiles.ts";
import { builtinPluginsDirFor, pluginsApi, pluginsBodyMax, pluginsContext, pluginsDirFor, pluginSourcesOf } from "../scanner/src/plugins.ts";
import { projectChanges, revertFile, revertFiles, revertProject } from "../scanner/src/revert.ts";
import { prepareBranchRun, removeBranchRun } from "../scanner/src/branchRun.ts";
import { removeTrees } from "../scanner/src/git.ts";
import { parseHistory, readHistory, writeHistory } from "../scanner/src/agentHistory.ts";
import { upgradeIndex } from "../scanner/src/snapshotIndex.ts";
import { THREADS_BODY_MAX, threadsRequest } from "../scanner/src/threadsFinish.ts";
import { followProject } from "../scanner/src/watch.ts";
import { requestBudget } from "../scanner/src/apiGuard.ts";
import { localLogin, WorkspacePolicy } from "../scanner/src/security.ts";
import { cacheBody, readBody, TOO_LARGE } from "./readBody.ts";
import { CLONE_BODY_MAX, cloneCheck, cloneReposRequest, startClone } from "../scanner/src/clone.ts";
import { SCAN_VERSION } from "../scanner/src/version.ts";

const SOURCE_FILE = /\.(tsx?|jsx?|mjs|cjs|mts|cts)$/;
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "dist", "build", "out", "coverage", ".turbo", ".explorer"]);


const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * These endpoints expose the local filesystem and run the scanner, so they only answer the
 * viewer itself: the Host must be a loopback name (blocks DNS rebinding) and a present Origin
 * must be the same host (blocks cross-site requests from other pages open in the browser).
 */
function isTrusted(req: IncomingMessage): boolean {
  const host = req.headers.host ?? "";
  const hostname = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0]!;
  if (!LOCAL_HOSTS.has(hostname)) return false;
  // a browser says where a request comes from: another site's page (an <img>, a no-cors GET, which
  // carries no Origin) is refused; the viewer itself (same-origin) and the user (none) are not
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** A turn's events as the response (NDJSON). */
function turnSink(res: ServerResponse): TurnSink {
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/x-ndjson");
  res.setHeader("Cache-Control", "no-store");
  return { write: (line) => !res.writableEnded && res.write(line), end: () => !res.writableEnded && res.end() };
}
function json(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

/**
 * An async connect handler whose exception answers 500, as Bun's `fetch` does in the desktop server
 * (code review S9): a rejected promise in a middleware would leave the request hanging, and could
 * end the dev server as an unhandled rejection.
 */
export function guarded<Req extends IncomingMessage, Res extends ServerResponse>(handler: (req: Req, res: Res, next: () => void) => Promise<unknown>) {
  return (req: Req, res: Res, next: () => void) => {
    handler(req, res, next).catch((e: unknown) => {
      if (res.headersSent || res.writableEnded) return;
      res.setHeader("Cache-Control", "no-store");
      json(res, 500, { error: String((e as Error)?.message ?? e).slice(0, 200) });
    });
  };
}

/**
 * Serves scanner snapshots during dev:
 *   GET /api/snapshots        → index (newest first)
 *   GET /api/snapshots/:file  → snapshot JSON
 *   GET /api/fs?path=…        → directory listing for the scan folder picker
 *   POST /api/scan {path, types, merge, diff?} → runs the scanner CLI (under Bun), snapshot lands in the
 *                                                snapshots dir (diff: base / head / request refs)
 *   GET /api/code/definition|usages|hover|typeDefinition?path=&file=&line=&col=&rev=, /problems?path&file, /search?path&q&regex&case&word (Code view)
 *   GET /api/git?path=…, /api/git/requests?path=… → repo, branches; open pull / merge requests
 *   GET /api/git/changes?path=… → uncommitted changes; POST /api/git/revert {path, file?} → back to the last commit (backup first)
 *   GET /api/git/status?path=…&against=head|base → the Changes view's files
 *   POST /api/git/trees/remove {shas} → {removed}: a closed comparison's exported commits deleted
 *   POST /api/git/run-branch {path, sha} → a throwaway clone at the commit (Run this branch); /run-branch/remove {dir}
 *   GET /api/ports?port=… → {listeners: [{pid, command}]}; POST /api/ports/free {port, pids} → {killed} (scanner/src/ports.ts)
 *   POST /api/preview {target, path} → {url}: a proxy for the dev server at target (scanner/src/preview)
 *   GET /api/scripts?path=…   → the folder's package.json scripts, its package manager, its runs
 *   GET /api/scripts/running   → what runs now, in every folder
 *   POST /api/scripts/run {path, script} / stop {id} / dismiss {id} (a finished run forgotten); GET /api/scripts/log?id=…&from=… → output (NDJSON)
 *   GET /api/contracts?path= → ContractsInfo; POST /api/contracts/known {path, file, id} → ContractsInfo; POST /api/contracts/tags {path, file, tags, id?, line?} → ContractsInfo; POST /api/contracts/create {path, dir} → {file}; POST /api/contracts/check {path, texts?} → ContractsCheck; POST /api/contracts/restore {path, file, text, now} → {}
 *   GET /api/tests?path=[&refresh=1] → TestsInfo; GET /api/tests/state?path= → TestsState; POST /api/tests/run {path, scope, mode}
 *                    / stop {path, id?} / dismiss {path, id} / clear {path}; GET /api/tests/events?id=&from= → TestRunEvents (NDJSON);
 *                    POST /api/tests/run-changed {path, files, mode, trigger?: "watch"} → ChangedRunAnswer;
 *                    GET /api/tests/watch?path= → NDJSON {type:"watching"|"changed"|"ping"|"error"}: changed test / source files
 *                    for watch mode (scanner/src/testsWatch.ts; GET only 405, path 400, a project open in the app 403);
 *                    coverage (kept in <data>/coverage): GET /api/tests/coverage?path=&file=[&snapshot=] → FileCoverage,
 *                    POST /coverage/files {path, files, snapshot?} → FileCoverage[], GET /coverage/snapshots?path=,
 *                    GET /coverage/summary?path=&snapshot=, POST /coverage/pin {path, snapshot, name|null}, POST /coverage/delete {path, snapshot|"all"}
 *                    (scanner/src/tests.ts; bodies capped at 64 KB; a project open in the app only)
 *   GET /api/agent → AgentStatus; POST /api/agent {path, prompt, resume?, model?, snapshot?} → Claude Code (NDJSON
 *                    AgentEvents; `snapshot` is read again as files change: `bun cli.ts --refresh`)
 *   POST /api/agent/permission {id, allow, message?} / stop {} / discard {path, baseline, files?, snapshot?} → { restored, refresh?: {file, diff} }
 *   GET /api/agent/library?path= → AgentLibrary; POST /api/agent/library/save | delete (agentLibrary.ts)
 *   GET /api/agent/loops?path= → LoopList; POST /api/agent/loops/save | delete (agentLoops.ts; 413 over LOOPS_BODY_MAX)
 *   POST /api/agent/flow-files/preview, /range: a flow's file events (flowFiles.ts)
 *   POST /api/agent/flow-draft {path, ask, graph, …} → {text}: a flow drawn by an assistant (flowDraft.ts)
 *   GET /api/panels?path= → PanelFiles; POST /api/panels/save | delete | draft: custom panels (panels.ts)
 *   GET /api/agent/history?path=&thread= / PUT {path, history, thread?}: the Claude panel's conversations, per project and thread
 *   GET /api/threads?path= → {threads, limit, self?}; POST /api/threads {path, title, isolated} / finish {path, id, action}
 *                    (scanner/src/threads.ts; bodies capped at 64 KB); POST /api/threads/fork, /fork/finish, GET /forks?path=
 *                    (parallel writers' copies: scanner/src/forks.ts, through the same handler)
 *   GET /api/plugins → PluginList; GET /api/plugins/code?id= → {code, integrity}; POST /install {id, replace?, files}
 *                    / remove {id} (bodies capped at 2 MB) (scanner/src/plugins.ts;
 *                    the folder is PERVIDERE_PLUGINS_DIR, else `plugins` beside the snapshots folder; the
 *                    built-in ones are PERVIDERE_BUILTIN_PLUGINS_DIR, else the repo's plugins/)
 * Directory comes from PERVIDERE_SNAPSHOTS (absolute, or relative to the repo root).
 * Dev-only and local: it exposes the filesystem to the page, so never deploy this server.
 */
export function snapshotsPlugin(repoRoot: string): Plugin {
  const raw = process.env.PERVIDERE_SNAPSHOTS ?? ".explorer/snapshots";
  const dir = isAbsolute(raw) ? raw : resolve(repoRoot, raw);

  const listIndex = () => {
    if (!existsSync(dir)) return [];
    const indexPath = join(dir, "index.json");
    if (existsSync(indexPath)) {
      try {
        return upgradeIndex(dir, JSON.parse(readFileSync(indexPath, "utf8")));
      } catch {
        /* fall through to directory listing */
      }
    }
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json") && f !== "index.json")
      .map((file) => ({ file, createdAt: statSync(join(dir, file)).mtime.toISOString() }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  };

  // Claude threads: worktrees in this data folder's own temp folder (or PERVIDERE_THREADS_DIR), records beside the snapshots
  const threadsCtx: ThreadsCtx = { threadsRoot: threadsRootFor(dirname(dir), false), worktreesRoot: worktreesRootFor(dirname(dir), false), dataDir: dirname(dir), running: threadRunning, workingIn: (d) => !!agentRunning(d), knownRoot: (d) => isIndexedRoot(listIndex(), d) };
  void sweepForks(threadsCtx).catch(() => {});
  void sweepThreads(threadsCtx).catch(() => {});
  const pluginsDir = resolve(repoRoot, pluginsDirFor(dirname(dir)));
  // network (PERVIDERE_FAKE_NET=1: the fake world) and secrets (no Bun.secrets under Node: kept for this run, A15)
  // the built-in plugins (Linear, Jira): PERVIDERE_BUILTIN_PLUGINS_DIR, else the repo's plugins/
  const builtin = builtinPluginsDirFor(undefined, join(repoRoot, "plugins"));
  const pluginsCtx = pluginsContext(pluginsDir, dirname(dir), process.env, builtin && resolve(repoRoot, builtin));
  const previewLogins = new PreviewLogins(pluginsCtx.secrets.store, dirname(dir));
  const libraryBusy = (body: unknown) => {
    const p = (body as { path?: unknown } | undefined)?.path;
    return typeof p === "string" ? agentRunning(p, { config: true }) : agentRunning();
  };

  const cli = join(repoRoot, "packages/scanner/src/cli.ts");
  const bun = process.env.PERVIDERE_BUN ?? "bun";
  let running = false;
  /** The running scan's snapshot file, once written (it can't be deleted until the scan ends). */
  let runningFile: string | undefined;

  /** The open snapshot read again into its file while Claude edits (the scanner needs Bun: its CLI's --refresh). */
  const refreshSnapshot = (snapshot: string, types: boolean, rootDir: string) =>
    new Promise<RefreshResult>((ok, fail) => {
      if (running) return fail(new Error("A project is opening: the diagram catches up after it"));
      const child = spawn(bun, [cli, `--refresh=${snapshot}`, `--root=${rootDir}`, "--out", dir, ...(types ? [] : ["--no-types"])], { cwd: repoRoot });
      let out = "";
      let err = "";
      child.stdout.on("data", (d: Buffer) => (out += d));
      child.stderr.on("data", (d: Buffer) => (err += d));
      child.on("error", (e) => fail(new Error(`${e.message} (is bun on PATH? set PERVIDERE_BUN)`)));
      child.on("close", () => {
        try {
          const r = JSON.parse(out.trim().split("\n").at(-1) ?? "") as RefreshResult | { error: string };
          if ("error" in r) fail(new Error(r.error));
          else ok(r);
        } catch {
          fail(new Error(err.trim() || "the refresh ended without a result"));
        }
      });
    });

  const deleteSnapshots = (files: string[]) => {
    const removed: string[] = [];
    for (const f of files) {
      const file = basename(f);
      const full = join(dir, file);
      if (!file.endsWith(".json") || file === "index.json" || !existsSync(full)) continue;
      rmSync(full);
      removed.push(file);
    }
    const indexPath = join(dir, "index.json");
    if (removed.length && existsSync(indexPath)) {
      try {
        const index = JSON.parse(readFileSync(indexPath, "utf8")) as { file: string }[];
        writeFileSync(indexPath, JSON.stringify(index.filter((e) => !removed.includes(e.file)), null, 2));
      } catch {
        /* a broken index falls back to the folder listing */
      }
    }
    return removed;
  };

  /** A folder that is a project (the scan dialog marks it): Next.js when it has a next.config, else any package.json. */
  const projectOf = (dir: string): { project?: "next" | "package" } =>
    ["next.config.js", "next.config.ts", "next.config.mjs"].some((m) => existsSync(join(dir, m))) ? { project: "next" } : existsSync(join(dir, "package.json")) ? { project: "package" } : {};

  const listDir = (path: string) => {
    const entries = readdirSync(path, { withFileTypes: true })
      .filter((e) => !e.name.startsWith(".") && !SKIP_DIRS.has(e.name))
      .filter((e) => e.isDirectory() || (e.isFile() && SOURCE_FILE.test(e.name)))
      .map((e) => ({ name: e.name, path: join(path, e.name), kind: e.isDirectory() ? "dir" : "file", ...(e.isDirectory() ? projectOf(join(path, e.name)) : {}) }))
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
    const markers = ["package.json", "tsconfig.json", "next.config.js", "next.config.ts", "next.config.mjs"].filter((m) =>
      existsSync(join(path, m)),
    );
    return { path, parent: dirname(path) === path ? null : dirname(path), entries, markers };
  };

  return {
    name: "pv-snapshots",
    configureServer(server) {
      server.config.logger.info(`  ➜  Snapshots: ${dir}`);

      const policy = new WorkspacePolicy((d) => isProjectOrThread(listIndex(), threadsCtx, d), (d) => resolveThread(threadsCtx, d)?.rootDir, readAsBackend, join(threadsCtx.dataDir, "trusted-projects.json"));
      sweepAttachments(join(dir, "..", "agent-attachments"));
      const login = localLogin();
      server.middlewares.use((req, res, next) => {
        if (login(req.headers.authorization ?? null)) return next();
        res.setHeader("WWW-Authenticate", 'Basic realm="Pervidere"');
        res.statusCode = 401;
        res.end("Local login required");
      });
      server.middlewares.use("/api", async (req, res, next) => {
        if (!isTrusted(req)) return json(res, 403, { error: "Forbidden: the snapshot API only serves the local viewer" });
        try {
          const url = new URL("/api" + req.url, "http://localhost");
          let input: unknown;
          if (req.method !== "GET" && req.method !== "HEAD") {
            const budget = requestBudget(url.pathname, req.method, req.headers["content-type"] ?? "");
            if (typeof budget !== "number") return json(res, budget.status, budget.body);
            const raw = await readBody(req, budget);
            cacheBody(req, raw);
            if (raw) input = JSON.parse(raw);
          }
          const decision = policy.check(url, req.method ?? "", input);
          if (decision) return json(res, decision.status, decision.body);
          next();
        } catch (e) {
          const big = (e as Error).message === TOO_LARGE;
          return json(res, big ? 413 : 400, { error: big ? TOO_LARGE : "Invalid JSON body" });
        }
      });

      // the Code view's go to declaration / find usages (TypeScript's checker, scanner/src/codeNav.ts)
      server.middlewares.use("/api/code", async (req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        let body: unknown;
        if (req.method === "POST") {
          try {
            body = JSON.parse(await readBody(req));
          } catch {
            body = undefined;
          }
        }
        const controller = new AbortController();
        res.once("close", () => controller.abort());
        const r = await codeRequest(url.pathname.slice(1), url.searchParams, req.method, body, controller.signal);
        if (r.raw) {
          res.writeHead(200, r.raw.headers);
          return void res.end(r.raw.bytes);
        }
        json(res, r.status, r.body);
      });

      // git, for diff scans: the repo a folder is in and its branches; open pull / merge requests (network)
      // guarded: a throw answers 500 instead of leaving the request hanging (as the desktop server does)
      server.middlewares.use(
        "/api/git",
        guarded(async (req, res) => {
          const url = new URL(req.url ?? "/", "http://localhost");
          // Run this branch (scanner/src/branchRun.ts): {path, sha} → a clone at the commit; /remove {dir}
          // a closed comparison's exported commits deleted (scanner/src/git.ts removeTrees)
          if (url.pathname === "/trees/remove") {
            if (req.method !== "POST") return json(res, 405, { error: "POST only" });
            if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: NOT_JSON });
            let body: { shas?: unknown };
            try {
              body = JSON.parse(await readBody(req)) as typeof body;
            } catch {
              return json(res, 400, { error: "Invalid JSON body" });
            }
            if (!Array.isArray(body.shas) || !body.shas.every((x) => typeof x === "string")) return json(res, 400, { error: "shas is required" });
            return json(res, 200, { removed: removeTrees(body.shas as string[]) });
          }
          if (url.pathname === "/run-branch" || url.pathname === "/run-branch/remove") {
            if (req.method !== "POST") return json(res, 405, { error: "POST only" });
            if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: NOT_JSON });
            let body: { path?: unknown; sha?: unknown; dir?: unknown };
            try {
              body = JSON.parse(await readBody(req)) as typeof body;
            } catch {
              return json(res, 400, { error: "Invalid JSON body" });
            }
            try {
              if (url.pathname === "/run-branch/remove") {
                if (typeof body.dir !== "string" || !body.dir) return json(res, 400, { error: "dir is required" });
                const r = await removeBranchRun(body.dir);
                return json(res, "error" in r ? 400 : 200, r);
              }
              if (typeof body.path !== "string" || !body.path || typeof body.sha !== "string") return json(res, 400, { error: "path and sha are required" });
              const branch = await prepareBranchRun(resolve(body.path), body.sha);
              policy.branch(branch.dir, body.path);
              return json(res, 200, branch);
            } catch (e) {
              return json(res, 400, { error: (e as Error).message });
            }
          }
          if (url.pathname === "/revert") {
            if (req.method !== "POST") return json(res, 405, { error: "POST only" });
            if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: NOT_JSON });
            let body: { path?: unknown; file?: unknown; from?: unknown; files?: unknown };
            try {
              body = JSON.parse(await readBody(req)) as typeof body;
            } catch {
              return json(res, 400, { error: "Invalid JSON body" });
            }
            const at = body.path;
            if (typeof at !== "string" || !at) return json(res, 400, { error: "path is required" });
            if (body.file !== undefined && (typeof body.file !== "string" || !body.file)) return json(res, 400, { error: appSent("file", "a path") });
            if (body.from !== undefined && typeof body.from !== "string") return json(res, 400, { error: appSent("from", "a path") });
            // the Changes view's selected files: [{file, from?}]
            const many = Array.isArray(body.files) && body.files.length <= 5000 && body.files.every((x) => !!x && typeof x === "object" && typeof (x as { file?: unknown }).file === "string" && (x as { file: string }).file && ((x as { from?: unknown }).from === undefined || typeof (x as { from?: unknown }).from === "string")) ? (body.files as { file: string; from?: string }[]) : undefined;
            if (body.files !== undefined && !many) return json(res, 400, { error: appSent("files", "a list of {file, from?}") });
            if (agentRunning(at)) return json(res, 409, { error: "An assistant is working on the project: stop it first" });
            if (running) return json(res, 409, { error: "A project is opening: try again when it's open" });
            try {
              // one file (the Changes view), else the whole project folder
              return json(res, 200, many ? await revertFiles(resolve(at), many) : typeof body.file === "string" ? await revertFile(resolve(at), body.file, (body.from as string | undefined) || undefined) : await revertProject(resolve(at)));
            } catch (e) {
              return json(res, 400, { error: (e as Error).message });
            }
          }
          // writing to a pull / merge request's review through gh / glab (scanner/src/reviewWrite.ts), as the desktop server
          if (url.pathname.startsWith("/review/")) {
            let body: unknown;
            if (req.method === "POST") {
              try {
                body = JSON.parse(await readBody(req, REVIEW_BODY_MAX));
              } catch (e) {
                if ((e as Error).message === TOO_LARGE) return json(res, 413, { error: TOO_LARGE });
                body = undefined;
              }
            }
            const r = await gitReviewRequest(url.pathname.slice("/review/".length), req.method, req.headers["content-type"] ?? "", body).catch((e: Error) => ({ status: 500, body: { error: String(e?.message ?? e).slice(0, 200) } }));
            res.setHeader("Cache-Control", "no-store");
            return json(res, r.status, r.body);
          }
          // a plugin's Create branch, its ticket link and a remote's Provider setting (scanner/src/gitBranch.ts), as the desktop server
          if (GIT_BRANCH_ROUTES.has(url.pathname)) {
            res.setHeader("Cache-Control", "no-store");
            let body: unknown;
            if (req.method === "POST") {
              try {
                body = JSON.parse(await readBody(req, gitBranchBodyMax(url.pathname)));
              } catch (e) {
                if ((e as Error).message === TOO_LARGE) return json(res, 413, { error: TOO_LARGE });
                body = undefined;
              }
            }
            let r: { status: number; body: unknown };
            try {
              r = await gitBranchRequest(url.pathname, req.method, req.headers["content-type"] ?? "", body, threadsCtx);
              if (url.pathname === "/worktree" && r.status === 200) policy.inherit((r.body as { dir: string }).dir, (body as { path: string }).path);
            } catch (e) {
              r = { status: 500, body: { error: String((e as Error)?.message ?? e).slice(0, 200) } };
            }
            res.setHeader("Cache-Control", "no-store");
            return json(res, r.status, r.body);
          }
          // the Git panel's writes (scanner/src/gitWrite.ts; F11) and POST /init (OF2), as the desktop server
          if (GIT_WRITE_ROUTES.has(url.pathname)) {
            res.setHeader("Cache-Control", "no-store");
            let body: unknown;
            if (req.method === "POST") {
              try {
                body = JSON.parse(await readBody(req, GIT_WRITE_BODY_MAX));
              } catch (e) {
                if ((e as Error).message === TOO_LARGE) return json(res, 413, { error: TOO_LARGE });
                body = undefined;
              }
            }
            let r: { status: number; body: unknown };
            try {
              r = (await gitWriteRequest(url.pathname, req.method, req.headers["content-type"] ?? "", body, url.searchParams, { ...threadsCtx, scanning: () => running })) ?? { status: 404, body: { error: "Not found" } };
            } catch (e) {
              r = { status: 500, body: { error: String((e as Error)?.message ?? e).slice(0, 200) } };
            }
            return json(res, r.status, r.body);
          }
          // the Changes panel's Commit dialog (scanner/src/gitCommit.ts: commit, push, commit-message), as the desktop server
          if (GIT_COMMIT_ROUTES.has(url.pathname)) {
            res.setHeader("Cache-Control", "no-store");
            let body: unknown;
            if (req.method === "POST") {
              try {
                body = JSON.parse(await readBody(req, GIT_COMMIT_BODY_MAX));
              } catch (e) {
                if ((e as Error).message === TOO_LARGE) return json(res, 413, { error: TOO_LARGE });
                body = undefined;
              }
            }
            let r: { status: number; body: unknown };
            try {
              r = (await gitCommitRequest(url.pathname, req.method, req.headers["content-type"] ?? "", body, { ...threadsCtx, scanning: () => running })) ?? { status: 404, body: { error: "Not found" } };
            } catch (e) {
              r = { status: 500, body: { error: String((e as Error)?.message ?? e).slice(0, 200) } };
            }
            return json(res, r.status, r.body);
          }
          // the Changes view: the working tree against HEAD or the base branch (read only)
          if (url.pathname === "/status") {
            const q = url.searchParams.get("path");
            if (!q) return json(res, 400, { error: "path is required" });
            return json(res, 200, await gitStatus(resolve(q), url.searchParams.get("against") === "base" ? "base" : "head"));
          }
          if (url.pathname === "/changes") {
            const q = url.searchParams.get("path");
            if (!q) return json(res, 400, { error: "path is required" });
            try {
              return json(res, 200, { changes: await projectChanges(resolve(q)) });
            } catch (e) {
              return json(res, 400, { error: (e as Error).message });
            }
          }
          if (url.pathname === "/fetch" || url.pathname === "/pull") {
            if (req.method !== "POST") return json(res, 405, { error: "POST only" });
            if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: NOT_JSON });
            let at: unknown;
            try {
              at = (JSON.parse(await readBody(req)) as { path?: unknown }).path;
            } catch {
              return json(res, 400, { error: "Invalid JSON body" });
            }
            if (typeof at !== "string" || !at) return json(res, 400, { error: "path is required" });
            return json(res, 200, url.pathname === "/fetch" ? await gitFetch(resolve(at)) : await gitPull(resolve(at)));
          }
          // the Git panel (scanner/src/gitLog.ts), the router both servers share; before the catch-all below
          {
            const r = await gitLogRequest(url.pathname, req.method, url.searchParams);
            if (r) {
              res.setHeader("Cache-Control", "no-store");
              return json(res, r.status, r.body);
            }
          }
          const q = url.searchParams.get("path");
          if (!q) return json(res, 400, { error: "path is required" });
          if (url.pathname === "/review") {
            const provider = url.searchParams.get("provider") === "gitlab" ? "gitlab" : "github";
            return json(res, 200, await gitReviewThreads(resolve(q), provider, Number(url.searchParams.get("number")), url.searchParams.get("url") ?? undefined));
          }
          if (url.pathname === "/source") {
            const r = await gitSource(resolve(q), url.searchParams.get("sha") ?? "", url.searchParams.get("file") ?? "");
            return json(res, "error" in r ? 400 : 200, r);
          }
          if (url.pathname === "/tools" && url.searchParams.get("refresh")) refreshTools();
          json(
            res,
            200,
            url.pathname === "/requests"
              ? await gitRequests(resolve(q), (url.searchParams.get("source") ?? "auto") as Parameters<typeof gitRequests>[1])
              : url.pathname === "/tools"
                ? await gitTools(resolve(q))
                : await gitOverview(resolve(q)),
          );
        }),
      );

      // package.json scripts (scanner/src/scripts.ts): the same routes as the desktop app's server
      // GET /api/watch?path= → NDJSON: {type:"watching"}, then {type:"changed", files} per batch of
      // changes a scan would read differently (scanner/src/watch.ts), {type:"disk", files} per batch of any
      // files written (what's open is read again), {type:"ping"} to keep it open
      server.middlewares.use("/api/watch", (req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const q = url.searchParams.get("path");
        if (!q || !existsSync(resolve(q))) return json(res, 400, { error: `Path not found: ${q ?? "(empty)"}` });
        const root = resolve(q);
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/x-ndjson");
        res.setHeader("Cache-Control", "no-store");
        let stop: (() => void) | undefined;
        try {
          stop = followProject(root, (files) => res.write(JSON.stringify({ type: "changed", files }) + "\n"), { onDisk: (files) => res.write(JSON.stringify({ type: "disk", files }) + "\n") });
        } catch (e) {
          return res.end(JSON.stringify({ type: "error", message: (e as Error).message }) + "\n");
        }
        res.write(JSON.stringify({ type: "watching", path: root }) + "\n");
        const ping = setInterval(() => res.write(JSON.stringify({ type: "ping" }) + "\n"), 25_000);
        req.on("close", () => {
          clearInterval(ping);
          stop?.();
        });
      });
      // the desktop app's updates (scanner/src/appUpdate.ts): the web version has none, and says so
      server.middlewares.use("/api/app-update", async (req, res) => {
        const op = new URL(req.url ?? "/", "http://localhost").pathname.replace(/^\//, "");
        const r = await appUpdateRequest(undefined, op, req.method ?? "GET", req.headers["content-type"] ?? "");
        return json(res, r.status, r.body);
      });
      // what listens on a port, and ending it (scanner/src/ports.ts); the same routes as the desktop app's server
      server.middlewares.use("/api/ports", async (req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (url.pathname === "/" || url.pathname === "") {
          const r = await portListeners(Number(url.searchParams.get("port")));
          return json(res, "error" in r ? 400 : 200, "error" in r ? r : { listeners: r });
        }
        if (url.pathname !== "/free") return json(res, 404, { error: "Not found" });
        if (req.method !== "POST") return json(res, 405, { error: "POST only" });
        if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: NOT_JSON });
        let body: { port?: unknown; pids?: unknown };
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return json(res, 400, { error: "Invalid JSON body" });
        }
        const pids = Array.isArray(body.pids) ? body.pids.filter((p): p is number => Number.isInteger(p)) : [];
        const r = await freePort(Number(body.port), pids);
        return json(res, "error" in r ? 400 : 200, r);
      });
      // live preview (scanner/src/preview): a proxy for the app's dev server; the same route as the desktop app's server
      server.middlewares.use("/api/preview", async (req, res) => {
        if (req.method !== "POST") return json(res, 405, { error: "POST only" });
        if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: NOT_JSON });
        let body: { target?: unknown; path?: unknown; connect?: unknown; check?: unknown };
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return json(res, 400, { error: "Invalid JSON body" });
        }
        if (typeof body.target !== "string" || typeof body.path !== "string") return json(res, 400, { error: "target and path are required" });
        const connect = typeof body.connect === "string" ? body.connect : undefined;
        // `check`: where the address leads and whether a server answers there (the address editor), no proxy started
        if (body.check === true) return json(res, 200, await checkTarget(body.target, connect));
        const viewer = typeof req.headers.origin === "string" ? req.headers.origin : `http://${req.headers.host ?? "localhost"}`;
        const r = await startPreview(body.target, resolve(body.path), viewer, connect);
        return json(res, "error" in r ? 400 : 200, r);
      });
      // saved logins for the live preview's pages (scanner/src/previewLogins.ts); the same route as the desktop app's server
      server.middlewares.use("/api/preview-logins", async (req, res) => {
        if (req.method !== "POST") return json(res, 405, { error: "POST only" });
        if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: NOT_JSON });
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return json(res, 400, { error: "Invalid JSON body" });
        }
        const r = await previewLoginsApi(previewLogins, body);
        json(res, r.status, r.body);
      });
      // the Terminal tab's shells (scanner/src/terminal.ts); the same routes as the desktop app's server
      server.middlewares.use(
        "/api/terminal",
        guarded(async (req, res) => {
          const op = new URL(req.url ?? "/", "http://localhost").pathname.slice(1);
          if (op === "events") {
            if (req.method !== "GET") return json(res, 405, { error: "GET only" });
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/x-ndjson");
            res.setHeader("Cache-Control", "no-store");
            const send = (e: object) => void (res.writableEnded || res.write(JSON.stringify(e) + "\n"));
            const stop = followTerminals(send);
            const ping = setInterval(() => send({ type: "ping" }), 25_000);
            req.on("close", () => {
              clearInterval(ping);
              stop();
            });
            return;
          }
          const r = await terminalRequest(op, req.method, req.headers["content-type"] ?? "", async () => JSON.parse(await readBody(req)));
          json(res, r.status, r.body);
        }),
      );
      server.middlewares.use("/api/scripts", async (req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (url.pathname === "/" || url.pathname === "") {
          const q = url.searchParams.get("path");
          if (!q) return json(res, 400, { error: "path is required" });
          const info = listScripts(resolve(q));
          return json(res, "error" in info ? 404 : 200, { ...info, runs: "error" in info ? [] : listRuns(info.dir) });
        }
        if (url.pathname === "/running") return json(res, 200, { runs: listRuns().filter((r) => r.status === "running") });
        if (url.pathname === "/run" || url.pathname === "/stop" || url.pathname === "/dismiss") {
          if (req.method !== "POST") return json(res, 405, { error: "POST only" });
          if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: NOT_JSON });
          let body: { path?: unknown; script?: unknown; id?: unknown; debug?: unknown };
          try {
            body = JSON.parse(await readBody(req));
          } catch {
            return json(res, 400, { error: "Invalid JSON body" });
          }
          if (url.pathname === "/dismiss") {
            const d = typeof body.id === "string" ? dismissRun(body.id) : { error: "id is required" };
            return json(res, "error" in d ? 400 : 200, d);
          }
          const r =
            url.pathname === "/run"
              ? typeof body.path === "string" && typeof body.script === "string"
                ? await runScript(resolve(body.path), body.script, { debug: body.debug === true })
                : { error: "path and script are required" }
              : typeof body.id === "string"
                ? stopRun(body.id)
                : { error: "id is required" };
          return json(res, "error" in r ? 400 : 200, r);
        }
        if (url.pathname === "/log") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/x-ndjson");
          res.setHeader("Cache-Control", "no-store");
          const stop = followRun(url.searchParams.get("id") ?? "", Number(url.searchParams.get("from") ?? 0) || 0, (e) => {
            res.write(JSON.stringify(e) + "\n");
            if (e.type === "exit") res.end();
          });
          if (!stop) return res.end(JSON.stringify({ type: "missing" }) + "\n");
          req.on("close", stop);
          return;
        }
        json(res, 404, { error: "not found" });
      });

      // Contracts (scanner/src/contracts.ts): the .contracts folders, checked; the same handler as the app's server
      server.middlewares.use(
        "/api/contracts",
        guarded(async (req, res) => {
          const url = new URL(req.url ?? "/", "http://localhost");
          const sub = url.pathname === "/" ? "" : url.pathname;
          const type = req.headers["content-type"] ?? "";
          const gate = contractsGate(sub, req.method, type);
          if (gate) return json(res, gate.status, gate.body);
          let body: unknown;
          if (req.method === "POST") {
            let text: string;
            try {
              text = await readBody(req, contractsBodyMax(sub));
            } catch (e) {
              return json(res, (e as Error).message === TOO_LARGE ? 413 : 400, { error: (e as Error).message });
            }
            try {
              body = JSON.parse(text);
            } catch {
              body = undefined;
            }
          }
          const r = await contractsRequest(sub, req.method, url.searchParams, type, body, { knownRoot: (d) => isProjectOrThread(listIndex(), threadsCtx, d) });
          return json(res, r.status, r.body);
        }),
      );

      // Tests (scanner/src/tests.ts): detection, discovery, runs; the same handler as the app's server
      server.middlewares.use(
        "/api/tests",
        guarded(async (req, res) => {
          const url = new URL(req.url ?? "/", "http://localhost");
          const ctx = { knownRoot: (d: string) => isProjectOrThread(listIndex(), threadsCtx, d), dataDir: dirname(dir) };
          if (url.pathname === "/watch") {
            // watch mode's change stream (spec test-watch F1): the same gates and lines as the app's server
            const w = testsWatchStream(req.method, url.searchParams, ctx.knownRoot, (e) => {
              if (res.writableEnded) return;
              if (!res.headersSent) {
                res.statusCode = 200;
                res.setHeader("Content-Type", "application/x-ndjson");
                res.setHeader("Cache-Control", "no-store");
              }
              res.write(JSON.stringify(e) + "\n");
            });
            if ("status" in w) return json(res, w.status, w.body);
            if (w.ended) return res.end();
            req.on("close", w.stop);
            return;
          }
          if (url.pathname === "/events") {
            if (req.method !== "GET") return json(res, 405, { error: "GET only" });
            const at = testsEvents(url.searchParams, ctx);
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/x-ndjson");
            res.setHeader("Cache-Control", "no-store");
            if ("missing" in at) return res.end(JSON.stringify({ type: "missing" }) + "\n");
            const stop = followTestRun(at.id, at.from, (e) => {
              if (res.writableEnded) return;
              res.write(JSON.stringify(e) + "\n");
              if (e.type === "exit") res.end();
            });
            if (!stop) return res.end(JSON.stringify({ type: "missing" }) + "\n");
            req.on("close", stop);
            return;
          }
          const sub = url.pathname === "/" ? "" : url.pathname;
          // 404 / 405 / 415 before the body is read (A15 order, code review S11)
          const gate = testsGate(sub, req.method, req.headers["content-type"] ?? "");
          if (gate) return json(res, gate.status, gate.body);
          let body: unknown;
          if (req.method === "POST") {
            let text: string;
            try {
              text = await readBody(req, TESTS_BODY_MAX);
            } catch (e) {
              return json(res, (e as Error).message === TOO_LARGE ? 413 : 400, { error: (e as Error).message });
            }
            try {
              body = JSON.parse(text);
            } catch {
              body = undefined;
            }
          }
          const r = await testsRequest(sub, req.method, url.searchParams, req.headers["content-type"] ?? "", body, ctx);
          return json(res, r.status, r.body);
        }),
      );

      // The live preview's debugger (scanner/src/debugger): POST {op, …} commands, GET /events → DebugEvents (NDJSON)
      server.middlewares.use("/api/debug", async (req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (url.pathname === "/events") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/x-ndjson");
          res.setHeader("Cache-Control", "no-store");
          const stop = followDebug((e) => {
            if (!res.writableEnded) res.write(JSON.stringify(e) + "\n");
          });
          const ping = setInterval(() => !res.writableEnded && res.write('{"type":"ping"}\n'), 25_000);
          req.on("close", () => {
            clearInterval(ping);
            stop();
          });
          return;
        }
        if (req.method !== "POST") return json(res, 405, { error: "POST only" });
        if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: NOT_JSON });
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return json(res, 400, { error: "Invalid JSON body" });
        }
        const r = await debugRequest(body);
        json(res, r.status, r.body);
      });

      // Claude Code on the open project (scanner/src/agent.ts): the same routes as the desktop app's server
      server.middlewares.use("/api/agent", async (req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const top = url.pathname === "/" || url.pathname === "";
        // the Claude panel's conversations, per project, next to the snapshots folder
        if (url.pathname === "/history") {
          const historyDir = join(dir, "..", "agent-history");
          if (req.method === "GET") {
            const q = url.searchParams.get("path");
            if (!q) return json(res, 400, { error: "path is required" });
            const h = historyTarget(threadsCtx, resolve(q), url.searchParams.get("thread"));
            return json(res, 200, readHistory(historyDir, h.root, h.thread));
          }
          if (req.method !== "PUT") return json(res, 405, { error: "GET or PUT only" });
          if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: NOT_JSON });
          let body: { path?: unknown; history?: unknown; thread?: unknown };
          try {
            body = JSON.parse(await readBody(req));
          } catch {
            return json(res, 400, { error: "Invalid JSON body" });
          }
          if (typeof body.path !== "string" || !body.path) return json(res, 400, { error: "path is required" });
          const history = parseHistory(body.history);
          if ("error" in history) return json(res, 400, history);
          try {
            const h = historyTarget(threadsCtx, resolve(body.path), typeof body.thread === "string" ? body.thread : undefined);
            writeHistory(historyDir, h.root, history, h.thread);
            return json(res, 200, { ok: true });
          } catch (e) {
            return json(res, 413, { error: (e as Error).message });
          }
        }
        // the agents and skills Claude Code reads (scanner/src/agentLibrary.ts): routed before the POST-only check (its GET lists)
        if (url.pathname === "/library" || url.pathname.startsWith("/library/")) {
          let body: unknown;
          if (req.method === "POST") {
            try {
              body = JSON.parse(await readBody(req));
            } catch {
              body = undefined;
            }
          }
          const r = libraryRequest(url.pathname.slice("/library".length), req.method, url.searchParams, req.headers["content-type"] ?? "", body, { running: libraryBusy(body) });
          return json(res, r.status, r.body);
        }
        // loop graphs (scanner/src/agentLoops.ts): also before the POST-only check; bodies capped (413)
        if (url.pathname === "/loops" || url.pathname.startsWith("/loops/")) {
          let body: unknown;
          if (req.method === "POST") {
            let text: string;
            try {
              text = await readBody(req, LOOPS_BODY_MAX);
            } catch (e) {
              return json(res, (e as Error).message === TOO_LARGE ? 413 : 400, { error: (e as Error).message });
            }
            try {
              body = JSON.parse(text);
            } catch {
              body = undefined;
            }
          }
          const r = loopsRequest(url.pathname.slice("/loops".length), req.method, url.searchParams, req.headers["content-type"] ?? "", body, { knownRoot: (d) => isIndexedRoot(listIndex(), d) });
          return json(res, r.status, r.body);
        }
        // a flow drawn or changed by an assistant for the flow editor (scanner/src/flowDraft.ts)
        if (url.pathname === "/flow-draft") {
          let body: unknown;
          try {
            body = req.method === "POST" ? JSON.parse(await readBody(req, FLOW_DRAFT_BODY_MAX)) : undefined;
          } catch (e) {
            if ((e as Error).message === TOO_LARGE) return json(res, 413, { error: TOO_LARGE });
          }
          const gone = new AbortController();
          res.on("close", () => gone.abort());
          const r = await flowDraftRequest(req.method, req.headers["content-type"] ?? "", body, { knownRoot: (d) => isIndexedRoot(listIndex(), d) }, gone.signal);
          return json(res, r.status, r.body);
        }
        // what a flow's file events find in a commit or a push, and what their place holds now (scanner/src/flowFiles.ts)
        if (url.pathname.startsWith("/flow-files/")) {
          let body: unknown;
          try {
            body = req.method === "POST" ? JSON.parse(await readBody(req, FLOW_FILES_BODY_MAX)) : undefined;
          } catch (e) {
            if ((e as Error).message === TOO_LARGE) return json(res, 413, { error: TOO_LARGE });
          }
          const r = await flowFilesRequest(url.pathname.slice("/flow-files".length), req.method, req.headers["content-type"] ?? "", body, { knownRoot: (d) => isIndexedRoot(listIndex(), d) });
          return json(res, r.status, r.body);
        }
        // an image or file sent with a message, shown again in the conversation (agentAttachments.ts)
        if (url.pathname === "/attachment") {
          if (req.method !== "GET") return json(res, 405, { error: "GET only" });
          const f = attachmentFile(join(dir, "..", "agent-attachments"), url.searchParams.get("id") ?? "");
          if (!f) return json(res, 404, { error: "No such attachment" });
          res.statusCode = 200;
          for (const [k, v] of Object.entries(ATTACHMENT_HEADERS)) res.setHeader(k, v);
          res.setHeader("Content-Type", f.type);
          res.setHeader("Content-Length", String(f.size));
          return void createReadStream(f.path).pipe(res);
        }
        if (top && req.method === "GET") {
          return json(res, 200, await agentStatusFor(url.searchParams));
        }
        if (url.pathname === "/models") {
          if (req.method !== "GET") return json(res, 405, { error: "GET only" });
          const r = await engineModels(url.searchParams.get("engine"));
          return json(res, r.status, r.body);
        }
        if (req.method !== "POST") return json(res, 405, { error: top ? "GET or POST only" : "POST only" });
        if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: NOT_JSON });
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return json(res, 400, { error: "Invalid JSON body" });
        }
        if (url.pathname === "/stop") return json(res, 200, { stopped: stopAgent(typeof body.path === "string" ? { path: body.path, thread: typeof body.thread === "string" ? body.thread : undefined } : undefined, threadsCtx) });
        if (url.pathname === "/discard") {
          if (typeof body.path !== "string" || typeof body.baseline !== "string") return json(res, 400, { error: "path and baseline are required" });
          const files = parseDiscardFiles(body.files);
          if (files && "error" in files) return json(res, 400, files);
          const snapshot = parseDiscardSnapshot(body.snapshot);
          if (snapshot && typeof snapshot === "object") return json(res, 400, snapshot);
          if (agentRunning(body.path)) return json(res, 409, { error: "An assistant is still working: stop it first" });
          if (running) return json(res, 409, { error: "A project is opening: try again when it's open" });
          const baseline = getBaseline(body.baseline, resolve(body.path));
          if (!baseline) return json(res, 404, { error: "That conversation's starting point is gone (the server restarted): nothing to discard against" });
          try {
            return json(res, 200, await discardAndRefresh(baseline, files, { snapshotsDir: dir, snapshot, refresh: (f, root) => refreshSnapshot(f, true, root), onWarn: () => server.config.logger.warn("Agent discard warning") }));
          } catch (e) {
            return json(res, 400, { error: (e as Error).message });
          }
        }
        // the user's own edits while Claude's changes are on screen: the open snapshot read again, with them on it
        if (url.pathname === "/refresh") {
          if (typeof body.path !== "string" || typeof body.baseline !== "string") return json(res, 400, { error: "path and baseline are required" });
          const snapshot = parseDiscardSnapshot(body.snapshot);
          if (!snapshot || typeof snapshot === "object") return json(res, 400, snapshot ?? { error: "snapshot is required" });
          // (only Main's turns send refreshes: another thread's don't stand in the way)
          if (threadRunning(body.path, "main")) return json(res, 409, { error: "An assistant is working: its own refreshes follow the project" });
          if (running) return json(res, 409, { error: "A project is opening: try again when it's open" });
          const baseline = getBaseline(body.baseline, resolve(body.path));
          if (!baseline) return json(res, 404, { error: "That conversation's starting point is gone (the server restarted)" });
          try {
            return json(res, 200, await refreshWithDiff(baseline, { snapshotsDir: dir, snapshot, refresh: (f, root) => refreshSnapshot(f, true, root) }));
          } catch (e) {
            return json(res, 400, { error: (e as Error).message });
          }
        }
        if (url.pathname === "/permission") {
          if (typeof body.id !== "string" || typeof body.allow !== "boolean") return json(res, 400, { error: "id and allow are required" });
          return answerPermission(body.id, body.allow, typeof body.message === "string" ? body.message : undefined, body.always === true) ? json(res, 200, { ok: true }) : json(res, 404, { error: "No such question is waiting" });
        }
        // what the user may write next, a moment after an answer (scanner/src/suggestion.ts)
        if (url.pathname === "/suggestion") {
          if (typeof body.path !== "string" || !body.path) return json(res, 400, { error: "path is required" });
          return json(res, 200, { text: await suggestionFor({ path: body.path, ...(typeof body.thread === "string" ? { thread: body.thread } : {}) }, threadsCtx) });
        }
        // a reloaded page takes its running turn back (scanner/src/heldTurns.ts)
        if (url.pathname === "/attach") {
          const gone = attachTurn(body.turn, body.after, turnSink(res));
          return gone ? void res.on("close", gone) : json(res, 404, { error: "No such turn is running" });
        }
        if (!top) return json(res, 404, { error: "not found" });
        const parsed = parseAgentRequest(body);
        if ("error" in parsed) return json(res, 400, parsed);
        if (!existsSync(resolve(parsed.path))) return json(res, 400, { error: `Path not found: ${parsed.path}` });
        const turn = resolveTurn({ ...parsed, path: resolve(parsed.path) }, threadsCtx);
        if ("error" in turn) return json(res, turn.status, { error: turn.error });
        res.on("close", streamTurn({
          id: turnIdOf(body),
          root: parsed.path,
          thread: parsed.thread,
          sink: turnSink(res),
          run: (emit, signal) => runAgent({ ...parsed, path: resolve(parsed.path) }, emit, { signal, onLog: () => {}, refresh: refreshSnapshot, snapshotsDir: dir, threads: threadsCtx, attachmentsDir: join(dir, "..", "agent-attachments") }),
        }));
      });

      // the assistants' MCP servers, in their own files (scanner/src/mcp/servers.ts): list, save, use, check
      server.middlewares.use("/api/mcp", async (req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        let body: unknown;
        if (req.method === "POST") {
          try {
            body = JSON.parse(await readBody(req, MCP_BODY_MAX));
          } catch (e) {
            if ((e as Error).message === TOO_LARGE) return json(res, 413, { error: TOO_LARGE });
            body = undefined;
          }
        }
        try {
          const r = await mcpRequest(url.pathname, req.method, url.searchParams, req.headers["content-type"] ?? "", body);
          return json(res, r.status, r.body);
        } catch (e) {
          return json(res, 500, { error: String((e as Error).message ?? e).slice(0, 200) });
        }
      });
      // the project's backends in other repositories (scanner/src/backends.ts): list, check a folder, save, read one
      // custom panels (scanner/src/panels.ts): listed, saved, deleted, and one asked of an assistant
      // colours for a theme, asked of an assistant (scanner/src/themeDraft.ts)
      server.middlewares.use("/api/themes/draft", async (req, res) => {
        let body: unknown;
        if (req.method === "POST") {
          try {
            body = JSON.parse(await readBody(req, THEME_BODY_MAX));
          } catch (e) {
            if ((e as Error).message === TOO_LARGE) return json(res, 413, { error: TOO_LARGE });
            body = undefined;
          }
        }
        const gone = new AbortController();
        res.on("close", () => gone.abort());
        const r = await themeDraftRequest(req.method, req.headers["content-type"] ?? "", body, gone.signal);
        return json(res, r.status, r.body);
      });
      server.middlewares.use("/api/panels", async (req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        let body: unknown;
        if (req.method === "POST") {
          try {
            body = JSON.parse(await readBody(req, PANELS_BODY_MAX));
          } catch (e) {
            if ((e as Error).message === TOO_LARGE) return json(res, 413, { error: TOO_LARGE });
            body = undefined;
          }
        }
        const gone = new AbortController();
        res.on("close", () => gone.abort());
        const r = await panelsRequest(url.pathname === "/" ? "" : url.pathname, req.method, url.searchParams, req.headers["content-type"] ?? "", body, { knownRoot: (d) => isIndexedRoot(listIndex(), d), pluginSources: () => pluginSourcesOf(pluginsDir, builtin && resolve(repoRoot, builtin)) }, gone.signal);
        return json(res, r.status, r.body);
      });
      server.middlewares.use("/api/backends", async (req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        let body: unknown;
        if (req.method === "POST") {
          try {
            body = JSON.parse(await readBody(req, BACKENDS_BODY_MAX));
          } catch (e) {
            if ((e as Error).message === TOO_LARGE) return json(res, 413, { error: TOO_LARGE });
            body = undefined;
          }
        }
        // (the scanner needs Bun: read by its CLI into a folder of its own)
        const read = async (d: string) => {
          const out = mkdtempSync(join(tmpdir(), "pv-backend-"));
          try {
            await new Promise<void>((ok, no) => {
              const child = spawn(bun, [cli, d, "--out", out, "--no-types", "--no-merge"], { cwd: repoRoot });
              let err = "";
              child.stderr.on("data", (x) => (err += x));
              child.on("error", no);
              child.on("close", (code) => (code ? no(new Error(err.trim().slice(-300) || "The repository couldn't be read")) : ok()));
            });
            const file = readdirSync(out).find((f) => f.endsWith(".json") && f !== "index.json");
            if (!file) throw new Error("The repository couldn't be read");
            return JSON.parse(readFileSync(join(out, file), "utf8"));
          } finally {
            rmSync(out, { recursive: true, force: true });
          }
        };
        try {
          const r = await backendsRequest(url.pathname, req.method, url.searchParams, req.headers["content-type"] ?? "", body, {
            roots: () => [...new Set(listIndex().flatMap((e) => ("rootDir" in e && typeof e.rootDir === "string" ? [e.rootDir] : [])))],
            knownRoot: (d) => isIndexedRoot(listIndex(), d),
            read,
          });
          return json(res, r.status, r.body);
        } catch (e) {
          return json(res, 500, { error: String((e as Error).message ?? e).slice(0, 300) });
        }
      });
      // Claude threads (scanner/src/threads.ts): the same routes as the desktop app's server
      server.middlewares.use("/api/threads", async (req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        let body: unknown;
        if (req.method === "POST") {
          try {
            body = JSON.parse(await readBody(req, THREADS_BODY_MAX));
          } catch (e) {
            if ((e as Error).message === TOO_LARGE) return json(res, 413, { error: TOO_LARGE });
            body = undefined;
          }
        }
        const r = await threadsRequest(url.pathname === "/" ? "" : url.pathname, req.method ?? "GET", url.searchParams, req.headers["content-type"] ?? "", body, threadsCtx);
        return json(res, r.status, r.body);
      });

      // Plugins (scanner/src/plugins.ts): the same routes as the desktop app's server
      server.middlewares.use(
        "/api/plugins",
        guarded(async (req, res) => {
          const url = new URL(req.url ?? "/", "http://localhost");
          let body: unknown;
          if (req.method === "POST") {
            // capped before parsing (A15)
            try {
              body = JSON.parse(await readBody(req, pluginsBodyMax(url.pathname)));
            } catch (e) {
              res.setHeader("Cache-Control", "no-store");
              if ((e as Error).message === TOO_LARGE) return json(res, 413, { error: TOO_LARGE });
              body = undefined;
            }
          }
          const range = req.headers.range;
          const r = await pluginsApi(url.pathname === "/" ? "" : url.pathname, req.method, url.searchParams, pluginsCtx, req.headers["content-type"] ?? "", body, typeof range === "string" ? range : undefined);
          // a ticket's picture, video or recording: streamed; it stops when the page stops reading
          if (r.stream) {
            const m = r.stream;
            res.statusCode = m.status;
            for (const [k, v] of Object.entries(m.headers)) res.setHeader(k, v);
            res.setHeader("Cache-Control", "private, max-age=300");
            res.setHeader("X-Content-Type-Options", "nosniff");
            res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
            let closed = false;
            res.on("close", () => {
              if (res.writableFinished) return;
              closed = true;
              m.cancel();
            });
            try {
              for await (const c of m.body) {
                if (closed) break;
                if (!res.write(c)) await new Promise((ok) => res.once("drain", ok));
              }
            } catch {
              // the upstream broke: end what was sent
            }
            return void res.end();
          }
          res.setHeader("Cache-Control", "no-store");
          return json(res, r.status, r.body);
        }),
      );

      // Clone a repository from the user's GitHub / GitLab logins (G2, scanner/src/clone.ts; same routes in server.ts)
      server.middlewares.use(
        "/api/clone",
        guarded(async (req, res) => {
          const url = new URL(req.url ?? "/", "http://x");
          res.setHeader("Cache-Control", "no-store");
          if (url.pathname === "/repos") {
            const r = await cloneReposRequest(req.method ?? "GET", url.searchParams);
            return json(res, r.status, r.body);
          }
          if (url.pathname === "/check") {
            const r = cloneCheck(url.searchParams);
            return json(res, r.status, r.body);
          }
          if (url.pathname !== "/" && url.pathname !== "") return json(res, 404, { error: "Not found" });
          let body: unknown;
          if (req.method === "POST") {
            try {
              body = JSON.parse(await readBody(req, CLONE_BODY_MAX));
            } catch (e) {
              return json(res, (e as Error).message === TOO_LARGE ? 413 : 400, { error: (e as Error).message === TOO_LARGE ? "Request body too large" : "Invalid JSON body" });
            }
          }
          const started = startClone(req.method ?? "GET", String(req.headers["content-type"] ?? ""), body, (e) => {
            if (res.writableEnded) return;
            if (!res.headersSent) {
              res.statusCode = 200;
              res.setHeader("Content-Type", "application/x-ndjson");
            }
            res.write(JSON.stringify(e) + "\n");
          });
          if ("status" in started) return json(res, started.status, started.body);
          // the page's Cancel (or the page going away) aborts the request: git is stopped, its folder removed
          res.on("close", () => !res.writableFinished && started.job.cancel());
          await started.job.done;
          res.end();
        }),
      );

      server.middlewares.use("/api/fs", (req, res) => {
        const q = new URL(req.url ?? "/", "http://x").searchParams.get("path");
        const path = q ? resolve(q) : (process.env.PERVIDERE_BROWSE_ROOT ?? dirname(repoRoot));
        try {
          if (!statSync(path).isDirectory()) return json(res, 400, { error: `Not a directory: ${path}` });
          json(res, 200, listDir(path));
        } catch (e) {
          json(res, 404, { error: (e as Error).message });
        }
      });

      server.middlewares.use("/api/scan", async (req, res) => {
        if (req.method !== "POST") return json(res, 405, { error: "POST only" });
        // JSON only: a cross-site form/text POST can't send this without a CORS preflight.
        if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: NOT_JSON });
        if (running) return json(res, 409, { error: "A project is already opening: cancel it first" });
        let body: { path?: string; types?: boolean; merge?: boolean; diff?: unknown; latest?: unknown };
        let diff: ReturnType<typeof parseDiffRequest>;
        try {
          body = JSON.parse(await readBody(req));
          diff = parseDiffRequest(body.diff);
        } catch (e) {
          return json(res, 400, { error: e instanceof SyntaxError ? "Invalid JSON body" : (e as Error).message });
        }
        const target = body.path ? resolve(body.path) : "";
        if (!target || !existsSync(target)) return json(res, 400, { error: `Path not found: ${target || "(empty)"}` });
        // a branch to read: one git allows, else refused (never quietly the working tree instead)
        if (typeof body.latest === "string" && !isBranchName(body.latest.replace(/^origin\//, ""))) return json(res, 400, { error: `Not a branch name: ${body.latest}` });
        running = true;
        // The CLI's --events mode: NDJSON ScanEvents (progress, structure result, then types),
        // streamed to the viewer line by line. The scan finishes even if the page goes away.
        const args = [cli, target, "--out", dir, "--events", ...(body.types !== false ? [] : ["--no-types"]), ...(body.merge !== false ? [] : ["--no-merge"]), ...(body.diff ? [] : body.latest === true ? ["--latest"] : typeof body.latest === "string" ? ["--branch", body.latest] : []),
          // refs checked by parseDiffRequest (never an option); passed as `--flag=value`, one argument each
          ...(diff ? [...(diff.base ? [`--base=${diff.base}`] : []), ...(diff.head ? [`--head=${diff.head}`] : []), ...(diff.request ? [`--request=${diff.request}`] : []), ...(diff.requestInfo ? [`--request-info=${JSON.stringify(diff.requestInfo)}`] : []), ...(diff.worktree ? ["--worktree"] : []), ...(diff.against === "base" ? ["--against-tip"] : []), ...(diff.latest ? ["--diff-latest"] : []), ...(!diff.base && !diff.head && !diff.request && !diff.worktree ? ["--head=HEAD"] : [])] : [])];
        const child = spawn(bun, args, { cwd: repoRoot });
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/x-ndjson");
        res.setHeader("Cache-Control", "no-store");
        let stderr = "";
        let finished = false;
        const send = (line: string) => {
          if (!res.writableEnded) res.write(line.endsWith("\n") ? line : line + "\n");
        };
        let buf = "";
        child.stdout.on("data", (d: Buffer) => {
          buf += d.toString();
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            if (!line.trim()) continue;
            if (line.includes('"type":"done"') || line.includes('"type":"error"') || line.includes('"type":"cancelled"')) finished = true;
            if (line.includes('"type":"result"')) runningFile = (JSON.parse(line) as { file: string }).file;
            send(line);
          }
        });
        child.stderr.on("data", (d) => (stderr += d));
        // The page cancelled (or went away): stop the scanner — it cleans up its type checker.
        res.on("close", () => {
          if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
        });
        const end = (error?: string) => {
          running = false;
          runningFile = undefined;
          if (!finished) send(JSON.stringify({ type: "error", message: error ?? (stderr.trim() || "scanner exited without finishing") }));
          if (!res.writableEnded) res.end();
        };
        child.on("error", (e) => end(`${e.message} (is bun on PATH? set PERVIDERE_BUN)`));
        child.on("close", () => end());
      });

      server.middlewares.use("/api/snapshots", async (req, res) => {
        const url = (req.url ?? "/").split("?")[0]!;
        if (req.method === "DELETE" && (url === "/" || url === "")) {
          if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: NOT_JSON });
          let body: { files?: string[] };
          try {
            body = JSON.parse(await readBody(req));
          } catch {
            return json(res, 400, { error: "Invalid JSON body" });
          }
          const files = (body.files ?? []).filter((f) => typeof f === "string");
          if (runningFile && files.map((f) => basename(f)).includes(runningFile)) return json(res, 409, { error: "That snapshot is still being written: cancel the opening first" });
          return json(res, 200, { removed: deleteSnapshots(files) });
        }
        res.setHeader("Content-Type", "application/json");
        if (url === "/" || url === "") {
          res.end(JSON.stringify({ dir, threadsRoot: threadsCtx.threadsRoot, snapshots: listIndex(), scanVersion: SCAN_VERSION }));
          return;
        }
        let file: string;
        try {
          file = basename(decodeURIComponent(url));
        } catch {
          return json(res, 400, { error: "Bad snapshot name" });
        }
        const path = join(dir, file);
        if (!file.endsWith(".json") || !existsSync(path)) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: "not found" }));
          return;
        }
        res.end(readFileSync(path));
      });
    },
  };
}
