import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { PreviewSite } from "@pervidere/schema";
import { dataMap, decodeMap, generatedFor, ignoreRanges, lookup, mapUrlOf, type RawMap, sourcesIn, type SourceMap } from "./sourceMap.ts";

/*
 * A stack frame from the page (React's `_debugStack` / a server component's `debugStack`: where its
 * JSX was written) → the source file and line, whatever made the page:
 * - a script the dev server serves (Vite's `/src/App.tsx`, Turbopack's chunks): fetched from it, its
 *   source map (inline or beside it) read;
 * - a file on disk (Turbopack's server chunks, `about://React/Server/file:///…/.next/…`): read there,
 *   only inside the project;
 * - webpack's `webpack-internal:///(…)/./app/page.tsx` (eval'd modules, no map to fetch): the path
 *   only, no line.
 * Maps are fetched when a frame first needs them: a chunk loaded later (lazy, dynamic import, a
 * route's client components) is resolved the first time something from it renders.
 */

interface Frame {
  owner?: string;
  url: string;
  line: number;
  col: number;
}

/** `    at Name (url:1:2)` / `    at url:1:2` (V8), `Name@url:1:2` (WebKit / Gecko). */
export function parseFrame(text: string): Frame | undefined {
  const v8 = /^\s*at (?:(.*?) \()?(.+?):(\d+):(\d+)\)?\s*$/.exec(text);
  const other = v8 ? undefined : /^(.*?)@(.+?):(\d+):(\d+)\s*$/.exec(text);
  const m = v8 ?? other;
  if (!m) return undefined;
  const owner = m[1]?.replace(/^(?:Object|Module)\./, "").replace(/^async /, "") || undefined;
  return { owner, url: m[2]!, line: Number(m[3]), col: Number(m[4]) };
}

export interface Resolver {
  resolve(frames: string[]): Promise<(PreviewSite | null)[]>;
  /** A script position (1-based line and column) → the source file and line (the debugger's paused frames). */
  site(url: string, line: number, col: number): Promise<PreviewSite | null>;
  /**
   * Where a source line (1-based, a project path) runs in a script (0-based, CDP's), the first
   * mapped column of each generated line it maps to; [] when the script doesn't hold that file.
   * `file`: which of the script's sources is that file, when any is.
   */
  generated(url: string, file: string, line: number): Promise<{ line: number; col: number }[]>;
  /** The project files a script's map names (its sources, as project paths). */
  sourcesOf(url: string): Promise<string[]>;
  /** Forgets what's read of a script (rebuilt under the same URL: Turbopack's server chunks). */
  forget?(url: string): void;
  /**
   * The source map the runtime names for a script (CDP scriptParsed's `sourceMapURL`), used when its
   * code can't be read (a Node loader that transforms on the fly: vitest runs `price.ts` as other
   * code under the same `file://` URL). Only an inline `data:` map is taken.
   */
  inlineMap?(url: string, sourceMapURL: string): void;
  /** Where a script's code isn't the project's (CDP blackboxed ranges: stepping skips them); [] without a map. */
  ignoreRanges?(url: string): Promise<{ lineNumber: number; columnNumber: number }[]>;
}

/**
 * `upstream`: the dev server's origin, `self`: the proxy's (the page's URLs name it), `root`: the
 * project folder (files read from disk must be inside it).
 */
const parsed = (url: string): URL | undefined => {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
};
const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Fetches a dev server URL's text (the proxy's, through the address it pinned); undefined when it fails. */
export type GetText = (url: string) => Promise<string | undefined>;

const plainGet: GetText = async (url) => {
  const res = await fetch(url, { headers: { "accept-encoding": "identity" } }).catch(() => undefined);
  return res?.ok ? res.text() : undefined;
};

export function createResolver(upstream: string, self: string, root: string, get: GetText = plainGet): Resolver {
  const maps = new Map<string, Promise<SourceMap | null>>();
  /** The last URL seen per script path (without its query). */
  const latest = new Map<string, string>();
  /** The generated code of each mapped script (where a breakpoint can go). */
  const codes = new Map<string, string>();
  /** The runtime's inline maps (`inlineMap`): preferred to the file on disk, which isn't what ran. */
  const inlines = new Map<string, RawMap>();
  const selfOrigin = parsed(self)?.origin;
  const upstreamOrigin = parsed(upstream)?.origin;
  const realRoot = (() => {
    try {
      return realpathSync(root);
    } catch {
      return root;
    }
  })();

  const insideRoot = (file: string) => {
    try {
      const real = realpathSync(file);
      const rel = relative(realRoot, real);
      return !!rel && !rel.startsWith("..") && !isAbsolute(rel);
    } catch {
      return false;
    }
  };

  /** A script's text: through the dev server (its URL), or from disk inside the project. */
  const readScript = async (where: string): Promise<string | undefined> => {
    if (where.startsWith("file://")) {
      const file = fileURLToPath(where);
      return /\.(m|c)?js$/.test(file) && insideRoot(file) ? readFileSync(file, "utf8") : undefined;
    }
    const url = toUpstream(where);
    return url ? get(url) : undefined;
  };

  const readMap = async (where: string): Promise<RawMap | undefined> => {
    if (where.startsWith("file://")) {
      const file = fileURLToPath(where);
      if (!file.endsWith(".map") || !existsSync(file) || !insideRoot(file)) return undefined;
      return JSON.parse(readFileSync(file, "utf8")) as RawMap;
    }
    const url = toUpstream(where);
    const text = url ? await get(url) : undefined;
    try {
      return text ? (JSON.parse(text) as RawMap) : undefined;
    } catch {
      return undefined;
    }
  };

  /** The page's URL on the dev server: the proxy's origin swapped for the dev server's; other hosts refused. */
  // origins compared parsed, never as string prefixes: `http://127.0.0.1:5123@evil.com/` or `:51234`
  // would pass for a proxy on `:5123`
  const toUpstream = (url: string): string | undefined => {
    const u = parsed(url);
    if (!u || u.username || u.password) return undefined;
    if (u.origin === selfOrigin) return upstreamOrigin + u.pathname + u.search;
    if (u.origin === upstreamOrigin) return u.href;
    return undefined;
  };

  const mapOf = (script: string): Promise<SourceMap | null> => {
    let p = maps.get(script);
    if (!p) {
      // a module saved again (HMR's `?t=`, Vite's `?v=`): the older version's map is let go
      const path = script.replace(/[?#].*$/, "");
      if (path !== script || latest.has(path)) {
        const before = latest.get(path);
        if (before && before !== script) {
          maps.delete(before);
          codes.delete(before);
        }
        latest.set(path, script);
      }
      p = (async () => {
        // the runtime's own map whenever it gave one (m9, R6): the code was transformed as it loaded, so
        // the file on disk isn't what runs — also for a plain .js file there (vitest hoists its imports)
        const runtime = inlines.get(script);
        if (runtime) return decodeMap(runtime, script);
        const code = await readScript(script);
        if (code === undefined) return null;
        codes.set(script, code);
        const ref = mapUrlOf(code);
        if (!ref) return null;
        const inline = dataMap(ref);
        if (inline) return decodeMap(inline, script);
        const at = new URL(ref, script).href;
        const raw = await readMap(at);
        return raw ? decodeMap(raw, at) : null;
      })().catch(() => null);
      maps.set(script, p);
    }
    return p;
  };

  /** A map's source (`turbopack:///[project]/app/page.tsx`, `webpack://_N_E/./x.tsx`, a URL, a path) → a project path. */
  const tidy = (source: string): string => {
    let s = source
      .replace(/^turbopack:\/\/\/\[project\]\//, "")
      .replace(/^webpack:\/\/[^/]*\//, "")
      .replace(/[?#].*$/, "");
    if (s.startsWith("file://")) s = fileURLToPath(s);
    else if (/^https?:\/\//.test(s)) {
      const u = parsed(s);
      if (u && (u.origin === selfOrigin || u.origin === upstreamOrigin)) s = safeDecode(u.pathname);
    }
    if (s.startsWith("/@fs/")) s = s.slice(4);
    if (isAbsolute(s) && (s.startsWith(realRoot + sep) || s.startsWith(root + sep))) s = relative(s.startsWith(realRoot) ? realRoot : root, s);
    // a dev server's URL path (Vite's `/src/App.tsx`) is the project's file when it's there
    else if (s.startsWith("/") && !existsSync(s) && existsSync(join(root, s))) s = s.slice(1);
    return s.replace(/^\.\//, "");
  };

  const resolveOne = async (text: string): Promise<PreviewSite | null> => {
    const f = parseFrame(text);
    if (!f) return null;
    let url = f.url.replace(/^(?:about|rsc):\/\/React\/[^/]+\//, "");
    // webpack's eval'd modules: the path is in the URL; their lines are the generated code's
    const wp = /^webpack-internal:\/\/\/(?:\([^)]*\)\/)?(.+)$/.exec(url);
    if (wp) return { file: tidy(wp[1]!), owner: f.owner };
    url = url.replace(/\?\d+$/, ""); // React's `?<n>` on server frames
    if (!/^(https?|file):\/\//.test(url)) return null;
    const map = await mapOf(url);
    if (map) {
      const at = lookup(map, f.line - 1, f.col - 1);
      if (at) return { file: tidy(at.source), line: at.line + 1, col: at.column + 1, owner: f.owner };
    }
    // no map: the URL's own path (a dev server serving sources as they are)
    const path = url.startsWith("file://") ? fileURLToPath(url) : new URL(url).pathname;
    return /\.[cm]?[jt]sx?$/.test(path) && !/\/_next\/|\/chunks\//.test(path) ? { file: tidy(path), line: f.line, col: f.col, owner: f.owner } : null;
  };

  return {
    resolve: (frames) => Promise.all(frames.map((t) => resolveOne(t).catch(() => null))),
    site: async (url, line, col) => {
      const map = await mapOf(url).catch(() => null);
      if (map) {
        const at = lookup(map, line - 1, col - 1);
        if (at) return { file: tidy(at.source), line: at.line + 1, col: at.column + 1 };
      }
      const u = parsed(url);
      const path = u ? safeDecode(u.pathname) : url;
      return /\.[cm]?[jt]sx?$/.test(path) && !map ? { file: tidy(url), line, col } : null;
    },
    generated: async (url, file, line) => {
      const map = await mapOf(url).catch(() => null);
      if (!map) {
        // no map: a dev server serving the file as it is
        const u = parsed(url);
        return u && tidy(url) === file ? [{ line: line - 1, col: 0 }] : [];
      }
      return breakAt(generatedFor(map, (source) => tidy(source) === file, line - 1), codes.get(url));
    },
    sourcesOf: async (url) => {
      const map = await mapOf(url).catch(() => null);
      return map ? sourcesIn(map).map(tidy) : [];
    },
    ignoreRanges: async (url) => {
      const map = await mapOf(url).catch(() => null);
      if (!map) return [];
      const own = new Map<string, boolean>();
      return ignoreRanges(map, (source) => {
        let o = own.get(source);
        if (o === undefined) {
          const t = tidy(source);
          o = !isAbsolute(t) && !t.startsWith("..") && !/(^|\/)node_modules\//.test(t) && !/^[a-z]+:/i.test(t) && existsSync(join(root, t));
          own.set(source, o);
        }
        return o;
      });
    },
    inlineMap: (url, sourceMapURL) => {
      const raw = sourceMapURL.startsWith("data:") ? dataMap(sourceMapURL) : undefined;
      if (!raw) return;
      inlines.set(url, raw);
      maps.delete(url);
      codes.delete(url);
    },
    forget: (url) => {
      maps.delete(url);
      codes.delete(url);
      inlines.delete(url);
    },
  };
}

/**
 * The one place a line breakpoint goes (as DevTools and VS Code: the line's first statement): of the
 * generated places a source line maps to, the first that is code of its own. Left out: a column 0
 * that is only indentation (a mapping carried over from the line before) and an import (the bundler
 * maps its rewritten imports to some line of the file; they never run as statements).
 */
export function breakAt(points: { line: number; col: number }[], code: string | undefined): { line: number; col: number }[] {
  if (!code || points.length <= 1) return points.slice(0, 1);
  const lines = code.split("\n");
  const real = points.filter((p) => {
    const text = lines[p.line] ?? "";
    if (/^\s*import[\s{*]/.test(text.slice(p.col))) return false;
    return !(p.col === 0 && /^\s/.test(text));
  });
  const best = (real.length ? real : points).reduce((a, b) => (b.line < a.line || (b.line === a.line && b.col < a.col) ? b : a));
  return [best];
}
