import type { FlowSchedule } from "@pervidere/schema";

/*
 * A schedule's times, pure (test/flowSchedule.test.ts): in words, and when it's due next in this
 * computer's time. Hours are the clock's (every 4 hours: 0:00, 4:00…), so they are the same every day
 * and don't move with when the flow was turned on.
 */

export const SCHEDULE_HOURS = [1, 2, 3, 4, 6, 8, 12] as const;
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const DEFAULT_SCHEDULE: FlowSchedule = { every: "weekdays", at: "09:00" };

export function scheduleWords(s: FlowSchedule): string {
  if (s.every === "hours") return s.hours === 1 ? "Every hour" : `Every ${s.hours} hours`;
  return `${s.every === "day" ? "Every day" : s.every === "weekdays" ? "Weekdays" : `Every ${DAYS[s.day]}`} at ${s.at}`;
}

/** The first time after `after`. A time the clocks skip in spring comes an hour later that day. */
export function nextRun(s: FlowSchedule, after: Date): Date {
  if (s.every === "hours") {
    const d = new Date(after);
    d.setMinutes(0, 0, 0);
    // by the hour, through a change of the clocks too
    do d.setTime(d.getTime() + 3_600_000);
    while (d.getHours() % s.hours);
    return d;
  }
  const [h, m] = s.at.split(":").map(Number) as [number, number];
  for (let i = 0; ; i++) {
    const d = new Date(after.getFullYear(), after.getMonth(), after.getDate() + i, h, m);
    const day = d.getDay();
    if (d > after && (s.every === "day" || (s.every === "weekdays" ? day !== 0 && day !== 6 : day === s.day))) return d;
  }
}
export function nextRuns(s: FlowSchedule, after: Date, n: number): Date[] {
  const out: Date[] = [];
  for (let at = after; out.length < n; out.push(at)) at = nextRun(s, at);
  return out;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** "today 11:00", "tomorrow 09:00", "Mon 28 Dec, 09:45". */
export function timeWords(d: Date, now = new Date()): string {
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(d) - day(now)) / 86_400_000);
  if (days === 0) return `today ${clock}`;
  if (days === 1) return `tomorrow ${clock}`;
  if (days === -1) return `yesterday ${clock}`;
  return `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }).replace(/^(\w+),? /, "$1 ")}, ${clock}`;
}
export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
