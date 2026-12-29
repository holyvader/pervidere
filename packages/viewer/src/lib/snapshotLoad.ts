import type { Snapshot, SnapshotDiff } from "@pervidere/schema";
import { librariesHere } from "../graph/packages.ts";
import { nodesOf, nodesOfKind } from "../graph/perProject.ts";
import { indexWork } from "../graph/relations.ts";
import { servedIndex } from "../graph/served.ts";
import { kindsIn } from "../graph/tree.ts";
import { applyDiff, diffWork, isComparison } from "./diff.ts";
import { busiestRoute, startsWork } from "./fileViews.ts";
import { inSlices } from "./inSlices.ts";
import { listProjectFiles, makeTree } from "./projectFiles.ts";
import type { SnapshotAnswer } from "./snapshot.worker.ts";
import { addPiece } from "./snapshotPieces.ts";
import { upgradeSnapshot } from "./snapshotUpgrade.ts";

/*
 * A snapshot from the server to the screen without holding the window (contract IDE-88): the file is
 * read in a worker and arrives in pieces, then what the panels ask of a whole project (its relations by
 * element, its kinds, the file tree…) is worked out in slices, before the project is shown. Each answer
 * is kept with the snapshot (graph/perProject.ts), so drawing it only looks them up.
 */

const never = new AbortController().signal;

/** A smaller file is read here: quicker than a worker starts, and too short to notice. */
const WORKER_FROM = 1_000_000;
/** How long a project waits for the list of its files before it's shown without the ones the scan didn't model. */
const FILES_WAIT_MS = 300;

/** A snapshot read whole, ready to use: upgraded, a diff's removed elements in it. */
export const normalizeSnapshot = (s: Snapshot): Snapshot => applyDiff(upgradeSnapshot(s));

/** `diff`: changes to show on it that the file doesn't have (an assistant's, since its conversation started). */
export async function fetchSnapshot(file: string, diff?: SnapshotDiff): Promise<Snapshot> {
  const res = await fetch(`/api/snapshots/${encodeURIComponent(file)}`);
  if (!res.ok) throw new Error(`Failed to load ${file} (${res.status})`);
  const s = await readSnapshot(await res.arrayBuffer());
  if (diff) s.diff = diff;
  await makeReady(s);
  return s;
}

export async function readSnapshot(bytes: ArrayBuffer): Promise<Snapshot> {
  const here = () => upgradeSnapshot(JSON.parse(new TextDecoder().decode(bytes)));
  if (bytes.byteLength < WORKER_FROM || typeof Worker !== "function") return here();
  let worker: Worker;
  try {
    worker = new Worker(new URL("./snapshot.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return here();
  }
  const waiting: SnapshotAnswer[] = [];
  let wake = () => {};
  let broken = false;
  worker.onmessage = (e: MessageEvent<SnapshotAnswer>) => {
    waiting.push(e.data);
    wake();
  };
  worker.onerror = () => {
    broken = true;
    wake();
  };
  const s = { nodes: {}, edges: [] } as unknown as Snapshot;
  let whole = false;
  function* add(answers: SnapshotAnswer[]) {
    for (const a of answers) {
      if ("error" in a) throw new Error(a.error);
      if (a.piece) addPiece(s, a.piece);
      else whole = true;
      yield;
    }
  }
  try {
    worker.postMessage(bytes);
    while (!whole) {
      if (!waiting.length && !broken) await new Promise<void>((next) => (wake = next));
      // a worker that can't start: read here (the bytes were copied to it, not given away)
      if (broken) return here();
      await inSlices(add(waiting.splice(0)), never);
    }
    return s;
  } finally {
    worker.terminate();
  }
}

/** Everything drawing the project asks of all of it, worked out a bit at a time. */
export async function makeReady(s: Snapshot): Promise<void> {
  const compared = isComparison(s);
  // (a comparison isn't in the Explorer)
  const listed = compared ? undefined : listProjectFiles(s).catch(() => undefined);
  await inSlices(readyWork(s), never);
  if (compared) return;
  await Promise.race([listed, new Promise((r) => setTimeout(r, FILES_WAIT_MS))]);
  await makeTree(s);
}

function* readyWork(s: Snapshot): Generator<void, void> {
  yield* diffWork(s);
  yield* indexWork(s);
  yield* startsWork(s);
  const looks = [() => nodesOf(s.nodes), () => nodesOfKind(s, "module"), () => librariesHere(s.nodes), () => servedIndex(s), () => kindsIn(s.nodes), () => busiestRoute(s)];
  for (const look of looks) {
    look();
    yield;
  }
}
