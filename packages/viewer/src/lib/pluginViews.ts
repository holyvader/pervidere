import { pluginSent } from "@pervidere/schema/say";
import { allowedUrl, hasControlChar, PLUGIN_ICONS, PLUGIN_TONES, type PluginIcon, type PluginTone } from "@pervidere/schema/plugins";
import { create } from "zustand";

/*
 * Plugin side views and their ticket documents (spec F4, design §1, §14–§18): the pure checks a
 * worker's `views.set` / `views.detail` go through (`normalizeView`, `normalizeDetail`, unit-tested),
 * the helpers that keep filters and ticket tabs (capped, per project), and the store the panel and the
 * workspace draw from. Nothing a plugin sends is ever HTML: every string here ends up as React text.
 */

export const VIEW_LIMITS = {
  rows: 500,
  depth: 3,
  rowLabel: 200,
  rowDescription: 120,
  rowBadge: 12,
  rowKicker: 24,
  rowActions: 3,
  rowId: 100,
  filters: 4,
  filterOptions: 60,
  filterLabel: 24,
  optionId: 100,
  optionLabel: 80,
  optionGroup: 24,
  messageTitle: 120,
  messageDescription: 300,
  detailTitle: 300,
  detailFields: 12,
  pinnedFields: 4,
  detailBody: 65536,
  detailSections: 3,
  detailRows: 50,
  detailAttachments: 50,
  detailComments: 30,
  detailCommentBody: 16384,
  detailTabs: 8,
  savedFilterViews: 50,
  savedTabProjects: 50,
  search: 200,
  ticketKeys: 500,
} as const;

export type Tone = PluginTone;
export type Icon = PluginIcon;
export interface ViewRow {
  id: string;
  label: string;
  description?: string;
  icon?: Icon;
  tone?: Tone;
  badge?: string;
  /**
   * A short line above the label (an issue key): the row then shows two lines, the kicker and the
   * description (in the tone's colour) on the first, the label (up to two lines) under it.
   */
  kicker?: string;
  /** A top-level row with children drawn as a section header (a project, a status category). */
  section?: boolean;
  url?: string;
  command?: string;
  actions: string[];
  children?: ViewRow[];
  expanded?: boolean;
}
export interface FilterOption {
  id: string;
  label: string;
  group?: string;
}
export interface ViewFilter {
  id: string;
  label: string;
  options: FilterOption[];
  value: string;
  default: string;
}
export interface ViewMessage {
  title: string;
  description?: string;
  /** A declared command id, or "@resetFilters". */
  action?: string;
}
/** The tickets a view opens: a ticket's page is `url` + its number (`ACME-101`), for the projects / teams in `keys`. */
export interface ViewTickets {
  url: string;
  keys: string[];
}
export interface ViewState {
  rows: ViewRow[];
  /** The search the rows answer (as typed in the view's search box); absent: the view's own list. */
  search?: string;
  tickets?: ViewTickets;
  filters?: ViewFilter[];
  message?: ViewMessage;
  busy: boolean;
  badge?: number;
}

export interface DetailField {
  label: string;
  kind: "text" | "person" | "time" | "chips";
  value?: string;
  chips?: { label: string; tone?: Tone }[];
  icon?: Icon;
  tone?: Tone;
  pin?: boolean;
  /** A row id of the same view: the value is a link that opens that row's ticket in a new tab (a parent, an epic). */
  open?: string;
  /** A text value shown as a small pill in its tone (a priority). */
  badge?: boolean;
}
export interface DetailRow {
  id: string;
  label: string;
  description?: string;
  icon?: Icon;
  tone?: Tone;
}
export interface DetailComment {
  author: string;
  time: string;
  /** Plugin-mode markdown, like the ticket's `body` (an @mention is `[@Name](mention:<id>)`, you `mention:you`). */
  body: string;
}
/** A file on the ticket (Bart 2026-12-15): pictures, videos and recordings preview in the app; other files open in the browser. */
export interface DetailAttachment {
  name: string;
  url: string;
  kind: "image" | "video" | "audio" | "file";
  /** Bytes. */
  size?: number;
}
export interface DetailSection {
  title: string;
  rows?: DetailRow[];
  comments?: DetailComment[];
  attachments?: DetailAttachment[];
  more?: { label: string; url: string };
}
export interface Detail {
  title: string;
  kicker?: string;
  url?: string;
  icon?: Icon;
  tone?: Tone;
  state?: { label: string; icon?: Icon; tone?: Tone };
  crumbs: string[];
  fields: DetailField[];
  /** Plugin-mode markdown (lib/pluginMarkdown.ts): an @mention is `[@Name](mention:<id>)`, a mention of you `[@Name](mention:you)`. */
  body?: string;
  sections: DetailSection[];
  actions: string[];
  message?: ViewMessage;
}

/** What a view's checks need from the plugin: its declared commands and the hosts its links may open (A1). */
export interface NormalizeCtx {
  commands: ReadonlySet<string>;
  links: readonly string[];
  name?: string;
}
export type Normalized<T> = { ok: true; value: T } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** One line, cut to `n` characters with "…". */
export const cut = (s: string, n: number) => {
  const one = s.replace(/[\r\n\t]+/g, " ");
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};
const icon = (v: unknown): Icon | undefined => (PLUGIN_ICONS as readonly string[]).includes(v as string) ? (v as Icon) : undefined;
const tone = (v: unknown): Tone | undefined => (PLUGIN_TONES as readonly string[]).includes(v as string) ? (v as Tone) : undefined;
const str = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? cut(v, n) : undefined);
class Bad extends Error {}
const bad = (m: string): never => {
  throw new Bad(m);
};
const guard = <T>(f: () => T): Normalized<T> => {
  try {
    return { ok: true, value: f() };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, error: e.message };
    throw e;
  }
};
const FILTER_ID = /^[a-z][a-z0-9-]{0,39}$/;
export const RESET_FILTERS = "@resetFilters";

function message(v: unknown, ctx: NormalizeCtx, resettable: boolean): ViewMessage | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) return bad(pluginSent("message", "an object"));
  const title = str(v.title, VIEW_LIMITS.messageTitle) ?? bad(pluginSent("message.title", "text"));
  const out: ViewMessage = { title };
  const d = str(v.description, VIEW_LIMITS.messageDescription);
  if (d) out.description = d;
  if (v.action !== undefined) {
    if (typeof v.action !== "string" || !(ctx.commands.has(v.action) || (resettable && v.action === RESET_FILTERS))) return bad(`message.action "${String(v.action).slice(0, 40)}" isn't a declared command`);
    out.action = v.action;
  }
  return out;
}

/** A plugin's view state, checked (F4.1, F4.9): caps, shapes, declared command ids, icon/tone names, A1 urls. */
export function normalizeView(v: unknown, ctx: NormalizeCtx): Normalized<ViewState> {
  return guard(() => {
    if (!isObj(v)) return bad(pluginSent("state", "an object"));
    const ids = new Set<string>();
    let count = 0;
    const rows = (list: unknown, depth: number): ViewRow[] => {
      if (!Array.isArray(list)) return bad(pluginSent("rows", "a list"));
      if (depth > VIEW_LIMITS.depth) return bad(`rows are nested deeper than ${VIEW_LIMITS.depth}`);
      return list.map((r) => {
        if (!isObj(r)) return bad(pluginSent("a row", "an object"));
        if (++count > VIEW_LIMITS.rows) return bad(`more than ${VIEW_LIMITS.rows} rows`);
        if (typeof r.id !== "string" || !r.id || r.id.length > VIEW_LIMITS.rowId) return bad(pluginSent("a row id", "text up to 100 characters"));
        if (ids.has(r.id)) return bad(`two rows have the id "${r.id.slice(0, 40)}"`);
        ids.add(r.id);
        const row: ViewRow = { id: r.id, label: str(r.label, VIEW_LIMITS.rowLabel) ?? bad(`row "${r.id.slice(0, 40)}" has no label`), actions: [] };
        const d = str(r.description, VIEW_LIMITS.rowDescription);
        if (d) row.description = d;
        if (icon(r.icon)) row.icon = icon(r.icon);
        if (tone(r.tone)) row.tone = tone(r.tone);
        const b = typeof r.badge === "number" ? String(r.badge) : str(r.badge, VIEW_LIMITS.rowBadge);
        if (b) row.badge = b;
        const k = str(r.kicker, VIEW_LIMITS.rowKicker);
        if (k) row.kicker = k;
        const url = allowedUrl(r.url, ctx.links);
        if (url) row.url = url;
        if (r.command !== undefined) {
          if (typeof r.command !== "string" || !ctx.commands.has(r.command)) return bad(`row "${r.id.slice(0, 40)}": "${String(r.command).slice(0, 40)}" isn't a declared command`);
          row.command = r.command;
        }
        if (r.actions !== undefined) {
          if (!Array.isArray(r.actions) || r.actions.length > VIEW_LIMITS.rowActions) return bad(`row "${r.id.slice(0, 40)}": at most ${VIEW_LIMITS.rowActions} actions`);
          for (const a of r.actions) if (typeof a !== "string" || !ctx.commands.has(a)) return bad(`row "${r.id.slice(0, 40)}": "${String(a).slice(0, 40)}" isn't a declared command`);
          row.actions = [...new Set(r.actions as string[])];
        }
        if (r.children !== undefined) row.children = rows(r.children, depth + 1);
        if (row.children?.length) row.expanded = r.expanded === true;
        // a section header: top level, with children
        if (r.section === true && depth === 1 && row.children?.length) row.section = true;
        return row;
      });
    };
    const out: ViewState = { rows: v.rows === undefined ? [] : rows(v.rows, 1), busy: v.busy === true };
    if (v.filters !== undefined) out.filters = filters(v.filters);
    const m = message(v.message, ctx, !!out.filters?.length);
    if (m) {
      out.message = m;
      out.rows = [];
    }
    if (typeof v.search === "string" && v.search.trim()) out.search = v.search.trim().slice(0, VIEW_LIMITS.search);
    const t = tickets(v.tickets, ctx);
    if (t) out.tickets = t;
    if (typeof v.badge === "number" && Number.isFinite(v.badge) && v.badge > 0) out.badge = Math.floor(v.badge);
    return out;
  });
}

/** A project's or team's key, the part of a ticket number before the dash. */
export const TICKET_PREFIX_RE = /^[A-Z][A-Z0-9_]{0,19}$/;
/** What the view says about its ticket numbers; anything unusable is left out (chat links are an extra, not the view). */
function tickets(v: unknown, ctx: NormalizeCtx): ViewTickets | undefined {
  if (!isObj(v) || !Array.isArray(v.keys)) return undefined;
  const url = allowedUrl(v.url, ctx.links);
  if (!url?.endsWith("/")) return undefined;
  const keys = [...new Set(v.keys.filter((k): k is string => typeof k === "string" && TICKET_PREFIX_RE.test(k)))].slice(0, VIEW_LIMITS.ticketKeys);
  return keys.length ? { url, keys } : undefined;
}

function filters(v: unknown): ViewFilter[] {
  if (!Array.isArray(v)) return bad(pluginSent("filters", "a list"));
  if (v.length > VIEW_LIMITS.filters) return bad(`at most ${VIEW_LIMITS.filters} filters`);
  const seen = new Set<string>();
  return v.map((f) => {
    if (!isObj(f)) return bad(pluginSent("a filter", "an object"));
    if (typeof f.id !== "string" || !FILTER_ID.test(f.id)) return bad(pluginSent("a filter id", "lower-case letters, digits and dashes"));
    if (seen.has(f.id)) return bad(`two filters have the id "${f.id}"`);
    seen.add(f.id);
    if (typeof f.label !== "string" || !f.label.trim() || f.label.length > VIEW_LIMITS.filterLabel || hasControlChar(f.label)) return bad(pluginSent(`filter "${f.id}": the label`, `one line of 1–${VIEW_LIMITS.filterLabel} characters`));
    if (!Array.isArray(f.options) || f.options.length < 2 || f.options.length > VIEW_LIMITS.filterOptions) return bad(`filter "${f.id}": 2–${VIEW_LIMITS.filterOptions} options`);
    const opts = new Set<string>();
    const options = f.options.map((o): FilterOption => {
      if (!isObj(o) || typeof o.id !== "string" || !o.id || o.id.length > VIEW_LIMITS.optionId) return bad(pluginSent(`filter "${f.id}": an option id`, `text up to ${VIEW_LIMITS.optionId} characters`));
      if (opts.has(o.id)) return bad(`filter "${f.id}": two options have the id "${o.id.slice(0, 40)}"`);
      opts.add(o.id);
      const opt: FilterOption = { id: o.id, label: str(o.label, VIEW_LIMITS.optionLabel) ?? bad(`filter "${f.id}": option "${o.id.slice(0, 40)}" has no label`) };
      const g = str(o.group, VIEW_LIMITS.optionGroup);
      if (g) opt.group = g;
      return opt;
    });
    if (typeof f.value !== "string" || !opts.has(f.value)) return bad(`filter "${f.id}": value isn't one of its options`);
    if (typeof f.default !== "string" || !opts.has(f.default)) return bad(`filter "${f.id}": default isn't one of its options`);
    return { id: f.id, label: f.label, options, value: f.value, default: f.default };
  });
}

const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
export const isIsoTime = (s: string) => ISO.test(s) && !Number.isNaN(Date.parse(s));

/** Markdown cut at `n` characters, with a note saying where the rest is. */
const cutBody = (s: string, n: number, name: string) => (s.length > n ? `${s.slice(0, n)}…\n\n*The rest is in ${name}.*` : s);

/** A plugin's ticket document, checked (F4.11): counts over the caps are `invalid`; long text is cut. */
export function normalizeDetail(v: unknown, ctx: NormalizeCtx): Normalized<Detail> {
  return guard(() => {
    if (!isObj(v)) return bad(pluginSent("the document", "an object"));
    const name = ctx.name ?? "the plugin";
    const d: Detail = { title: str(v.title, VIEW_LIMITS.detailTitle) ?? bad(pluginSent("title", "text")), crumbs: [], fields: [], sections: [], actions: [] };
    const k = str(v.kicker, 40);
    if (k) d.kicker = k;
    const url = allowedUrl(v.url, ctx.links);
    if (url) d.url = url;
    if (icon(v.icon)) d.icon = icon(v.icon);
    if (tone(v.tone)) d.tone = tone(v.tone);
    if (isObj(v.state)) {
      const label = str(v.state.label, 40);
      if (label) d.state = { label, ...(icon(v.state.icon) ? { icon: icon(v.state.icon) } : {}), ...(tone(v.state.tone) ? { tone: tone(v.state.tone) } : {}) };
    }
    if (Array.isArray(v.crumbs)) d.crumbs = v.crumbs.slice(0, 3).flatMap((c) => str(c, 40) ?? []);
    if (v.fields !== undefined) {
      if (!Array.isArray(v.fields) || v.fields.length > VIEW_LIMITS.detailFields) return bad(`at most ${VIEW_LIMITS.detailFields} fields`);
      d.fields = v.fields.map((f): DetailField => {
        if (!isObj(f)) return bad(pluginSent("a field", "an object"));
        const label = str(f.label, 24) ?? bad("a field needs a label");
        const kind = f.kind === "person" || f.kind === "time" || f.kind === "chips" ? f.kind : "text";
        const out: DetailField = { label, kind };
        const value = str(f.value, 200);
        if (value) out.value = value;
        if (kind === "time" && (!value || !isIsoTime(value))) out.kind = "text";
        if (kind === "chips") {
          if (!Array.isArray(f.chips) || f.chips.length > 10) return bad(`field "${label}": up to 10 chips`);
          out.chips = f.chips.flatMap((c) => (isObj(c) && str(c.label, 40) ? [{ label: str(c.label, 40)!, ...(tone(c.tone) ? { tone: tone(c.tone) } : {}) }] : []));
        }
        if (icon(f.icon)) out.icon = icon(f.icon);
        if (tone(f.tone)) out.tone = tone(f.tone);
        if (f.pin === true) out.pin = true;
        if (f.badge === true && out.kind === "text" && out.value) out.badge = true;
        // a link to another ticket of this view: text fields only, a row id within the row limits (else plain text)
        if (out.kind === "text" && out.value && typeof f.open === "string" && f.open && f.open.length <= VIEW_LIMITS.rowId && !hasControlChar(f.open)) out.open = f.open;
        return out;
      });
      if (d.fields.filter((f) => f.pin).length > VIEW_LIMITS.pinnedFields) return bad(`at most ${VIEW_LIMITS.pinnedFields} pinned fields`);
    }
    if (typeof v.body === "string" && v.body.trim()) d.body = cutBody(v.body, VIEW_LIMITS.detailBody, name);
    if (v.sections !== undefined) {
      if (!Array.isArray(v.sections) || v.sections.length > VIEW_LIMITS.detailSections) return bad(`at most ${VIEW_LIMITS.detailSections} sections`);
      d.sections = v.sections.map((s): DetailSection => {
        if (!isObj(s)) return bad(pluginSent("a section", "an object"));
        const title = str(s.title, 40) ?? bad("a section needs a title");
        if ([s.rows, s.comments, s.attachments].filter((x) => x !== undefined).length !== 1) return bad(`section "${title}": exactly one of rows, comments or attachments`);
        const out: DetailSection = { title };
        if (s.attachments !== undefined) {
          if (!Array.isArray(s.attachments) || s.attachments.length > VIEW_LIMITS.detailAttachments) return bad(`section "${title}": at most ${VIEW_LIMITS.detailAttachments} attachments`);
          // the plugin's own sites only (the page loads them through the app, with the plugin's secret)
          out.attachments = s.attachments.flatMap((a): DetailAttachment[] => {
            if (!isObj(a)) return [];
            const url = allowedUrl(a.url, ctx.links);
            const name = str(a.name, 120);
            if (!url || !name) return [];
            const kind = a.kind === "image" || a.kind === "video" || a.kind === "audio" ? a.kind : "file";
            return [{ name, url, kind, ...(typeof a.size === "number" && Number.isFinite(a.size) && a.size >= 0 ? { size: Math.floor(a.size) } : {}) }];
          });
        } else if (s.rows !== undefined) {
          if (!Array.isArray(s.rows) || s.rows.length > VIEW_LIMITS.detailRows) return bad(`section "${title}": at most ${VIEW_LIMITS.detailRows} rows`);
          out.rows = s.rows.map((r): DetailRow => {
            if (!isObj(r) || typeof r.id !== "string" || !r.id || r.id.length > VIEW_LIMITS.rowId) return bad(`section "${title}": a row needs an id`);
            return { id: r.id, label: str(r.label, VIEW_LIMITS.rowLabel) ?? r.id, ...(str(r.description, VIEW_LIMITS.rowDescription) ? { description: str(r.description, VIEW_LIMITS.rowDescription) } : {}), ...(icon(r.icon) ? { icon: icon(r.icon) } : {}), ...(tone(r.tone) ? { tone: tone(r.tone) } : {}) };
          });
        } else {
          if (!Array.isArray(s.comments) || s.comments.length > VIEW_LIMITS.detailComments) return bad(`section "${title}": at most ${VIEW_LIMITS.detailComments} comments`);
          out.comments = s.comments.map((c): DetailComment => {
            if (!isObj(c)) return bad(pluginSent(`section "${title}": a comment`, `an object`));
            return { author: str(c.author, 80) ?? "Someone", time: typeof c.time === "string" && isIsoTime(c.time) ? c.time : "", body: typeof c.body === "string" ? cutBody(c.body, VIEW_LIMITS.detailCommentBody, name) : "" };
          });
        }
        if (isObj(s.more)) {
          const u = allowedUrl(s.more.url, ctx.links);
          if (u) out.more = { label: str(s.more.label, 60) ?? "More", url: u };
        }
        return out;
      });
    }
    if (v.actions !== undefined) {
      if (!Array.isArray(v.actions) || v.actions.length > 3) return bad("at most 3 actions");
      for (const a of v.actions) if (typeof a !== "string" || !ctx.commands.has(a)) return bad(`"${String(a).slice(0, 40)}" isn't a declared command`);
      d.actions = [...new Set(v.actions as string[])];
    }
    const m = message(v.message, ctx, false);
    if (m) {
      d.message = m;
      d.fields = [];
      d.sections = [];
      delete d.body;
    }
    return d;
  });
}

/** When a view's newest state may be applied (trailing, one per 250 ms per view). */
export const viewDelay = (lastApplied: number, now: number, ms = 250) => Math.max(0, lastApplied + ms - now);

/** Every row, depth first. */
export function* walkRows(rows: readonly ViewRow[]): Generator<ViewRow> {
  for (const r of rows) {
    yield r;
    if (r.children) yield* walkRows(r.children);
  }
}
export const findRow = (rows: readonly ViewRow[], id: string) => {
  for (const r of walkRows(rows)) if (r.id === id) return r;
  return undefined;
};

// ── Capped, ordered records (filters per project+view, tabs per project) ─────────────────────────

/** `rec` with `key` set (moved last) or deleted; the oldest dropped past `cap`. */
export function putCapped<T>(rec: Record<string, T>, key: string, value: T | undefined, cap: number): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(rec)) if (k !== key) out[k] = v;
  if (value !== undefined) out[key] = value;
  const keys = Object.keys(out);
  for (const k of keys.slice(0, Math.max(0, keys.length - cap))) delete out[k];
  return out;
}

/** The values a user picked that differ from the filters' defaults (only those are saved). */
export function pickedValues(filters: readonly ViewFilter[], values: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of filters) if (values[f.id] !== undefined && values[f.id] !== f.default) out[f.id] = values[f.id]!;
  return out;
}
/** Every filter's value: the chosen one where known, else what the state was fetched with. */
export const filterValues = (filters: readonly ViewFilter[], chosen: Record<string, string> = {}) => Object.fromEntries(filters.map((f) => [f.id, chosen[f.id] ?? f.value]));

/** A ticket tab's header: what is kept across a reload (never the body, fields or comments). */
export interface TabHead {
  row: string;
  kicker?: string;
  title: string;
  icon?: Icon;
  tone?: Tone;
  url?: string;
}
export interface ViewTabs {
  tabs: TabHead[];
  shown?: string;
  /** Row ids, least recently shown first. */
  recent: string[];
}
export const NO_TABS: ViewTabs = { tabs: [], recent: [] };

/** Opens (or shows) a tab right of the shown one; past the cap the least recently shown other tab closes. */
export function openTab(vt: ViewTabs, head: TabHead, cap: number = VIEW_LIMITS.detailTabs): ViewTabs {
  const recent = [...vt.recent.filter((r) => r !== head.row), head.row];
  const at = vt.tabs.findIndex((t) => t.row === head.row);
  if (at >= 0) {
    const tabs = vt.tabs.slice();
    tabs[at] = { ...tabs[at]!, ...head };
    return { tabs, shown: head.row, recent };
  }
  const i = vt.shown ? vt.tabs.findIndex((t) => t.row === vt.shown) : -1;
  let tabs = [...vt.tabs.slice(0, i + 1 || vt.tabs.length), head, ...(i >= 0 ? vt.tabs.slice(i + 1) : [])];
  let rec = recent;
  while (tabs.length > cap) {
    const drop = rec.find((r) => r !== head.row && tabs.some((t) => t.row === r)) ?? tabs.find((t) => t.row !== head.row)!.row;
    tabs = tabs.filter((t) => t.row !== drop);
    rec = rec.filter((r) => r !== drop);
  }
  return { tabs, shown: head.row, recent: rec };
}

/** Closes tabs; closing the shown one shows its right neighbour, else the left one. */
export function closeTabs(vt: ViewTabs, rows: readonly string[]): ViewTabs {
  const gone = new Set(rows);
  const tabs = vt.tabs.filter((t) => !gone.has(t.row));
  let shown = vt.shown;
  if (shown && gone.has(shown)) {
    const i = vt.tabs.findIndex((t) => t.row === shown);
    shown = vt.tabs.slice(i + 1).find((t) => !gone.has(t.row))?.row ?? vt.tabs.slice(0, i).reverse().find((t) => !gone.has(t.row))?.row;
  }
  return { tabs, shown, recent: vt.recent.filter((r) => !gone.has(r)) };
}

/** What `pervidere.pluginTabs` keeps of a view's tabs: headers only, at most the cap. */
export const savedTabs = (vt: ViewTabs): ViewTabs => ({ tabs: vt.tabs.slice(0, VIEW_LIMITS.detailTabs).map(({ row, kicker, title, icon, tone, url }) => ({ row, title, ...(kicker ? { kicker } : {}), ...(icon ? { icon } : {}), ...(tone ? { tone } : {}), ...(url ? { url } : {}) })), shown: vt.shown, recent: vt.recent.slice(-VIEW_LIMITS.detailTabs) });

/**
 * Tabs without a URL take the one saved for the same row, when `ok` accepts it. A slot plugin's site is
 * known only once its secrets load, so a restored tab first comes back without its URL (code review N4):
 * persisting keeps the saved one, and the secrets arriving put it back.
 */
export function withSavedUrls(vt: ViewTabs, saved: unknown, ok: (url: unknown) => string | undefined): ViewTabs {
  if (!isObj(saved) || !Array.isArray(saved.tabs) || vt.tabs.every((t) => t.url)) return vt;
  const urls = new Map<string, string>();
  for (const t of saved.tabs) if (isObj(t) && typeof t.row === "string" && ok(t.url)) urls.set(t.row, ok(t.url)!);
  if (!vt.tabs.some((t) => !t.url && urls.has(t.row))) return vt;
  return { ...vt, tabs: vt.tabs.map((t) => (t.url || !urls.has(t.row) ? t : { ...t, url: urls.get(t.row)! })) };
}

/** A saved tabs record read back from storage, checked (it is the user's own data, but may be old). */
export function readTabs(v: unknown, links: readonly string[]): ViewTabs {
  if (!isObj(v) || !Array.isArray(v.tabs)) return NO_TABS;
  const tabs: TabHead[] = [];
  for (const t of v.tabs.slice(0, VIEW_LIMITS.detailTabs)) {
    if (!isObj(t) || typeof t.row !== "string" || !t.row || t.row.length > VIEW_LIMITS.rowId || tabs.some((x) => x.row === t.row)) continue;
    tabs.push({ row: t.row, title: str(t.title, VIEW_LIMITS.detailTitle) ?? t.row, ...(str(t.kicker, 40) ? { kicker: str(t.kicker, 40) } : {}), ...(icon(t.icon) ? { icon: icon(t.icon) } : {}), ...(tone(t.tone) ? { tone: tone(t.tone) } : {}), ...(allowedUrl(t.url, links) ? { url: allowedUrl(t.url, links) } : {}) });
  }
  const shown = typeof v.shown === "string" && tabs.some((t) => t.row === v.shown) ? v.shown : tabs[0]?.row;
  const recent = Array.isArray(v.recent) ? v.recent.filter((r): r is string => typeof r === "string" && tabs.some((t) => t.row === r)) : [];
  return { tabs, shown, recent };
}

// ── The store ────────────────────────────────────────────────────────────────────────────────────

export interface DocState {
  status: "idle" | "loading" | "loaded" | "failed";
  doc?: Detail;
  /** When the doc was loaded (for the stale alert). */
  at?: number;
  /** A refresh that failed while a doc was shown. */
  stale?: ViewMessage;
}
interface PluginViewsState {
  /** `<plugin>/<view>` → the applied state. */
  states: Record<string, ViewState>;
  /** `<plugin>/<view>` → the filter values the user picked (shown at once, before the plugin answers). */
  chosen: Record<string, Record<string, string>>;
  /** `<plugin>/<view>` → what its search box holds (absent: nothing). */
  search: Record<string, string>;
  /** `<plugin>/<view>` → its ticket tabs for the project on screen. */
  tabs: Record<string, ViewTabs>;
  /** `<plugin>/<view>|<row>` → its document. */
  docs: Record<string, DocState>;
}
export const usePluginViews = create<PluginViewsState>(() => ({ states: {}, chosen: {}, search: {}, tabs: {}, docs: {} }));
export const docKey = (view: string, row: string) => `${view}|${row}`;
