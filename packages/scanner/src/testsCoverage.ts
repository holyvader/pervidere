import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, type Stats, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { type CoverageFileData, type CoverageFn, fromIstanbul } from "@pervidere/schema/coverage";
import { isTestFile } from "@pervidere/schema/tests";
import { isInside } from "./threads.ts";

/*
 * Coverage reports → CoverageFileData (F8): istanbul's coverage-final.json (vitest with either
 * provider, jest) and lcov (bun). The arithmetic is @pervidere/schema/coverage. Files are kept only when
 * inside the project root and not a test file (A25); paths become project-relative. Each kept file's
 * hash and text come from ONE read (A37), and a file written after the run started is kept without
 * text and with no hash: wholly stale ("changed while the tests ran").
 */

/** A report over this is not read (A37). */
export const REPORT_MAX = 100 * 1024 * 1024;
/** A source over this is kept without its text. */
export const TEXT_MAX = 512 * 1024;

/** Reads at most `max` bytes; null when the file is bigger (or unreadable). */
export function readCappedFile(path: string, max = REPORT_MAX): string | null {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return null;
  }
  try {
    const size = fstatSync(fd).size;
    if (size > max) return null;
    const buf = Buffer.alloc(size);
    let off = 0;
    while (off < size) {
      const n = readSync(fd, buf, off, size - off, off);
      if (n <= 0) break;
      off += n;
    }
    return buf.subarray(0, off).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** bun's lcov: SF, DA, FN / FNDA (or only FNF / FNH, as bun writes), BRDA when present (bun writes none: `b: null`); relative SF paths against the run's cwd. */
export function parseLcov(text: string, cwd: string): { abs: string; data: Omit<CoverageFileData, "file" | "hash"> }[] {
  const out: { abs: string; data: Omit<CoverageFileData, "file" | "hash"> }[] = [];
  type Cur = { abs: string; lines: Record<number, number>; fns: Map<string, { line: number; n: number }>; brda: Map<string, { line: number; arms: number[] }>; fnf: number; fnh: number };
  let cur: Cur | undefined;
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    if (l.startsWith("SF:")) {
      const p = l.slice(3);
      cur = { abs: isAbsolute(p) ? p : resolve(cwd, p), lines: {}, fns: new Map(), brda: new Map(), fnf: 0, fnh: 0 };
    } else if (!cur) continue;
    else if (l.startsWith("DA:")) {
      const [ln, n] = l.slice(3).split(",");
      cur.lines[Number(ln)] = Number(n) || 0;
    } else if (l.startsWith("FNF:")) cur.fnf = Number(l.slice(4)) || 0;
    else if (l.startsWith("FNH:")) cur.fnh = Number(l.slice(4)) || 0;
    else if (l.startsWith("FN:")) {
      const [ln, ...name] = l.slice(3).split(",");
      cur.fns.set(name.join(","), { line: Number(ln), n: cur.fns.get(name.join(","))?.n ?? 0 });
    } else if (l.startsWith("FNDA:")) {
      const [n, ...name] = l.slice(5).split(",");
      const f = cur.fns.get(name.join(","));
      if (f) f.n = Number(n) || 0;
    } else if (l.startsWith("BRDA:")) {
      const [ln, block, , n] = l.slice(5).split(",");
      const key = `${ln}:${block}`;
      const b = cur.brda.get(key) ?? { line: Number(ln), arms: [] };
      b.arms.push(n === "-" ? 0 : Number(n) || 0);
      cur.brda.set(key, b);
    } else if (l === "end_of_record") {
      const f: CoverageFn[] = [...cur.fns.entries()].filter(([, v]) => v.line > 0).map(([name, v]) => ({ name, decl: [v.line, 0, v.line, null], body: [v.line, 0, v.line, null], n: v.n }));
      const b = cur.brda.size ? [...cur.brda.values()].map((x) => ({ type: "other" as const, at: [x.line, 0, x.line, null] as [number, number, number, null], arms: x.arms.map((n) => ({ at: null, n })) })) : null;
      // FNF / FNH without FN lines (bun): the functions as counts only
      const fnTotals = !f.length && cur.fnf ? { fnTotals: { total: cur.fnf, covered: cur.fnh } } : {};
      out.push({ abs: cur.abs, data: { provider: "lcov", s: [], f, b, lines: cur.lines, ...fnTotals } });
      cur = undefined;
    }
  }
  return out;
}

export interface ReadCoverage {
  files: CoverageFileData[];
  /** Project-relative file → its text at the run (when kept). */
  texts: Map<string, string>;
  note?: string;
}

/**
 * The run folder's coverage report → the project's files. `startedAt`: a source modified after it is
 * kept without text and hash (it changed while the tests ran: stale as a whole).
 */
export function readCoverageDir(dir: string, root: string, cwd: string, startedAt: number): ReadCoverage | { note: string } {
  const json = join(dir, "coverage-final.json");
  const lcov = join(dir, "lcov.info");
  const raw: { abs: string; data: Omit<CoverageFileData, "file" | "hash"> }[] = [];
  if (existsSync(json)) {
    const text = readCappedFile(json);
    if (text === null) return { note: "Coverage report too large to read" };
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { note: "The coverage report couldn't be read" };
    }
    for (const [key, o] of Object.entries(obj)) {
      const p = typeof (o as { path?: unknown })?.path === "string" ? (o as { path: string }).path : key;
      const abs = isAbsolute(p) ? p : resolve(cwd, p);
      const { file: _f, hash: _h, ...data } = fromIstanbul(o, "");
      raw.push({ abs, data });
    }
  } else if (existsSync(lcov)) {
    const text = readCappedFile(lcov);
    if (text === null) return { note: "Coverage report too large to read" };
    raw.push(...parseLcov(text, cwd));
  } else {
    // some runners nest the report (jest --coverageDirectory writes it at the top; vitest too): look one level down
    try {
      for (const d of readdirSync(dir)) {
        const sub = join(dir, d);
        if (statSync(sub).isDirectory() && (existsSync(join(sub, "coverage-final.json")) || existsSync(join(sub, "lcov.info")))) return readCoverageDir(sub, root, cwd, startedAt);
      }
    } catch {
      /* no folder */
    }
    return { note: "The runner wrote no coverage report" };
  }
  const files: CoverageFileData[] = [];
  const texts = new Map<string, string>();
  const realRoot = real(root);
  for (const { abs, data } of raw) {
    if (!isInside(root, abs)) continue;
    // the runner reports real paths (Node's cwd resolves links): both sides real, or a project opened through a link keeps nothing (S4)
    const file = relative(realRoot, real(abs)).split("\\").join("/");
    if (!file || file.startsWith("..") || isTestFile(file) || file.includes("node_modules/")) continue;
    let hash = "";
    try {
      // one read for hash and text (A37); a file written during the run: no text, no hash (wholly stale)
      const st = statSync(abs);
      if (st.mtimeMs <= startedAt) {
        const buf = readFileSync(abs);
        hash = createHash("sha1").update(buf).digest("hex");
        if (buf.length <= TEXT_MAX) texts.set(file, buf.toString("utf8"));
      }
    } catch {
      continue;
    }
    files.push({ file, hash, ...data });
  }
  return { files, texts };
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** How often `hashOf` read a file (tests: the cache works). */
export const hashStats = { reads: 0 };
/** abs → the hash of the file as stat saw it (S11): a save re-reads only what changed. */
const hashes = new Map<string, { key: string; hash: string }>();
const HASHES_MAX = 20_000;
/** A file modified this recently is re-read: its next write may keep the same mtime (racy-git's rule). */
const RACY_MS = 2000;

/** sha1 of a file's bytes now ("" when it can't be read); cached by mtime, ctime, size and inode. */
export function hashOf(abs: string): string {
  let st: Stats;
  try {
    st = statSync(abs);
  } catch {
    hashes.delete(abs);
    return "";
  }
  const key = `${st.mtimeMs}:${st.ctimeMs}:${st.size}:${st.ino}`;
  const hit = hashes.get(abs);
  if (hit && hit.key === key) return hit.hash;
  let hash: string;
  try {
    hashStats.reads++;
    hash = createHash("sha1").update(readFileSync(abs)).digest("hex");
  } catch {
    return "";
  }
  if (Date.now() - st.mtimeMs > RACY_MS) {
    if (hashes.size >= HASHES_MAX) hashes.delete(hashes.keys().next().value!);
    hashes.set(abs, { key, hash });
  } else hashes.delete(abs);
  return hash;
}
