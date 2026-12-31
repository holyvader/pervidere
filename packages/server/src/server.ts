#!/usr/bin/env bun
/**
 * Local server for the packaged app (the desktop app's sidecar, packages/desktop): serves the built viewer and the same API as
 * the Vite dev plugin — snapshots, folder browsing, scanning (in-process). Only answers requests from
 * the app itself: loopback Host, same-origin Origin.
 *
 *   pervidere-server [--port 0] [--snapshots <dir>] [--static <viewer dist dir>] [--log <file>] [--builtin-plugins <dir>] [--app <bundle> --app-version <v>]
 * Prints `PERVIDERE_SERVER_URL=http://127.0.0.1:<port>` once listening.
 */
import { NOT_JSON, appSent } from "@pervidere/schema/say";
import { requestBudget } from "@pervidere/scanner/api-guard";
import { localLogin, sessionMatches, WorkspacePolicy } from "@pervidere/scanner/security";
import { createHash, randomBytes } from "node:crypto";
import { PLUGIN_BOOT } from "@pervidere/schema/plugins";
import { contractsBodyMax, contractsGate, contractsRequest } from "@pervidere/scanner/contracts-routes";
import { THREADS_BODY_MAX, threadsRequest } from "@pervidere/scanner/threads-finish";
import { MCP_BODY_MAX, mcpRequest } from "@pervidere/scanner/mcp-routes";
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { arch, homedir, release, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gitBranchBodyMax, GIT_BRANCH_ROUTES, GIT_WRITE_BODY_MAX, GIT_WRITE_ROUTES, GIT_COMMIT_BODY_MAX, GIT_COMMIT_ROUTES, gitBranchRequest, gitCommitRequest, gitWriteRequest, gitFetch, gitLogRequest, gitOverview, gitPath, gitPull, gitRequests, gitReviewThreads, gitSource, gitStatus, gitTools, isRequestUrl, parseDiffRequest, refreshTools } from "@pervidere/scanner/git";
import { closeCodeNav, codeRequest } from "@pervidere/scanner/code-nav";
import { followTerminals, stopAllTerminals } from "@pervidere/scanner/terminal";
import { terminalRequest } from "@pervidere/scanner/terminalApi";
import { dismissRun, followRun, listRuns, listScripts, runScript, stopAllRuns, stopRun, type RunEvent } from "@pervidere/scanner/scripts";
import { refreshApart, scanApart, snapshotApart } from "@pervidere/scanner/apart";
import { upgradeIndex } from "@pervidere/scanner/snapshot-index";
import { followProject } from "@pervidere/scanner/watch";
import { isBranchName, removeTrees } from "@pervidere/scanner/git";
import { gitReviewRequest, REVIEW_BODY_MAX } from "@pervidere/scanner/review-write";
import { agentRunning, agentStatusFor, answerPermission, engineModels, parseAgentRequest, resolveTurn, runAgent, stopAgent, suggestionFor, threadRunning } from "@pervidere/scanner/agent";
import { attachTurn, streamTurn, turnIdOf, type TurnSink } from "@pervidere/scanner/held-turns";
import { sweepForks } from "@pervidere/scanner/forks";
import { resolveThread, historyTarget, isIndexedRoot, isProjectOrThread, sweepThreads, type ThreadsCtx, threadsRootFor, worktreesRootFor } from "@pervidere/scanner/threads";
import { checkTarget, startPreview } from "@pervidere/scanner/preview";
import { debugRequest, followDebug, setTransport } from "@pervidere/scanner/debugger";
import { pipeTransport } from "@pervidere/scanner/debugger/cdp";
import { freePort, portListeners } from "@pervidere/scanner/ports";
import { PreviewLogins, previewLoginsApi } from "@pervidere/scanner/preview-logins";
import { handOver, importSecrets, KeychainOwner } from "@pervidere/scanner/keychain-handover";
import { verifyUpdateBundle, AppUpdater, appUpdateRequest, feedFrom } from "@pervidere/scanner/app-update";
import { SCAN_VERSION } from "@pervidere/scanner/version";
import { discardAndRefresh, getBaseline, parseDiscardFiles, parseDiscardSnapshot, refreshWithDiff } from "@pervidere/scanner/session-diff";
import { projectChanges, revertFile, revertFiles, revertProject } from "@pervidere/scanner/revert";
import { prepareBranchRun, removeBranchRun } from "@pervidere/scanner/branch-run";
import { sweepAttachments, ATTACHMENT_HEADERS, attachmentFile } from "@pervidere/scanner/agent-attachments";
import { parseHistory, readHistory, writeHistory } from "@pervidere/scanner/agent-history";
import { libraryRequest } from "@pervidere/scanner/agent-library";
import { BACKENDS_BODY_MAX, backendsRequest, readAsBackend } from "@pervidere/scanner/backends";
import { LOOPS_BODY_MAX, loopsRequest } from "@pervidere/scanner/agent-loops";
import { FLOW_DRAFT_BODY_MAX, flowDraftRequest } from "@pervidere/scanner/flow-draft";
import { PANELS_BODY_MAX, panelsRequest } from "@pervidere/scanner/panels";
import { THEME_BODY_MAX, themeDraftRequest } from "@pervidere/scanner/theme-draft";
import { FLOW_FILES_BODY_MAX, flowFilesRequest } from "@pervidere/scanner/flow-files";
import { followTestRun, stopAllTestRuns, TESTS_BODY_MAX, testsEvents, testsGate, testsRequest } from "@pervidere/scanner/tests";
import { testsWatchStream } from "@pervidere/scanner/tests-watch";
import { builtinPluginsDirFor, pluginsApi, pluginsBodyMax, pluginsContext, pluginsDirFor, pluginSourcesOf } from "@pervidere/scanner/plugins";
import { LEGACY_HOME_DIR, renameSettings, SETTING_PREFIX } from "@pervidere/schema/legacy";
import { webUrl } from "@pervidere/schema/plugins";
import { CLONE_BODY_MAX, cloneCheck, cloneReposRequest, startClone } from "@pervidere/scanner/clone";
import type { CloneEvent, ScanEvent } from "@pervidere/schema";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "0" },
    snapshots: { type: "string" },
    static: { type: "string" },
    log: { type: "string" },
    "builtin-plugins": { type: "string" },
    // the packaged macOS app: its bundle and version, so it can update itself
    app: { type: "string" },
    "app-version": { type: "string" },
    // an update's new build taking over the keychain items (keychainHandover.ts): saves stdin's, then exits
    "import-secrets": { type: "string" },
  },
});

if (values["import-secrets"]) {
  const saved = await importSecrets(await Bun.stdin.text(), Bun.secrets, new KeychainOwner(values["import-secrets"]));
  console.log(`PERVIDERE_IMPORTED=${JSON.stringify(saved)}`);
  process.exit(0);
}

// The desktop app passes its window's debugger in on two pipes (we write fd 3, read fd 4): the
// live preview's breakpoints. No port is opened for it.
if (process.env.PERVIDERE_CDP_PIPE === "3,4") {
  const transport = pipeTransport(createReadStream("", { fd: 4 }), createWriteStream("", { fd: 3 }));
  setTransport(async () => transport);
}

/** Log to stderr and, in the app, to a file the user can send (one previous run kept as .1). */
const logFile = values.log ? resolve(values.log) : undefined;
if (logFile) {
  mkdirSync(dirname(logFile), { recursive: true });
  try {
    if (existsSync(logFile)) renameSync(logFile, `${logFile}.1`);
  } catch {
    /* keep appending */
  }
}
function log(msg: string) {
  const line = `${new Date().toISOString()} ${msg.replace(/[\r\n]/g, " ").slice(0, 2048)}`;
  console.error(line);
  if (logFile) {
    try {
      if (existsSync(logFile) && statSync(logFile).size >= 4 * 1024 * 1024) renameSync(logFile, logFile + ".1");
      appendFileSync(logFile, line + "\n", { mode: 0o600 });
    } catch {
      /* logging must never break the server */
    }
  }
}
process.on("uncaughtException", () => log("uncaught exception"));
process.on("unhandledRejection", () => log("unhandled rejection"));

const snapshotsDir = resolve(values.snapshots ?? join(homedir(), existsSync(join(homedir(), LEGACY_HOME_DIR)) ? LEGACY_HOME_DIR : ".pervidere", "snapshots"));
mkdirSync(snapshotsDir, { recursive: true });
/** The viewer's stored settings and diagrams, next to the snapshots folder (the app's data folder). */
const storageFile = join(dirname(snapshotsDir), "viewer-storage.json");
/** The Claude panel's conversations, per project, next to the snapshots folder. */
const agentHistoryDir = join(dirname(snapshotsDir), "agent-history");
const agentAttachmentsDir = join(dirname(snapshotsDir), "agent-attachments");
// "Run this branch": throwaway clones of compared commits, in the app's data (scanner/src/branchRun.ts)
const branchRunsDir = join(dirname(snapshotsDir), "branch-runs");
// commits a comparison reads, exported (scanner/src/git.ts exportCommit): in the app's data too
const treesDir = join(dirname(snapshotsDir), "trees");
const STORAGE_MAX = 32 * 1024 * 1024;
// Plugins: user-level folders next to the snapshots (PERVIDERE_PLUGINS_DIR overrides; scanner/src/plugins.ts)
const pluginsDir = resolve(pluginsDirFor(dirname(snapshotsDir)));
// the built-in plugins (Linear, Jira): --builtin-plugins (the desktop app's resources), else
// PERVIDERE_BUILTIN_PLUGINS_DIR, else from source the repo's plugins/ (a compiled sidecar has no such folder)
const compiled = import.meta.dir.includes("$bunfs") || import.meta.dir.includes("~BUN");
const builtinFlag = values["builtin-plugins"];
const builtinDir = builtinPluginsDirFor(builtinFlag && resolve(builtinFlag), compiled ? undefined : join(import.meta.dir, "../../../plugins"));
const builtinPluginsDir = builtinDir && resolve(builtinDir);
// network (PERVIDERE_FAKE_NET=1: the fake world), the keychain (Bun.secrets; PERVIDERE_FAKE_KEYCHAIN=1: memory)
// the packaged app keeps each item its own build's, so macOS doesn't ask again (scanner/src/keychainHandover.ts)
const keychainOwner = values.app ? new KeychainOwner(dirname(snapshotsDir)) : undefined;
const pluginsCtx = pluginsContext(pluginsDir, dirname(snapshotsDir), process.env, builtinPluginsDir, keychainOwner);
const previewLogins = new PreviewLogins(pluginsCtx.secrets.store, dirname(snapshotsDir));
// Claude threads: worktrees in the app's data, records next to the snapshots (scanner/src/threads.ts)
const threadsCtx: ThreadsCtx = { threadsRoot: threadsRootFor(dirname(snapshotsDir), true), worktreesRoot: worktreesRootFor(dirname(snapshotsDir), true), dataDir: dirname(snapshotsDir), running: threadRunning, workingIn: (d) => !!agentRunning(d), knownRoot: (d) => isIndexedRoot(listIndex(), d) };
sweepAttachments(agentAttachmentsDir);
const policy = new WorkspacePolicy((d) => isProjectOrThread(listIndex(), threadsCtx, d), (d) => resolveThread(threadsCtx, d)?.rootDir, readAsBackend, join(threadsCtx.dataDir, "trusted-projects.json"));
void sweepForks(threadsCtx).catch((e) => log(`forks: sweep failed: ${(e as Error).message}`));
void sweepThreads(threadsCtx).then((r) => (r.removed.length || r.lost.length) && log(`threads: swept ${r.removed.length}, lost ${r.lost.length}`)).catch((e) => log(`threads: sweep failed: ${(e as Error).message}`));

/** A request's body as text, read with a cap (A23): null when it is larger. */
const bodies = new WeakMap<Request, string>();
async function readCapped(req: Request, max: number): Promise<string | null> {
  const saved = bodies.get(req);
  if (saved !== undefined) return Buffer.byteLength(saved) <= max ? saved : null;
  if (Number(req.headers.get("content-length") ?? 0) > max) return null;
  const reader = req.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) {
      void reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

{
  const tsgo = process.env.PERVIDERE_TSGO_PATH;
  log(`start: bun ${Bun.version}, ${process.platform} ${release()} ${arch()}, tmp ${tmpdir()}`);
  log(`snapshots: ${snapshotsDir}`);
  log(`tsgo: ${tsgo ? `${tsgo} (${existsSync(tsgo) ? "found" : "MISSING"}, lib.d.ts ${existsSync(join(dirname(tsgo), "lib.d.ts")) ? "found" : "MISSING"})` : "from the typescript package"}`);
  log(`git: ${gitPath() ?? "not found (diff mode off)"}`);
}

// The viewer: embedded into the executable at build time, or a dist folder (development).
let assets: Record<string, string> = {};
if (values.static) {
  const dir = resolve(values.static);
  const walk = (d: string, prefix = "") => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name), `${prefix}/${e.name}`);
      else assets[`${prefix}/${e.name}`] = join(d, e.name);
    }
  };
  walk(dir);
} else {
  try {
    // @ts-ignore — generated by build.ts (git-ignored); missing when running from source
    assets = (await import("./embedded.generated.ts")).assets;
  } catch {
    console.error("No embedded viewer: run `bun run build` or pass --static <viewer dist>");
  }
}

const SOURCE_FILE = /\.(tsx?|jsx?|mjs|cjs|mts|cts)$/;
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "dist", "build", "out", "coverage", ".turbo", ".explorer"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** A turn's events as the response (NDJSON). `start` is given where they go and returns what to call when the page went away (none: there is no turn). */
function turnResponse(req: Request, start: (sink: TurnSink) => (() => void) | undefined): Response | undefined {
  const enc = new TextEncoder();
  let to: ReadableStreamDefaultController<Uint8Array> | undefined;
  let gone: (() => void) | undefined;
  const closed = () => {
    to = undefined;
    gone?.();
  };
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      to = c;
      gone = start({
        write(line) {
          try {
            to?.enqueue(enc.encode(line));
          } catch {
            to = undefined;
          }
        },
        end() {
          try {
            to?.close();
          } catch {
            /* already closed */
          }
        },
      });
    },
    cancel: closed,
  });
  if (!gone) return undefined;
  req.signal.addEventListener("abort", closed);
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
}

function isTrusted(req: Request): boolean {
  const host = req.headers.get("host") ?? "";
  const hostname = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0]!;
  if (!LOCAL_HOSTS.has(hostname)) return false;
  // a browser says where a request comes from: another site's page (an <img>, a no-cors GET, which
  // carries no Origin) is refused; the app's own page (same-origin) and the user (none) are not
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function listIndex() {
  const indexPath = join(snapshotsDir, "index.json");
  if (existsSync(indexPath)) {
    try {
      return upgradeIndex(snapshotsDir, JSON.parse(readFileSync(indexPath, "utf8")));
    } catch {
      /* fall back to listing */
    }
  }
  return readdirSync(snapshotsDir)
    .filter((f) => f.endsWith(".json") && f !== "index.json")
    .map((file) => ({ file, createdAt: statSync(join(snapshotsDir, file)).mtime.toISOString() }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** A folder that is a project (the scan dialog marks it): Next.js when it has a next.config, else any package.json. */
const projectOf = (dir: string): { project?: "next" | "package" } =>
  ["next.config.js", "next.config.ts", "next.config.mjs"].some((m) => existsSync(join(dir, m))) ? { project: "next" } : existsSync(join(dir, "package.json")) ? { project: "package" } : {};

function listDir(path: string) {
  const entries = readdirSync(path, { withFileTypes: true })
    .filter((e) => !e.name.startsWith(".") && !SKIP_DIRS.has(e.name))
    .filter((e) => e.isDirectory() || (e.isFile() && SOURCE_FILE.test(e.name)))
    .map((e) => ({ name: e.name, path: join(path, e.name), kind: e.isDirectory() ? "dir" : "file", ...(e.isDirectory() ? projectOf(join(path, e.name)) : {}) }))
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
  const markers = ["package.json", "tsconfig.json", "next.config.js", "next.config.ts", "next.config.mjs"].filter((m) => existsSync(join(path, m)));
  return { path, parent: dirname(path) === path ? null : dirname(path), entries, markers };
}

/** The running scan: its snapshot file (once written) and how to stop it. */
type ScanJob = { file?: string; abort: AbortController };
let scanning: ScanJob | undefined;

/** Deletes snapshot files and their index entries. Returns the files actually removed. */
function deleteSnapshots(files: string[]): string[] {
  const removed: string[] = [];
  for (const f of files) {
    const file = basename(f);
    const full = join(snapshotsDir, file);
    if (!file.endsWith(".json") || file === "index.json" || !existsSync(full)) continue;
    rmSync(full);
    removed.push(file);
  }
  const indexPath = join(snapshotsDir, "index.json");
  if (removed.length && existsSync(indexPath)) {
    try {
      const index = JSON.parse(readFileSync(indexPath, "utf8")) as { file: string }[];
      writeFileSync(indexPath, JSON.stringify(index.filter((e) => !removed.includes(e.file)), null, 2));
    } catch {
      /* a broken index is rebuilt from the folder listing */
    }
  }
  return removed;
}

const updater =
  values.app && values["app-version"]
    ? new AppUpdater({
        app: values.app,
        version: values["app-version"],
        dir: join(dirname(snapshotsDir), "update"),
        feed: feedFrom(process.env.PERVIDERE_UPDATE_FEED),
        onLog: log,
        // the shell reads this line (desktop/update.cjs): it quits, swaps the app and opens it again
        onInstall: (u) => console.log(`PERVIDERE_INSTALL_UPDATE=${JSON.stringify(u)}`),
      })
    : undefined;

async function api(req: Request, url: URL): Promise<Response> {
  if (!isTrusted(req)) return json({ error: "Forbidden: the API only serves the local app" }, 403);
  const path = url.pathname;
  let input: unknown;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const budget = requestBudget(path, req.method, req.headers.get("content-type") ?? "");
    if (typeof budget !== "number") return json(budget.body, budget.status);
    const raw = await readCapped(req, budget);
    if (raw === null) return json({ error: "Request body too large" }, 413);
    bodies.set(req, raw);
    if (raw) {
      try { input = JSON.parse(raw); }
      catch { return json({ error: "Invalid JSON body" }, 400); }
    }
  }
  const parsedBody = async <T = any>(): Promise<T> => {
    if (input === undefined) throw new SyntaxError("Missing JSON body");
    return input as T;
  };
  const decision = policy.check(url, req.method, input);
  if (decision) return json(decision.body, decision.status);

  if ((path === "/api/snapshots" || path === "/api/snapshots/") && req.method === "DELETE") {
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    let body: { files?: string[] };
    try {
      body = await parsedBody();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    const files = (body.files ?? []).filter((f) => typeof f === "string");
    if (scanning?.file && files.map((f) => basename(f)).includes(scanning.file)) return json({ error: "That snapshot is still being written: cancel the opening first" }, 409);
    const removed = deleteSnapshots(files);
    log(`deleted ${removed.length} snapshot(s): ${removed.join(", ")}`);
    return json({ removed });
  }
  if (path === "/api/snapshots" || path === "/api/snapshots/") return json({ dir: snapshotsDir, threadsRoot: threadsCtx.threadsRoot, snapshots: listIndex(), scanVersion: SCAN_VERSION, logFile, desktop: true });

  // The viewer's settings and diagrams (its localStorage). The app's server listens on a new port each
  // launch, a new origin for the web view, so its own localStorage would start empty every time.
  if (path === "/api/storage") {
    if (req.method === "GET") {
      try {
        return json({ entries: renameSettings(JSON.parse(readFileSync(storageFile, "utf8")) as Record<string, string>) });
      } catch {
        return json({ entries: {} });
      }
    }
    if (req.method !== "PUT") return json({ error: "GET or PUT only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    let entries: Record<string, unknown>;
    try {
      entries = ((await parsedBody()) as { entries?: Record<string, unknown> }).entries ?? {};
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    // the viewer's own keys, string values only
    const kept = Object.fromEntries(Object.entries(entries).filter(([k, v]) => k.startsWith(SETTING_PREFIX) && typeof v === "string"));
    const text = JSON.stringify(kept);
    if (Buffer.byteLength(text) > STORAGE_MAX) return json({ error: "Too large" }, 413);
    writeFileSync(`${storageFile}.tmp`, text);
    renameSync(`${storageFile}.tmp`, storageFile);
    return json({ ok: true });
  }

  // the Code view's go to declaration / find usages (TypeScript's checker, scanner/src/codeNav.ts)
  if (path.startsWith("/api/code/")) {
    const body = req.method === "POST" ? await parsedBody().catch(() => undefined) : undefined;
    const r = await codeRequest(path.slice("/api/code/".length), url.searchParams, req.method, body, req.signal);
    if (r.raw) return new Response(new Uint8Array(r.raw.bytes), { status: 200, headers: r.raw.headers });
    return json(r.body, r.status);
  }

  // Open a pull / merge request's page (or the previewed app's local page) in the default browser: the app's web view stays on the sidecar.
  if (path === "/api/open") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    let url: URL;
    try {
      url = new URL(((await parsedBody()) as { url?: string }).url ?? "");
    } catch {
      return json({ error: "Invalid URL" }, 400);
    }
    // pull / merge request pages only: never hand arbitrary URLs (file:, other apps' schemes) to the OS
    // or the app's own dev server (Live preview's "Open in browser"): http(s) on this machine only
    const local = (url.protocol === "http:" || url.protocol === "https:") && ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(url.hostname);
    // …or any web link from a plugin's ticket text (Bart 2026-12-15: Jira / Linear content is trusted): http(s)
    // without a user name or password, like the desktop window's own link handler
    if (!isRequestUrl(url.href) && !local && !webUrl(url.href)) return json({ error: "Only web links open in the browser" }, 400);
    // no control characters or quotes in what goes to the OS (the URL is otherwise percent-encoded)
    // oxlint-disable-next-line no-control-regex -- deliberately matching control characters
    if (/[\u0000-\u001f\u007f"]/.test(url.href)) return json({ error: "Invalid characters in the link" }, 400);
    // never through a shell: on Windows `cmd /c start` would treat `&`, `|`… in the URL as commands
    const cmd =
      process.platform === "darwin"
        ? ["open", url.href]
        : process.platform === "win32"
          ? ["rundll32", "url.dll,FileProtocolHandler", url.href]
          : ["xdg-open", url.href];
    // a missing opener (no xdg-open) throws: answer with the reason, never an error page
    let err = "";
    try {
      const p = Bun.spawnSync(cmd, { stdout: "ignore", stderr: "pipe" });
      if (p.exitCode !== 0) err = p.stderr.toString().trim() || `exit ${p.exitCode}`;
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
    if (err) {
      log(`open failed: ${err}`);
      return json({ error: `Couldn't open the page: ${err}` }, 500);
    }
    return json({ ok: true });
  }
  // Settings › Debug › "Open log": the server's own log file in the OS default app (Console on macOS). No input: only this file.
  // the window stood still: one line about it (viewer lib/freezeLog.ts)
  if (path === "/api/log/freeze") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const text = await readCapped(req, 4096);
    let line: unknown;
    try {
      line = (JSON.parse(text ?? "") as { line?: unknown }).line;
    } catch {
      /* no line: refused below */
    }
    if (typeof line !== "string") return json({ error: appSent("line", "text") }, 400);
    log(`window froze: ${line.replace(/\s+/g, " ").slice(0, 600)}`);
    return json({ ok: true });
  }
  if (path === "/api/log/open") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!logFile) return json({ error: "This server writes no log file" }, 404);
    if (!existsSync(logFile)) appendFileSync(logFile, "");
    const cmd = process.platform === "darwin" ? ["open", logFile] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", logFile] : ["xdg-open", logFile];
    let failed = "";
    try {
      const p = Bun.spawnSync(cmd, { stdout: "ignore", stderr: "pipe" });
      if (p.exitCode !== 0) failed = p.stderr.toString().trim() || `exit ${p.exitCode}`;
    } catch (e) {
      // no opener on this system (a Linux without xdg-open)
      failed = e instanceof Error ? e.message : String(e);
    }
    if (failed) return json({ error: `Couldn't open the log: ${failed}`, path: logFile }, 500);
    return json({ ok: true });
  }
  // "Reveal in Finder" (a file or folder's menu): the OS file manager, the item selected. Desktop only.
  if (path === "/api/reveal") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const target = ((await parsedBody().catch(() => ({}))) as { path?: unknown }).path;
    if (typeof target !== "string" || (!target.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(target))) return json({ error: "An absolute path is needed" }, 400);
    // oxlint-disable-next-line no-control-regex -- deliberately matching control characters
    if (/[\u0000-\u001f\u007f"]/.test(target)) return json({ error: "Invalid characters in the path" }, 400);
    const full = resolve(target);
    if (!existsSync(full)) return json({ error: "Not found" }, 404);
    // never through a shell; Linux file managers can't select an item: its folder opens
    const cmd = process.platform === "darwin" ? ["open", "-R", full] : process.platform === "win32" ? ["explorer", `/select,${full}`] : ["xdg-open", statSync(full).isDirectory() ? full : dirname(full)];
    const p = Bun.spawnSync(cmd, { stdout: "ignore", stderr: "pipe" });
    // explorer.exe exits 1 even when it worked
    if (p.exitCode !== 0 && process.platform !== "win32") return json({ error: `Couldn't reveal it: ${p.stderr.toString().trim() || `exit ${p.exitCode}`}` }, 500);
    return json({ ok: true });
  }
  if (path.startsWith("/api/snapshots/")) {
    let file: string;
    try {
      file = basename(decodeURIComponent(path.slice("/api/snapshots/".length)));
    } catch {
      return json({ error: "Bad snapshot name" }, 400);
    }
    const full = join(snapshotsDir, file);
    if (!file.endsWith(".json") || !existsSync(full)) return json({ error: "not found" }, 404);
    return new Response(Bun.file(full), { headers: { "Content-Type": "application/json" } });
  }

  // Revert all changes: what would be undone (GET), and doing it (POST; a backup commit first)
  if (path === "/api/git/changes") {
    const q = url.searchParams.get("path");
    if (!q) return json({ error: "path is required" }, 400);
    try {
      return json({ changes: await projectChanges(resolve(q)) });
    } catch (e) {
      return json({ error: (e as Error).message }, 400);
    }
  }
  if (path === "/api/git/revert") {
    // the Changes view's selected files: [{file, from?}], at most a few thousand
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const body = (await parsedBody().catch(() => ({}))) as { path?: unknown; file?: unknown; from?: unknown; files?: unknown };
    if (typeof body.path !== "string" || !body.path) return json({ error: "path is required" }, 400);
    const many = revertList(body.files);
    if (body.files !== undefined && !many) return json({ error: appSent("files", "a list of {file, from?}") }, 400);
    if (body.file !== undefined && (typeof body.file !== "string" || !body.file)) return json({ error: appSent("file", "a path") }, 400);
    if (body.from !== undefined && typeof body.from !== "string") return json({ error: appSent("from", "a path") }, 400);
    if (agentRunning(body.path)) return json({ error: "An assistant is working on the project: stop it first" }, 409);
    if (scanning) return json({ error: "A project is opening: try again when it's open" }, 409);
    try {
      // one file (the Changes view), else the whole project folder
      const r = many ? await revertFiles(resolve(body.path), many) : typeof body.file === "string" ? await revertFile(resolve(body.path), body.file, (body.from as string | undefined) || undefined) : await revertProject(resolve(body.path));
      log(`git revert: ${body.path}${many ? ` ${many.length} files` : typeof body.file === "string" ? ` ${body.file}` : ""}: ${r.reverted} change(s), backup ${r.backup ?? "none"}`);
      return json(r);
    } catch (e) {
      return json({ error: (e as Error).message }, 400);
    }
  }

  // Run this branch: the compared commit in a clone of the app's own (POST {path, sha} → BranchRun),
  // and that clone stopped and removed (POST {dir})
  // a closed comparison's exported commits deleted (POST {shas})
  if (path === "/api/git/trees/remove") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const body = (await parsedBody().catch(() => ({}))) as { shas?: unknown };
    if (!Array.isArray(body.shas) || !body.shas.every((x) => typeof x === "string")) return json({ error: "shas is required" }, 400);
    const removed = removeTrees(body.shas as string[], treesDir);
    if (removed.length) log(`trees removed: ${removed.map((x) => x.slice(0, 8)).join(", ")}`);
    return json({ removed });
  }
  if (path === "/api/git/run-branch" || path === "/api/git/run-branch/remove") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const body = (await parsedBody().catch(() => ({}))) as { path?: unknown; sha?: unknown; dir?: unknown };
    try {
      if (path.endsWith("/remove")) {
        if (typeof body.dir !== "string" || !body.dir) return json({ error: "dir is required" }, 400);
        const r = await removeBranchRun(body.dir, branchRunsDir);
        return json(r, "error" in r ? 400 : 200);
      }
      if (typeof body.path !== "string" || !body.path || typeof body.sha !== "string") return json({ error: "path and sha are required" }, 400);
      const r = await prepareBranchRun(resolve(body.path), body.sha, branchRunsDir);
      policy.branch(r.dir, body.path);
      log(`run branch: ${body.sha.slice(0, 12)} of ${body.path} in ${r.dir}`);
      return json(r);
    } catch (e) {
      return json({ error: (e as Error).message }, 400);
    }
  }

  // git, for diff scans: the repo a folder is in and its branches; open pull / merge requests (network)
  // Fetch / Update project (git fetch --prune; pull --ff-only of the checked-out branch)
  if (path === "/api/git/fetch" || path === "/api/git/pull") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const body = (await parsedBody().catch(() => ({}))) as { path?: unknown };
    if (typeof body.path !== "string" || !body.path) return json({ error: "path is required" }, 400);
    log(`git ${path.endsWith("fetch") ? "fetch" : "pull"}: ${body.path}`);
    return json(path.endsWith("fetch") ? await gitFetch(resolve(body.path)) : await gitPull(resolve(body.path)));
  }
  // writing to a pull / merge request's review through gh / glab (scanner/src/reviewWrite.ts)
  if (path.startsWith("/api/git/review/")) {
    let body: unknown;
    if (req.method === "POST") {
      const text = await readCapped(req, REVIEW_BODY_MAX);
      if (text === null) return json({ error: "Request body too large" }, 413);
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    const r = await gitReviewRequest(path.slice("/api/git/review/".length), req.method, req.headers.get("content-type") ?? "", body).catch((e: Error) => ({ status: 500, body: { error: String(e?.message ?? e).slice(0, 200) } }));
    if (req.method === "POST") log(`git review ${path.slice("/api/git/review/".length)}: ${r.status}`);
    return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  }
  // a plugin's Create branch (a new branch at HEAD, switched to), its ticket link and a remote's Provider setting (scanner/src/gitBranch.ts)
  if (path.startsWith("/api/git/") && GIT_BRANCH_ROUTES.has(path.slice("/api/git".length))) {
    let body: unknown;
    if (req.method === "POST") {
      const text = await readCapped(req, gitBranchBodyMax(path.slice("/api/git".length)));
      if (text === null) return Response.json({ error: "Request body too large" }, { status: 413, headers: { "Cache-Control": "no-store" } });
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    const r = await gitBranchRequest(path.slice("/api/git".length), req.method, req.headers.get("content-type") ?? "", body, threadsCtx);
    if (path === "/api/git/worktree" && r.status === 200) policy.inherit((r.body as { dir: string }).dir, (body as { path: string }).path);
    if (req.method === "POST") log(`git ${path}: ${r.status}`);
    return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  }
  // the Git panel's writes (scanner/src/gitWrite.ts: switch-check, branch-at, switch; F11) and init (the menu bar's Git → Initialize, OF2): the router both servers share
  if (path.startsWith("/api/git/") && GIT_WRITE_ROUTES.has(path.slice("/api/git".length))) {
    let body: unknown;
    if (req.method === "POST") {
      const text = await readCapped(req, GIT_WRITE_BODY_MAX);
      if (text === null) return Response.json({ error: "Request body too large" }, { status: 413, headers: { "Cache-Control": "no-store" } });
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    const sub = path.slice("/api/git".length);
    const r = (await gitWriteRequest(sub, req.method, req.headers.get("content-type") ?? "", body, url.searchParams, { ...threadsCtx, scanning: () => !!scanning }).catch((e: Error) => ({ status: 500, body: { error: String(e?.message ?? e).slice(0, 200) } }))) ?? { status: 404, body: { error: "Not found" } };
    if (req.method === "POST") log(`git ${sub}: ${r.status}${r.status === 200 ? ` ${JSON.stringify(r.body).slice(0, 160)}` : ""}`);
    return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  }
  // the Changes panel's Commit dialog (scanner/src/gitCommit.ts: commit, push, commit-message): the router both servers share
  if (path.startsWith("/api/git/") && GIT_COMMIT_ROUTES.has(path.slice("/api/git".length))) {
    let body: unknown;
    if (req.method === "POST") {
      const text = await readCapped(req, GIT_COMMIT_BODY_MAX);
      if (text === null) return Response.json({ error: "Request body too large" }, { status: 413, headers: { "Cache-Control": "no-store" } });
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    const sub = path.slice("/api/git".length);
    const r = (await gitCommitRequest(sub, req.method, req.headers.get("content-type") ?? "", body, { ...threadsCtx, scanning: () => !!scanning }).catch((e: Error) => ({ status: 500, body: { error: String(e?.message ?? e).slice(0, 200) } }))) ?? { status: 404, body: { error: "Not found" } };
    log(`git ${sub}: ${r.status}${r.status === 200 && sub !== "/commit-message" ? ` ${JSON.stringify(r.body).slice(0, 160)}` : ""}`);
    return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  }
  // the Git panel (scanner/src/gitLog.ts: refs, log, commit, resolve, locate, branch flow): the router both servers share
  if (path.startsWith("/api/git/")) {
    const r = await gitLogRequest(path.slice("/api/git".length), req.method, url.searchParams);
    if (r) return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  }
  // the Changes view: the working tree against HEAD or the base branch (read only)
  if (path === "/api/git/status") {
    const q = url.searchParams.get("path");
    if (!q) return json({ error: "path is required" }, 400);
    return json(await gitStatus(resolve(q), url.searchParams.get("against") === "base" ? "base" : "head"));
  }
  if (path === "/api/git" || path === "/api/git/requests" || path === "/api/git/tools" || path === "/api/git/source" || path === "/api/git/review") {
    const q = url.searchParams.get("path");
    if (!q) return json({ error: "path is required" }, 400);
    // a pull / merge request's line comments (read-only, through gh / glab)
    if (path === "/api/git/review") {
      const provider = url.searchParams.get("provider") === "gitlab" ? "gitlab" : "github";
      return json(await gitReviewThreads(resolve(q), provider, Number(url.searchParams.get("number")), url.searchParams.get("url") ?? undefined));
    }
    if (path === "/api/git/source") {
      const r = await gitSource(resolve(q), url.searchParams.get("sha") ?? "", url.searchParams.get("file") ?? "");
      return json(r, "error" in r ? 400 : 200);
    }
    if (path === "/api/git") return json(await gitOverview(resolve(q)));
    if (path === "/api/git/tools") {
      if (url.searchParams.get("refresh")) refreshTools();
      return json(await gitTools(resolve(q)));
    }
    return json(await gitRequests(resolve(q), (url.searchParams.get("source") ?? "auto") as Parameters<typeof gitRequests>[1]));
  }

  // the desktop app's own updates (scanner/src/appUpdate.ts). Same as the Vite plugin, which has none.
  if (path === "/api/app-update" || path.startsWith("/api/app-update/")) {
    const r = await appUpdateRequest(updater, path.slice("/api/app-update/".length), req.method, req.headers.get("content-type") ?? "");
    return json(r.body, r.status);
  }

  // what listens on a port, and ending it (the Scripts console's "free the port"). Same as the Vite plugin.
  if (path === "/api/ports") {
    const r = await portListeners(Number(url.searchParams.get("port")));
    return json("error" in r ? r : { listeners: r }, "error" in r ? 400 : 200);
  }
  if (path === "/api/ports/free") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    let body: { port?: unknown; pids?: unknown };
    try {
      body = await parsedBody();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    const pids = Array.isArray(body.pids) ? body.pids.filter((p): p is number => Number.isInteger(p)) : [];
    const r = await freePort(Number(body.port), pids);
    return json(r, "error" in r ? 400 : 200);
  }

  // live preview: a proxy for the app's dev server that adds the preview script to its pages. Same as the Vite plugin.
  if (path === "/api/preview") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    let body: { target?: unknown; path?: unknown; connect?: unknown; check?: unknown };
    try {
      body = await parsedBody();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    if (typeof body.target !== "string" || typeof body.path !== "string") return json({ error: "target and path are required" }, 400);
    const connect = typeof body.connect === "string" ? body.connect : undefined;
    // `check`: where the address leads and whether a server answers there (the address editor), no proxy started
    if (body.check === true) return json(await checkTarget(body.target, connect));
    const r = await startPreview(body.target, resolve(body.path), req.headers.get("origin") ?? url.origin, connect);
    return json(r, "error" in r ? 400 : 200);
  }

  // saved logins for the live preview's pages (scanner/src/previewLogins.ts). Same as the Vite plugin.
  if (path === "/api/preview-logins") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const r = await previewLoginsApi(previewLogins, await parsedBody().catch(() => undefined));
    return json(r.body, r.status);
  }

  // the Terminal tab's shells (scanner/src/terminal.ts). Same as the Vite plugin.
  if (path === "/api/terminal/events") {
    if (req.method !== "GET") return json({ error: "GET only" }, 405);
    const enc = new TextEncoder();
    let stop: (() => void) | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;
    const end = () => {
      clearInterval(ping);
      stop?.();
      stop = undefined;
    };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (e: object) => {
          try {
            controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
          } catch {
            end();
          }
        };
        stop = followTerminals(send);
        ping = setInterval(() => send({ type: "ping" }), 25_000);
      },
      cancel: end,
    });
    req.signal.addEventListener("abort", end);
    return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
  }
  if (path.startsWith("/api/terminal/")) {
    const op = path.slice("/api/terminal/".length);
    const r = await terminalRequest(op, req.method, req.headers.get("content-type") ?? "", () => parsedBody());
    // (never what's typed: only that a shell opened or closed)
    if (op === "open" || op === "close") log(`terminal ${op}: ${r.status}`);
    return json(r.body, r.status);
  }

  // package.json scripts: list, run by name, stop, follow the output (NDJSON). Same as the Vite plugin.
  if (path === "/api/scripts/running") return json({ runs: listRuns().filter((r) => r.status === "running") });
  if (path === "/api/scripts") {
    const q = url.searchParams.get("path");
    if (!q) return json({ error: "path is required" }, 400);
    const info = listScripts(resolve(q));
    return json({ ...info, runs: "error" in info ? [] : listRuns(info.dir) }, "error" in info ? 404 : 200);
  }
  if (path === "/api/scripts/run" || path === "/api/scripts/stop" || path === "/api/scripts/dismiss") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    let body: { path?: unknown; script?: unknown; id?: unknown; debug?: unknown };
    try {
      body = await parsedBody();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    if (path === "/api/scripts/dismiss") {
      const d = typeof body.id === "string" ? dismissRun(body.id) : { error: "id is required" };
      return json(d, "error" in d ? 400 : 200);
    }
    const r =
      path === "/api/scripts/run"
        ? typeof body.path === "string" && typeof body.script === "string"
          ? await runScript(resolve(body.path), body.script, { debug: body.debug === true })
          : { error: "path and script are required" }
        : typeof body.id === "string"
          ? stopRun(body.id)
          : { error: "id is required" };
    if (!("error" in r)) log(`script ${path.endsWith("run") ? "run" : "stop"}: ${r.script} in ${r.dir}`);
    return json(r, "error" in r ? 400 : 200);
  }
  // A project's changes a scan would read differently (scanner/src/watch.ts), as NDJSON: the viewer
  // re-reads it quietly; and every file written (`disk`), for what's open. Same route as the Vite plugin.
  if (path === "/api/watch") {
    const q = url.searchParams.get("path");
    if (!q || !existsSync(resolve(q))) return json({ error: `Path not found: ${q ?? "(empty)"}` }, 400);
    const root = resolve(q);
    const enc = new TextEncoder();
    let stop: (() => void) | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;
    const end = () => {
      clearInterval(ping);
      stop?.();
      stop = undefined;
    };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (e: object) => {
          try {
            controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
          } catch {
            end();
          }
        };
        try {
          stop = followProject(root, (files) => send({ type: "changed", files }), { onDisk: (files) => send({ type: "disk", files }), onError: (e) => log(`watch: ${e.message}`) });
        } catch (e) {
          send({ type: "error", message: (e as Error).message });
          controller.close();
          return;
        }
        log(`watch: ${root}`);
        send({ type: "watching", path: root });
        ping = setInterval(() => send({ type: "ping" }), 25_000);
      },
      cancel: end,
    });
    req.signal.addEventListener("abort", end);
    return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
  }
  // The live preview's debugger (scanner/src/debugger): commands, and its events as NDJSON
  if (path === "/api/debug") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const r = await debugRequest(await parsedBody().catch(() => null));
    return json(r.body, r.status);
  }
  if (path === "/api/debug/events") {
    const enc = new TextEncoder();
    let stop: (() => void) | null = null;
    let ping: ReturnType<typeof setInterval> | null = null;
    const end = () => {
      stop?.();
      stop = null;
      if (ping) clearInterval(ping);
    };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (e: unknown) => {
          try {
            controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
          } catch {
            end();
          }
        };
        stop = followDebug(send);
        ping = setInterval(() => send({ type: "ping" }), 25_000);
      },
      cancel: end,
    });
    req.signal.addEventListener("abort", end);
    return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
  }
  if (path === "/api/scripts/log") {
    const id = url.searchParams.get("id") ?? "";
    const from = Number(url.searchParams.get("from") ?? 0) || 0;
    const enc = new TextEncoder();
    let stop: (() => void) | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (e: RunEvent) => {
          try {
            controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
            if (e.type === "exit") controller.close();
          } catch {
            stop?.();
          }
        };
        stop = followRun(id, from, send);
        if (!stop) {
          controller.enqueue(enc.encode(JSON.stringify({ type: "missing" }) + "\n"));
          controller.close();
        }
      },
      cancel() {
        stop?.();
      },
    });
    req.signal.addEventListener("abort", () => stop?.());
    return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
  }

  // Contracts (scanner/src/contracts.ts): the .contracts folders, checked; the same handler as the Vite plugin
  if (path === "/api/contracts" || path.startsWith("/api/contracts/")) {
    const sub = path.slice("/api/contracts".length);
    const type = req.headers.get("content-type") ?? "";
    const gate = contractsGate(sub, req.method, type);
    if (gate) return json(gate.body, gate.status);
    let body: unknown;
    if (req.method === "POST") {
      const text = await readCapped(req, contractsBodyMax(sub));
      if (text === null) return json({ error: "Request body too large" }, 413);
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    const r = await contractsRequest(sub, req.method, url.searchParams, type, body, { knownRoot: (d) => isProjectOrThread(listIndex(), threadsCtx, d) }).catch((e: Error) => ({ status: 500, body: { error: String(e?.message ?? e).slice(0, 200) } }));
    return json(r.body, r.status);
  }

  // Tests (scanner/src/tests.ts): detection, discovery, runs; the same handler as the Vite plugin
  if (path === "/api/tests" || path.startsWith("/api/tests/")) {
    const ctx = { knownRoot: (d: string) => isProjectOrThread(listIndex(), threadsCtx, d), dataDir: dirname(snapshotsDir) };
    if (path === "/api/tests/watch") {
      // watch mode's change stream (spec test-watch F1): the same gates and lines as the Vite plugin
      const enc = new TextEncoder();
      const early: Uint8Array[] = [];
      let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
      let w: ReturnType<typeof testsWatchStream> | undefined;
      const send = (e: object) => {
        const bytes = enc.encode(JSON.stringify(e) + "\n");
        if (!controller) return void early.push(bytes);
        try {
          controller.enqueue(bytes);
        } catch {
          if (w && !("status" in w)) w.stop();
        }
      };
      w = testsWatchStream(req.method, url.searchParams, ctx.knownRoot, send);
      if ("status" in w) return json(w.body, w.status);
      const started = w;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
          for (const b of early.splice(0)) c.enqueue(b);
          if (started.ended) c.close();
        },
        cancel: started.stop,
      });
      req.signal.addEventListener("abort", started.stop);
      return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
    }
    if (path === "/api/tests/events") {
      if (req.method !== "GET") return json({ error: "GET only" }, 405);
      const at = testsEvents(url.searchParams, ctx);
      const enc = new TextEncoder();
      let stop: (() => void) | null = null;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const missing = () => {
            controller.enqueue(enc.encode(JSON.stringify({ type: "missing" }) + "\n"));
            controller.close();
          };
          if ("missing" in at) return missing();
          let closed = false;
          stop = followTestRun(at.id, at.from, (e) => {
            if (closed) return;
            try {
              controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
              if (e.type === "exit") {
                closed = true;
                controller.close();
              }
            } catch {
              stop?.();
            }
          });
          if (!stop) missing();
        },
        cancel() {
          stop?.();
        },
      });
      req.signal.addEventListener("abort", () => stop?.());
      return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
    }
    const sub = path.slice("/api/tests".length);
    // 404 / 405 / 415 before the body is read (A15 order, code review S11)
    const gate = testsGate(sub, req.method, req.headers.get("content-type") ?? "");
    if (gate) return json(gate.body, gate.status);
    let body: unknown;
    if (req.method === "POST") {
      const text = await readCapped(req, TESTS_BODY_MAX);
      if (text === null) return json({ error: "Request body too large" }, 413);
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    // an exception answers 500 with its message, as the Vite plugin's guarded() does (A15)
    const r = await testsRequest(sub, req.method, url.searchParams, req.headers.get("content-type") ?? "", body, ctx).catch((e: Error) => ({ status: 500, body: { error: String(e?.message ?? e).slice(0, 200) } }));
    return json(r.body, r.status);
  }

  // an image or file sent with a message, shown again in the conversation (agentAttachments.ts)
  if (path === "/api/agent/attachment") {
    if (req.method !== "GET") return json({ error: "GET only" }, 405);
    const f = attachmentFile(agentAttachmentsDir, url.searchParams.get("id") ?? "");
    if (!f) return json({ error: "No such attachment" }, 404);
    return new Response(Bun.file(f.path), { headers: { ...ATTACHMENT_HEADERS, "Content-Type": f.type } });
  }

  if (path === "/api/agent/models") {
    if (req.method !== "GET") return json({ error: "GET only" }, 405);
    const r = await engineModels(url.searchParams.get("engine"));
    return json(r.body, r.status);
  }

  // Claude Code on the open project (scanner/src/agent.ts): status, a session turn as NDJSON
  // AgentEvents, answers to its permission questions, stop. Same routes as the Vite plugin.
  if (path === "/api/agent") {
    if (req.method === "GET") {
      return json(await agentStatusFor(url.searchParams));
    }
    if (req.method !== "POST") return json({ error: "GET or POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const sent: unknown = await parsedBody().catch(() => null);
    const parsed = parseAgentRequest(sent);
    if ("error" in parsed) return json(parsed, 400);
    if (!existsSync(resolve(parsed.path))) return json({ error: `Path not found: ${parsed.path}` }, 400);
    const turn = resolveTurn({ ...parsed, path: resolve(parsed.path) }, threadsCtx);
    if ("error" in turn) return json({ error: turn.error }, turn.status);
    // the open snapshot follows the edits: read again (never while a project is opening)
    const correlation = randomBytes(8).toString("hex");
    const refresh = async (snapshot: string, types: boolean, rootDir: string) => {
      if (scanning) throw new Error("A project is opening: the diagram catches up after it");
      return refreshApart(snapshotsDir, snapshot, { types, rootDir, onWarn: (m) => log(`warn: ${m}`) });
    };
    return turnResponse(req, (sink) =>
      streamTurn({
        id: turnIdOf(sent),
        root: parsed.path,
        thread: parsed.thread,
        sink,
        run: (emit, signal) =>
          runAgent({ ...parsed, path: resolve(parsed.path) }, (e) => {
            if (e.type !== "delta") log(`agent ${correlation} ${e.type}`);
            emit(e);
          }, { signal, onLog: () => {}, refresh, snapshotsDir, threads: threadsCtx, attachmentsDir: agentAttachmentsDir }),
      }),
    )!;
  }
  // what the user may write next, a moment after an answer (scanner/src/suggestion.ts)
  if (path === "/api/agent/suggestion") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const b = (await parsedBody().catch(() => ({}))) as { path?: unknown; thread?: unknown } | null;
    if (typeof b?.path !== "string" || !b.path) return json({ error: "path is required" }, 400);
    return json({ text: await suggestionFor({ path: b.path, ...(typeof b.thread === "string" ? { thread: b.thread } : {}) }, threadsCtx) });
  }
  // a reloaded page takes its running turn back (scanner/src/heldTurns.ts)
  if (path === "/api/agent/attach") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const b = (await parsedBody().catch(() => ({}))) as { turn?: unknown; after?: unknown } | null;
    return turnResponse(req, (sink) => attachTurn(b?.turn, b?.after, sink)) ?? json({ error: "No such turn is running" }, 404);
  }
  // The Claude panel's conversations, kept with the project: read on open, saved as they change
  if (path === "/api/agent/history") {
    if (req.method === "GET") {
      const q = url.searchParams.get("path");
      if (!q) return json({ error: "path is required" }, 400);
      const h = historyTarget(threadsCtx, resolve(q), url.searchParams.get("thread"));
      return json(readHistory(agentHistoryDir, h.root, h.thread));
    }
    if (req.method !== "PUT") return json({ error: "GET or PUT only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const body = (await parsedBody().catch(() => null)) as { path?: unknown; history?: unknown; thread?: unknown } | null;
    if (typeof body?.path !== "string" || !body.path) return json({ error: "path is required" }, 400);
    const history = parseHistory(body.history);
    if ("error" in history) return json(history, 400);
    try {
      const h = historyTarget(threadsCtx, resolve(body.path), typeof body.thread === "string" ? body.thread : undefined);
      writeHistory(agentHistoryDir, h.root, history, h.thread);
      return json({ ok: true });
    } catch (e) {
      return json({ error: (e as Error).message }, 413);
    }
  }
  // Claude threads (scanner/src/threads.ts): list, create, finish. Same routes as the Vite plugin.
  if (path === "/api/threads" || path.startsWith("/api/threads/")) {
    let body: unknown;
    if (req.method === "POST") {
      const text = await readCapped(req, THREADS_BODY_MAX);
      if (text === null) return json({ error: "Request body too large" }, 413);
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    const r = await threadsRequest(path.slice("/api/threads".length), req.method, url.searchParams, req.headers.get("content-type") ?? "", body, threadsCtx);
    if (req.method === "POST") log(`threads ${path}: ${r.status}`);
    return json(r.body, r.status);
  }
  // Plugins (scanner/src/plugins.ts): the list and a code plugin's text. Same routes as the Vite plugin.
  if (path === "/api/plugins" || path.startsWith("/api/plugins/")) {
    let body: unknown;
    if (req.method === "POST") {
      // capped before parsing (A15)
      const text = await readCapped(req, pluginsBodyMax(path.slice("/api/plugins".length)));
      if (text === null) return Response.json({ error: "Request body too large" }, { status: 413, headers: { "Cache-Control": "no-store" } });
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    const r = await pluginsApi(path.slice("/api/plugins".length), req.method, url.searchParams, pluginsCtx, req.headers.get("content-type") ?? "", body, req.headers.get("range") ?? undefined);
    // a ticket's file that didn't come: the site and the reason (never the link's query, which can be signed)
    if (path === "/api/plugins/media" && (!r.stream || r.stream.status >= 400)) {
      let site = "?";
      try {
        site = new URL(url.searchParams.get("url") ?? "").hostname;
      } catch {
        /* not a link */
      }
      const why = r.stream ? `the site answered ${r.stream.status}` : `${r.status} ${typeof (r.body as { error?: unknown })?.error === "string" ? (r.body as { error: string }).error : ""}`;
      log(`plugins /media ${url.searchParams.get("id") ?? "?"} ${site}: ${why}`);
    }
    // a ticket's picture, video or recording: streamed; it stops when the page stops reading
    if (r.stream) {
      const m = r.stream;
      const it = m.body[Symbol.asyncIterator]();
      const stream = new ReadableStream<Uint8Array>({
        async pull(c) {
          try {
            const n = await it.next();
            if (n.done) c.close();
            else c.enqueue(n.value);
          } catch {
            c.error(new Error("The connection broke"));
          }
        },
        cancel: () => m.cancel(),
      });
      return new Response(stream, { status: m.status, headers: { ...m.headers, "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" } });
    }
    // a failed plugin request keeps its reason (host + socket error, never headers or secrets) for the log users send
    if (req.method === "POST") log(`plugins ${path}: ${r.status}${r.status >= 500 && typeof (r.body as { error?: unknown })?.error === "string" ? ` ${(r.body as { error: string }).error}` : ""}`);
    return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  }
  // The agents and skills Claude Code reads for a project (scanner/src/agentLibrary.ts): list, save, delete
  if (path === "/api/agent/library" || path.startsWith("/api/agent/library/")) {
    const body = req.method === "POST" ? await parsedBody().catch(() => undefined) : undefined;
    const r = libraryRequest(path.slice("/api/agent/library".length), req.method, url.searchParams, req.headers.get("content-type") ?? "", body, { running: libraryBusy(body) });
    return json(r.body, r.status);
  }
  // The assistants' MCP servers, in their own files (scanner/src/mcp/servers.ts): list, save, use, check
  if (path === "/api/mcp" || path.startsWith("/api/mcp/")) {
    let body: unknown;
    if (req.method === "POST") {
      const text = await readCapped(req, MCP_BODY_MAX);
      if (text === null) return json({ error: "Request body too large" }, 413);
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    const r = await mcpRequest(path.slice("/api/mcp".length), req.method, url.searchParams, req.headers.get("content-type") ?? "", body);
    return json(r.body, r.status);
  }
  // The project's backends in other repositories (scanner/src/backends.ts): list, check a folder, save, read one
  if (path === "/api/backends" || path.startsWith("/api/backends/")) {
    let body: unknown;
    if (req.method === "POST") {
      const text = await readCapped(req, BACKENDS_BODY_MAX);
      if (text === null) return json({ error: "Request body too large" }, 413);
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    const r = await backendsRequest(path.slice("/api/backends".length), req.method, url.searchParams, req.headers.get("content-type") ?? "", body, {
      roots: () => [...new Set(listIndex().flatMap((e) => ("rootDir" in e && typeof e.rootDir === "string" ? [e.rootDir] : [])))],
      knownRoot: (d) => isIndexedRoot(listIndex(), d),
      read: (d) => snapshotApart(d, { types: false, mergeSingleExport: false, onWarn: (m) => log(`warn: ${m}`) }),
    });
    return json(r.body, r.status);
  }
  // Loop graphs saved in the project (scanner/src/agentLoops.ts): list, save, delete; bodies capped (413)
  if (path === "/api/agent/loops" || path.startsWith("/api/agent/loops/")) {
    let body: unknown;
    if (req.method === "POST") {
      const text = await readCapped(req, LOOPS_BODY_MAX);
      if (text === null) return json({ error: "Request body too large" }, 413);
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    const r = loopsRequest(path.slice("/api/agent/loops".length), req.method, url.searchParams, req.headers.get("content-type") ?? "", body, { knownRoot: (d) => isIndexedRoot(listIndex(), d) });
    return json(r.body, r.status);
  }
  // Colours for a theme, asked of an assistant (scanner/src/themeDraft.ts): of no project, nothing is saved
  if (path === "/api/themes/draft") {
    let body: unknown;
    if (req.method === "POST") {
      const text = await readCapped(req, THEME_BODY_MAX);
      if (text === null) return json({ error: "Request body too large" }, 413);
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    const r = await themeDraftRequest(req.method, req.headers.get("content-type") ?? "", body, req.signal);
    return json(r.body, r.status);
  }
  // Custom panels (scanner/src/panels.ts): listed, saved, deleted, and one asked of an assistant
  if (path === "/api/panels" || path.startsWith("/api/panels/")) {
    let body: unknown;
    if (req.method === "POST") {
      const text = await readCapped(req, PANELS_BODY_MAX);
      if (text === null) return json({ error: "Request body too large" }, 413);
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    const r = await panelsRequest(path.slice("/api/panels".length), req.method, url.searchParams, req.headers.get("content-type") ?? "", body, { knownRoot: (d) => isIndexedRoot(listIndex(), d), pluginSources: () => pluginSourcesOf(pluginsDir, builtinPluginsDir) }, req.signal);
    return json(r.body, r.status);
  }
  // A flow drawn or changed by an assistant for the flow editor (scanner/src/flowDraft.ts): nothing is saved
  if (path === "/api/agent/flow-draft") {
    const text = req.method === "POST" ? await readCapped(req, FLOW_DRAFT_BODY_MAX) : "";
    if (text === null) return json({ error: "Request body too large" }, 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    const r = await flowDraftRequest(req.method, req.headers.get("content-type") ?? "", body, { knownRoot: (d) => isIndexedRoot(listIndex(), d) }, req.signal);
    return json(r.body, r.status);
  }
  // What a flow's file events find in a commit or a push, and what their place holds now (scanner/src/flowFiles.ts)
  if (path.startsWith("/api/agent/flow-files/")) {
    const text = req.method === "POST" ? await readCapped(req, FLOW_FILES_BODY_MAX) : "";
    if (text === null) return json({ error: "Request body too large" }, 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    const r = await flowFilesRequest(path.slice("/api/agent/flow-files".length), req.method, req.headers.get("content-type") ?? "", body, { knownRoot: (d) => isIndexedRoot(listIndex(), d) });
    return json(r.body, r.status);
  }
  // Discard: the files Claude changed in a conversation put back as they were (its baseline, in this server's memory)
  if (path === "/api/agent/discard") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const body = (await parsedBody().catch(() => ({}))) as { path?: unknown; baseline?: unknown; files?: unknown; snapshot?: unknown };
    if (typeof body.path !== "string" || typeof body.baseline !== "string") return json({ error: "path and baseline are required" }, 400);
    const files = parseDiscardFiles(body.files);
    if (files && "error" in files) return json(files, 400);
    const snapshot = parseDiscardSnapshot(body.snapshot);
    if (snapshot && typeof snapshot === "object") return json(snapshot, 400);
    if (agentRunning(body.path)) return json({ error: "An assistant is still working: stop it first" }, 409);
    if (scanning) return json({ error: "A project is opening: try again when it's open" }, 409);
    const baseline = getBaseline(body.baseline, resolve(body.path));
    if (!baseline) return json({ error: "That conversation's starting point is gone (the app restarted): nothing to discard against" }, 404);
    // the re-read is a scan of its own: none starts meanwhile (as the Vite server refuses one)
    const job: ScanJob = { abort: new AbortController() };
    scanning = job;
    try {
      const r = await discardAndRefresh(baseline, files, { snapshotsDir, snapshot, refresh: (f, rootDir) => refreshApart(snapshotsDir, f, { types: true, rootDir, onWarn: (m) => log(`warn: ${m}`) }), onWarn: () => log("agent discard warning") });
      log("agent discarded files " + r.restored.length);
      return json(r);
    } catch (e) {
      return json({ error: (e as Error).message }, 400);
    } finally {
      if (scanning === job) scanning = undefined;
    }
  }
  // The user's own edits while Claude's changes are on screen: the open snapshot read again, with Claude's changes on it
  if (path === "/api/agent/refresh") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const body = (await parsedBody().catch(() => ({}))) as { path?: unknown; baseline?: unknown; snapshot?: unknown };
    if (typeof body.path !== "string" || typeof body.baseline !== "string") return json({ error: "path and baseline are required" }, 400);
    const snapshot = parseDiscardSnapshot(body.snapshot);
    if (!snapshot || typeof snapshot === "object") return json(snapshot ?? { error: "snapshot is required" }, 400);
    // (only Main's turns send refreshes: another thread's don't stand in the way)
    if (threadRunning(body.path, "main")) return json({ error: "An assistant is working: its own refreshes follow the project" }, 409);
    if (scanning) return json({ error: "A project is opening: try again when it's open" }, 409);
    const baseline = getBaseline(body.baseline, resolve(body.path));
    if (!baseline) return json({ error: "That conversation's starting point is gone (the app restarted)" }, 404);
    const job: ScanJob = { abort: new AbortController() };
    scanning = job;
    try {
      return json(await refreshWithDiff(baseline, { snapshotsDir, snapshot, refresh: (f, rootDir) => refreshApart(snapshotsDir, f, { types: true, rootDir, onWarn: (m) => log(`warn: ${m}`) }) }));
    } catch (e) {
      return json({ error: (e as Error).message }, 400);
    } finally {
      if (scanning === job) scanning = undefined;
    }
  }
  if (path === "/api/agent/permission" || path === "/api/agent/stop") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    const body = (await parsedBody().catch(() => ({}))) as { id?: unknown; allow?: unknown; message?: unknown; always?: unknown; path?: unknown; thread?: unknown };
    if (path === "/api/agent/stop") return json({ stopped: stopAgent(typeof body.path === "string" ? { path: body.path, thread: typeof body.thread === "string" ? body.thread : undefined } : undefined, threadsCtx) });
    if (typeof body.id !== "string" || typeof body.allow !== "boolean") return json({ error: "id and allow are required" }, 400);
    return answerPermission(body.id, body.allow, typeof body.message === "string" ? body.message : undefined, body.always === true) ? json({ ok: true }) : json({ error: "No such question is waiting" }, 404);
  }

  // Clone a repository from the user's GitHub / GitLab logins (G2, scanner/src/clone.ts; same routes in the Vite plugin)
  if (path === "/api/clone/repos" || path === "/api/clone/check") {
    const r = path === "/api/clone/repos" ? await cloneReposRequest(req.method, url.searchParams) : cloneCheck(url.searchParams);
    return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  }
  if (path === "/api/clone") {
    let body: unknown;
    if (req.method === "POST") {
      const text = await readCapped(req, CLONE_BODY_MAX);
      if (text === null) return json({ error: "Request body too large" }, 413);
      try {
        body = JSON.parse(text);
      } catch {
        return json({ error: "Invalid JSON body" }, 400);
      }
    }
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const enc = new TextEncoder();
    const queued: CloneEvent[] = [];
    const send = (e: CloneEvent) => {
      if (e.type !== "progress") log("clone event " + e.type);
      if (!controller) return void queued.push(e);
      try {
        controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
      } catch {
        controller = undefined; // the page went away
      }
    };
    const started = startClone(req.method, req.headers.get("content-type") ?? "", body, send);
    if ("status" in started) return Response.json(started.body, { status: started.status, headers: { "Cache-Control": "no-store" } });
    req.signal.addEventListener("abort", () => started.job.cancel());
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
        for (const e of queued.splice(0)) c.enqueue(enc.encode(JSON.stringify(e) + "\n"));
        void started.job.done.finally(() => {
          try {
            controller?.close();
          } catch {
            /* already closed */
          }
        });
      },
      cancel() {
        controller = undefined;
        started.job.cancel();
      },
    });
    return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
  }

  if (path === "/api/fs") {
    const q = url.searchParams.get("path");
    const dir = q ? resolve(q) : homedir();
    try {
      if (!statSync(dir).isDirectory()) return json({ error: `Not a directory: ${dir}` }, 400);
      return json(listDir(dir));
    } catch (e) {
      return json({ error: (e as Error).message }, 404);
    }
  }

  if (path === "/api/scan") {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: NOT_JSON }, 415);
    if (scanning) return json({ error: "A project is already opening: cancel it first" }, 409);
    let body: { path?: string; types?: boolean; merge?: boolean; diff?: unknown; latest?: unknown };
    let diff: ReturnType<typeof parseDiffRequest>;
    try {
      body = await parsedBody();
      diff = parseDiffRequest(body.diff);
    } catch (e) {
      return json({ error: e instanceof SyntaxError ? "Invalid JSON body" : (e as Error).message }, 400);
    }
    const target = body.path ? resolve(body.path) : "";
    if (!target || !existsSync(target)) return json({ error: `Path not found: ${target || "(empty)"}` }, 400);
    // a branch to read: one git allows, else refused (never quietly the working tree instead)
    if (typeof body.latest === "string" && !isBranchName(body.latest.replace(/^origin\//, ""))) return json({ error: `Not a branch name: ${body.latest}` }, 400);
    const job: ScanJob = { abort: new AbortController() };
    scanning = job;
    // NDJSON stream of ScanEvents: progress, the structure result, then types in the background.
    // Cancelling the request (the page's Cancel button, or the page going away) stops the scan.
    req.signal.addEventListener("abort", () => job.abort.abort());
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const enc = new TextEncoder();
    const send = (e: ScanEvent) => {
      if (e.type === "result") job.file = e.file;
      if (e.type !== "progress") log("scan event " + e.type);
      try {
        controller?.enqueue(enc.encode(JSON.stringify(e) + "\n"));
      } catch {
        controller = undefined; // the client went away
      }
    };
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
        void scanApart(
          target,
          {
            outDir: snapshotsDir,
            treesDir,
            types: body.types !== false,
            mergeSingleExport: body.merge !== false,
            diff,
            latest: diff ? false : body.latest === true || (typeof body.latest === "string" ? body.latest : false),
            signal: job.abort.signal,
            onWarn: (m) => log(`warn: ${m}`),
            onProgress: (m) => log(`scan: ${m}`),
          },
          send,
        ).finally(() => {
          scanning = undefined;
          try {
            controller?.close();
          } catch {
            /* already closed */
          }
        });
      },
      cancel() {
        controller = undefined;
        job.abort.abort();
      },
    });
    return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
  }
  return json({ error: "not found" }, 404);
}

// Electron reads the session once from the child pipe, before navigation. Never put it in a URL or child environment.
const desktop = !!process.env.PERVIDERE_CDP_PIPE;
const secret = randomBytes(32).toString("hex");
const standalone = desktop ? undefined : localLogin();
if (desktop) console.log("PERVIDERE_SESSION=" + secret);

const hashScript = (text: string) => "'sha256-" + createHash("sha256").update(text).digest("base64") + "'";
const server = Bun.serve({
  hostname: "127.0.0.1",
  // Scans stream progress, with long quiet stretches (TypeScript loading a big project): no 10s idle cut-off.
  idleTimeout: 0,
  port: Number(values.port),
  async fetch(req) {
    const url = new URL(req.url);
    if (standalone && !standalone(req.headers.get("authorization")))
      return new Response("Local login required", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Pervidere"' } });
    if (url.pathname.startsWith("/api/")) {
      if (desktop && !sessionMatches(secret, req.headers.get("x-pervidere-session"))) return json({ error: "Invalid session" }, 403);
      return api(req, url);
    }
    // the viewer (single-page app): known asset, else index.html
    const file = assets[url.pathname] ?? assets["/index.html"];
    if (file === assets["/index.html"]) console.error(`viewer page served (${url.pathname})`);
    if (!file) return new Response("Viewer not available", { status: 500 });
    if (file !== assets["/index.html"] && file !== assets["/preview-window.html"]) return new Response(Bun.file(file));
    const html = await Bun.file(file).text();
    const boot = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
    const csp = [
      "default-src 'none'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'", "form-action 'none'",
      "script-src 'self' " + hashScript(boot) + " " + hashScript(PLUGIN_BOOT),
      "worker-src 'self' blob:", "style-src 'self' 'unsafe-inline'", "font-src 'self' data:",
      "connect-src 'self' blob: data:", "img-src 'self' data: blob:", "media-src 'self' blob: data:",
      "frame-src 'self' blob: http://localhost:* http://127.0.0.1:*",
    ].join("; ");
    // the desktop app lets the live preview's window open only when this page asks, which it knows by the
    // referrer (previewWindow.cjs): sent to this server alone, no other site gets one
    const referrer = desktop && file === assets["/index.html"] ? "same-origin" : "no-referrer";
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": csp, "X-Content-Type-Options": "nosniff", "Referrer-Policy": referrer } });
  },
});

log(`listening on 127.0.0.1:${server.port}`);
log(`plugins: ${pluginsDir}; built in: ${builtinPluginsDir ?? "none"}`);

// The app asks to quit on stdin before it kills this process (a kill alone would leave the
// package.json scripts running, in their own process groups); a closed stdin means the same.
process.stdin.on("data", (d) => {
  // quitting for an update: the sign-ins go to the new build first (main.cjs waits for the answer, then quits)
  if (String(d).includes("hand-over") && keychainOwner && values.app) {
    const dataDir = dirname(snapshotsDir);
    const staged = join(dataDir, "update", "staged", "Pervidere.app");
    void verifyUpdateBundle(values.app, staged)
      .then(() => handOver([pluginsCtx.secrets, previewLogins], keychainOwner, join(staged, "Contents", "Resources", "pervidere-server"), dataDir))
      .then((n) => log(`update: ${n} sign-in(s) handed to the new version`))
      .catch(() => {
        log("update: publisher or migration check failed");
        console.log("PERVIDERE_UPDATE_REFUSED");
      })
      .finally(() => console.log("PERVIDERE_HANDED_OVER"));
    return;
  }
  // a short grace for the scripts to stop, then they're killed (the app waits 400 ms in all)
  if (String(d).includes("quit")) {
    stopAgent(); // its `claude` process is stopped with it
    closeCodeNav();
    stopAllTerminals();
    void Promise.all([stopAllRuns(150), stopAllTestRuns(150)]).then(() => process.exit(0));
  }
});
process.stdin.on("end", () => {
  stopAgent();
  stopAllTerminals();
  void stopAllRuns(150);
  void stopAllTestRuns(150);
});
console.log(`PERVIDERE_SERVER_URL=http://127.0.0.1:${server.port}`);

/** A library write is refused while Claude works in that project, or reads its `.claude` from a thread (A2). */
function libraryBusy(body: unknown): string | undefined {
  const p = (body as { path?: unknown } | undefined)?.path;
  return typeof p === "string" ? agentRunning(p, { config: true }) : agentRunning();
}

/** A revert request's `files`, checked: [{file, from?}] of strings, or undefined. */
function revertList(v: unknown): { file: string; from?: string }[] | undefined {
  if (!Array.isArray(v) || v.length > 5000) return undefined;
  const out: { file: string; from?: string }[] = [];
  for (const x of v) {
    if (!x || typeof x !== "object") return undefined;
    const { file, from } = x as { file?: unknown; from?: unknown };
    if (typeof file !== "string" || !file || (from !== undefined && typeof from !== "string")) return undefined;
    out.push({ file, ...(from ? { from } : {}) });
  }
  return out;
}
