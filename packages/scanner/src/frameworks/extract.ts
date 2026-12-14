import type { DeclExtract, FileExtract } from "../extract/types.ts";
import type { N, SourceText } from "../extract/util.ts";
import { dataExtract } from "./data/extract.ts";
import { nextExtract } from "./next/extract.ts";
import { tanstackRouterExtract } from "./tanstack-router/extract.ts";

/*
 * Adapters' parts of per-file extraction: called from the core extractor (extract/index.ts) during
 * its walk over a file's oxc AST, in the scan's worker threads. They run for every file whatever the
 * project (a file's extract is cached on its own), so they must be cheap, synchronous and leave only
 * plain, serializable data on the extract. Adapters' extract fields go on FileExtract / DeclExtract.
 */

export interface ExtractTools {
  src: SourceText;
}

export interface ExtractHooks {
  id: string;
  /** A module-level `export` of a declaration (`export const config = …`, `export function …`). */
  exportedDecl?(decl: N, out: FileExtract, t: ExtractTools): void;
  /** A module-level variable with an initializer. True: it's the adapter's (not a declaration of the file). */
  moduleVar?(name: string, init: N, out: FileExtract, t: ExtractTools): boolean;
  /** A declaration's body (`fn`: the function, for its parameters), after the core read it. */
  declBody?(body: N, fn: N | undefined, decl: DeclExtract, t: ExtractTools): void;
}

/** In a fixed order (decl fields are filled in it). */
export const EXTRACT_HOOKS: ExtractHooks[] = [dataExtract, nextExtract, tanstackRouterExtract];
