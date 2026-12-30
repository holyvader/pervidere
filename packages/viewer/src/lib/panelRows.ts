import type { GitRefBranch, GitRefs, GitStatusFile, HostRequestRow, HostRequestRows, RunSummary } from "@pervidere/schema";
import { PANEL_SOURCES, type PanelField, type PanelRow, type PanelRowKind, type PanelSource, type PanelValue, panelSource } from "@pervidere/schema/panels";
import type { TestResult } from "@pervidere/schema/tests";
import type { Icon, Tone } from "./pluginViews.ts";

/*
 * Custom panels, the pure part between the app's data and a panel's blocks: each source's rows as the
 * catalogue describes them (@pervidere/schema/panels), and how a row of each kind is drawn. A recipe picks
 * rows; what a row looks like is decided here, by what it is, so every panel shows a merge request the same
 * way. Tested in test/panels.test.ts.
 */

/** A row with the thing it stands for, so a click and the right-click menu act on that thing itself. */
export interface LiveRow extends PanelRow {
  kind: PanelRowKind;
  request?: HostRequestRow;
  branch?: GitRefBranch;
  file?: GitStatusFile;
  test?: TestResult;
  script?: { name: string; command: string; run?: RunSummary };
  /** A plugin's row: whose it is, what a click opens, and the fields it is drawn from. */
  item?: { plugin: string; name: string; view?: string; row: NonNullable<PanelSource["plugin"]>["row"]; times: readonly string[]; icon?: Icon; tone?: Tone };
}

const same = (a: string | undefined, b: string | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
/** Only an http(s) address is a link; anything else a source holds stays text. */
const webUrl = (u: string | undefined) => (u && /^https?:\/\/[^\s]+$/i.test(u) ? u : undefined);

export function requestRows(list: Pick<HostRequestRows, "requests" | "me">): LiveRow[] {
  return list.requests.map((r) => {
    const url = webUrl(r.url);
    return {
      kind: "request",
      id: String(r.number),
      request: r,
      ...(url ? { url } : {}),
      values: {
        number: r.number,
        title: r.title ?? "",
        author: r.author,
        branch: r.headBranch,
        target: r.baseBranch,
        draft: r.draft === true,
        ci: r.ci,
        comments: r.comments,
        updated: r.updatedAt,
        created: r.createdAt,
        mine: same(r.author, list.me),
        review: (r.reviewers ?? []).some((x) => same(x, list.me)),
      },
    };
  });
}

export function branchRows(refs: Pick<GitRefs, "local" | "remote" | "me">): LiveRow[] {
  return [...refs.local, ...refs.remote].map((b) => ({
    kind: "branch",
    id: b.ref,
    branch: b,
    values: { name: b.name, current: b.current === true, remote: b.remote, author: b.author, subject: b.subject, date: b.date, upstream: b.upstream, ahead: b.ahead, behind: b.behind, gone: b.gone === true, mine: same(b.author, refs.me) },
  }));
}

export function changeRows(files: readonly GitStatusFile[]): LiveRow[] {
  return files.map((f) => ({ kind: "file", id: f.path, file: f, values: { path: f.path, folder: f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "", status: f.status, additions: f.additions, deletions: f.deletions } }));
}

export function testRows(results: Record<string, TestResult>): LiveRow[] {
  return Object.values(results).map((t) => ({ kind: "test", id: t.id, test: t, values: { name: t.titles.join(" › "), file: t.file, status: t.status, duration: t.durationMs === undefined ? undefined : Math.round(t.durationMs), flaky: t.flaky === true } }));
}

export function scriptRows(scripts: Record<string, string> | undefined, runs: Record<string, { summary: RunSummary }>): LiveRow[] {
  return Object.entries(scripts ?? {}).map(([name, command]) => {
    const run = runs[name]?.summary;
    return { kind: "script", id: name, script: { name, command, ...(run ? { run } : {}) }, values: { name, command, state: run?.status ?? "idle", address: run?.url ?? undefined } };
  });
}

/** A plugin source's checked rows (lib/pluginSources.ts) as a panel's: the source says which fields draw a row. */
export function pluginRows(source: PanelSource, rows: readonly { id: string; values: PanelRow["values"]; url?: string; icon?: Icon; tone?: Tone }[]): LiveRow[] {
  const p = source.plugin;
  if (!p) return [];
  const times = source.fields.filter((f) => f.type === "time").map((f) => f.id);
  return rows.map((r) => ({ kind: "plugin", id: r.id, values: r.values, ...(r.url ? { url: r.url } : {}), item: { plugin: p.id, name: p.name, ...(p.view ? { view: p.view } : {}), row: p.row, times, ...(r.icon ? { icon: r.icon } : {}), ...(r.tone ? { tone: r.tone } : {}) } }));
}

// ── how a row is drawn ─────────────────────────────────────────────────────────────────────────

export interface RowLook {
  icon: Icon;
  tone: Tone;
  /** A short line before the title (a number, a key). */
  kicker?: string;
  label: string;
  /** Said after the kicker, in the tone's colour. */
  status?: string;
  /** At the row's end, quiet. */
  tail?: string;
}

const CI_TONE: Record<string, Tone> = { passed: "success", failed: "danger", running: "warning", pending: "muted", canceled: "muted", skipped: "muted" };
const CHANGE_TONE: Record<string, Tone> = { added: "success", untracked: "success", modified: "warning", renamed: "warning", deleted: "danger" };
const TEST_TONE: Record<string, Tone> = { passed: "success", failed: "danger", skipped: "muted", todo: "muted" };
const RUN_TONE: Record<string, Tone> = { running: "success", failed: "danger", exited: "muted", stopped: "muted", idle: "muted" };
const RUN_WORD: Record<string, string> = { running: "running", failed: "failed", exited: "done", stopped: "stopped" };

/** "3 min ago", "2 h ago", "5 d ago", else the date. */
export function agoWords(iso: string | undefined, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : Number.NaN;
  if (Number.isNaN(t)) return "";
  const min = Math.max(0, Math.round((now - t) / 60_000));
  if (min < 1) return "now";
  if (min < 60) return `${min} min ago`;
  if (min < 60 * 24) return `${Math.round(min / 60)} h ago`;
  if (min < 60 * 24 * 30) return `${Math.round(min / (60 * 24))} d ago`;
  return new Date(t).toISOString().slice(0, 10);
}

/** How a row shows in a list: the same for every panel, by what the row is. */
export function rowLook(r: LiveRow, now = Date.now()): RowLook {
  const v = r.values;
  const s = (k: string) => (typeof v[k] === "string" ? (v[k] as string) : "");
  switch (r.kind) {
    case "request": {
      const ci = s("ci");
      const mark = `${r.request?.provider === "gitlab" ? "!" : "#"}${String(v.number ?? "")}`;
      return { icon: "branch", tone: v.draft ? "muted" : (CI_TONE[ci] ?? "default"), kicker: mark, status: [v.draft ? "draft" : "", ci ? `CI ${ci}` : "", s("author")].filter(Boolean).join(" · "), label: s("title") || mark, tail: agoWords(s("updated"), now) };
    }
    case "branch":
      return { icon: "branch", tone: v.current ? "success" : v.gone ? "danger" : "default", label: s("name"), status: v.current ? "checked out" : v.gone ? "upstream gone" : "", tail: [s("author"), agoWords(s("date"), now)].filter(Boolean).join(" · ") };
    case "file": {
      const path = s("path");
      const name = path.slice(path.lastIndexOf("/") + 1);
      return { icon: "file", tone: CHANGE_TONE[s("status")] ?? "default", label: name, status: s("status"), tail: [s("folder"), `+${String(v.additions ?? 0)} −${String(v.deletions ?? 0)}`].filter(Boolean).join(" · ") };
    }
    case "test":
      return { icon: v.status === "passed" ? "check" : v.status === "failed" ? "error" : "circle", tone: TEST_TONE[s("status")] ?? "default", label: s("name"), status: s("status"), tail: s("file") };
    case "plugin": {
      const it = r.item;
      const say = (k: string | undefined) => (!k || v[k] === undefined || v[k] === "" ? "" : it?.times.includes(k) ? agoWords(String(v[k]), now) : typeof v[k] === "boolean" ? (v[k] ? "yes" : "no") : String(v[k]));
      return { icon: it?.icon ?? "ticket", tone: it?.tone ?? "default", ...(say(it?.row.kicker) ? { kicker: say(it?.row.kicker) } : {}), label: say(it?.row.label) || r.id, status: say(it?.row.status), tail: say(it?.row.tail) };
    }
    case "script":
      return { icon: v.state === "running" ? "dot" : "circle", tone: RUN_TONE[s("state")] ?? "muted", label: s("name"), status: RUN_WORD[s("state")] ?? "", tail: s("address") || s("command") };
  }
}

/** A table cell's text. */
export function cellText(field: PanelField, value: PanelValue | undefined, now = Date.now()): string {
  if (value === undefined || value === "") return "";
  if (field.type === "boolean") return value ? "Yes" : "No";
  if (field.type === "time") return agoWords(String(value), now);
  return String(value);
}
/**
 * Whether a table's rows are stacked (LOOK-R30): it stacks once its columns are wider than its box, and
 * remembers the width they needed, so it only goes back to columns when the box has that much again.
 */
export function tableStacks(now: { stacked: boolean; need: number }, box: { width: number; content: number }): { stacked: boolean; need: number } {
  if (!now.stacked) return box.content > box.width + 1 ? { stacked: true, need: box.content } : now;
  return box.width >= now.need ? { stacked: false, need: 0 } : now;
}
/** A column's fields, in the order asked (unknown ones were refused when the panel was read). */
export const columnsOf = (source: string, ids: readonly string[], sources: readonly PanelSource[] = PANEL_SOURCES): PanelField[] => ids.flatMap((id) => panelSource(source, sources)?.fields.find((f) => f.id === id) ?? []);
