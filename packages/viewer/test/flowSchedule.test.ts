import { expect, test } from "bun:test";
import type { FlowSchedule } from "@pervidere/schema";
import { nextRun, nextRuns, scheduleWords, timeWords } from "../src/lib/flowSchedule.ts";

/* When a flow's schedule is due (this computer's time). */

const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const fri = at(2026, 12, 25, 9, 50);

test("in words", () => {
  const all: [FlowSchedule, string][] = [
    [{ every: "hours", hours: 1 }, "Every hour"],
    [{ every: "hours", hours: 4 }, "Every 4 hours"],
    [{ every: "day", at: "07:05" }, "Every day at 07:05"],
    [{ every: "weekdays", at: "09:45" }, "Weekdays at 09:45"],
    [{ every: "week", day: 1, at: "10:00" }, "Every Monday at 10:00"],
  ];
  for (const [s, words] of all) expect(scheduleWords(s)).toBe(words);
});

test("the next times: weekdays skip the weekend, a week comes round, hours are the clock's", () => {
  expect(nextRuns({ every: "weekdays", at: "09:45" }, fri, 2)).toEqual([at(2026, 12, 28, 9, 45), at(2026, 12, 29, 9, 45)]);
  expect(nextRun({ every: "day", at: "09:51" }, fri)).toEqual(at(2026, 12, 25, 9, 51));
  // at its very minute, the next one is tomorrow's: it never runs twice for one time
  expect(nextRun({ every: "day", at: "09:50" }, fri)).toEqual(at(2026, 12, 26, 9, 50));
  expect(nextRuns({ every: "week", day: 5, at: "09:00" }, fri, 2)).toEqual([at(2027, 1, 1, 9), at(2027, 1, 8, 9)]);
  expect(nextRuns({ every: "hours", hours: 6 }, fri, 3)).toEqual([at(2026, 12, 25, 12), at(2026, 12, 25, 18), at(2026, 12, 26)]);
  expect(nextRun({ every: "hours", hours: 1 }, at(2026, 12, 25, 10))).toEqual(at(2026, 12, 25, 11));
});

test("a year of times: always later, always at the set time, also where the clocks change", () => {
  let last = at(2026, 1, 1);
  for (const d of nextRuns({ every: "day", at: "09:00" }, last, 365)) {
    expect(d > last).toBe(true);
    expect([d.getHours(), d.getMinutes()]).toEqual([9, 0]);
    last = d;
  }
  expect(last).toEqual(at(2026, 12, 31, 9));
});

test("a time for the person", () => {
  expect(timeWords(at(2026, 12, 25, 11), fri)).toBe("today 11:00");
  expect(timeWords(at(2026, 12, 26, 9), fri)).toBe("tomorrow 09:00");
  expect(timeWords(at(2026, 12, 24, 9), fri)).toBe("yesterday 09:00");
  expect(timeWords(at(2026, 12, 28, 9, 45), fri)).toBe("Mon 28 Dec, 09:45");
});
