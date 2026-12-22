import type { HookUsage, LiveHook, LiveInstance, LiveValue } from "@pervidere/schema";

/*
 * The live preview's Debug values (schema `LiveValue`: the page's capped copy of a value), shown in
 * the details: one-line previews as DevTools writes them, hook names from the scanner's hook list,
 * and the Edit props form's fields (how each prop is edited, and checking what was typed).
 */

/** Strings longer than this are cut in a one-line preview. */
const PREVIEW_STR = 40;

const quote = (s: string) => JSON.stringify(s);

/** A value on one line: `"Ada"`, `42`, `{id: 1, name: "Ada", …}`, `Array(3)`, `ƒ onSelect`, `<Badge />`. */
export function preview(v: LiveValue, depth = 1): string {
  switch (v.t) {
    case "string":
      return quote(v.v.length > PREVIEW_STR ? `${v.v.slice(0, PREVIEW_STR)}…` : v.cut ? `${v.v}…` : v.v);
    case "number":
      return String(v.v);
    case "bigint":
      return `${v.v}n`;
    case "boolean":
      return String(v.v);
    case "null":
    case "undefined":
      return v.t;
    case "symbol":
      return `Symbol(${v.v})`;
    case "function":
      return `ƒ ${v.name || "anonymous"}`;
    case "element":
      return `<${v.name || "Element"} />`;
    case "dom":
      return `<${v.name}>`;
    case "date":
      return v.v;
    case "promise":
      return "Promise";
    case "cycle":
      return "[Circular]";
    case "more":
      return v.hint;
    case "array":
      if (depth <= 0) return `Array(${v.len})`;
      return `[${v.items.slice(0, 4).map((x) => preview(x, depth - 1)).join(", ")}${v.len > 4 ? ", …" : ""}]`;
    case "set":
      return `Set(${v.size})`;
    case "map":
      return `Map(${v.size})`;
    case "object": {
      const name = v.name ? `${v.name} ` : "";
      if (depth <= 0) return `${name}{…}`;
      if (!v.entries.length) return `${name}{}`;
      const shown = v.entries.slice(0, 3).map(([k, x]) => `${k}: ${preview(x, depth - 1)}`);
      return `${name}{${shown.join(", ")}${v.entries.length > 3 || v.more ? ", …" : ""}}`;
    }
  }
}

/** A value to put on the clipboard: JSON when the page sent it whole, else its one-line preview. */
export function copyText(v: LiveValue): string {
  if (v.t === "string" && !v.cut) return v.v;
  return isWhole(v) ? JSON.stringify(toPlain(v), null, 2) ?? "undefined" : preview(v, 2);
}

/** A value's path as code: `props.user.tags[0]`, `hooks[1]`. */
export function pathText(path: { section: string; keys: (string | number)[] }): string {
  return path.keys.reduce<string>((s, k) => (typeof k === "number" ? `${s}[${k}]` : /^[A-Za-z_$][\w$]*$/.test(k) ? `${s}.${k}` : `${s}[${JSON.stringify(k)}]`), path.section);
}

/** Children of a value that opens (an object's entries, an array's items), each with its key in the path. */
export function childrenOf(v: LiveValue): { key: string | number; label: string; value: LiveValue }[] | undefined {
  switch (v.t) {
    case "object":
      return v.entries.map(([k, x]) => ({ key: k, label: k, value: x }));
    case "array":
      return v.items.map((x, i) => ({ key: i, label: String(i), value: x }));
    case "set":
      return v.items.map((x, i) => ({ key: i, label: String(i), value: x }));
    case "map":
      return v.entries.map(([k, x], i) => ({ key: i, label: preview(k, 0), value: x }));
    default:
      return undefined;
  }
}

/** Items left out of an opened value by the page's caps (`Array(500)` shows 100). */
export function hiddenCount(v: LiveValue): number {
  if (v.t === "array") return v.len - v.items.length;
  if (v.t === "set") return v.size - v.items.length;
  if (v.t === "map") return v.size - v.entries.length;
  if (v.t === "object") return v.more ?? 0;
  return 0;
}

/** Built-in hooks that add exactly one entry to React's hook list (useContext adds none). */
const ONE_SLOT = new Set(["useState", "useReducer", "useRef", "useMemo", "useCallback", "useEffect", "useLayoutEffect", "useInsertionEffect", "useImperativeHandle", "useId", "useDeferredValue", "useSyncExternalStore", "useDebugValue"]);
const NO_SLOT = new Set(["useContext", "use"]);
const KIND_WORD: Record<LiveHook["kind"], string> = { state: "State", ref: "Ref", memo: "Memo", effect: "Effect", other: "Hook" };

/** The name a hook is written under: `[open, setOpen]` → `open`, `clicks` → `clicks`. */
function boundName(assignedTo?: string): string | undefined {
  if (!assignedTo) return undefined;
  const m = /^\s*\[\s*([A-Za-z_$][\w$]*)/.exec(assignedTo) ?? /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(assignedTo);
  return m?.[1];
}

/**
 * Names for a component's hooks as React keeps them (by shape only): matched in order to the hooks the
 * scanner found in its body while those are built-in ones of one entry each; after the first custom
 * hook (whose own hooks come in between) the rest go by their shape alone (`State`, `Effect`).
 */
export function labelHooks(hooks: LiveHook[], used: HookUsage[] = []): { hook: LiveHook; label: string; call?: string }[] {
  const out: { hook: LiveHook; label: string; call?: string }[] = [];
  let at = 0;
  let known = true;
  const calls = used.map((u) => ({ name: u.hook.replace(/^React\./, ""), bound: boundName(u.assignedTo) })).filter((u) => !NO_SLOT.has(u.name));
  for (const h of hooks) {
    const call = known ? calls[at] : undefined;
    if (call && !ONE_SLOT.has(call.name)) known = false;
    if (known && call) {
      at++;
      out.push({ hook: h, label: call.bound ?? KIND_WORD[h.kind], call: call.name });
    } else out.push({ hook: h, label: KIND_WORD[h.kind] });
  }
  return out;
}

/** A prop's shape as the server's checker reports it (scanner codeNav `CodePropShape`). */
export interface PropShape {
  name: string;
  type: string;
  optional?: boolean;
  docs?: string;
  kind: "string" | "number" | "boolean" | "enum" | "function" | "node" | "array" | "object" | "other";
  values?: (string | number | boolean | null)[];
  /** An object's properties (an array's item: one field named `[]`), what JSON is checked against. */
  fields?: PropShape[];
  from?: string;
}

/** How a prop is edited in the form. `readOnly`: why it can't be (a function, an element, cut short). */
export type PropField =
  | { name: string; type: string; optional: boolean; docs?: string; from?: string; edit: "boolean" | "number" | "string" }
  | { name: string; type: string; optional: boolean; docs?: string; from?: string; edit: "json"; shape?: PropShape }
  | { name: string; type: string; optional: boolean; docs?: string; from?: string; edit: "enum"; values: (string | number | boolean | null)[] }
  | { name: string; type: string; optional: boolean; docs?: string; from?: string; edit: "readOnly"; why: string };

/** Whether a value came whole from the page (nothing cut short or only named), so it can be written back as JSON. */
export function isWhole(v: LiveValue): boolean {
  switch (v.t) {
    case "function":
    case "element":
    case "dom":
    case "promise":
    case "cycle":
    case "more":
    case "symbol":
    case "map":
    case "set":
      return false;
    case "string":
      return !v.cut;
    case "array":
      return v.items.length === v.len && v.items.every(isWhole);
    case "object":
      return !v.more && !v.name && v.entries.every(([, x]) => isWhole(x));
    default:
      return true;
  }
}

/** A whole value as plain data (what JSON.parse of its text gives). `undefined` for one that isn't whole. */
export function toPlain(v: LiveValue): unknown {
  switch (v.t) {
    case "string":
    case "boolean":
      return v.v;
    case "number":
      return typeof v.v === "number" ? v.v : Number(v.v);
    case "null":
      return null;
    case "undefined":
      return undefined;
    case "date":
      return v.v;
    case "array":
      return v.items.map(toPlain);
    case "object":
      return Object.fromEntries(v.entries.map(([k, x]) => [k, toPlain(x)]));
    default:
      return undefined;
  }
}

/** The form's field for a prop: from its type when the checker knows it, else from its value on the page. */
export function fieldFor(name: string, shape: PropShape | undefined, value: LiveValue | undefined): PropField {
  const base = { name, type: shape?.type ?? (value ? typeOfValue(value) : "unknown"), optional: shape?.optional ?? false, ...(shape?.docs ? { docs: shape.docs } : {}), ...(shape?.from ? { from: shape.from } : {}) };
  if (name === "children" || shape?.kind === "node" || value?.t === "element") return { ...base, edit: "readOnly", why: "Elements are written in code" };
  if (shape?.kind === "function" || value?.t === "function") return { ...base, edit: "readOnly", why: "Functions are written in code" };
  if (shape?.kind === "enum" && shape.values?.length) return { ...base, edit: "enum", values: shape.values };
  if (shape?.kind === "boolean" || (!shape && value?.t === "boolean")) return { ...base, edit: "boolean" };
  if (shape?.kind === "number" || (!shape && value?.t === "number")) return { ...base, edit: "number" };
  if (shape?.kind === "string" || (!shape && value?.t === "string")) {
    if (value?.t === "string" && value.cut) return { ...base, edit: "json", ...(shape ? { shape } : {}) };
    return { ...base, edit: "string" };
  }
  if (value && !isWhole(value) && value.t !== "undefined") return { ...base, edit: "readOnly", why: value.t === "more" || hiddenCount(value) ? "Too big to edit here" : "Holds values that can't be written as JSON" };
  return { ...base, edit: "json", ...(shape ? { shape } : {}) };
}

function typeOfValue(v: LiveValue): string {
  if (v.t === "array") return "array";
  if (v.t === "object") return v.name ?? "object";
  return v.t;
}

/** The text a field starts with for a value on the page. */
export function initialText(field: PropField, value: LiveValue | undefined): string {
  if (!value || value.t === "undefined") return "";
  if (field.edit === "string" && value.t === "string") return value.v;
  if (field.edit === "number" && value.t === "number") return String(value.v);
  if (field.edit === "boolean" && value.t === "boolean") return String(value.v);
  if (field.edit === "enum") return JSON.stringify(toPlain(value) ?? null);
  if (field.edit === "json" && isWhole(value)) return JSON.stringify(toPlain(value), null, 2);
  return "";
}

/**
 * What a field's text means: the value to set, `unset` (an optional prop left empty: taken out), or why
 * it's wrong (`error`). Enum fields hold the JSON of one of their values.
 */
export function parseField(field: PropField, text: string): { value: unknown } | { unset: true } | { error: string } {
  const t = text.trim();
  if (field.edit === "readOnly") return { error: field.why };
  if (field.edit === "string") return text === "" && field.optional ? { unset: true } : { value: text };
  if (!t) return field.optional ? { unset: true } : { error: "Required" };
  if (field.edit === "boolean") return t === "true" || t === "false" ? { value: t === "true" } : { error: "true or false" };
  if (field.edit === "number") {
    const n = Number(t);
    return Number.isFinite(n) ? { value: n } : { error: "Not a number" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(t);
  } catch (e) {
    return { error: `Not valid JSON: ${(e as Error).message.replace(/^JSON\.parse: /, "")}` };
  }
  if (field.edit === "enum") return field.values.some((x) => x === parsed) ? { value: parsed } : { error: `One of ${field.values.map((x) => JSON.stringify(x)).join(", ")}` };
  if (field.edit === "json" && field.shape) {
    const err = checkShape(field.shape, parsed, field.name);
    return err ? { error: err } : { value: parsed };
  }
  return checkJson(field.type, parsed);
}

const nullable = (s: PropShape) => !!s.optional || /\bnull\b/.test(s.type) || !!s.values?.includes(null);
const kindWord: Partial<Record<PropShape["kind"], string>> = { string: "a string", number: "a number", boolean: "true or false", array: "an array", object: "an object" };

/**
 * Why a JSON value doesn't fit a prop's type as the checker described it (`user.id`: a number, a key
 * the type doesn't have, a required one missing), or undefined. Functions, elements and unknown types pass.
 */
export function checkShape(shape: PropShape, v: unknown, at: string): string | undefined {
  if (v === null || v === undefined) return nullable(shape) ? undefined : `${at}: required (${shape.type})`;
  const bad = (what: string) => `${at}: expected ${what}`;
  switch (shape.kind) {
    case "string":
      return typeof v === "string" ? undefined : bad("a string");
    case "number":
      return typeof v === "number" ? undefined : bad("a number");
    case "boolean":
      return typeof v === "boolean" ? undefined : bad("true or false");
    case "enum":
      return shape.values?.some((x) => x === v) ? undefined : bad(`one of ${(shape.values ?? []).map((x) => JSON.stringify(x)).join(", ")}`);
    case "array": {
      if (!Array.isArray(v)) return bad("an array");
      const item = shape.fields?.[0];
      if (item) for (let i = 0; i < v.length; i++) {
        const err = checkShape(item, v[i], `${at}[${i}]`);
        if (err) return err;
      }
      return undefined;
    }
    case "object": {
      if (typeof v !== "object" || Array.isArray(v)) return bad(kindWord.object!);
      if (!shape.fields) return undefined;
      const known = new Map(shape.fields.map((f) => [f.name, f]));
      for (const k of Object.keys(v)) if (!known.has(k)) return `${at}.${k}: not in ${shape.type}`;
      for (const f of shape.fields) {
        const err = checkShape(f, (v as Record<string, unknown>)[f.name], `${at}.${f.name}`);
        if (err) return err;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/** A JSON value against the gist of its type as written: an array where one is expected, an object, a primitive. */
function checkJson(type: string, v: unknown): { value: unknown } | { error: string } {
  const ty = type.replace(/\s*\|\s*(?:undefined|null)\b/g, "").trim();
  if (/\[\]$|^(?:readonly )?(?:Readonly)?Array</.test(ty) && !Array.isArray(v)) return { error: "Expected an array" };
  if (/^\{|^[A-Z]\w*(?:<.*>)?$/.test(ty) && !/^(?:Date|String|Number|Boolean)$/.test(ty) && (v === null || typeof v !== "object" || Array.isArray(v))) return { error: "Expected an object" };
  return { value: v };
}

/**
 * Why an instance rendered last time, in words: the props that changed, the state hooks that did (by
 * their names), a context, or else its parent (it renders its children again whatever their props).
 */
export function renderReasons(live: LiveInstance, hooks: { hook: LiveHook; label: string }[]): string | undefined {
  if (live.renders <= 1) return undefined;
  if (live.byEdit) return "your edit (Edit…)";
  const parts: string[] = [];
  const props = live.changed ?? [];
  if (props.length) parts.push(`${props.length === 1 ? "prop" : "props"} ${props.join(", ")} changed`);
  const changed = new Set(live.changedHooks ?? []);
  if (changed.has(-1)) parts.push("state changed");
  const names = hooks.filter((h) => changed.has(h.hook.index)).map((h) => h.label);
  if (names.length) parts.push(`state ${names.join(", ")} changed`);
  if (live.contextChanged) parts.push("a context it reads changed");
  return parts.length ? parts.join("; ") : "its parent rendered (no prop or state of its own changed)";
}
