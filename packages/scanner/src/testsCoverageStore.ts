import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CoverageFileData, type CoverageSnapshotInfo, type CoverageSummary, type CoverageSummaryRow, type FileCoverage, missingCounts, missingOf, placeCoverage, summaryOf, toLf } from "@pervidere/schema/coverage";
import { hashOf, readCappedFile, TEXT_MAX } from "./testsCoverage.ts";

/*
 * Coverage snapshots (F11): one per coverage run, with each file's data, hash and text, kept in
 * memory and in the app's data folder: `<data>/coverage/<sha1(realpath(root)).slice(0, 20)>/` with
 * `index.json` + `<id>.json` (agentHistory.ts's naming). Never inside the project. Folders 0700,
 * files 0600, written to a temp name then renamed; writes are synchronous, so one root's index and
 * snapshot writes never interleave (A37). Caps: per package the newest 10 unpinned + up to 5 pinned;
 * a snapshot over 20 MB is kept without texts; 200 MB per root on disk, oldest unpinned first.
 */

export const KEEP_UNPINNED = 10;
export const KEEP_PINNED = 5;
export const SNAPSHOT_TEXTS_MAX = 20 * 1024 * 1024;
export const ROOT_MAX = 200 * 1024 * 1024;
export const SNAPSHOT_ID = /^[a-z0-9-]{8,64}$/;

interface Stored {
  info: CoverageSnapshotInfo;
  files: CoverageFileData[];
  texts?: Record<string, string>;
}
interface RootState {
  list: CoverageSnapshotInfo[];
  /** Loaded snapshots, the few last used. */
  loaded: Map<string, Stored>;
  /** File sizes on disk, by id. */
  sizes: Map<string, number>;
}
const mem: Map<string, RootState> = ((globalThis as { __pvCoverage?: Map<string, RootState> }).__pvCoverage ??= new Map());
const LOADED_MAX = 6;

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
/** `<data>/coverage/<hash of the root's real path>`. */
export const coverageDir = (dataDir: string, root: string) => join(dataDir, "coverage", createHash("sha1").update(real(root)).digest("hex").slice(0, 20));
const key = (dataDir: string | undefined, root: string) => `${dataDir ?? ""}\0${root}`;

function writeSafe(file: string, text: string) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}
function ensureDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
    chmodSync(join(dir, ".."), 0o700);
  } catch {
    /* not ours */
  }
}

function stateOf(dataDir: string | undefined, root: string): RootState {
  const k = key(dataDir, root);
  let st = mem.get(k);
  if (st) return st;
  st = { list: [], loaded: new Map(), sizes: new Map() };
  if (dataDir) {
    const dir = coverageDir(dataDir, root);
    try {
      const list = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as CoverageSnapshotInfo[];
      if (Array.isArray(list)) st.list = list.filter((x) => x && typeof x.id === "string" && SNAPSHOT_ID.test(x.id) && existsSync(join(dir, `${x.id}.json`)));
      for (const x of st.list) st.sizes.set(x.id, statSync(join(dir, `${x.id}.json`)).size);
    } catch {
      /* none yet */
    }
    collectOrphans(dir, st);
  }
  mem.set(k, st);
  return st;
}

/** A file older than this that the index doesn't name was left by a crash between the two writes (N5). */
const ORPHAN_MS = 5 * 60_000;
function collectOrphans(dir: string, st: RootState) {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const known = new Set(st.list.map((x) => `${x.id}.json`));
  for (const n of names) {
    if (n === "index.json" || known.has(n) || !(n.endsWith(".json") || n.endsWith(".tmp"))) continue;
    try {
      const p = join(dir, n);
      if (Date.now() - statSync(p).mtimeMs > ORPHAN_MS) rmSync(p, { force: true });
    } catch {
      /* gone already */
    }
  }
}

function writeIndex(dataDir: string | undefined, root: string, st: RootState) {
  if (!dataDir) return;
  const dir = coverageDir(dataDir, root);
  ensureDir(dir);
  writeSafe(join(dir, "index.json"), JSON.stringify(st.list));
}

function dropSnapshot(dataDir: string | undefined, root: string, st: RootState, id: string) {
  st.list = st.list.filter((x) => x.id !== id);
  st.loaded.delete(id);
  st.sizes.delete(id);
  if (dataDir) rmSync(join(coverageDir(dataDir, root), `${id}.json`), { force: true });
}

/** The caps (per package: 10 unpinned + 5 pinned; per root: 200 MB), oldest unpinned first. */
function retain(dataDir: string | undefined, root: string, st: RootState, rootMax = ROOT_MAX, keep?: string) {
  const byPkg = new Map<string, CoverageSnapshotInfo[]>();
  for (const x of st.list) byPkg.set(x.package, [...(byPkg.get(x.package) ?? []), x]);
  for (const xs of byPkg.values()) {
    const newest = [...xs].sort((a, b) => b.at - a.at);
    for (const x of newest.filter((y) => !y.pinned).slice(KEEP_UNPINNED)) dropSnapshot(dataDir, root, st, x.id);
    for (const x of newest.filter((y) => y.pinned).slice(KEEP_PINNED)) dropSnapshot(dataDir, root, st, x.id);
  }
  let total = [...st.sizes.values()].reduce((a, b) => a + b, 0);
  // the run just kept always stays (it is what the views show next)
  for (const x of [...st.list].filter((y) => !y.pinned && y.id !== keep).sort((a, b) => a.at - b.at)) {
    if (total <= rootMax) break;
    total -= st.sizes.get(x.id) ?? 0;
    dropSnapshot(dataDir, root, st, x.id);
  }
}

export const newSnapshotId = () => `cov-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;

/** Keeps a coverage run (F11). Returns the stored info (`texts: false` when it was over the size cap). */
export function saveCoverage(
  dataDir: string | undefined,
  root: string,
  info: Omit<CoverageSnapshotInfo, "id" | "texts" | "total" | "files"> & { id?: string },
  files: CoverageFileData[],
  texts: Map<string, string> | Record<string, string>,
  caps: { textsMax?: number; rootMax?: number } = {},
): CoverageSnapshotInfo {
  const st = stateOf(dataDir, root);
  const rows = files.map((d) => summaryOf(d));
  const total = {
    statements: sum(rows.map((r) => r.statements)),
    lines: sum(rows.map((r) => r.lines)),
    functions: sum(rows.map((r) => r.functions)),
    branches: rows.some((r) => r.branches) ? sum(rows.map((r) => r.branches ?? { total: 0, covered: 0 })) : null,
  };
  const id = info.id && SNAPSHOT_ID.test(info.id) ? info.id : newSnapshotId();
  const textObj = texts instanceof Map ? Object.fromEntries(texts) : texts;
  let full: CoverageSnapshotInfo = { ...info, id, total, files: files.length, texts: true };
  let stored: Stored = { info: full, files, texts: textObj };
  let text = JSON.stringify(stored);
  if (Buffer.byteLength(text) > (caps.textsMax ?? SNAPSHOT_TEXTS_MAX)) {
    full = { ...full, texts: false };
    stored = { info: full, files };
    text = JSON.stringify(stored);
  }
  if (dataDir) {
    const dir = coverageDir(dataDir, root);
    ensureDir(dir);
    writeSafe(join(dir, `${id}.json`), text);
  }
  st.sizes.set(id, Buffer.byteLength(text));
  st.list = [full, ...st.list.filter((x) => x.id !== id)];
  remember(st, stored);
  retain(dataDir, root, st, caps.rootMax, id);
  writeIndex(dataDir, root, st);
  return full;
}
const sum = (cs: { total: number; covered: number }[]) => cs.reduce((a, c) => ({ total: a.total + c.total, covered: a.covered + c.covered }), { total: 0, covered: 0 });

function remember(st: RootState, s: Stored) {
  st.loaded.delete(s.info.id);
  st.loaded.set(s.info.id, s);
  while (st.loaded.size > LOADED_MAX) st.loaded.delete(st.loaded.keys().next().value!);
}

/** A root's snapshots, newest first. */
export function listCoverage(dataDir: string | undefined, root: string): CoverageSnapshotInfo[] {
  return [...stateOf(dataDir, root).list].sort((a, b) => b.at - a.at);
}

/** A snapshot of this root by id (never a path from the request: the id must be in the root's own index). */
export function loadCoverage(dataDir: string | undefined, root: string, id: string): Stored | undefined {
  if (!SNAPSHOT_ID.test(id)) return undefined;
  const st = stateOf(dataDir, root);
  if (!st.list.some((x) => x.id === id)) return undefined;
  const hit = st.loaded.get(id);
  if (hit) {
    remember(st, hit);
    return hit;
  }
  if (!dataDir) return undefined;
  try {
    const s = JSON.parse(readFileSync(join(coverageDir(dataDir, root), `${id}.json`), "utf8")) as Stored;
    // a file on disk is checked before use (N6): a broken one is "no such run", not a 500
    if (!storedOk(s)) return undefined;
    s.info = st.list.find((x) => x.id === id)!;
    remember(st, s);
    return s;
  } catch {
    return undefined;
  }
}

function storedOk(s: unknown): s is Stored {
  if (!s || typeof s !== "object") return false;
  const x = s as Partial<Stored>;
  const rangeOk = (r: unknown) => Array.isArray(r) && r.length === 4 && typeof r[0] === "number" && typeof r[2] === "number";
  if (!Array.isArray(x.files)) return false;
  for (const f of x.files) {
    if (!f || typeof f !== "object" || typeof f.file !== "string" || typeof f.hash !== "string" || !Array.isArray(f.s) || !Array.isArray(f.f) || !(f.b === null || Array.isArray(f.b))) return false;
    if (!f.s.every((y) => y && rangeOk(y.at)) || !f.f.every((y) => y && rangeOk(y.decl) && rangeOk(y.body)) || !(f.b ?? []).every((y) => y && rangeOk(y.at) && Array.isArray(y.arms))) return false;
  }
  return x.texts === undefined || (typeof x.texts === "object" && x.texts !== null);
}

/** The newest snapshot of each package (what the views show). */
export function newestPerPackage(dataDir: string | undefined, root: string): CoverageSnapshotInfo[] {
  const seen = new Map<string, CoverageSnapshotInfo>();
  for (const x of listCoverage(dataDir, root)) if (!seen.has(x.package)) seen.set(x.package, x);
  return [...seen.values()];
}

/** Pins (keeps as a baseline, under a name) or unpins. */
export function pinCoverage(dataDir: string | undefined, root: string, id: string, name: string | null): CoverageSnapshotInfo | { error: string } {
  const st = stateOf(dataDir, root);
  const x = st.list.find((y) => y.id === id);
  if (!x) return { error: "No such coverage run" };
  if (name !== null) {
    const pinned = st.list.filter((y) => y.pinned && y.package === x.package && y.id !== id);
    if (pinned.length >= KEEP_PINNED) return { error: `At most ${KEEP_PINNED} kept runs per package: unpin one first` };
    x.pinned = name;
  } else delete x.pinned;
  const loaded = st.loaded.get(id);
  if (loaded) loaded.info = x;
  retain(dataDir, root, st);
  writeIndex(dataDir, root, st);
  if (dataDir && loaded) writeSafe(join(coverageDir(dataDir, root), `${id}.json`), JSON.stringify(loaded));
  return x;
}

/** Deletes one snapshot, or all of a root's. */
export function deleteCoverage(dataDir: string | undefined, root: string, id: string | "all"): boolean {
  const st = stateOf(dataDir, root);
  if (id === "all") {
    for (const x of [...st.list]) dropSnapshot(dataDir, root, st, x.id);
    if (dataDir) rmSync(coverageDir(dataDir, root), { recursive: true, force: true });
    mem.delete(key(dataDir, root));
    return true;
  }
  if (!st.list.some((x) => x.id === id)) return false;
  dropSnapshot(dataDir, root, st, id);
  writeIndex(dataDir, root, st);
  return true;
}

/** Every project's coverage (Clear user data, F11): the whole `<data>/coverage` folder and what's in memory for it. */
export function clearAllCoverage(dataDir: string | undefined) {
  for (const k of [...mem.keys()]) if (k.startsWith(`${dataDir ?? ""}\0`)) mem.delete(k);
  if (dataDir) rmSync(join(dataDir, "coverage"), { recursive: true, force: true });
}

/** The snapshot a file's coverage comes from: the one named, else the newest of the file's package. */
function snapshotFor(dataDir: string | undefined, root: string, file: string, id?: string): CoverageSnapshotInfo | undefined {
  const list = listCoverage(dataDir, root);
  if (id) return list.find((x) => x.id === id);
  const mine = list.filter((x) => !x.package || file.startsWith(`${x.package}/`));
  if (!mine.length) return undefined;
  const longest = Math.max(...mine.map((x) => x.package.length));
  return mine.find((x) => x.package.length === longest);
}

/**
 * A file's coverage (GET /api/tests/coverage): found in the snapshot first (undefined → 404), only
 * then the disk is read to compare hashes (A37). `text` is the text `data` lies on: the file as it is
 * now. A file changed since the run comes placed on it (B1: one remap for every view, through the
 * line diff from the run's text), with the lines nothing could be placed on in `staleLines`; without
 * the run's text, every line is stale.
 */
export function fileCoverage(dataDir: string | undefined, root: string, file: string, id?: string, raw = false): FileCoverage | undefined {
  const info = snapshotFor(dataDir, root, file, id);
  if (!info) return undefined;
  const s = loadCoverage(dataDir, root, info.id);
  const data = s?.files.find((f) => f.file === file);
  if (!s || !data) return undefined;
  const runText = s.texts?.[file];
  const stale = !data.hash || data.hash !== hashOf(join(root, file));
  // F18: a run as it was (its ranges on its own text, the text when kept), for comparing two runs
  if (raw) return { snapshot: info.id, data, stale, raw: true, ...(runText !== undefined ? { text: toLf(runText) } : {}) };
  if (!stale) return { snapshot: info.id, data, stale, ...(runText !== undefined ? { text: toLf(runText) } : {}) };
  const now = readCappedFile(join(root, file), TEXT_MAX * 4);
  if (now === null) return { snapshot: info.id, data: placeCoverage(data, undefined, "").data, stale, staleLines: [] };
  const placed = placeCoverage(data, runText, now);
  return { snapshot: info.id, data: placed.data, stale, staleLines: placed.stale, text: toLf(now) };
}

/** What's missing, counted, per snapshot file (immutable with its snapshot: S11). */
const missingCache = new WeakMap<CoverageFileData, CoverageSummaryRow["missing"]>();
const missingOfData = (d: CoverageFileData) => {
  let m = missingCache.get(d);
  if (!m) missingCache.set(d, (m = missingCounts(missingOf(d))));
  return m;
};

/** A snapshot's per-file rows (with "from before your edits" on files that changed since). */
export function coverageSummary(dataDir: string | undefined, root: string, id: string): CoverageSummary | undefined {
  const s = loadCoverage(dataDir, root, id);
  if (!s) return undefined;
  const files: CoverageSummaryRow[] = s.files.map((d) => {
    const stale = !d.hash || d.hash !== hashOf(join(root, d.file));
    return { file: d.file, ...summaryOf(d), missing: missingOfData(d), ...(d.hash ? { hash: d.hash } : {}), ...(stale ? { stale: true as const } : {}) };
  });
  return { snapshot: s.info, files };
}

/** Test helper: forget what's in memory (a server restart). */
export function forgetCoverageMemory() {
  mem.clear();
}

/** Every root's coverage folder under a data folder (Clear user data). */
export function coverageRoots(dataDir: string): string[] {
  try {
    return readdirSync(join(dataDir, "coverage"));
  } catch {
    return [];
  }
}
