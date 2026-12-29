import { expect, test } from "bun:test";
import { inSlices } from "../src/lib/inSlices.ts";

function* work(steps: number, done: { n: number }) {
  for (; done.n < steps; done.n++) {
    const until = performance.now() + 1;
    while (performance.now() < until);
    yield;
  }
  return "all";
}

test("IDE-87 long work lets the window go on between its slices, and stops when it's no longer wanted", async () => {
  const done = { n: 0 };
  let between = 0;
  const timer = setInterval(() => between++, 0);
  expect(await inSlices(work(60, done), new AbortController().signal, 5)).toBe("all");
  clearInterval(timer);
  expect(done.n).toBe(60);
  expect(between).toBeGreaterThan(3);

  const stop = new AbortController();
  const left = { n: 0 };
  const result = inSlices(work(1000, left), stop.signal, 5);
  setTimeout(() => stop.abort());
  expect(await result).toBeUndefined();
  expect(left.n).toBeLessThan(1000);
});
