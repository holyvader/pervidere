import type { Loc } from "@pervidere/schema";

// oxc returns ESTree nodes; we keep them loosely typed for speed of iteration.
// oxlint-disable-next-line typescript/no-explicit-any
export type N = any;

const SKIP_KEYS = new Set(["type", "start", "end", "range", "loc", "parent"]);

/** Depth-first walk. `enter` returning `false` skips children. */
export function walk(node: N, enter: (n: N, ancestors: N[]) => boolean | void, ancestors: N[] = []): void {
  if (!node || typeof node.type !== "string") return;
  if (enter(node, ancestors) === false) return;
  ancestors.push(node);
  for (const key in node) {
    if (SKIP_KEYS.has(key)) continue;
    const v = node[key];
    if (!v || typeof v !== "object") continue;
    if (Array.isArray(v)) {
      for (const c of v) if (c && typeof c.type === "string") walk(c, enter, ancestors);
    } else if (typeof v.type === "string") {
      walk(v, enter, ancestors);
    }
  }
  ancestors.pop();
}

export function isFunction(n: N): boolean {
  return (
    n?.type === "ArrowFunctionExpression" || n?.type === "FunctionExpression" || n?.type === "FunctionDeclaration"
  );
}

/**
 * The function a member holds: itself, or inside the call around it (`cache(async (id) => …)`,
 * `withTrace("x", async () => …)`); not a list's callback (`ITEMS.map(…)`).
 */
export function heldFunction(e: N, depth = 0): N | undefined {
  const x = unwrap(e);
  if (isFunction(x)) return x;
  if (x?.type !== "CallExpression" || depth > 3) return undefined;
  const callee = unwrap(x.callee);
  if (callee?.type === "MemberExpression" ? unwrap(callee.object)?.type !== "Identifier" || BUILT_IN_METHOD.test(memberName(callee.property) ?? "") : callee?.type !== "Identifier") return undefined;
  for (const a of x.arguments ?? []) {
    const fn = heldFunction(a, depth + 1);
    if (fn) return fn;
  }
  return undefined;
}

/** Methods of arrays, strings and the like: a call of one on a constant says nothing about the project's code. */
export const BUILT_IN_METHOD =
  /^(at|concat|entries|every|fill|filter|find|findIndex|findLast|findLastIndex|flat|flatMap|forEach|includes|indexOf|join|keys|lastIndexOf|map|pop|push|reduce|reduceRight|reverse|shift|slice|some|sort|splice|toReversed|toSorted|unshift|values|with|charAt|endsWith|match|matchAll|padEnd|padStart|repeat|replace|replaceAll|split|startsWith|substring|toLowerCase|toUpperCase|trim|trimEnd|trimStart|toString|toFixed|valueOf|hasOwnProperty|test|exec)$/;

/** Strip TS wrappers and parentheses. */
export function unwrap(n: N): N {
  while (
    n &&
    (n.type === "ParenthesizedExpression" ||
      n.type === "TSAsExpression" ||
      n.type === "TSSatisfiesExpression" ||
      n.type === "TSNonNullExpression" ||
      n.type === "TSTypeAssertion")
  ) {
    n = n.expression;
  }
  return n;
}

/** A hash of code ignoring its whitespace (like `git diff -w`): re-indenting isn't a change. */
export const codeHash = (code: string) => Bun.hash(code.replace(/\s+/g, "")).toString(36);

export class SourceText {
  private lineStarts: number[];
  constructor(readonly text: string) {
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
    this.lineStarts = starts;
  }
  loc(offset: number): Loc {
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - this.lineStarts[lo]! + 1 };
  }
  /** Where a declaration ends (line) and a hash of its source text: a diff tells changed declarations by it. */
  extent(start: number, end: number): { endLine: number; hash: string } {
    return { endLine: this.loc(Math.max(start, end - 1)).line, hash: codeHash(this.text.slice(start, end)) };
  }
  /** Source text as written (line breaks kept, common indentation removed), truncated. For previews. */
  raw(n: N, max = 4000): string {
    if (!n) return "";
    const lines = this.text.slice(n.start, n.end).split("\n");
    const indent = Math.min(...lines.slice(1).filter((l) => l.trim()).map((l) => l.match(/^\s*/)![0].length), Infinity);
    const s = [lines[0], ...lines.slice(1).map((l) => (Number.isFinite(indent) ? l.slice(indent) : l))].join("\n").trimEnd();
    return s.length > max ? s.slice(0, max - 1) + "…" : s;
  }

  /** Source slice with whitespace collapsed and truncated. */
  slice(n: N, max = 160): string {
    if (!n) return "";
    const s = this.text.slice(n.start, n.end).replace(/\s+/g, " ").trim();
    return s.length > max ? s.slice(0, max - 1) + "…" : s;
  }
}

export function containsJsx(n: N): boolean {
  let found = false;
  walk(n, (c) => {
    if (found) return false;
    if (c.type === "JSXElement" || c.type === "JSXFragment") {
      found = true;
      return false;
    }
  });
  return found;
}

export function memberName(n: N): string | undefined {
  if (!n) return undefined;
  if (n.type === "Identifier" || n.type === "JSXIdentifier") return n.name;
  if (n.type === "PrivateIdentifier") return "#" + n.name;
  if (n.type === "Literal" || n.type === "StringLiteral") return String(n.value);
  return undefined;
}

export const HOOK_RE = /^use[A-Z0-9]|^use$/;

/** A call's callee name: `f(…)` → f, `a.b.f(…)` → f. */
export function calleeName(call: N): string | undefined {
  const c = unwrap(call.callee);
  return c?.type === "Identifier" ? c.name : c?.type === "MemberExpression" ? c.property?.name : undefined;
}

/** Hooks whose callbacks run while the component mounts / renders (effects, queries, memos): code in them runs on load. */
const LOAD_HOOKS = /^(useEffect|useLayoutEffect|useInsertionEffect|useMemo|useQuery|useSuspenseQuery|useInfiniteQuery|useSuspenseInfiniteQuery|useQueries|useSuspenseQueries|useSWR|useSWRImmutable|useSWRInfinite|useSyncExternalStore|usePrefetchQuery|use)$/;
/** JSX attributes that take an event handler: `onClick`, `onSubmit`…, a form's `action` / `formAction`. */
const EVENT_PROP = /^(on[A-Z]\w*|action|formAction)$/;

/**
 * Whether code inside a component's or hook's body runs later, on an event, rather than while it
 * renders / mounts: inside a function that is an event handler (`onClick={() => save()}`, a local
 * `handleSubmit`, `function submit()`), a `useCallback` / `useMutation({ mutationFn })` callback.
 * Callbacks of effects and queries (`useEffect`, `useQuery({ queryFn })`, `useSWR`) run on load; a
 * callback handed to any other call (`.map`, `.then`, `Promise.all`) is read through to the function
 * around it. `self`: an identifier handed as a value (`onClick={save}`, `useQuery({ queryFn: load })`).
 * `loads`: functions of the body known to run on load (`loadedFunctions`).
 */
export function runsOnEvent(anc: N[], body: N, self?: N, loads: ReadonlySet<string> | undefined = LOADED.get(body)): boolean {
  if (CALLED_THROUGH.has(body)) return false;
  // how a function (or a function handed as a value) at `fn`, child of anc[at], is run
  const judge = (fn: N, at: number): "load" | "event" | "through" => {
    let k = at;
    let arg = fn;
    while (k >= 0 && (anc[k]?.type === "ParenthesizedExpression" || anc[k]?.type?.startsWith("TS"))) arg = anc[k--];
    const p = anc[k];
    if (!p) return "load";
    // a class component's lifecycle methods run on load, its other methods on events
    if (p.type === "MethodDefinition") return (p.kind === "get" || /^(render|constructor|componentDidMount|componentDidUpdate|getDerivedStateFromProps|ng(OnInit|OnChanges|DoCheck|After\w+)|beforeCreate|created|beforeMount|mounted|setup|serverPrefetch|asyncData)$/.test(memberName(p.key) ?? "")) ? "load" : "event";
    if (p.type === "JSXExpressionContainer") {
      const attr = anc[k - 1];
      return attr?.type === "JSXAttribute" && (EVENT_PROP.test(attr.name?.name ?? "") || (attr.name?.type === "JSXNamespacedName" && /^on(capture)?$/.test(attr.name.namespace?.name ?? ""))) ? "event" : "load";
    }
    let call: N | undefined;
    if (p.type === "CallExpression" && p.arguments?.includes(arg)) call = p;
    else if (p.type === "Property" && p.value === arg && anc[k - 1]?.type === "ObjectExpression" && anc[k - 2]?.type === "CallExpression" && anc[k - 2].arguments?.includes(anc[k - 1])) call = anc[k - 2];
    else if (p.type === "Property" && p.value === arg) {
      // `{ onClick: save }` handed somewhere: an event when named like one
      return EVENT_PROP.test(memberName(p.key) ?? "") ? "event" : self ? "load" : "event";
    }
    if (!call) return self ? "load" : "event";
    const name = calleeName(call) ?? "";
    if (HOOK_RE.test(name)) return LOAD_HOOKS.test(name) ? "load" : "event";
    return "through";
  };
  if (self) {
    const r = judge(self, anc.length - 1);
    if (r !== "through") return r === "event";
  }
  for (let i = anc.length - 1; i >= 0; i--) {
    const a = anc[i];
    if (a === body) return false;
    if (isFunction(a)) {
      const name = a.type === "FunctionDeclaration" ? a.id?.name : anc[i - 1]?.type === "VariableDeclarator" ? anc[i - 1].id?.name : anc[i - 1]?.type === "MethodDefinition" ? memberName(anc[i - 1].key) : undefined;
      if (name && loads?.has(name)) return false;
      const r = judge(a, i - 1);
      if (r !== "through") return r === "event";
    }
  }
  return false;
}

/**
 * The functions of a component's body that run while it loads: called (or handed on: `onMounted(load)`)
 * by its top-level code, its lifecycle, or another of them. `called`: names its template calls as it renders.
 */
export function loadedFunctions(body: N, called: Iterable<string> = []): Set<string> {
  const loads = new Set(called);
  const uses: { name: string; anc: N[]; self?: N }[] = [];
  walk(body, (n, anc) => {
    if (n.type === "CallExpression") {
      const c = unwrap(n.callee);
      if (c?.type === "Identifier") uses.push({ name: c.name, anc: [...anc] });
      else if (c?.type === "MemberExpression" && unwrap(c.object)?.type === "ThisExpression") uses.push({ name: memberName(c.property) ?? "", anc: [...anc] });
      for (const a of n.arguments ?? []) if (a?.type === "Identifier") uses.push({ name: a.name, anc: [...anc, n], self: a });
    }
  });
  for (let grew = true; grew; ) {
    grew = false;
    for (const u of uses)
      if (!loads.has(u.name) && !runsOnEvent(u.anc, body, u.self, loads)) {
        loads.add(u.name);
        grew = true;
      }
  }
  LOADED.set(body, loads);
  return loads;
}
/** Bodies whose functions run when a caller says (a store's actions): the caller's time is theirs. */
export const CALLED_THROUGH = new WeakSet<object>();
/** What `loadedFunctions` found, for whoever reads the same body next. */
const LOADED = new WeakMap<object, ReadonlySet<string>>();
