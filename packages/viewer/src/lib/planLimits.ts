import type { AgentLimit, AgentTokens } from "@pervidere/schema";

/* The plan's usage meters and a turn's tokens, in words (the Claude panel's ring and Done line). */

/** The meter the ring shows: the session's, else the server's pick, else the fullest. */
export function headlineLimit(rows: readonly AgentLimit[]): AgentLimit | undefined {
  return rows.find((r) => r.kind === "session") ?? rows.find((r) => r.active) ?? [...rows].sort((a, b) => b.percent - a.percent)[0];
}

const GROUP_LABEL: Record<string, string> = { session: "Session", weekly: "Weekly" };
const GROUP_ORDER = ["session", "weekly"];

/** The meters by group (Session, Weekly, then the others), in their own order inside each. */
export function limitGroups(rows: readonly AgentLimit[]): [string, AgentLimit[]][] {
  const by = new Map<string, AgentLimit[]>();
  for (const r of rows) by.set(r.group, [...(by.get(r.group) ?? []), r]);
  const rank = (g: string) => (GROUP_ORDER.includes(g) ? GROUP_ORDER.indexOf(g) : GROUP_ORDER.length);
  return [...by.entries()].sort(([a], [b]) => rank(a) - rank(b)).map(([g, rs]) => [GROUP_LABEL[g] ?? g.charAt(0).toUpperCase() + g.slice(1), rs]);
}

/** A moment: "18:00" today, else "Mon, 28 Dec, 18:00" (in the system's language). */
export function momentText(t: number, now = Date.now()): string {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}, ${time}`;
}

/** Whether the meter's window has ended since it was read: its number is the old window's. */
export const windowOver = (l: Pick<AgentLimit, "resetsAt">, now = Date.now()) => !!l.resetsAt && Date.parse(l.resetsAt) <= now;

/** How long until then: "20 min", "2 h 30 min", "3 days". */
function untilText(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
  const days = Math.round(min / (24 * 60));
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/** When a window resets: "resets at 18:00, in 1 h 20 min", "resets Mon, 28 Dec, 14:00, in 3 days"; "reset at 15:00" once it has. */
export function resetText(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const at = `${new Date(t).toDateString() === new Date(now).toDateString() ? "at " : ""}${momentText(t, now)}`;
  return t <= now ? `reset ${at}` : `resets ${at}, in ${untilText(t - now)}`;
}

/** All meters as text (Copy). */
export function limitsText(rows: readonly AgentLimit[], now = Date.now()): string {
  return limitGroups(rows)
    .flatMap(([, rs]) => rs.map((l) => `${l.label}: ${windowOver(l, now) ? `was ${usedPercent(l)}%` : usedText(l)}${l.resetsAt ? ` (${resetText(l.resetsAt, now)})` : ""}`))
    .join("\n");
}

/** How much of a meter is used, 0–100 (AI4: the ring and the dropdown say what's used, not what's left). */
export const usedPercent = (l: Pick<AgentLimit, "percent">) => Math.max(0, Math.min(100, Math.round(l.percent)));

/** "62% used". */
export const usedText = (l: Pick<AgentLimit, "percent">) => `${usedPercent(l)}% used`;

/** A meter's theme colour: the server's grading, else by how much is used (75% amber, 90% red). */
export function limitTone(l: Pick<AgentLimit, "percent" | "severity">): "diff.removed.fg" | "diff.changed.fg" | "fg.muted" {
  const used = usedPercent(l);
  return l.severity === "critical" || used >= 90 ? "diff.removed.fg" : l.severity === "warning" || used >= 75 ? "diff.changed.fg" : "fg.muted";
}

/** Every token a turn's main loop used. */
export const totalTokens = (t: AgentTokens) => t.input + t.output + t.cacheRead + t.cacheWrite;

/** 950 → "950", 12_400 → "12k", 2_300_000 → "2.3M". */
export function shortCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** The Done line's tooltip: the parts. */
export const tokensTitle = (t: AgentTokens) =>
  `${totalTokens(t).toLocaleString()} tokens (the main conversation, without subagents): ${t.input.toLocaleString()} input, ${t.cacheRead.toLocaleString()} read from cache, ${t.cacheWrite.toLocaleString()} written to cache, ${t.output.toLocaleString()} output`;
