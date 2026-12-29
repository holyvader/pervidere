import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PropDef } from "@pervidere/schema";
import { API, SignatureKind, SymbolFlags, type Type, TypeFormatFlags } from "typescript/async";
import { COMPONENT_EXT } from "../extract/sources.ts";
import type { DeclExtract, FileExtract, RawFn, RawHook } from "../extract/types.ts";
import { legacyConfigLayer } from "../tsconfigCompat.ts";

/**
 * Type enrichment via TypeScript 7 (Go, tsgo) through its async IPC API.
 * oxc already located every position of interest; here we only ask the checker about
 * those offsets, one batched `getTypeAtPosition` per file, with follow-ups pipelined.
 */

// long enough for the details (laid out over lines) and tooltips to show whole object types
const MAX_TYPE = 2000;
/**
 * How types are printed: TypeScript's defaults (aliases from other scopes, unique symbols) without
 * its truncation — it cuts long types to `"a" | ... 1 more ...` around 160 characters; MAX_TYPE caps them instead.
 */
const FORMAT = TypeFormatFlags.NoTruncation | TypeFormatFlags.UseAliasDefinedOutsideCurrentScope | TypeFormatFlags.AllowUniqueESSymbolType;
/** A component's own props listed (the project's), and those it takes from libraries and TypeScript's lib (DOM attributes…). */
const MAX_OWN_PROPS = 60;
const MAX_INHERITED_PROPS = 250;
const FILE_CONCURRENCY = 48;
/** No progress for this long (no file answered, or the checker never got ready) → give up on types. */
const STALL_MS = Number(process.env.PERVIDERE_TYPES_STALL_MS) || 60_000;

type Progress = { onProgress?: (m: string) => void; kick: () => void; tick: () => void; ready?: () => void };

type Checker = Awaited<ReturnType<typeof openChecker>>["checker"];
type TType = Type;

function clip(s: string): string {
  return s.length > MAX_TYPE ? s.slice(0, MAX_TYPE - 1) + "…" : s;
}

async function openChecker(api: API, files: string[], tsconfig: string | undefined, rootDir: string) {
  // configs written for TypeScript 5 (`baseUrl`): rewritten in a layer, or their aliases don't resolve
  const configs = legacyConfigLayer(rootDir);
  const layer = Object.keys(configs).length ? { fileSystem: { kind: "layer" as const, files: configs } } : {};
  const snapshot = await api.createSnapshot(tsconfig ? { openProjects: [tsconfig], ...layer } : { openFiles: files, ...layer });
  const project = snapshot.getProjects()[0];
  if (!project) throw new Error("tsgo: no project loaded");
  return { snapshot, checker: project.checker };
}

/**
 * The tsgo client doesn't reject pending requests when its process dies (a crash would leave the
 * scan waiting forever), so watch the child and fail the type pass when it exits.
 */
function watchProcess(api: API): { died: Promise<never>; stop: () => void } {
  let timer: ReturnType<typeof setInterval> | undefined;
  let child: import("node:child_process").ChildProcess | undefined;
  let onExit: ((code: number | null, signal: string | null) => void) | undefined;
  const died = new Promise<never>((_, reject) => {
    onExit = (code, signal) => reject(new Error(`TypeScript checker exited unexpectedly (${signal ?? `code ${code}`})`));
    // the process is spawned lazily on the first request: pick it up once it exists
    timer = setInterval(() => {
      child = (api as unknown as { client?: { process?: import("node:child_process").ChildProcess } }).client?.process;
      if (!child) return;
      clearInterval(timer);
      if (child.exitCode !== null || child.signalCode !== null) onExit!(child.exitCode, child.signalCode);
      else child.once("exit", onExit!);
    }, 50);
  });
  died.catch(() => {}); // only observed through Promise.race
  return {
    died,
    stop: () => {
      clearInterval(timer);
      if (child && onExit) child.off("exit", onExit);
    },
  };
}

/**
 * Packaged apps ship TypeScript's native binary outside the Bun executable (it can't run from inside
 * one): PERVIDERE_TSGO_PATH points at it. Its lib.*.d.ts files must sit next to it — that build of tsgo
 * doesn't embed them and crashes without them.
 */
export function tsgoPath(): string | undefined {
  const exe = process.env.PERVIDERE_TSGO_PATH;
  if (!exe) return undefined;
  if (!existsSync(join(dirname(exe), "lib.d.ts"))) throw new Error(`TypeScript's lib files are missing next to ${exe}`);
  return exe;
}

export interface TypesResult {
  queried: number;
  skipped: number;
  failed: number;
}

/** The files whose types have to be asked for: not typed yet, or typed when they or what they import were different. */
export const needTypes = (files: readonly FileExtract[], keyOf: (f: FileExtract) => string): FileExtract[] =>
  // type declarations need no checker: their text is the preview
  files.filter((f) => !COMPONENT_EXT.test(f.absPath) && f.decls.some((d) => d.kind !== "type") && f.typesKey !== keyOf(f));

export async function applyTypes(
  files: FileExtract[],
  opts: {
    rootDir: string;
    tsconfig?: string;
    keyOf: (f: FileExtract) => string;
    onWarn?: (m: string) => void;
    onProgress?: (m: string) => void;
    /** Files typed so far (answered or failed), out of those needing types; `loading` while the
     *  checker loads the project (no per-file progress then). */
    onCount?: (done: number, total: number, loading?: boolean) => void;
    /** Stops the type pass: the checker is killed and applyTypes rejects with an AbortError. */
    signal?: AbortSignal;
  },
): Promise<TypesResult> {
  const todo = needTypes(files, opts.keyOf);
  const res: TypesResult = { queried: 0, skipped: files.length - todo.length, failed: 0 };
  if (!todo.length) return res;

  const exe = tsgoPath();
  opts.onProgress?.(`types: starting checker ${exe ?? "(from the typescript package)"} for ${todo.length} files`);
  const api = new API({ cwd: opts.rootDir, ...(exe ? { tsserverPath: exe } : {}) });
  const watch = watchProcess(api);
  // A checker that stops answering without exiting would otherwise hang the scan forever.
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  let rejectStall: (e: Error) => void = () => {};
  const stalled = new Promise<never>((_, reject) => (rejectStall = reject));
  stalled.catch(() => {});
  const kick = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => rejectStall(new Error(`TypeScript checker stopped responding (no progress for ${STALL_MS / 1000}s)`)), STALL_MS);
  };
  kick();
  let done = 0;
  const tick = () => opts.onCount?.(Math.min(++done, todo.length), todo.length);
  opts.onCount?.(0, todo.length, true);
  const ready = () => opts.onCount?.(0, todo.length, false);
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(opts.signal!.reason ?? new DOMException("Aborted", "AbortError"));
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => {});
  try {
    return await Promise.race([runTypes(api, todo, res, { ...opts, kick, tick, ready }), watch.died, stalled, aborted]);
  } finally {
    if (onAbort) opts.signal?.removeEventListener("abort", onAbort);
    clearTimeout(stallTimer);
    watch.stop();
    // after a crash the client can't close cleanly: don't wait for it
    void api.close().catch(() => {});
    const child = (api as unknown as { client?: { process?: import("node:child_process").ChildProcess } }).client?.process;
    if (child && child.exitCode === null) {
      if (opts.signal?.aborted) child.kill(); // cancelled: stop it now
      else setTimeout(() => child.exitCode === null && child.kill(), 2000).unref?.();
    }
  }
}

async function runTypes(
  api: API,
  todo: FileExtract[],
  res: TypesResult,
  opts: { tsconfig?: string; rootDir: string; keyOf: (f: FileExtract) => string; onWarn?: (m: string) => void } & Progress,
): Promise<TypesResult> {
  const { snapshot, checker: mainChecker } = await openChecker(
    api,
    todo.map((f) => f.absPath),
    opts.tsconfig,
    opts.rootDir,
  );
  opts.kick();
  opts.ready?.();
  opts.onProgress?.("types: checker ready");
  const retry: FileExtract[] = [];
  await runAll(todo, makeProcessor(mainChecker, opts.keyOf), res, opts, retry);
  opts.onProgress?.(`types: ${res.queried} files typed, ${res.failed} failed, ${retry.length} outside the project`);

  // Files outside the tsconfig program (scripts, configs...): open them so tsgo picks their default project.
  if (retry.length) {
    try {
      const snap2 = await snapshot.update({ openFiles: retry.map((f) => f.absPath) });
      const byProject = new Map<string, { checker: Checker; files: FileExtract[] }>();
      for (const f of retry) {
        const project = await snap2.getDefaultProjectForFile(f.absPath);
        if (!project) {
          res.failed++;
          continue;
        }
        const entry = byProject.get(String(project.id)) ?? { checker: project.checker, files: [] };
        entry.files.push(f);
        byProject.set(String(project.id), entry);
      }
      for (const { checker, files: group } of byProject.values()) {
        await runAll(group, makeProcessor(checker, opts.keyOf), res, opts);
      }
    } catch (e) {
      res.failed += retry.length;
      opts.onWarn?.(`types: fallback projects failed: ${(e as Error).message}`);
    }
  }
  return res;
}

async function runAll(
  files: FileExtract[],
  processFile: (f: FileExtract) => Promise<void>,
  res: TypesResult,
  opts: { onWarn?: (m: string) => void } & Progress,
  retry?: FileExtract[],
) {
  // Bounded concurrency across files; requests are pipelined over the IPC channel.
  let i = 0;
  const runners = Array.from({ length: Math.min(FILE_CONCURRENCY, files.length) }, async () => {
    while (i < files.length) {
      const f = files[i++]!;
      try {
        await processFile(f);
        res.queried++;
        opts.kick();
        opts.tick();
      } catch (e) {
        const msg = (e as Error).message ?? String(e);
        if (retry && msg.includes("source file not found")) {
          retry.push(f);
          continue;
        }
        res.failed++;
        opts.kick();
        opts.tick();
        if (res.failed <= 5) opts.onWarn?.(`types: ${f.absPath}: ${msg}`);
      }
    }
  });
  await Promise.all(runners);
}

function makeProcessor(checker: Checker, keyOf: (f: FileExtract) => string) {
  const str = (t: TType | undefined) => (t ? checker.typeToString(t, undefined, FORMAT).then(clip) : Promise.resolve(undefined));

  async function signatureOf(t: TType | undefined) {
    if (!t) return undefined;
    const [sig] = await checker.getSignaturesOfType(t, SignatureKind.Call);
    if (!sig) return undefined;
    const [params, ret] = await Promise.all([sig.getParameters(), checker.getReturnTypeOfSignature(sig)]);
    const paramTypes = params.length ? await checker.getTypeOfSymbol(params) : [];
    return { paramTypes, ret };
  }

  async function fillFn(target: DeclExtract | RawFn, t: TType | undefined) {
    const sig = await signatureOf(t);
    if (!sig) return undefined;
    const [ret, ...ptypes] = await Promise.all([str(sig.ret), ...sig.paramTypes.map(str)]);
    target.returnType = ret ?? target.returnType;
    target.params.forEach((p, i) => {
      if (ptypes[i]) p.type = ptypes[i];
    });
    return sig;
  }

  async function propsOf(t: TType): Promise<PropDef[]> {
    const all = await checker.getPropertiesOfType(t);
    if (!all.length) return [];
    // the project's own first (declared in one of its files, at least once), then the rest
    const from = new Map(all.map((s) => [s, s.declarations.length && !s.declarations.some((d) => !propSource(d.path)) ? propSource(s.declarations[0]!.path) : undefined]));
    const own = all.filter((s) => !from.get(s)).slice(0, MAX_OWN_PROPS);
    // React's capture-phase twins (`onClickCapture`…) left out: as many again, and rarely what's looked for
    const inherited = all.filter((s) => from.get(s) && !/^on[A-Z]\w*Capture$/.test(s.name)).slice(0, MAX_INHERITED_PROPS);
    const syms = [...own, ...inherited];
    const types = await checker.getTypeOfSymbol(syms);
    const strs = await Promise.all(types.map(str));
    return syms.map((s, i) => ({ name: s.name, type: strs[i], optional: !!(s.flags & SymbolFlags.Optional), ...(from.get(s) ? { from: from.get(s) } : {}) }));
  }

  async function fillHook(h: RawHook, types: (TType | undefined)[], calleeType: TType | undefined) {
    if (h.bindingPositions.length === 0) {
      const sig = await signatureOf(calleeType);
      h.returnType = sig ? await str(sig.ret) : undefined;
      return;
    }
    const strs = await Promise.all(types.map(str));
    if (h.bindingPositions.length === 1 && !h.arrayPattern) h.returnType = strs[0];
    else if (h.arrayPattern) h.returnType = clip(`[${strs.map((s) => s ?? "unknown").join(", ")}]`);
    else h.returnType = clip(`{ ${h.bindingNames.map((n, i) => `${n}: ${strs[i] ?? "unknown"}`).join("; ")} }`);
  }

  async function processFile(f: FileExtract) {
    // Collect all positions for one batched request.
    const positions: number[] = [];
    const slot = (pos: number) => positions.push(pos) - 1;
    const plan = f.decls.filter((d) => d.kind !== "type").map((d) => ({
      d,
      self: slot(d.pos),
      fns: d.functions.map((fn) => slot(fn.pos)),
      hooks: d.hooks.map((h) => ({
        h,
        bindings: h.bindingPositions.map(slot),
        callee: h.bindingPositions.length ? -1 : slot(h.calleePos),
      })),
    }));
    const types = await checker.getTypeAtPosition(f.absPath, positions);
    const at = (i: number) => (i >= 0 ? types[i] : undefined);

    await Promise.all(
      plan.flatMap(({ d, self, fns, hooks }) => [
        (async () => {
          const sig = await fillFn(d, at(self));
          if (d.kind === "component" && sig?.paramTypes[0]) {
            const props = await propsOf(sig.paramTypes[0]);
            if (props.length) d.props = mergeProps(d.props, props);
          }
        })(),
        ...d.functions.map((fn, i) => fillFn(fn, at(fns[i]!))),
        ...hooks.map(({ h, bindings, callee }) => fillHook(h, bindings.map(at), at(callee))),
      ]),
    );
    f.typesKey = keyOf(f);
  }

  return processFile;
}

/**
 * Where a declaration that isn't the project's is: its package (`@types/x` as `x`), or TypeScript's
 * lib (`lib.dom`); `undefined` for the project's own files.
 */
export function propSource(path: string): string | undefined {
  const nm = path.lastIndexOf("node_modules/");
  // TypeScript's own lib files: bundled with tsgo, or in its package
  const lib = /(?:^|[\\/])lib\.([\w.]+?)\.d\.ts$/.exec(path);
  if (lib && (nm < 0 || /[\\/]typescript[\\/]|native-preview/.test(path))) return `lib.${lib[1]!.split(".")[0]}`;
  if (nm < 0) return undefined;
  const parts = path.slice(nm + "node_modules/".length).split("/");
  const pkg = parts[0]!.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0]!;
  return pkg.startsWith("@types/") ? pkg.slice("@types/".length) : pkg;
}

/** Keep syntactic info (defaults) while preferring checker types. */
function mergeProps(syntactic: PropDef[] | undefined, checked: PropDef[]): PropDef[] {
  const byName = new Map((syntactic ?? []).map((p) => [p.name, p]));
  // the checker's types, with what the source says: defaults and the annotations as written
  const merged: PropDef[] = checked.map((p) => ({ ...p, default: byName.get(p.name)?.default, written: byName.get(p.name)?.written }));
  for (const p of syntactic ?? []) if (p.name.startsWith("...")) merged.push(p);
  return merged;
}

