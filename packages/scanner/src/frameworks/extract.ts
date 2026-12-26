import type { ImportType, Navigation } from "@pervidere/schema";
import type { DeclExtract, DeclKind, FileExtract, RawJsxNode, RawRef } from "../extract/types.ts";
import type { N, SourceText } from "../extract/util.ts";
import { backendExtract } from "./backend/extract.ts";
import { codeRoutesExtract } from "./code-routes/extract.ts";
import { angularExtract } from "./angular/extract.ts";
import { dataExtract } from "./data/extract.ts";
import { databaseExtract } from "./database/extract.ts";
import { electronExtract } from "./electron/extract.ts";
import { nestExtract } from "./nest/extract.ts";
import { nextExtract } from "./next/extract.ts";
import { reactComponents, reactExtract } from "./react/extract.ts";
import { reactRouterExtract } from "./react-router/extract.ts";
import { trpcExtract } from "./trpc/extract.ts";
import { tanstackRouterExtract } from "./tanstack-router/extract.ts";

/*
 * Adapters' parts of per-file extraction: called from the core extractor (extract/index.ts) during
 * its walk over a file's oxc AST, in the scan's worker threads. They run for every file whatever the
 * project (a file's extract is cached on its own), so they must be cheap, synchronous and leave only
 * plain, serializable data on the extract. Adapters' extract fields go on FileExtract / DeclExtract.
 */

export interface ExtractTools {
  src: SourceText;
  /** Adds a file it needs (a template, a stylesheet) to the file's imports. */
  addImport(specifier: string, template?: true): void;
  /** What a class's fields are, by `this.<name>`. */
  instancesOf(classBody: N): Map<string, string>;
}

export interface ExtractHooks {
  id: string;
  /** Before the core reads the file: may put code written in place (a route's handler) into declarations of its own (`add`), leaving its name there. */
  prepare?(program: N, out: FileExtract, t: ExtractTools, add: (c: DeclCandidate) => void): void;
  /** A module-level `export` of a declaration (`export const config = …`, `export function …`). */
  exportedDecl?(decl: N, out: FileExtract, t: ExtractTools): void;
  /** A module-level variable with an initializer. True: it's the adapter's (not a declaration of the file). */
  moduleVar?(name: string, init: N, out: FileExtract, t: ExtractTools): boolean;
  /** What a class is, when a decorator or the like says so (`@Component`): instead of the component model's answer. */
  classKind?(cls: N): DeclKind | undefined;
  /** A class declaration, after the core read it. */
  classDecl?(cls: N, decl: DeclExtract, t: ExtractTools): void;
  /** A whole file that isn't a script (a template). True: read. */
  otherFile?(absPath: string, text: string, out: FileExtract, src: SourceText): boolean;
  /** A declaration's body (`fn`: the function, for its parameters), after the core read it. */
  declBody?(body: N, fn: N | undefined, decl: DeclExtract, t: ExtractTools): void;
  /**
   * Where code sends the user or a request: called for every node of a declaration's body (one walk
   * for all adapters). `add` a navigation; `pathOf` reads an in-app path as written ("/blog/[…]"), or
   * undefined.
   */
  navigation?(n: N, add: (via: Navigation["via"], href: string | undefined) => void, pathOf: (e: N) => string | undefined): void;
  /** The import type of `import()` inside a call to this function (`lazy` → "lazy", `dynamic` → "next-dynamic"). */
  dynamicImport?(callee: string): ImportType | undefined;
  /** The whole file, once, after the core read it (a route config file). */
  program?(program: N, out: FileExtract, t: ExtractTools): void;
}

/** In a fixed order (decl fields are filled in it). */
export const EXTRACT_HOOKS: ExtractHooks[] = [trpcExtract, backendExtract, electronExtract, dataExtract, databaseExtract, nestExtract, nextExtract, reactRouterExtract, tanstackRouterExtract, codeRoutesExtract, angularExtract, reactExtract];

/** Something at module level that may be a declaration: a function, a class, an object of functions, or a component a factory makes. */
export interface DeclCandidate {
  local: string;
  fn?: N;
  cls?: N;
  /** An object constant with functions in it (`const api = { get: async () => … }`): its members' code is its. */
  obj?: N;
  /** A component a factory makes (`const Stack = wrapComponent(MantineStack)`, `` styled.div`…` ``): the call. */
  factory?: N;
  nameNode?: N;
  /** What it is, when known already (a request handler, whatever it returns). */
  kind?: DeclKind;
  /** A store (Pinia): a hook whose functions are called through it. */
  store?: true;
  /** Its function came out of a wrapper call (`memo(…)`, `forwardRef(…)`). */
  wrapped: boolean;
}

/**
 * How a UI framework's components show in plain JS / TS: which declarations are components and hooks,
 * what wraps a component, what a component renders (its render tree), where its props are. One model
 * reads a file (React for JS / TS today; a Vue or Svelte adapter brings its own for its files).
 */
export interface ComponentModel {
  id: string;
  /** Per file: `src` is the file's text. */
  session(src: SourceText): ComponentSession;
}

export interface ComponentSession {
  /** A wrapper call (`memo(forwardRef(fn))`) → what it wraps (a function or an identifier); undefined if it isn't one. */
  unwrapWrapper(call: N): N | undefined;
  /** Whether `const <name> = <init>` (a call or tagged template that isn't a wrapper) makes a component. */
  isFactory(name: string, init: N): boolean;
  /** A candidate's kind. `fileUseServer`: the file starts with "use server". */
  classify(c: DeclCandidate, directives: string[], fileUseServer: boolean): DeclKind;
  /**
   * What a candidate renders: its render tree, the components it renders (its helpers' and callbacks'
   * JSX too), and the parameter holding its props.
   */
  render(c: DeclCandidate, kind: DeclKind): { tree: RawJsxNode[]; renders: RawRef[]; propsParam?: N };
  /** Whether a call by this name is a hook (`useState`, `store.useX`). */
  isHook(name: string): boolean;
  /** `const f = useCallback(fn)` → fn: a function of the body (undefined if `init` isn't one). */
  innerFunction(init: N): N | undefined;
  /** Elements rendered by module-level code (`createRoot(…).render(<App />)`); `isDecl` skips declarations' own nodes. */
  loose(stmts: N[], isDecl: (n: N) => boolean): { tree: RawJsxNode[]; renders: RawRef[] };
}

/** The component model for JS / TS files. */
export const COMPONENT_MODEL: ComponentModel = reactComponents;
