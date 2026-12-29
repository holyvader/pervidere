import type { Snapshot } from "@pervidere/schema";

/*
 * A snapshot in pieces, each read in a few milliseconds: how the worker that reads the file hands it
 * to the page (lib/snapshotLoad.ts). Whole, it would hold the window as it arrives, however it's sent.
 */

/** `nodes` and `edges` a piece at a time, the rest a field each; as text, which passes over fastest. `null`: that was all. */
export type SnapshotPiece = [kind: "field" | "nodes" | "edges", json: string] | null;

const NODES = 200;
const EDGES = 1000;

export function* piecesOf(s: Snapshot): Generator<SnapshotPiece> {
  const { nodes, edges, ...rest } = s;
  for (const [k, v] of Object.entries(rest)) if (v !== undefined) yield ["field", JSON.stringify({ [k]: v })];
  const list = Object.entries(nodes);
  for (let i = 0; i < list.length; i += NODES) yield ["nodes", JSON.stringify(list.slice(i, i + NODES))];
  for (let i = 0; i < edges.length; i += EDGES) yield ["edges", JSON.stringify(edges.slice(i, i + EDGES))];
  yield null;
}

/** The snapshot put together again from its pieces, in their order. */
export function addPiece(to: Snapshot, piece: NonNullable<SnapshotPiece>): void {
  const value = JSON.parse(piece[1]);
  if (piece[0] === "field") Object.assign(to, value);
  else if (piece[0] === "edges") to.edges.push(...value);
  else for (const [id, n] of value) to.nodes[id] = n;
}
