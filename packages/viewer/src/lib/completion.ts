/**
 * The code editor's completion list, IntelliJ-like: each row says what it is (a kind letter), its
 * parameters, its type and where it comes from; sections for your code, libraries and globals;
 * names not imported yet import themselves when picked. The server matches and ranks
 * (`rankCompletions` in @pervidere/schema/match); the editor narrows the same list as you type, and asks
 * again only when the last answer was cut.
 */
import { type Completion, type CompletionSection, insertCompletionText, pickedCompletion, startCompletion } from "@codemirror/autocomplete";
import type { ChangeSpec, Text } from "@codemirror/state";
import { readSetting, writeSetting } from "./settings.ts";
import type { EditorView } from "@codemirror/view";
import { rankCompletions, SECTIONS, sectionOf } from "@pervidere/schema/match";
import type { CodeCompletion } from "./api.ts";

export type PvCompletion = Completion & { item: CodeCompletion; ranges: number[]; owner?: string; /** A string value (inside quotes). */ value?: boolean; /** Its string's quote. */ quote?: string; /** A module path's part. */ path?: boolean; /** A JSX attribute's name. */ attr?: boolean; /** Its source is the row above's. */ sameSource?: boolean; /** A JSX tag's name. */ tagRow?: boolean; /** Run after it's inserted (at the end of what was inserted). */ afterPick?: (view: EditorView, end: number) => void };

/**
 * How much a name is used, for the list's order: each pick counts (kept, per the object's type
 * after a `.`: `Array.map` and `Map.get` apart), and so does each time it's written in this file.
 */
const USAGE_KEY = "pervidere.completionUsage";
const USAGE_MAX = 3000;
let usage: Record<string, number> | undefined;
const usageKey = (owner: string | undefined, label: string) => `${owner ?? ""}\u0000${label}`;
const picks = () => (usage ??= readSetting<Record<string, number>>(USAGE_KEY, {}));

export function notePick(owner: string | undefined, label: string) {
  const u = picks();
  const k = usageKey(owner, label);
  u[k] = (u[k] ?? 0) + 1;
  const keys = Object.keys(u);
  // the least used go first when there are too many
  if (keys.length > USAGE_MAX) for (const k2 of keys.sort((a, b) => u[a]! - u[b]!).slice(0, keys.length - USAGE_MAX * 0.8)) delete u[k2];
  writeSetting(USAGE_KEY, u);
}

/** Names written in a text: all of them, and those after a `.` (members). */
const written = new WeakMap<Text, { names: Map<string, number>; members: Map<string, number> }>();
function writtenIn(doc: Text) {
  let w = written.get(doc);
  if (!w) {
    w = { names: new Map(), members: new Map() };
    for (const m of doc.toString().matchAll(/(\.\s*)?([A-Za-z_$][\w$]*)/g)) {
      const into = m[1] ? w.members : w.names;
      into.set(m[2]!, (into.get(m[2]!) ?? 0) + 1);
    }
    written.set(doc, w);
  }
  return w;
}

/** A pick weighs as much as writing the name a few times. */
const PICK_WEIGHT = 4;
export function usesOf(doc: Text | undefined, owner: string | undefined, label: string, member: boolean): number {
  const inFile = doc ? ((member ? writtenIn(doc).members : writtenIn(doc).names).get(label) ?? 0) : 0;
  return (picks()[usageKey(owner, label)] ?? 0) * PICK_WEIGHT + inFile;
}

const SECTION_OBJECTS: CompletionSection[] = SECTIONS.map((name, rank) => ({ name, rank }));
const MEMBERS: CompletionSection = { name: "Members", rank: 0 };
const VALUES: CompletionSection = { name: "Values", rank: 0 };
/** A JSX tag's name: components (in scope, to import), then HTML elements. */
const TAG_SECTIONS: CompletionSection[] = [{ name: "Components", rank: 0 }, { name: "Import a component", rank: 1 }, { name: "HTML elements", rank: 2 }];

/** The letter on a row's square. */
const LETTERS: Record<string, string> = { tag: "<", string: "s", function: "f", method: "m", class: "c", interface: "I", type: "T", variable: "v", constant: "v", property: "p", enum: "E", namespace: "n", keyword: "k" };

/** How the next pick is applied: ⇥ replaces the rest of the word too (set by the key, read by `apply`). */
export const picking = { replaceWord: false };

/**
 * The rows for what was typed, best first. One section after a `.` (`members`: the members) and
 * inside quotes (`values`: the strings the type allows, `home.title`, `"sm"`).
 */
export function toOptions(items: readonly CodeCompletion[], word: string, more: boolean, mode?: "members" | "values" | "tags", doc?: Text, owner?: string): PvCompletion[] {
  const members = mode === "members";
  const values = mode === "values";
  const tags = mode === "tags";
  const at = members ? owner : undefined;
  // (at a tag: HTML elements after the components, whichever library declares them)
  const rows = items.map((i) => ({ ...i, ...(members || values ? { group: "project" as const, scope: true } : tags && i.kind === "tag" ? { group: "global" as const } : {}), uses: values ? 0 : usesOf(doc, at, i.label, members) }));
  const ranked = rankCompletions(rows, word, more);
  return ranked.map(({ item, match }, n) => ({
    label: item.label,
    type: item.kind,
    ...(tags ? { tagRow: true } : {}),
    section: members ? MEMBERS : values ? VALUES : tags ? TAG_SECTIONS[item.kind === "tag" ? 2 : item.import ? 1 : 0] : SECTION_OBJECTS[sectionOf(item)],
    // the same source as the row above (a member list): shown on the selected row only
    ...(n && item.source && ranked[n - 1]!.item.source === item.source ? { sameSource: true } : {}),
    item,
    ranges: match.ranges,
    owner: at,
    ...(values ? { value: true } : {}),
    apply: applyCompletion,
  }));
}

function applyCompletion(view: EditorView, completion: Completion, from: number, to: number) {
  const { item, owner, value, path, attr, afterPick } = completion as PvCompletion;
  if (!value) notePick(owner, item.label);
  let end = to;
  if (picking.replaceWord) {
    const line = view.state.doc.lineAt(to);
    // a value: the rest of the string up to its closing quote (a path: its part, up to a `/`); else the rest of the name
    end = to + ((path ? /^[^"'`\n/]*/ : value ? /^[^"'`\n]*/ : /^[\w$]*/).exec(line.text.slice(to - line.from))?.[0].length ?? 0);
  }
  // a folder: `name/`, and its files listed at once (a `/` already there is stepped over)
  const folder = path && item.kind === "folder";
  const slash = folder && view.state.sliceDoc(end, end + 1) !== "/" ? "/" : "";
  // (a value comes escaped for a string already: `say \"hi\"`)
  const name = item.insert ?? item.label;
  // a prop: `name=""` and its values listed, `name={}`; a boolean, or one of unknown type: the name
  const tail = attr && item.kind === "property" ? (item.attr ? ATTR_TAIL[item.attr] : attributeValue(item.type)) : "";
  const text = name + slash + tail;
  const spec = insertCompletionText(view.state, text, from, end);
  const caret = folder && !slash ? from + text.length + 1 : tail ? from + name.length + 2 : undefined;
  view.dispatch({ ...spec, ...(caret !== undefined ? { selection: { anchor: caret } } : {}), annotations: pickedCompletion.of(completion), userEvent: "input.complete" });
  if (folder || tail === '=""') startCompletion(view);
  // not imported yet: the import too (the same undo step: history joins quick changes)
  if (item.import) {
    const change = importChange(view.state.doc, item.label, item.import, item.kind === "interface" || item.kind === "type", item.importDefault);
    if (change) view.dispatch({ changes: change, userEvent: "input.complete" });
  }
  // (the caret: after what was inserted, moved by an import above it)
  if (afterPick) void afterPick(view, view.state.selection.main.head);
}

const ATTR_TAIL = { string: '=""', expr: "={}", bare: "" } as const;

/**
 * What a picked JSX attribute gets after its name, by its printed type (when the checker didn't say): a string (or strings) `=""`, a
 * boolean nothing (`disabled`), anything else `={}`; nothing when the type isn't known.
 */
export function attributeValue(type: string | undefined): "" | '=""' | "={}" {
  if (!type) return "";
  const t = type.replace(/ \| undefined$/, "").replace(/^undefined \| /, "");
  if (t === "boolean" || t === "true" || t === "false") return "";
  // (a long union comes cut: `"a" | "b" | "c…`, judged by its whole parts)
  const parts = t.endsWith("…") ? t.split(" | ").slice(0, -1) : t.split(" | ");
  if (!parts.length) return "";
  if (parts.every((x) => x === "string" || /^"(?:[^"\\]|\\.)*"$/.test(x) || /^`[^`]*`$/.test(x))) return '=""';
  return "={}";
}

/**
 * The change that imports `name` from `module` (`asDefault`: its default export, `import name from`): into the file's import of that module when it has
 * one (`import { a } from "m"` → `{ a, name }`), else a new line after the last import, in the
 * file's quotes and semicolons. Undefined when it's imported already.
 */
export function importChange(doc: Text, name: string, module: string, typeOnly: boolean, asDefault = false): ChangeSpec | undefined {
  const text = doc.toString();
  const esc = module.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (asDefault) {
    // imported by that name already; else into the module's `import { … }` as `name, { … }`
    if (new RegExp(`import\\s+(?:type\\s+)?${name.replace(/\$/g, "\\$")}(?![\\w$])[^;\\n]*?from\\s*(["'])${esc}\\1`).test(text)) return undefined;
    const braces = new RegExp(`import\\s+(type\\s+)?\\{[^}]*\\}\\s*from\\s*(["'])${esc}\\2`).exec(text);
    if (braces && !braces[1]) return { from: braces.index + "import ".length, insert: `${name}, ` };
  }
  const named = new RegExp(`import\\s+(type\\s+)?(?:[\\w$]+\\s*,\\s*)?\\{([^}]*)\\}\\s*from\\s*(["'])${esc}\\3`, "g");
  for (const m of asDefault ? [] : text.matchAll(named)) {
    const names = m[2]!.split(",").map((n) => n.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop());
    if (names.includes(name)) return undefined;
    // a value into an `import type { … }` would be wrong: a new import instead
    if (m[1] && !typeOnly) continue;
    const close = m.index + m[0].lastIndexOf("}");
    const inner = m[2]!;
    const trimmed = inner.trimEnd();
    const at = close - (inner.length - trimmed.length);
    const spec = `${typeOnly && !m[1] ? "type " : ""}${name}`;
    return { from: at, insert: trimmed.trim() === "" ? ` ${spec} ` : trimmed.endsWith(",") ? ` ${spec}` : `, ${spec}` };
  }
  const imports = [...text.matchAll(/^import\b[^;]*?(?:from\s*)?(["'])[^"'\n]+\1;?[^\S\n]*$/gm)];
  const quote = imports[0]?.[1] ?? '"';
  const semi = imports.length ? imports[0]![0].trimEnd().endsWith(";") : true;
  const line = `import ${typeOnly ? "type " : ""}${asDefault ? name : `{ ${name} }`} from ${quote}${module}${quote}${semi ? ";" : ""}`;
  const last = imports.at(-1);
  if (last) return { from: last.index + last[0].length, insert: `\n${line}` };
  // none yet: after a leading directive ("use client"), else at the top
  const directive = /^(["'])use [\w ]+\1;?[^\S\n]*\n/.exec(text);
  return directive ? { from: directive[0].length, insert: `${line}\n` } : { from: 0, insert: `${line}\n` };
}

/** A long path keeps its end, whole folders: `…/ui/model-tree/tree-store.ts`. */
export function shortSource(source: string, max = 36): string {
  if (source.length <= max) return source;
  const parts = source.split("/");
  let out = parts.pop()!;
  while (parts.length && out.length + parts[parts.length - 1]!.length + 1 <= max - 2) out = `${parts.pop()}/${out}`;
  return `…/${out}`;
}

function span(className: string, text: string, title?: string): HTMLElement {
  const el = document.createElement("span");
  el.className = className;
  el.textContent = text;
  if (title) el.title = title;
  return el;
}

/** The row's parts beside CodeMirror's label: the kind square, parameters, type, source (a language's own rows, CSS's: the square only, from their `type`). */
export const completionParts = [
  {
    position: 20,
    render: (c: Completion) => {
      const kind = (c as Partial<PvCompletion>).item?.kind ?? c.type;
      const el = span("cm-pvKind", LETTERS[kind ?? ""] ?? "·");
      el.dataset.kind = kind ?? "";
      el.setAttribute("aria-hidden", "true");
      return el;
    },
  },
  { position: 60, render: (c: Completion) => ((c as Partial<PvCompletion>).item?.params ? span("cm-pvParams", (c as PvCompletion).item.params!) : null) },
  { position: 85, render: (c: Completion) => ((c as Partial<PvCompletion>).item?.type ? span("cm-pvType", (c as PvCompletion).item.type!) : null) },
  {
    position: 90,
    render: (c: Completion) => {
      const { item } = c as Partial<PvCompletion>;
      if (!item?.source) return null;
      const el = span("cm-pvSource", shortSource(item.source), item.import ? `Picking it adds: import { ${item.label} } from "${item.import}"` : item.source);
      if (item.import) el.dataset.import = "";
      if ((c as PvCompletion).sameSource) el.dataset.same = "";
      return el;
    },
  },
];

/** A row's extra class: struck through when @deprecated, dimmed when it needs an import. */
export function completionClass(c: Completion): string {
  const item = (c as Partial<PvCompletion>).item;
  if (c.type === "empty") return "cm-pvEmpty";
  return [item?.kind === "tag" && "cm-pvTagRow", (c as Partial<PvCompletion>).tagRow && "cm-pvTagRow",item?.deprecated && "cm-pvDeprecated", item?.import && "cm-pvToImport", item?.own && "cm-pvOwn"].filter(Boolean).join(" ");
}
