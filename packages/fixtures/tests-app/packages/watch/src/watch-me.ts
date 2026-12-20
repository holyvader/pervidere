// Watch mode's fixture (spec test-watch F0): the e2e writes this file and expects watch-me.test.ts to run.
export function watched(n: number) {
  return n * 2;
}
