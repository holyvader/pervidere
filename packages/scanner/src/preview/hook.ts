/// <reference lib="dom" />
/*
 * The live preview's page script, served by the proxy as `(${pvPreviewHook})()` in a <script> it puts
 * first in <head>, so it runs before React. Self-contained on purpose (it's sent as its source text):
 * no imports, no outside names, nothing a compiler would add helpers for.
 *
 * It installs React's DevTools hook (or wraps one already there), and after each commit lists the
 * component instances on screen — client components by their fibers, server components by React's
 * `_debugInfo` — each with the stack frame where its JSX was written. The frames go to the proxy
 * (`/__pv_preview/resolve`: source maps) and the list to the viewer (postMessage to the parent). The
 * viewer answers with the instances to mark; this script draws those marks over the page (a shadow
 * root, pointer-events off), and in inspect mode turns a click into a pick. `viewers`: the origins
 * allowed to talk to it (the proxy puts them in): messages from anyone else are ignored.
 *
 * Lazy components (React.lazy, next/dynamic, a route's chunks) are simply there once they've
 * rendered: each commit lists what's on screen again.
 */
export function pvPreviewHook(viewers: string[]): void {
  const w = window as unknown as Record<string, any>;
  if (w.__pvPreview || window.parent === window) return;
  w.__pvPreview = true;

  // The page runs on another site than the viewer framing it: Chromium drops cookies that aren't
  // SameSite=None there (Lax is the default). The proxy rewrites the server's (previewCookie in
  // proxy.ts); this does the same for the page's own `document.cookie = …`.
  try {
    const desc = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
    if (desc?.get && desc.set) {
      const get = desc.get;
      const set = desc.set;
      Object.defineProperty(document, "cookie", {
        configurable: true,
        get() {
          return get.call(document);
        },
        set(v: unknown) {
          const parts = String(v).split(";");
          const kept = parts.slice(1).filter((p) => !/^\s*(domain|samesite|secure|partitioned)\s*(=|$)/i.test(p));
          set.call(document, [parts[0]!.trim(), ...kept.map((p) => p.trim()).filter(Boolean), "SameSite=None", "Secure", "Partitioned"].join("; "));
        },
      });
    }
  } catch {
    /* the page's cookies as they are */
  }

  type Inst = { id: number; name: string; server: boolean; frame: string | null; fibers: any[]; parent: number | undefined };
  const COMPONENT = new Set([0, 1, 11, 14, 15]);
  const HOST = 5;
  const TEXT = 6;
  const OFFSCREEN = 22;
  const roots = new Set<any>();
  const fiberIds = new WeakMap<object, number>();
  const infoIds = new WeakMap<object, number>();
  let nextId = 1;
  let insts = new Map<number, Inst>();
  const siteCache = new Map<string, unknown>();
  let marks = new Map<number, { label: string; change?: string }>();
  let inspect = true;
  let labels: "changed" | "all" | "none" = "changed";
  let hover: number | undefined;
  let flash: { ids: number[]; until: number; tone?: "change" } | undefined;
  /** The element shown in the viewer's details: each of its instances outlined, until another is. */
  let selected = new Set<number>();
  /** The hover last told the viewer (id and box), so it's said once per change. */
  let hoverSaid = "";
  let lastSent = "";
  /** While the viewer takes a screenshot: the only marks drawn (the changed components' outlines, or none). */
  let capture: Map<number, { label: string; change?: string }> | undefined;
  /** The screenshot under way: the scroll to go back to, the fixed / sticky elements hidden after its first slice. */
  let shot: { x: number; y: number; hid: { el: HTMLElement; was: string; prio: string }[]; hiding: boolean; keep: Node[]; timer: ReturnType<typeof setTimeout> } | undefined;
  /** Debug on (the viewer's toggle): renders are counted and the watched instances' values sent after each commit. */
  let debug = false;
  let watch = new Set<number>();
  /** Per instance: renders since it mounted, the props changed in its last render, the fiber seen at the last commit. */
  const renders = new Map<number, { n: number; changed: string[]; hooks: number[]; context: boolean; byEdit?: boolean; seen: any }>();
  /** When the viewer last set an instance's props or state: the renders right after are that edit's. */
  const editAt = new Map<number, number>();
  /** Renders already told the viewer (only changes are sent). */
  const rendersSaid = new Map<number, number>();
  /** Props set from the viewer, per instance (key → the value set): in effect while the prop still is that value. */
  const overrides = new Map<number, Map<string, unknown>>();

  // only the viewers that started the proxy hear from this page, and only they are listened to
  const post = (msg: Record<string, unknown>) => {
    for (const origin of viewers) window.parent.postMessage({ pv: "preview", ...msg }, origin);
  };

  // ── the page's errors (a flow's "App error" step): at most 20 in 10 s ──
  let said: number[] = [];
  const problem = (text: string, stack?: unknown) => {
    const now = Date.now();
    said = said.filter((t) => now - t < 10_000);
    if (!text || said.length >= 20) return;
    said.push(now);
    post({ type: "problem", href: location.href, text: text.slice(0, 4000), ...(typeof stack === "string" ? { stack: stack.slice(0, 4000) } : {}) });
  };
  const errorText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));
  addEventListener("error", (e: any) => {
    // an image or a script that didn't load has no message
    if (e.message) problem(e.error ? errorText(e.error) : e.message, e.error?.stack);
  });
  addEventListener("unhandledrejection", (e: any) => problem(errorText(e.reason), e.reason?.stack));
  const logError = console.error;
  console.error = function (this: unknown, ...args: unknown[]) {
    try {
      const rest = args.slice(1);
      const head = typeof args[0] === "string" ? args[0].replace(/%[sdioOc]/g, (m) => (rest.length ? (m === "%c" ? (rest.shift(), "") : errorText(rest.shift())) : m)) : args.length ? errorText(args[0]) : "";
      problem([head, ...rest.map(errorText)].join(" "), args.find((a): a is Error => a instanceof Error)?.stack);
    } catch {
      /* a value that can't be written as text: the console still gets it */
    }
    return logError.apply(this, args);
  };

  // ── React's DevTools hook ────────────────────────────────────────────────────────────────────────
  const onCommit = (root: any) => {
    roots.add(root);
    if (debug) countRenders(root);
    schedule();
  };
  const existing = w.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  if (existing && typeof existing === "object") {
    const orig = existing.onCommitFiberRoot;
    existing.onCommitFiberRoot = function (this: unknown, id: unknown, root: any, ...rest: unknown[]) {
      onCommit(root);
      return typeof orig === "function" ? orig.call(this, id, root, ...rest) : undefined;
    };
  } else {
    const renderers = new Map();
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      renderers,
      supportsFiber: true,
      isDisabled: false,
      inject(r: unknown) {
        const id = renderers.size + 1;
        renderers.set(id, r);
        return id;
      },
      onCommitFiberRoot: (_id: unknown, root: any) => onCommit(root),
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      checkDCE() {},
    };
  }

  /** React's build: a renderer's `bundleType` is 1 in development, 0 in production. */
  const reactBuild = (): "dev" | "prod" | "none" => {
    const list = [...(w.__REACT_DEVTOOLS_GLOBAL_HOOK__?.renderers?.values?.() ?? [])] as { bundleType?: number }[];
    return !list.length ? "none" : list.some((r) => r.bundleType === 1) ? "dev" : "prod";
  };

  // ── what's on screen ─────────────────────────────────────────────────────────────────────────────
  const nameOf = (type: any): string => {
    if (!type) return "";
    if (typeof type === "function") return type.displayName || type.name || "";
    if (typeof type === "object") return type.displayName || nameOf(type.type) || nameOf(type.render) || "";
    return "";
  };
  /** The frame that wrote the JSX: after React's own top frame and the JSX factory, before React's bottom frame. */
  const frameOf = (stack: unknown): string | null => {
    const text = typeof stack === "string" ? stack : stack && typeof (stack as any).stack === "string" ? (stack as any).stack : "";
    if (!text) return null;
    const lines = text.split("\n");
    const out: string[] = [];
    for (let i = lines[0].includes("react-stack-top-frame") ? 1 : 0; i < lines.length; i++) {
      if (lines[i].includes("react_stack_bottom_frame") || lines[i].includes("react-stack-bottom-frame")) break;
      out.push(lines[i]);
    }
    // out[0] is the JSX factory (jsx, jsxDEV, createElement, fakeJSXCallSite)
    return out[1] ?? null;
  };
  const idOfFiber = (f: any) => fiberIds.get(f) ?? (f.alternate ? fiberIds.get(f.alternate) : undefined);
  const hidden = (f: any) => f.tag === OFFSCREEN && f.memoizedState !== null;

  // ── debug: renders and values ────────────────────────────────────────────────────────────────────
  /**
   * After a commit: each component whose fiber at its place is a new one that did work rendered (as
   * React DevTools tells it: a skipped subtree keeps the very fibers seen last time). Its props that
   * changed by identity are kept. At most MAX_FIBERS visited, so a huge page can't stall a commit.
   */
  const MAX_FIBERS = 20000;
  const countRenders = (root: any) => {
    let visited = 0;
    const walk = (f: any) => {
      for (; f && visited < MAX_FIBERS; f = f.sibling) {
        visited++;
        if (COMPONENT.has(f.tag) && nameOf(f.type)) {
          let id = idOfFiber(f);
          if (id === undefined) fiberIds.set(f, (id = nextId++));
          const r = renders.get(id);
          if (!r) renders.set(id, { n: 1, changed: [], hooks: [], context: false, seen: f });
          else if (r.seen !== f) {
            r.seen = f;
            if (f.flags & 1) {
              r.n++;
              r.byEdit = (editAt.get(id) ?? 0) > Date.now() - 500;
              // why: the props that changed, the hooks whose state did, a context it reads
              const prev = f.alternate;
              const before = prev?.memoizedProps ?? {};
              const now = f.memoizedProps ?? {};
              r.changed = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((k) => k !== "children" && before[k] !== now[k]);
              r.hooks = [];
              if (prev && f.tag !== 1) {
                let a = prev.memoizedState;
                let b = f.memoizedState;
                for (let i = 0; a && b && typeof a === "object" && typeof b === "object" && "next" in b && i < 200; i++, a = a.next, b = b.next) if (b.queue && typeof b.queue.dispatch === "function" && a.memoizedState !== b.memoizedState) r.hooks.push(i);
              } else if (prev && f.tag === 1 && prev.memoizedState !== f.memoizedState) r.hooks.push(-1);
              r.context = false;
              for (let c = f.dependencies?.firstContext, d = prev?.dependencies?.firstContext; c; c = c.next, d = d?.next) if (!d || c.memoizedValue !== d.memoizedValue) r.context = true;
            }
          }
        }
        if (!hidden(f)) walk(f.child);
      }
    };
    walk(root.current?.child);
  };

  /** Caps on a value sent: levels, keys / items per level, string length (an expand sends deeper / longer). */
  const DEPTH = 3;
  const KEYS = 50;
  const ITEMS = 100;
  const STR = 200;
  const ctorName = (v: any): string | undefined => {
    const proto = Object.getPrototypeOf(v);
    if (proto === null || proto === Object.prototype) return undefined;
    const n = proto?.constructor?.name;
    return typeof n === "string" && n !== "Object" ? n : undefined;
  };
  const hintOf = (v: any): string => {
    if (Array.isArray(v)) return `Array(${v.length})`;
    if (v instanceof Map) return `Map(${v.size})`;
    if (v instanceof Set) return `Set(${v.size})`;
    let n = 0;
    for (const k in v) if (Object.prototype.hasOwnProperty.call(v, k) && ++n > KEYS) break;
    return `${ctorName(v) ?? "Object"}(${n > KEYS ? `${KEYS}+` : n})`;
  };
  /** The first `n` of an iterator, without copying the rest (a Map of 200k entries). */
  const firstOf = <T,>(it: Iterator<T>, n: number): T[] => {
    const out: T[] = [];
    for (let r = it.next(); !r.done && out.length < n; r = it.next()) out.push(r.value);
    return out;
  };
  const enc = (v: any, depth: number, seen: any[], str = STR): any => {
    switch (typeof v) {
      case "string":
        return v.length > str ? { t: "string", v: v.slice(0, str), cut: v.length } : { t: "string", v };
      case "number":
        return { t: "number", v: Number.isFinite(v) ? v : String(v) };
      case "bigint":
        return { t: "bigint", v: String(v) };
      case "boolean":
        return { t: "boolean", v };
      case "undefined":
        return { t: "undefined" };
      case "symbol":
        return { t: "symbol", v: String(v.description ?? "") };
      case "function":
        return { t: "function", name: v.displayName || v.name || "" };
    }
    if (v === null) return { t: "null" };
    try {
      if (v.$$typeof === Symbol.for("react.transitional.element") || v.$$typeof === Symbol.for("react.element")) return { t: "element", name: nameOf(v.type) || (typeof v.type === "string" ? v.type : "") };
      if (typeof Node !== "undefined" && v instanceof Node) return { t: "dom", name: v.nodeName.toLowerCase() };
      if (v instanceof Date) return { t: "date", v: Number.isNaN(v.getTime()) ? "Invalid Date" : v.toISOString() };
      if (typeof v.then === "function") return { t: "promise" };
      if (seen.includes(v)) return { t: "cycle" };
      if (depth <= 0) return { t: "more", hint: hintOf(v) };
      const down = [...seen, v];
      if (Array.isArray(v)) return { t: "array", len: v.length, items: v.slice(0, ITEMS).map((x) => enc(x, depth - 1, down, str)) };
      if (v instanceof Map) return { t: "map", size: v.size, entries: firstOf(v.entries(), ITEMS).map(([k, x]) => [enc(k, depth - 1, down, str), enc(x, depth - 1, down, str)]) };
      if (v instanceof Set) return { t: "set", size: v.size, items: firstOf(v.values(), ITEMS).map((x) => enc(x, depth - 1, down, str)) };
      // own enumerable keys, stopping past the cap (a 200k-key object isn't listed whole); a getter
      // isn't run (it may do something): it's fetched only when opened
      const entries: [string, any][] = [];
      let more = 0;
      for (const k in v) {
        if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
        if (entries.length >= KEYS) {
          if (++more >= 1000) break;
          continue;
        }
        const d = Object.getOwnPropertyDescriptor(v, k);
        entries.push([k, d && d.get ? { t: "more", hint: "(getter)" } : enc(d ? d.value : v[k], depth - 1, down, str)]);
      }
      const out: any = { t: "object", entries };
      const name = ctorName(v);
      if (name) out.name = name;
      if (more) out.more = more;
      return out;
    } catch {
      // a getter that throws, a revoked proxy
      return { t: "undefined" };
    }
  };
  /** A hook by its shape (React keeps no names): state with a dispatcher, an effect, a ref, a memo; else other. */
  const hooksOf = (f: any): { kind: string; index: number; raw: any }[] => {
    const out: { kind: string; index: number; raw: any }[] = [];
    let i = 0;
    for (let h = f.memoizedState; h && typeof h === "object" && "next" in h && i < 200; h = h.next, i++) {
      const m = h.memoizedState;
      if (h.queue && typeof h.queue.dispatch === "function") out.push({ kind: "state", index: i, raw: m });
      else if (m && typeof m === "object" && "create" in m && "deps" in m) out.push({ kind: "effect", index: i, raw: m.deps });
      else if (m && typeof m === "object" && !Array.isArray(m) && Object.keys(m).length === 1 && "current" in m) out.push({ kind: "ref", index: i, raw: m.current });
      else if (Array.isArray(m) && m.length === 2 && (m[1] === null || Array.isArray(m[1]))) out.push({ kind: "memo", index: i, raw: m[0] });
      else out.push({ kind: "other", index: i, raw: m });
    }
    return out;
  };
  /** A server component's _debugInfo entry (an instance with no fiber of its own). */
  const infoOf = (inst: Inst): any => (inst.server ? inst.fibers[0]?._debugInfo?.find((e: any) => infoIds.get(e) === inst.id) : undefined);
  /** The fiber holding an instance's values now (React swaps a fiber and its alternate each render). */
  const liveFiber = (inst: Inst): any => {
    const f = inst.fibers[0];
    const r = f && renders.get(inst.id);
    return r?.seen ?? f;
  };
  const sectionOf = (inst: Inst, section: string): any => {
    if (inst.server) return section === "props" ? infoOf(inst)?.props : undefined;
    const f = liveFiber(inst);
    if (section === "props") return f.memoizedProps;
    if (section === "state") return f.tag === 1 ? f.memoizedState : undefined;
    if (section === "contexts") return contextsOf(f).map((c) => c.value);
    return f.tag === 1 ? undefined : hooksOf(f).map((h) => h.raw);
  };
  /** The contexts a fiber read in its last render (useContext / use), by their display name. */
  const contextsOf = (f: any): { name: string; value: unknown }[] => {
    const out: { name: string; value: unknown }[] = [];
    for (let c = f.dependencies?.firstContext; c && out.length < 30; c = c.next) out.push({ name: c.context?.displayName || "Context", value: c.memoizedValue });
    return out;
  };
  const isFunctionComponent = (f: any) => f.tag === 0 || f.tag === 11 || f.tag === 15;
  const valuesOf = (inst: Inst): any => {
    const r = renders.get(inst.id);
    const out: any = { id: inst.id, renders: r?.n ?? 0 };
    if (r?.changed.length) out.changed = r.changed;
    if (r?.hooks.length) out.changedHooks = r.hooks;
    if (r?.context) out.contextChanged = true;
    if (r?.byEdit) out.byEdit = true;
    if (inst.server) {
      const props = infoOf(inst)?.props;
      if (props) out.props = enc(props, DEPTH, []);
      out.server = true;
      out.readOnly = "A server component: it renders on the server, so its props can't be set here. Change what its parent passes, or the data it reads.";
      return out;
    }
    const f = liveFiber(inst);
    out.props = enc(f.memoizedProps ?? {}, DEPTH, []);
    const ctx = contextsOf(f);
    if (ctx.length) out.contexts = ctx.map((c) => ({ name: c.name, value: enc(c.value, DEPTH - 1, []) }));
    if (f.tag === 1) out.state = enc(f.memoizedState, DEPTH, []);
    else if (isFunctionComponent(f)) out.hooks = hooksOf(f).map((h) => ({ kind: h.kind, index: h.index, value: enc(h.raw, DEPTH - 1, []) }));
    const set = overrides.get(inst.id);
    if (set) {
      for (const [k, v] of set) if (f.memoizedProps?.[k] !== v) set.delete(k);
      if (set.size) out.overridden = [...set.keys()];
      else overrides.delete(inst.id);
    }
    if (!editor()) out.readOnly = "React's production build can't change props";
    return out;
  };
  /** React's DevTools overrides (development builds only). */
  const editor = (): any => {
    for (const r of w.__REACT_DEVTOOLS_GLOBAL_HOOK__?.renderers?.values?.() ?? []) if (r && typeof r.overrideProps === "function") return r;
    return undefined;
  };
  let valuesSaid = "";
  const sendValues = (force = false) => {
    if (!debug || !watch.size) return;
    const items = [...watch].map((id) => insts.get(id)).filter((i): i is Inst => !!i).map(valuesOf);
    const text = JSON.stringify(items);
    if (!force && text === valuesSaid) return;
    valuesSaid = text;
    post({ type: "values", items });
  };
  const sendRenders = () => {
    if (!debug) return;
    const counts: [number, number][] = [];
    for (const id of insts.keys()) {
      const n = renders.get(id)?.n ?? 0;
      if (rendersSaid.get(id) !== n) {
        rendersSaid.set(id, n);
        counts.push([id, n]);
      }
    }
    if (counts.length) post({ type: "renders", counts });
  };

  const collect = () => {
    const next = new Map<number, Inst>();
    const walk = (f: any, parent: number | undefined) => {
      for (; f; f = f.sibling) {
        if (hidden(f)) continue;
        let p = parent;
        // server components: entries in _debugInfo (shared by every fiber they returned)
        const info = f._debugInfo;
        if (Array.isArray(info)) {
          for (const e of info) {
            if (!e || typeof e.name !== "string" || !e.name) continue;
            let id = infoIds.get(e);
            if (id === undefined) infoIds.set(e, (id = nextId++));
            let inst = next.get(id);
            if (!inst) next.set(id, (inst = { id, name: e.name, server: true, frame: frameOf(e.debugStack ?? e.stack), fibers: [], parent: p }));
            inst.fibers.push(f);
            p = id;
          }
        }
        if (COMPONENT.has(f.tag)) {
          let id = idOfFiber(f);
          if (id === undefined) fiberIds.set(f, (id = nextId++));
          const name = nameOf(f.type);
          if (name) {
            next.set(id, { id, name, server: false, frame: frameOf(f._debugStack), fibers: [f], parent: p });
            p = id;
          }
        }
        walk(f.child, p);
      }
    };
    for (const r of roots) walk(r.current?.child, undefined);
    insts = next;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When the commits waiting to be reported began: a page that keeps rendering still reports every MAX_WAIT ms. */
  let waitingSince = 0;
  const MAX_WAIT = 250;
  const schedule = () => {
    clearTimeout(timer);
    const now = Date.now();
    if (!waitingSince) waitingSince = now;
    timer = setTimeout(report, now - waitingSince >= MAX_WAIT ? 0 : 120);
  };

  const report = async () => {
    waitingSince = 0;
    collect();
    // what's gone from the page is forgotten (its fibers, and the DOM they hold, can be collected)
    for (const id of renders.keys()) if (!insts.has(id)) renders.delete(id);
    for (const id of rendersSaid.keys()) if (!insts.has(id)) rendersSaid.delete(id);
    for (const id of overrides.keys()) if (!insts.has(id)) overrides.delete(id);
    for (const id of editAt.keys()) if (!insts.has(id)) editAt.delete(id);
    const frames = [...new Set([...insts.values()].map((i) => i.frame).filter((f): f is string => !!f && !siteCache.has(f)))];
    if (frames.length) {
      try {
        const res = await fetch("/__pv_preview/resolve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ frames }) });
        const sites = (await res.json()) as unknown[];
        frames.forEach((f, i) => siteCache.set(f, sites[i] ?? null));
      } catch {
        for (const f of frames) siteCache.set(f, null);
      }
    }
    const items = [...insts.values()].map((i) => ({ id: i.id, name: i.name, server: i.server || undefined, at: (i.frame && siteCache.get(i.frame)) || undefined, parent: i.parent }));
    const lang = document.documentElement.lang || undefined;
    const text = JSON.stringify(items) + location.href + reactBuild() + lang;
    if (text !== lastSent) {
      lastSent = text;
      post({ type: "tree", href: location.href, items, react: reactBuild(), lang });
    }
    sendRenders();
    sendValues();
    paint();
  };

  // ── geometry ─────────────────────────────────────────────────────────────────────────────────────
  /** The DOM an instance drew: the topmost host nodes under its fibers (portals followed, hidden Suspense skipped). */
  const hostsOf = (inst: Inst): Node[] => {
    const out: Node[] = [];
    const down = (f: any) => {
      for (; f; f = f.sibling) {
        if (hidden(f)) continue;
        if (f.tag === HOST || f.tag === TEXT) out.push(f.stateNode);
        else down(f.child);
      }
    };
    for (const f of inst.fibers) {
      if (f.tag === HOST || f.tag === TEXT) out.push(f.stateNode);
      else down(f.child);
    }
    return out;
  };
  const rectOf = (inst: Inst): DOMRect | undefined => {
    let l = Infinity;
    let t = Infinity;
    let r = -Infinity;
    let b = -Infinity;
    for (const n of hostsOf(inst)) {
      let rect: DOMRect | undefined;
      if (n instanceof Element) rect = n.getBoundingClientRect();
      else if (n && n.nodeType === 3) {
        const range = document.createRange();
        range.selectNodeContents(n);
        rect = range.getBoundingClientRect();
      }
      if (!rect || (rect.width === 0 && rect.height === 0)) continue;
      l = Math.min(l, rect.left);
      t = Math.min(t, rect.top);
      r = Math.max(r, rect.right);
      b = Math.max(b, rect.bottom);
    }
    return l === Infinity ? undefined : new DOMRect(l, t, r - l, b - t);
  };

  // ── the overlay ──────────────────────────────────────────────────────────────────────────────────
  const host = document.createElement("pv-preview-overlay");
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `<style>
    :host { all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; }
    .box { position: fixed; box-sizing: border-box; border-radius: 3px; }
    .box[data-change=added] { border: 2px solid #2f9e5b; }
    .box[data-change=changed] { border: 2px solid #e8890c; }
    .box[data-plain] { border: 1px dashed rgba(90, 110, 140, .55); }
    .box[data-hover] { border: 2px solid #3b82f6; background: rgba(59, 130, 246, .08); }
    .box[data-flash] { border: 2px solid #3b82f6; background: rgba(59, 130, 246, .16); }
    .box[data-flash=change] { border: 2px solid #e8890c; background: rgba(232, 137, 12, .16); }
    .box[data-selected] { border: 2px solid #3b82f6; box-shadow: 0 0 0 3px rgba(59, 130, 246, .18); }
    .tag { position: absolute; left: -2px; top: -2px; transform: translateY(-100%); display: inline-flex; align-items: center; gap: 4px;
      font: 500 10.5px/16px ui-sans-serif, system-ui, sans-serif; padding: 0 5px; border-radius: 3px 3px 3px 0; white-space: nowrap;
      background: #1f2937; color: #f3f4f6; }
    .box[data-inside] .tag { transform: none; border-radius: 0 0 3px 0; }
    .box[data-change=added] .tag { background: #e6f6ec; color: #1d6b3d; border: 1px solid #2f9e5b; }
    .box[data-change=changed] .tag { background: #fff2e0; color: #9a5800; border: 1px solid #e8890c; }
    .box[data-hover] .tag, .box[data-flash] .tag, .box[data-selected] .tag { background: #3b82f6; color: #fff; border: 0; }
    .letter { font-weight: 700; font-size: 9.5px; line-height: 13px; padding: 0 3px; border-radius: 2px; color: #fff; }
    .letter[data-c=added] { background: #2f9e5b; }
    .letter[data-c=changed] { background: #e8890c; }
    .box[data-plain]:not([data-hover]) .tag { background: rgba(31, 41, 55, .78); }
  </style><div id="layer"></div>`;
  const layer = shadow.getElementById("layer")!;
  const mount = () => {
    if (!host.isConnected) document.documentElement.appendChild(host);
  };

  let painting = false;
  const paint = () => {
    if (painting) return;
    painting = true;
    requestAnimationFrame(() => {
      painting = false;
      mount();
      const drawn: { id: number; mark?: { label: string; change?: string }; kind: "mark" | "hover" | "flash" | "selected" }[] = [];
      if (capture) {
        // a screenshot: the outlines it asked for (whatever Outline says), or nothing
        for (const [id, mark] of capture) if (insts.has(id) && mark.change) drawn.push({ id, mark, kind: "mark" });
      } else {
        for (const [id, mark] of marks) if (insts.has(id) && !selected.has(id) && (labels === "all" || (labels === "changed" && mark.change))) drawn.push({ id, mark, kind: "mark" });
        for (const id of selected) if (insts.has(id) && id !== hover) drawn.push({ id, mark: marks.get(id), kind: "selected" });
        if (flash && flash.until > Date.now()) for (const id of flash.ids) if (insts.has(id)) drawn.push({ id, mark: marks.get(id), kind: "flash" });
        if (hover !== undefined && insts.has(hover)) drawn.push({ id: hover, mark: marks.get(hover), kind: "hover" });
      }
      const boxes: HTMLElement[] = [];
      // tags of boxes starting at the same corner (a layout and its first child) go side by side
      const placed: { l: number; r: number; t: number }[] = [];
      for (const d of drawn) {
        const inst = insts.get(d.id)!;
        const r = rectOf(inst);
        if (!r) continue;
        const change = d.mark?.change === "added" || d.mark?.change === "changed" ? d.mark.change : undefined;
        const label = d.mark?.label ?? inst.name;
        const letter = change === "added" ? "A" : change === "changed" ? "M" : "";
        const tagW = 14 + label.length * 6.2 + (letter ? 16 : 0) + (inst.server ? 42 : 0);
        const tagT = r.top < 18 ? r.top : r.top - 16;
        let shift = 0;
        for (let moved = true; moved; ) {
          moved = false;
          for (const q of placed)
            if (Math.abs(q.t - tagT) < 16 && r.left + shift < q.r && r.left + shift + tagW > q.l) {
              shift = q.r - r.left + 3;
              moved = true;
            }
        }
        placed.push({ l: r.left + shift, r: r.left + shift + tagW, t: tagT });
        // built with the DOM (text as text): nothing from a message is ever parsed as HTML
        const box = document.createElement("div");
        box.className = "box";
        if (d.kind === "hover") box.dataset.hover = "";
        else if (d.kind === "flash") box.dataset.flash = flash?.tone ?? "";
        else if (d.kind === "selected") box.dataset.selected = "";
        else if (change) box.dataset.change = change;
        else box.dataset.plain = "";
        if (r.top < 18) box.dataset.inside = "";
        box.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.style.marginLeft = `${shift}px`;
        tag.append(label);
        if (letter && change) {
          const b = document.createElement("b");
          b.className = "letter";
          b.dataset.c = change;
          b.textContent = letter;
          tag.append(" ", b);
        }
        if (inst.server) tag.append(" · server");
        box.append(tag);
        boxes.push(box);
      }
      layer.replaceChildren(...boxes);
      // the component under the pointer while picking, and its box: the viewer's tooltip over it
      // (said again when it moves: a scroll, a resize; none when it's left)
      const hr = hover !== undefined && insts.has(hover) ? rectOf(insts.get(hover)!) : undefined;
      const said = hr && hover !== undefined ? `${hover}|${Math.round(hr.left)}|${Math.round(hr.top)}|${Math.round(hr.width)}|${Math.round(hr.height)}` : "";
      if (said !== hoverSaid) {
        hoverSaid = said;
        post(hr && hover !== undefined ? { type: "hover", id: hover, rect: { left: hr.left, top: hr.top, width: hr.width, bottom: hr.bottom } } : { type: "hover" });
      }
    });
  };
  addEventListener("scroll", paint, { capture: true, passive: true });
  addEventListener("resize", paint);
  setInterval(() => {
    if (marks.size || hover !== undefined || selected.size) paint();
  }, 400);

  // ── inspect: hover and pick ──────────────────────────────────────────────────────────────────────
  /** The innermost marked instance holding a DOM node: up its fibers to one we list. */
  const instAt = (el: Element | null): number | undefined => {
    let n: any = el;
    let fiber: any;
    while (n && !fiber) {
      const key = Object.keys(n).find((k) => k.startsWith("__reactFiber$"));
      fiber = key ? n[key] : undefined;
      n = n.parentNode;
    }
    for (let f = fiber; f; f = f.return) {
      if (Array.isArray(f._debugInfo)) {
        for (let i = f._debugInfo.length - 1; i >= 0; i--) {
          const id = infoIds.get(f._debugInfo[i]);
          if (id !== undefined && marks.has(id)) return id;
        }
      }
      const id = COMPONENT.has(f.tag) ? idOfFiber(f) : undefined;
      if (id !== undefined && marks.has(id)) return id;
    }
    return undefined;
  };
  // picking: with Inspect on, or a press with ⌥ / Alt held (any time)
  const picking = (e: Event) => inspect || !!(e as MouseEvent).altKey;
  addEventListener(
    "pointermove",
    (e) => {
      if (!picking(e)) {
        if (hover !== undefined) {
          hover = undefined;
          paint();
        }
        return;
      }
      const id = instAt(e.target as Element);
      if (id !== hover) {
        hover = id;
        paint();
      }
    },
    { capture: true, passive: true },
  );
  document.addEventListener("pointerleave", () => {
    hover = undefined;
    paint();
  });
  // only a press on a component the viewer can open is taken: anywhere else the app gets it (links too)
  const swallow = (e: Event) => {
    if (!picking(e) || instAt(e.target as Element) === undefined) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "dblclick", "auxclick"]) addEventListener(type, swallow, { capture: true });
  // a right-click on a component: the viewer's menu for it (Select in inspector…) at that point in the
  // frame; ⇧ keeps the page's own menu, and elsewhere the page has it as always
  addEventListener(
    "contextmenu",
    (ev) => {
      const e = ev as MouseEvent;
      if (e.shiftKey) return;
      const id = instAt(e.target as Element);
      if (id === undefined) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      post({ type: "menu", id, x: e.clientX, y: e.clientY });
    },
    { capture: true },
  );
  addEventListener(
    "click",
    (e) => {
      if (!picking(e)) return;
      const id = instAt(e.target as Element);
      if (id === undefined) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      post({ type: "pick", id });
    },
    { capture: true },
  );

  // ── screenshots ──────────────────────────────────────────────────────────────────────────────────
  // The viewer captures the window; this side says where things are, scrolls a tall region slice by
  // slice, and hides what shouldn't be in the picture (the hover / selection marks; fixed and sticky
  // elements after the first slice, so a header isn't repeated down a whole-page shot).
  const viewport = () => ({ w: document.documentElement.clientWidth || innerWidth, h: document.documentElement.clientHeight || innerHeight });
  const pageHeight = () => Math.max((document.scrollingElement ?? document.documentElement).scrollHeight, viewport().h);
  /** Two frames painted (the marks, a scroll), then a moment for what a scroll loads. */
  const settle = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 80))));
  const jump = (x: number, y: number) => scrollTo({ left: x, top: y, behavior: "instant" as ScrollBehavior });
  /** Hides fixed and sticky elements, but not one holding or inside what's being taken (`keep`: a sticky header itself). */
  const hideFixed = (keep: Node[]) => {
    if (!shot || shot.hiding) return;
    shot.hiding = true;
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      if (el === (host as Element) || keep.some((n) => el.contains(n) || n.contains(el))) continue;
      const pos = getComputedStyle(el).position;
      if (pos !== "fixed" && pos !== "sticky") continue;
      shot.hid.push({ el, was: el.style.getPropertyValue("visibility"), prio: el.style.getPropertyPriority("visibility") });
      el.style.setProperty("visibility", "hidden", "important");
    }
  };
  const endShot = () => {
    if (!shot) return;
    clearTimeout(shot.timer);
    for (const h of shot.hid) h.el.style.setProperty("visibility", h.was, h.prio);
    jump(shot.x, shot.y);
    shot = undefined;
    capture = undefined;
    paint();
  };
  const shotStep = async (m: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (m.op === "begin") {
      endShot();
      // never left half done if the viewer goes away mid-shot
      shot = { x: scrollX, y: scrollY, hid: [], hiding: false, keep: [], timer: setTimeout(endShot, 30000) };
      const outline = Array.isArray(m.outline) ? (m.outline as { id: unknown; label: unknown; change: unknown }[]) : [];
      capture = new Map(
        outline
          .filter((x) => typeof x?.id === "number" && (x.change === "added" || x.change === "changed"))
          .map((x) => [x.id as number, { label: String(x.label ?? ""), change: x.change as string }]),
      );
      hover = undefined;
      flash = undefined;
      paint();
      await settle();
      const v = viewport();
      let region: { x: number; y: number; w: number; h: number } | undefined;
      if (m.what === "page") region = { x: scrollX, y: 0, w: v.w, h: pageHeight() };
      else if (m.what === "ids") {
        let l = Infinity;
        let t = Infinity;
        let r = -Infinity;
        let b = -Infinity;
        for (const id of Array.isArray(m.ids) ? m.ids : []) {
          const inst = typeof id === "number" ? insts.get(id) : undefined;
          if (inst) shot.keep.push(...hostsOf(inst));
          const box = inst && rectOf(inst);
          if (!box) continue;
          l = Math.min(l, box.left);
          t = Math.min(t, box.top);
          r = Math.max(r, box.right);
          b = Math.max(b, box.bottom);
        }
        // the outlines' tags sit above their boxes
        const pad = capture.size ? { side: 3, top: 18 } : { side: 0, top: 0 };
        const x0 = Math.max(l - pad.side, 0) + scrollX;
        const x1 = Math.min(r + pad.side, v.w) + scrollX;
        const y0 = Math.max(t - pad.top + scrollY, 0);
        const y1 = Math.min(b + pad.side + scrollY, pageHeight());
        if (l !== Infinity && x1 > x0 && y1 > y0) region = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
        // components, not what floats over them (a sticky header, a chat bubble)
        hideFixed(shot.keep);
        await settle();
      } else region = { x: scrollX, y: scrollY, w: v.w, h: v.h };
      return { region, scroll: { x: scrollX, y: scrollY }, view: v };
    }
    if (m.op === "scroll" && shot) {
      if (!m.first) hideFixed(shot.keep);
      jump(shot.x, typeof m.y === "number" ? m.y : scrollY);
      await settle();
      return { scroll: { x: scrollX, y: scrollY }, view: viewport() };
    }
    endShot();
    await settle();
    return { scroll: { x: scrollX, y: scrollY }, view: viewport() };
  };

  // ── the viewer's answers ─────────────────────────────────────────────────────────────────────────
  // ── saved logins ─────────────────────────────────────────────────────────────────────────────────
  /** The page's sign-in fields on screen (open shadow roots too): the password, and the user name before it. */
  const signInFields = (): { user?: HTMLInputElement; pass?: HTMLInputElement } => {
    const all: HTMLInputElement[] = [];
    const walk = (root: Document | ShadowRoot) => {
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) walk(el.shadowRoot);
        if (!(el instanceof HTMLInputElement) || el.disabled || el.readOnly || !el.getClientRects().length || getComputedStyle(el).visibility === "hidden") continue;
        if (["text", "email", "tel", "password"].includes(el.type)) all.push(el);
      }
    };
    walk(document);
    const auto = (el: HTMLInputElement, what: string) => (el.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).includes(what);
    const passwords = all.filter((el) => el.type === "password");
    // a sign-up or change-password form's new password isn't one to fill in
    const pass = passwords.find((el) => auto(el, "current-password")) ?? passwords.find((el) => !auto(el, "new-password"));
    const names = all.filter((el) => el.type !== "password" && !auto(el, "one-time-code"));
    const named = (el: HTMLInputElement) => auto(el, "username") || auto(el, "email") || el.type === "email" || /user|e-?mail|login/i.test(`${el.name} ${el.id}`);
    if (!pass) return passwords.length ? {} : { user: names.find(named) }; // the first step of a two-step sign-in
    const before = names.filter((el) => el.form === pass.form && el.compareDocumentPosition(pass) & Node.DOCUMENT_POSITION_FOLLOWING);
    return { pass, user: before.findLast(named) ?? before.at(-1) };
  };
  /** Sets a field as typing would: React and others listen to the native setter's input event. */
  const typeInto = (el: HTMLInputElement, value: string) => {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const fillLogin = async (ticket: string): Promise<{ username: boolean; password: boolean; error?: string }> => {
    const none = { username: false, password: false };
    // no form, no password fetched
    const found = signInFields();
    if (!found.user && !found.pass) return none;
    try {
      const res = await fetch("/__pv_preview/login", { method: "POST", body: ticket });
      if (!res.ok) return { ...none, error: "The login couldn't be read: try again" };
      const login = (await res.json()) as { username: string; password: string };
      if (found.user) typeInto(found.user, login.username);
      if (found.pass) typeInto(found.pass, login.password);
      return { username: !!found.user, password: !!found.pass };
    } catch (e) {
      return { ...none, error: e instanceof Error ? e.message : String(e) };
    }
  };

  addEventListener("message", (e) => {
    if (e.source !== window.parent || !viewers.includes(e.origin)) return;
    const m = e.data;
    if (!m || m.pv !== "preview") return;
    if (m.type === "marks") {
      const list = Array.isArray(m.marks) ? (m.marks as { id: unknown; label: unknown; change: unknown }[]) : [];
      marks = new Map(
        list
          .filter((x) => typeof x?.id === "number")
          .map((x) => [x.id as number, { label: String(x.label ?? ""), change: x.change === "added" || x.change === "changed" ? x.change : undefined }]),
      );
      inspect = !!m.inspect;
      labels = m.labels === "all" || m.labels === "none" ? m.labels : "changed";
      if (!inspect) hover = undefined;
      paint();
    } else if (m.type === "shot" && typeof m.req === "number") {
      const req = m.req;
      void shotStep(m).then((answer) => post({ type: "shot", req, ...answer }));
    } else if (m.type === "debug") {
      const was = debug;
      debug = !!m.on;
      watch = new Set((Array.isArray(m.watch) ? m.watch : []).filter((id: unknown): id is number => typeof id === "number"));
      if (debug && !was) {
        // counting starts now: what's on screen has rendered once as far as the viewer knows
        rendersSaid.clear();
        for (const r of roots) countRenders(r);
        sendRenders();
      }
      if (!debug) renders.clear();
      sendValues(true);
    } else if (m.type === "expand" && typeof m.req === "number") {
      const inst = insts.get(m.id);
      let v: any = inst && m.path ? sectionOf(inst, m.path.section) : undefined;
      let found = v !== undefined;
      for (const k of (m.path?.keys ?? []) as (string | number)[]) {
        if (v == null) {
          found = false;
          break;
        }
        v = v instanceof Map ? firstOf(v.values(), (k as number) + 1)[k as number] : v instanceof Set ? firstOf(v.values(), (k as number) + 1)[k as number] : v[k];
      }
      post({ type: "expanded", req: m.req, value: found ? enc(v, DEPTH, [], 10000) : undefined });
    } else if ((m.type === "setProps" || m.type === "setState") && typeof m.req === "number") {
      const inst = insts.get(m.id);
      const r = editor();
      let error: string | undefined;
      if (!inst) error = "The component isn't on the page any more";
      else if (inst.server) error = "A server component's props come from the server";
      else if (!r) error = "React's production build can't change props";
      else {
        const f = liveFiber(inst);
        editAt.set(inst.id, Date.now());
        try {
          if (m.type === "setProps") {
            // one override of the whole props object: React builds each override from the props it last
            // rendered with, so a second call before that render would drop the first
            const set = overrides.get(inst.id) ?? new Map<string, unknown>();
            const next: Record<string, unknown> = { ...(f.memoizedProps ?? {}) };
            for (const k of (Array.isArray(m.remove) ? m.remove : []) as string[]) {
              delete next[k];
              set.delete(k);
            }
            for (const [k, v] of Object.entries((m.props ?? {}) as Record<string, unknown>)) {
              next[k] = v;
              set.set(k, v);
            }
            r.overrideProps(f, [], next);
            overrides.set(inst.id, set);
          } else if (f.tag === 1) f.stateNode?.setState?.(m.value);
          else if (typeof r.overrideHookState === "function" && typeof m.hook === "number") r.overrideHookState(f, m.hook, [], m.value);
          else error = "This state can't be set";
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        }
      }
      post({ type: "applied", req: m.req, ...(error ? { error } : {}) });
    } else if (m.type === "fill" && typeof m.req === "number") {
      const req = m.req;
      void fillLogin(String(m.ticket)).then((answer) => post({ type: "filled", req, ...answer }));
    } else if (m.type === "history") {
      history.go(m.go === -1 ? -1 : 1);
    } else if (m.type === "clear") {
      // "Clear cookies and storage": the proxy expires every cookie the page sends (HttpOnly too), then this page's own
      void fetch("/__pv_preview/clear", { method: "POST", credentials: "same-origin" })
        .catch(() => undefined)
        .finally(() => {
          try {
            localStorage.clear();
            sessionStorage.clear();
          } catch {
            /* storage refused */
          }
          for (const c of document.cookie.split(";")) {
            const n = c.split("=")[0]!.trim();
            if (n) document.cookie = `${n}=; Path=/; Max-Age=0`;
          }
          location.reload();
        });
    } else if (m.type === "select") {
      selected = new Set((Array.isArray(m.ids) ? m.ids : []).filter((id: unknown): id is number => typeof id === "number"));
      paint();
    } else if (m.type === "highlight") {
      const ids = (m.ids as number[]).filter((id) => insts.has(id));
      // Claude's changes flash in the diff's colour and never move the page (tone "change", scroll false)
      flash = { ids, until: Date.now() + 1600, ...(m.tone === "change" ? { tone: "change" as const } : {}) };
      // to the first instance, unless one is in view already: whole, or filling half the page (a layout, a long list)
      const rects = ids.map((id) => rectOf(insts.get(id)!)).filter((r): r is DOMRect => !!r);
      const first = rects[0];
      const inView = rects.some((r) => (r.top >= 0 && r.bottom <= innerHeight) || Math.min(r.bottom, innerHeight) - Math.max(r.top, 0) >= innerHeight / 2);
      if (m.scroll !== false && first && !inView) scrollBy({ top: first.top - innerHeight / 3, behavior: "smooth" });
      paint();
      setTimeout(paint, 1700);
    }
  });

  // a client-side navigation with nothing re-rendered still changes the address
  let href = location.href;
  setInterval(() => {
    if (location.href !== href) {
      href = location.href;
      schedule();
    }
  }, 300);
  post({ type: "ready", href: location.href });
  // a page that never commits (no React, or not yet) still says so
  setTimeout(schedule, 2500);
}
