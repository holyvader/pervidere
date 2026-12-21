import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FileExtract } from "./extract/types.ts";

/** Bump when extract output changes shape/semantics to invalidate caches. */
export const EXTRACT_VERSION = 36; // 36: whether a component's or hook's calls and API calls run on an event (a handler, useCallback, useMutation) rather than on load (RawRef.event, ApiCall.event), for the endpoints of a route. 35: API calls behind services: URLs with `{name}` for constants / parameters (FileExtract.consts, RawRef.args), more HTTP clients (`this.http`, `axios({ url })`, any `…Instance`), instances as aliases, `superClass`, `this.m()` / `super.m()`. 34: where a render condition is decided (Condition.at / side, render trees only) and a call's column (col), for the coverage lens. 33: React Router route configs (routeConfig) and its navigation (Link to, navigate, Form action, fetchers). 32: where a component's props come from (`from`: a package, lib.dom). 31: types read with TypeScript 5 configs (baseUrl) rewritten for tsgo, so aliased imports resolve. 30: a constructor's parameter properties as parameters (name and type). 29 (28 was a partial version of it): calls' method (`Foo.m()`, through instances), the class method they're made from; class methods' endLine and their types' refs. 27: where a component renders its own props (JSX slots). 26: module-level constants made by a call (madeBy). 25: a call's line. 24: API calls, React Query queries / mutations / invalidations. 23: TanStack file routes (fileRoute). 22: a factory component's wrapped component as its render tree's element. 21: factory components through Object.assign(call(…)) and a JSX-rendering function argument. 20: files' line count. 19: object constants, factory components, cache(), JSX in helpers, values as uses, module-level callbacks. 18: hashes ignore whitespace. 17: return statements' hash. 16: 16: annotations as written (props / params / return). 15: 15: types printed without truncation. 14: 14: declarations' endLine + source hash (diffs). 13: 13: "use cache", cacheLife / cacheTag, revalidateTag / updateTag, plain fetch()

export function cachePath(rootDir: string) {
  return join(rootDir, ".explorer", "cache", `extract-v${EXTRACT_VERSION}.json`);
}

export function loadCache(rootDir: string): Map<string, FileExtract> {
  const p = cachePath(rootDir);
  if (!existsSync(p)) return new Map();
  try {
    const data = JSON.parse(readFileSync(p, "utf8")) as FileExtract[];
    return new Map(data.map((f) => [f.absPath, f]));
  } catch {
    return new Map();
  }
}

export function saveCache(rootDir: string, files: Iterable<FileExtract>) {
  const p = cachePath(rootDir);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, JSON.stringify([...files]));
}
