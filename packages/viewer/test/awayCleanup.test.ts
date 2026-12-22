import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Snapshot } from "@pervidere/schema";
import { exportedShas, watchAway } from "../src/lib/awayCleanup.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const cmp = (base: string, head: string, worktree = false) => ({ rootDir: "/p", diff: { compared: base, base: { ref: "main", sha: base }, head: { ref: "f", sha: head, worktree }, nodes: {}, removed: {}, files: [] } }) as unknown as Snapshot;
const home = { rootDir: "/p" } as unknown as Snapshot;

const calls: string[][] = [];
const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/git/trees/remove") calls.push(JSON.parse(String(init?.body)).shas);
    return new Response("{}");
  }) as typeof fetch;
});
afterAll(() => void (globalThis.fetch = realFetch));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("a closed comparison's exported commits", () => {
  test("which commits: base and head; not the working tree; none for the project", () => {
    expect(exportedShas(cmp(A, B))).toEqual([A, B]);
    expect(exportedShas(cmp(A, B, true))).toEqual([A]);
    expect(exportedShas({ rootDir: "/p", commit: { ref: "x", sha: C } } as unknown as Snapshot)).toEqual([C]);
    expect(exportedShas(home)).toEqual([]);
  });

  test("deleted once neither shown nor kept; a commit the next comparison reads stays", async () => {
    let cur: Snapshot | undefined = cmp(A, B);
    let kept: Snapshot | undefined;
    let fire = () => {};
    const stop = watchAway(() => cur, () => [kept], (fn) => ((fire = fn), () => {}));
    // ⌃⇧G home: kept, nothing deleted
    kept = cur;
    cur = home;
    fire();
    await wait(1700);
    expect(calls).toEqual([]);
    // back, then another comparison on the same base: only the old head goes
    cur = kept;
    kept = undefined;
    fire();
    await wait(100);
    cur = cmp(A, C);
    fire();
    await wait(1700);
    expect(calls).toEqual([[B]]);
    // Exit
    cur = home;
    fire();
    await wait(1700);
    expect(calls).toEqual([[B], [A, C]]);
    stop();
  }, 15_000);
});
