/// <reference lib="webworker" />
import { piecesOf, type SnapshotPiece } from "./snapshotPieces.ts";
import { upgradeSnapshot } from "./snapshotUpgrade.ts";

/* A project's snapshot read off the page's thread (lib/snapshotLoad.ts): one file a worker. */

export type SnapshotAnswer = { piece: SnapshotPiece } | { error: string };

self.onmessage = (e: MessageEvent<ArrayBuffer>) => {
  const say = (a: SnapshotAnswer) => self.postMessage(a);
  try {
    for (const piece of piecesOf(upgradeSnapshot(JSON.parse(new TextDecoder().decode(e.data))))) say({ piece });
  } catch (error) {
    say({ error: (error as Error).message });
  }
};
