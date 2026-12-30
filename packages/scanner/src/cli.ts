#!/usr/bin/env bun
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { runScanJob } from "./job.ts";
import { scanDiff } from "./diffScan.ts";
import { parseDiffRequest } from "./gitApi.ts";
import { scan, writeSnapshot } from "./scan.ts";
import { latestTree } from "./latestScan.ts";
import { refreshSnapshot } from "./refresh.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    tsconfig: { type: "string" },
    out: { type: "string", short: "o" },
    include: { type: "string", multiple: true },
    exclude: { type: "string", multiple: true },
    "no-types": { type: "boolean", default: false },
    "no-cache": { type: "boolean", default: false },
    "no-merge": { type: "boolean", default: false },
    base: { type: "string" },
    head: { type: "string" },
    request: { type: "string" },
    "request-info": { type: "string" },
    worktree: { type: "boolean", default: false },
    latest: { type: "boolean", default: false },
    branch: { type: "string" },
    "against-tip": { type: "boolean", default: false },
    "diff-latest": { type: "boolean", default: false },
    workers: { type: "string" },
    stats: { type: "boolean", default: false },
    stdout: { type: "boolean", default: false },
    events: { type: "boolean", default: false },
    refresh: { type: "string" },
    root: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help || (positionals.length === 0 && !values.refresh)) {
  console.log(`Usage: pervidere-scan <dir|entry-file> [options]

Options:
  --tsconfig <path>   tsconfig to use (default: nearest)
  -o, --out <dir>     snapshot output dir (default: the folder the dev server reads:
                      PERVIDERE_SNAPSHOTS, else .explorer/snapshots in this repo; never the project)
  --include <glob>    file globs to scan in dir mode (repeatable)
  --exclude <glob>    extra globs to exclude (repeatable)
  --no-types          skip the tsgo type pass (syntactic types only)
  --no-cache          ignore and don't write the incremental cache
  --no-merge          keep files that declare one exported thing as file + declaration
  --base <ref>        diff mode: compare against this branch / sha (default: the repo's default branch)
  --head <ref>        diff mode: what to compare (default: HEAD); either flag turns diff mode on
  --request-info <j>  diff mode: the request's title / author / url as JSON (shown in the viewer)
  --request <ref>     diff mode: a pull / merge request (refs/pull/N/head, refs/merge-requests/N/head), fetched from origin
  --worktree          diff mode: compare the checkout with its uncommitted changes (untracked files too)
  --latest            scan the newest commit of origin's default branch (fetched; the checkout isn't touched)
  --branch <name>     the same for this branch (origin's, else the local one)
  --against-tip       diff mode: compare with the base's tip instead of the merge-base
  --diff-latest       diff mode: read the base (and --head, a branch) from origin first
  --workers <n>       max parser workers (default: cpus - 1)
  --stats             print phase timings
  --stdout            print the snapshot JSON to stdout instead of writing a file
  --events            write the snapshot and print progress events as NDJSON (for UIs)
  --refresh <file>    read a snapshot's project again into the same file (with --out <dir>; --no-types:
                      structure only; --root <dir>: the project, when the file was replaced meanwhile);
                      prints one JSON line: { file, ms, typed, nodeCount } or { error }`);
  process.exit(positionals.length ? 0 : 1);
}

// --refresh: the dev plugin's live refresh while Claude edits the project (refresh.ts)
if (values.refresh) {
  if (!values.out) {
    console.log(JSON.stringify({ error: "--refresh needs --out <snapshots dir>" }));
    process.exit(1);
  }
  const controller = new AbortController();
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => controller.abort());
  try {
    console.log(JSON.stringify(await refreshSnapshot(resolve(values.out), values.refresh, { types: !values["no-types"], rootDir: values.root, signal: controller.signal })));
    process.exit(0);
  } catch (e) {
    console.log(JSON.stringify({ error: (e as Error).message }));
    process.exit(1);
  }
}

const input = resolve(positionals[0]!);
// as the dev server resolves it (viewer/vite-plugin-snapshots.ts): relative to this repo
const defaultOut = resolve(import.meta.dir, "../../..", process.env.PERVIDERE_SNAPSHOTS ?? ".explorer/snapshots");

if (values.events) {
  // Structure first, then types in the background — one JSON event per line (see job.ts).
  const outDir = values.out ? resolve(values.out) : defaultOut;
  // The dev plugin cancels a scan by terminating this process: stop the job (and its type checker) cleanly.
  const controller = new AbortController();
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => controller.abort());
  await runScanJob(
    input,
    {
      outDir,
      tsconfig: values.tsconfig,
      include: values.include,
      exclude: values.exclude,
      types: !values["no-types"],
      cache: !values["no-cache"],
      mergeSingleExport: !values["no-merge"],
      maxWorkers: values.workers ? Number(values.workers) : undefined,
      signal: controller.signal,
      latest: values.branch ?? values.latest,
      diff:
        values.base || values.head || values.request || values.worktree
          ? (parseDiffRequest({
              base: values.base,
              head: values.head,
              request: values.request,
              requestInfo: values["request-info"] ? JSON.parse(values["request-info"]) : undefined,
              worktree: values.worktree,
              latest: values["diff-latest"],
              against: values["against-tip"] ? "base" : "merge-base",
            }) ?? undefined)
          : undefined,
    },
    (e) => process.stdout.write(JSON.stringify(e) + "\n"),
  );
  process.exit(0);
}

const warnings: string[] = [];
const diffMode = !!(values.base || values.head || values.request || values.worktree);
// --latest: the newest commit of origin's default branch, exported (the checkout isn't touched)
const latest = (values.latest || values.branch) && !diffMode ? await latestTree(input, { branch: values.branch, onProgress: (m) => console.error(m) }) : undefined;
const scanned = await (diffMode ? (o: Parameters<typeof scan>[1]) => scanDiff(input, { ...o, base: values.base, head: values.head, request: values.request, worktree: values.worktree, latest: values["diff-latest"], against: values["against-tip"] ? "base" : "merge-base" }) : (o: Parameters<typeof scan>[1]) => scan(latest?.path ?? input, o))({
  tsconfig: values.tsconfig,
  include: values.include,
  exclude: values.exclude,
  types: !values["no-types"],
  cache: !values["no-cache"],
  mergeSingleExport: !values["no-merge"],
  maxWorkers: values.workers ? Number(values.workers) : undefined,
  onWarn: (m) => warnings.push(m),
});
const snapshot = latest ? latest.finish(scanned) : scanned;

if (values.stdout) {
  process.stdout.write(JSON.stringify(snapshot));
} else {
  const outDir = values.out ? resolve(values.out) : defaultOut;
  const path = writeSnapshot(snapshot, outDir);
  const nodes = Object.values(snapshot.nodes);
  const count = (k: string) => nodes.filter((n) => n.kind === k).length;
  console.log(
    `✔ ${snapshot.stats.files} files → ${nodes.length} nodes (${count("component")} components, ${count("hook")} hooks, ${count("serverAction")} actions, ${count("external")} external), ${snapshot.edges.length} edges in ${snapshot.stats.durationMs}ms`,
  );
  console.log(`  ${path}`);
  if (snapshot.diff) {
    const d = snapshot.diff;
    const tally = (k: string) => Object.values(d.nodes).filter((c) => c === k).length;
    const side = (ref: string, sha: string) => (sha.startsWith(ref) ? sha.slice(0, 7) : `${ref} ${sha.slice(0, 7)}`);
    console.log(`  diff ${side(d.base.ref, d.compared)} → ${side(d.head.ref, d.head.sha)}: ${d.files.length} files, +${tally("added")} ~${tally("changed")} -${tally("removed")} nodes, +${d.edges.added.length} -${d.edges.removed.length} edges`);
  }
}
if (values.stats) console.error("phases (ms):", snapshot.stats.phases, "cache hits:", snapshot.stats.cacheHits);
for (const w of warnings.slice(0, 20)) console.error(`⚠ ${w}`);
if (warnings.length > 20) console.error(`⚠ …and ${warnings.length - 20} more`);
process.exit(0);
