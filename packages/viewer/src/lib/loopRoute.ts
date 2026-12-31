import type { LoopWhen } from "@pervidere/schema";
import type { Rect } from "./loopEdits.ts";

/*
 * Where a flow's connections run, pure (test/loopRoute.test.ts): lines with right angles that go round
 * the cards instead of behind them, and a place for each line's words where no card and no other words
 * are. All of a flow's lines are laid together, in order: a later one keeps off the earlier ones.
 */

type P = readonly [number, number];
export interface RouteEdge {
  id: string;
  from: string;
  to: string;
  when: LoopWhen;
  /** The width of its words, 0 with none. */
  words: number;
}
export interface Route {
  points: P[];
  /** The middle of its words. */
  at: P;
}

const GAP = 24;
const LANE = 14;
export const WORDS_H = 22;
const PAD = 6;

const swap = (p: P): P => [p[1], p[0]];
const flip = (r: Rect): Rect => ({ x: r.y, y: r.x, w: r.h, h: r.w });
/** Corners only: points on a straight line, and twice the same, go. */
function tidy(ps: P[]): P[] {
  const out: P[] = [];
  for (const p of ps) {
    const [a, b] = [out.at(-2), out.at(-1)];
    if (b && b[0] === p[0] && b[1] === p[1]) continue;
    if (a && b && ((a[0] === b[0] && b[0] === p[0]) || (a[1] === b[1] && b[1] === p[1]))) out.pop();
    out.push(p);
  }
  return out;
}
const segments = (ps: P[]) => ps.slice(1).map((b, i) => [ps[i]!, b] as const);
const length = ([a, b]: readonly [P, P]) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
/** Whether a segment goes through a card (its edge doesn't count). */
export const crosses = ([a, b]: readonly [P, P], r: Rect, by = 0) => Math.min(a[0], b[0]) < r.x + r.w + by && Math.max(a[0], b[0]) > r.x - by && Math.min(a[1], b[1]) < r.y + r.h + by && Math.max(a[1], b[1]) > r.y - by;
/** How long two segments run on the same line. */
function shared([a, b]: readonly [P, P], [c, d]: readonly [P, P]): number {
  for (const [k, o] of [[0, 1], [1, 0]] as const)
    if (a[k] === b[k] && c[k] === d[k] && Math.abs(a[k] - c[k]) < 6) return Math.max(0, Math.min(Math.max(a[o], b[o]), Math.max(c[o], d[o])) - Math.max(Math.min(a[o], b[o]), Math.min(c[o], d[o])));
  return 0;
}

/** The ways one line could go, left to right. `out`: where on the right side it leaves. */
function ways(a: Rect, b: Rect, out: number, all: Rect[]): P[][] {
  const [ax, ay, ar, ab] = [a.x + a.w / 2, a.y + a.h / 2, a.x + a.w, a.y + a.h];
  const [bx, by, br, bb] = [b.x + b.w / 2, b.y + b.h / 2, b.x + b.w, b.y + b.h];
  const sy = a.y + a.h * out;
  const list: P[][] = [];
  if (b.x >= ar + 12) {
    // side by side: straight, however many lines leave it
    if (Math.abs(ay - by) < 6) list.push([[ar, ay], [b.x, ay]]);
    const ty = Math.abs(sy - by) < 6 ? sy : by;
    if (ty === sy) list.push([[ar, sy], [b.x, sy]]);
    for (const m of [(ar + b.x) / 2, ar + 16, b.x - 16]) list.push([[ar, sy], [m, sy], [m, ty], [b.x, ty]]);
    // to its top or bottom, when it is above or below
    if (b.y > sy) list.push([[ar, sy], [bx, sy], [bx, b.y]]);
    if (bb < sy) list.push([[ar, sy], [bx, sy], [bx, bb]]);
  }
  if (b.y >= ab + 12) {
    const m = (ab + b.y) / 2;
    list.push(Math.abs(ax - bx) < 6 ? [[ax, ab], [ax, b.y]] : [[ax, ab], [ax, m], [bx, m], [bx, b.y]]);
  }
  if (bb <= a.y - 12) {
    const m = (a.y + bb) / 2;
    list.push(Math.abs(ax - bx) < 6 ? [[ax, a.y], [ax, bb]] : [[ax, a.y], [ax, m], [bx, m], [bx, bb]]);
  }
  if (br <= a.x - 12) {
    if (bb < ay - 12) list.push([[a.x, ay], [bx, ay], [bx, bb]]);
    if (b.y > ay + 12) list.push([[a.x, ay], [bx, ay], [bx, b.y]]);
    // the target lies back and right beside it on one line: only when nothing runs there already (the score says)
    if (Math.abs(ay - by) < 6) list.push([[a.x, ay], [br, ay]]);
  }
  // round everything between them, under or over
  const [l, r] = [Math.min(a.x, b.x), Math.max(ar, br)];
  const between = all.filter((c) => c.x < r && c.x + c.w > l);
  // beside the middle of a card, so that two of them don't stand on each other
  for (let k = 0; k < 6; k++) {
    const low = Math.max(...between.map((c) => c.y + c.h), ab, bb) + GAP + k * LANE;
    const high = Math.min(...between.map((c) => c.y), a.y, b.y) - GAP - k * LANE;
    const near = Math.max(ab, bb) + GAP + k * LANE;
    const over = Math.min(a.y, b.y) - GAP - k * LANE;
    for (const y of new Set([near, low])) list.push([[ax, ab], [ax, y], [bx, y], [bx, bb]], [[ar, sy], [ar + 16 + k * 4, sy], [ar + 16 + k * 4, y], [bx, y], [bx, bb]]);
    for (const y of new Set([over, high])) list.push([[ax, a.y], [ax, y], [bx, y], [bx, b.y]]);
  }
  return list.map(tidy);
}

const box = (at: P, w: number): Rect => ({ x: at[0] - w / 2, y: at[1] - WORDS_H / 2, w, h: WORDS_H });
const meet = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
/** The best place for words along a line: the middle of its longest part, moved along it off cards and other words; beside a short part, so that its line and arrow stay in sight. */
function wordsAt(points: P[], w: number, cards: Rect[], taken: Rect[]): { at: P; cost: number } {
  let best = { at: points[0]!, cost: Infinity };
  for (const s of segments(points).sort((x, y) => length(y) - length(x)))
    for (const t of [0.5, 0.35, 0.65, 0.2, 0.8]) {
      const flat = s[0][1] === s[1][1];
      const short = length(s) < (flat ? w : WORDS_H) + 40;
      const at: P = [s[0][0] + (s[1][0] - s[0][0]) * t + (short && !flat ? w / 2 + 6 : 0), s[0][1] + (s[1][1] - s[0][1]) * t - (short && flat ? WORDS_H / 2 + 5 : 0)];
      const cost = [...cards, ...taken].reduce((n, r) => n + meet(box(at, w), r), 0);
      if (cost < best.cost) best = { at, cost };
      if (!cost) return best;
    }
  return best;
}

/** Every line's way. `rects`: the cards the lines go between and round, a group as one. */
export function routeFlow(edges: readonly RouteEdge[], rects: ReadonlyMap<string, Rect>, layout: "LR" | "TB"): Map<string, Route> {
  const lr = layout === "LR";
  const cards = [...rects.values()];
  const turned = new Map([...rects].map(([id, r]) => [id, lr ? r : flip(r)]));
  const all = [...turned.values()];
  const laid: { from: string; to: string; ps: P[] }[] = [];
  const words: Rect[] = [];
  const out = new Map<string, Route>();
  for (const e of edges) {
    const [a, b] = [turned.get(e.from), turned.get(e.to)];
    if (!a || !b || e.from === e.to) continue;
    const many = edges.some((x) => x.from === e.from && x.id !== e.id);
    const leaves = many ? (e.when === "pass" ? 0.3 : e.when === "fail" ? 0.7 : 0.5) : 0.5;
    let best: { ps: P[]; at: P; cost: number } | undefined;
    for (const ps of ways(a, b, leaves, all)) {
      const parts = segments(ps);
      let cost = parts.reduce((n, s) => n + length(s), 0) + ps.length * 20;
      for (const c of all) for (const s of parts) if (c !== a && c !== b ? crosses(s, c, PAD) : crosses(s, c, -1)) cost += 5000;
      for (const l of laid)
        for (const s of parts)
          for (const o of segments(l.ps)) {
            // lines that end at the same step may share its last part
            const same = shared(s, o);
            if (same > 1) cost += l.to === e.to && s === parts.at(-1) ? 4 : 600 + same;
          }
      if (best && cost >= best.cost) continue;
      const real = lr ? ps : ps.map(swap);
      const w = e.words ? wordsAt(real, e.words, cards, words) : { at: real[0]!, cost: 0 };
      cost += w.cost * 4;
      if (!best || cost < best.cost) best = { ps, at: w.at, cost };
    }
    if (!best) continue;
    laid.push({ from: e.from, to: e.to, ps: best.ps });
    if (e.words) words.push(box(best.at, e.words));
    out.set(e.id, { points: lr ? best.ps : best.ps.map(swap), at: best.at });
  }
  return out;
}

/** The line and its arrowhead as SVG paths, its corners rounded. */
export function routePath(ps: readonly P[]): { line: string; head: string } {
  const sign = Math.sign;
  let line = `M${ps[0]![0]} ${ps[0]![1]}`;
  for (let i = 1; i < ps.length; i++) {
    const [[x0, y0], [x, y], next] = [ps[i - 1]!, ps[i]!, ps[i + 1]];
    if (!next) {
      line += `L${x} ${y}`;
      continue;
    }
    const r = Math.min(10, (Math.abs(x - x0) + Math.abs(y - y0)) / 2, (Math.abs(next[0] - x) + Math.abs(next[1] - y)) / 2);
    line += `L${x - sign(x - x0) * r} ${y - sign(y - y0) * r}Q${x} ${y} ${x + sign(next[0] - x) * r} ${y + sign(next[1] - y) * r}`;
  }
  const [[qx, qy], [ex, ey]] = [ps.at(-2) ?? ps[0]!, ps.at(-1)!];
  const [ux, uy] = [sign(ex - qx), sign(ey - qy)];
  return { line, head: `M${ex} ${ey}L${ex - ux * 9 - uy * 4.5} ${ey - uy * 9 - ux * 4.5}L${ex - ux * 9 + uy * 4.5} ${ey - uy * 9 + ux * 4.5}Z` };
}
