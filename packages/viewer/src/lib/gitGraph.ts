/*
 * The commit graph's lane layout (Git panel spec F2): per row geometry for a paged, virtualised log.
 * Pure, no React, incremental: `extendGraph(state, page)` goes on from where the previous page left,
 * so loading page 3 never lays out pages 1–2 again. Commits come children before parents
 * (`git log --topo-order`).
 *
 * Rules: a commit takes the leftmost lane waiting for it (else the leftmost free lane: a tip, a new
 * colour); every other lane waiting for it joins it in the row's top half (a branch point) and is
 * freed. Its first parent continues its lane down to that parent (IntelliJ's look: a branch's lane
 * runs to the commit it forked from); each further parent (a merge) goes into the lane already
 * waiting for it, else a new lane right of it (a new colour). No parents: the lane ends. A
 * parent that never arrives (history cut by paging or a filter) leaves its lane running down.
 */

export interface GraphCommit {
  sha: string;
  parents: readonly string[];
}

interface Lane {
  waitingFor: string;
  color: number;
}

export interface GraphState {
  lanes: readonly (Lane | null)[];
  nextColor: number;
}

export interface GraphLine {
  from: number;
  to: number;
  /** A colour index: `color % GRAPH_COLORS` picks the token. */
  color: number;
}

export interface GraphRow {
  /** The commit's lane. */
  col: number;
  color: number;
  /** Lines in the row's top half: from lane `from` at the top edge to lane `to` at the dot's height. */
  top: GraphLine[];
  /** Lines in the bottom half: from lane `from` at the dot's height to lane `to` at the bottom edge. */
  bottom: GraphLine[];
  /** Lanes in use in this row. */
  width: number;
  /** No loaded child: the first commit of its lane. */
  tip: boolean;
  root: boolean;
  merge: boolean;
}

/** How many lane colours there are (the design-system tokens graph.1 … graph.8). */
export const GRAPH_COLORS = 8;
export const EMPTY_GRAPH: GraphState = { lanes: [], nextColor: 0 };

/** Lays out `commits` after `state`; the rows (one per commit) and the state to go on from. */
export function extendGraph(state: GraphState, commits: readonly GraphCommit[]): { rows: GraphRow[]; state: GraphState } {
  const lanes: (Lane | null)[] = [...state.lanes];
  let nextColor = state.nextColor;
  const rows: GraphRow[] = [];
  const freeFrom = (start: number) => {
    for (let i = start; i < lanes.length; i++) if (!lanes[i]) return i;
    lanes.push(null);
    return lanes.length - 1;
  };
  for (const c of commits) {
    // 1. its lane
    let col = -1;
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i]?.waitingFor === c.sha) {
        col = i;
        break;
      }
    }
    const tip = col < 0;
    let color: number;
    if (tip) {
      col = freeFrom(0);
      color = nextColor++;
    } else color = lanes[col]!.color;

    // 2. the top half: lanes waiting for it join it, the others pass straight
    const top: GraphLine[] = [];
    for (let i = 0; i < lanes.length; i++) {
      const l = lanes[i];
      if (!l) continue;
      if (l.waitingFor === c.sha) {
        top.push({ from: i, to: col, color: l.color });
        if (i !== col) lanes[i] = null;
      } else top.push({ from: i, to: i, color: l.color });
    }
    lanes[col] = null; // filled again below by its first parent, if it continues

    // 3–5. the bottom half
    const parents = [...new Set(c.parents)];
    const bottom: GraphLine[] = [];
    const passing = lanes.map((l, i) => (l ? i : -1)).filter((i) => i >= 0);
    const added = new Set<number>();
    parents.forEach((p, n) => {
      const at = lanes.findIndex((l) => l?.waitingFor === p);
      if (n === 0) {
        // the lane runs on down to the parent, where the lanes waiting for it join (a branch point)
        lanes[col] = { waitingFor: p, color };
        bottom.push({ from: col, to: col, color });
        added.add(col);
        return;
      }
      if (at >= 0) {
        bottom.push({ from: col, to: at, color: lanes[at]!.color });
        return;
      }
      const lane = freeFrom(col + 1);
      const nc = nextColor++;
      lanes[lane] = { waitingFor: p, color: nc };
      added.add(lane);
      bottom.push({ from: col, to: lane, color: nc });
    });
    for (const i of passing) if (!added.has(i) && lanes[i]) bottom.push({ from: i, to: i, color: lanes[i]!.color });
    while (lanes.length && !lanes[lanes.length - 1]) lanes.pop();

    let width = col + 1;
    for (const l of top) width = Math.max(width, l.from + 1, l.to + 1);
    for (const l of bottom) width = Math.max(width, l.from + 1, l.to + 1);
    rows.push({ col, color, top, bottom, width, tip, root: parents.length === 0, merge: parents.length > 1 });
  }
  return { rows, state: { lanes, nextColor } };
}

/** Rows for a filtered log (parents may be missing): one column of dots, no lines (F4.7). */
export function dotRows(commits: readonly GraphCommit[]): GraphRow[] {
  return commits.map((c) => ({ col: 0, color: 0, top: [], bottom: [], width: 1, tip: true, root: c.parents.length === 0, merge: c.parents.length > 1 }));
}

/** Lane geometry (design D6): pitch 14 px, the first lane's centre at 10 px. */
export const LANE_PITCH = 14;
export const LANE_X0 = 10;
export const laneX = (i: number) => LANE_X0 + i * LANE_PITCH;

/** An SVG path for a line in a row of height `h`: straight, or a half-row cubic between lanes. */
const r2 = (n: number) => Math.round(n * 100) / 100;
export function linePath(l: GraphLine, half: "top" | "bottom", hh: number): string {
  const x1 = laneX(l.from);
  const x2 = laneX(l.to);
  const h = r2(hh);
  if (half === "top") return x1 === x2 ? `M${x1} 0V${r2(h / 2)}` : `M${x1} 0C${x1} ${r2(h * 0.3)} ${x2} ${r2(h * 0.2)} ${x2} ${r2(h / 2)}`;
  return x1 === x2 ? `M${x1} ${r2(h / 2)}V${h}` : `M${x1} ${r2(h / 2)}C${x1} ${r2(h * 0.8)} ${x2} ${r2(h * 0.7)} ${x2} ${h}`;
}
