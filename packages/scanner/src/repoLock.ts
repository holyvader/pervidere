import { realpathSync } from "node:fs";

/*
 * One write at a time per repository (code review S7): the Git panel's New branch / Switch, the
 * plugin's Create branch, Update project, the reverts and a thread's Apply all write the same
 * checkout. Each runs its guards *and* its write inside `withRepoLock`, so a check can't pass while
 * another write is half done (a patch applied in the middle of a checkout). Waiters queue in order.
 */

const tails = new Map<string, Promise<void>>();

const keyOf = (repo: string) => {
  try {
    return realpathSync(repo);
  } catch {
    return repo;
  }
};

/** Runs `fn` once every earlier write to `repo` has ended; the next one waits for it. */
export async function withRepoLock<T>(repo: string, fn: () => Promise<T>): Promise<T> {
  const key = keyOf(repo);
  const before = tails.get(key) ?? Promise.resolve();
  let done!: () => void;
  const mine = new Promise<void>((r) => (done = r));
  const tail = before.then(() => mine);
  tails.set(key, tail);
  await before;
  try {
    return await fn();
  } finally {
    done();
    if (tails.get(key) === tail) tails.delete(key);
  }
}

/** A write to `repo` is running or waiting. */
export const repoLocked = (repo: string) => tails.has(keyOf(repo));
