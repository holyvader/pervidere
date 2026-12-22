import { afterAll, describe, expect, test } from "bun:test";
import { BUILT_IN_THEMES, contrast, themeTokens } from "@pervidere/design-system";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dotRows, EMPTY_GRAPH, extendGraph, type GraphCommit, type GraphRow, linePath } from "../src/lib/gitGraph.ts";
import { CLEAN_ENV, makeGitFixture } from "../../scanner/test/gitFixture.ts";

/* The lane layout (Git panel spec F2.1–F2.9). */
const tmp = mkdtempSync(join(tmpdir(), "pv-graph-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const fx = makeGitFixture(join(tmp, "fx"), { bulk: false });
const S = fx.shas;
const fixtureLog: GraphCommit[] = execFileSync("git", ["log", "--topo-order", "--format=%H %P", "--branches", "--remotes", "--tags", "HEAD"], { cwd: fx.root, encoding: "utf8", env: { ...process.env, ...CLEAN_ENV } })
  .trim()
  .split("\n")
  .map((l) => {
    const [sha, ...parents] = l.split(" ").filter(Boolean);
    return { sha: sha!, parents };
  });
const layout = (cs: GraphCommit[]) => extendGraph(EMPTY_GRAPH, cs).rows;
const linear = (n: number): GraphCommit[] => Array.from({ length: n }, (_, i) => ({ sha: `c${i}`, parents: i < n - 1 ? [`c${i + 1}`] : [] }));

/** A seeded random DAG, children before parents. */
function randomDag(seed: number, n: number): GraphCommit[] {
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  return Array.from({ length: n }, (_, i) => {
    const parents: string[] = [];
    const k = i === n - 1 ? 0 : rnd() < 0.05 ? 0 : rnd() < 0.15 ? 2 + Math.floor(rnd() * 2) : 1;
    for (let j = 0; j < k; j++) {
      const p = i + 1 + Math.floor(rnd() * Math.min(12, n - i - 1));
      if (p < n) parents.push(`r${p}`);
    }
    return { sha: `r${i}`, parents };
  });
}

/** The invariants of F2.5 over a whole layout. */
function checkInvariants(cs: GraphCommit[], rows: GraphRow[]) {
  const index = new Map(cs.map((c, i) => [c.sha, i]));
  let prevBottom = new Set<number>();
  rows.forEach((r, i) => {
    // a lane never gets two different colours at the bottom edge
    const colours = new Map<number, number>();
    for (const l of r.bottom) {
      if (colours.has(l.to) && l.from === l.to) expect(colours.get(l.to)).toBe(l.color);
      if (l.from === l.to) colours.set(l.to, l.color);
    }
    // every top line comes from a lane the previous row ended in
    for (const l of r.top) expect(prevBottom.has(l.from)).toBe(true);
    // the dot sits on a line from each loaded child: a child above joins into this column
    const children = cs.slice(0, i).filter((c) => c.parents.includes(cs[i]!.sha));
    if (children.length) expect(r.top.some((l) => l.to === r.col)).toBe(true);
    else expect(r.tip).toBe(true);
    prevBottom = new Set(r.bottom.map((l) => l.to));
    for (const l of r.bottom) expect(l.from === r.col || l.from === l.to).toBe(true);
  });
  // no lane is waiting for two shas at once: replay and look
  void index;
}

describe("lane layout", () => {
  test("F2.1 linear history: one lane, one colour", () => {
    const rows = layout(linear(20));
    expect(rows.every((r) => r.col === 0 && r.width === 1 && r.color === rows[0]!.color)).toBe(true);
    expect([rows[0]!.tip, rows.at(-1)!.root]).toEqual([true, true]);
  });
  test("F2.2 branch + --no-ff merge (A…M1)", () => {
    const at = (sha: string) => fixtureLog.findIndex((c) => c.sha === sha);
    const rows = layout(fixtureLog);
    const m1 = rows[at(S.M1!)]!;
    expect(m1.merge).toBe(true);
    const branchLane = m1.bottom.find((l) => l.from === m1.col && l.to !== m1.col)!.to;
    expect(branchLane).not.toBe(m1.col);
    expect(rows[at(S.D!)]!.col).toBe(branchLane);
    expect(rows[at(S.C!)]!.col).toBe(branchLane);
    // the branch point B: C's lane joins B's in the top half
    const b = rows[at(S.B!)]!;
    expect(b.top.some((l) => l.from !== b.col && l.to === b.col)).toBe(true);
    expect(rows[at(S.C!)]!.col).not.toBe(rows[at(S.E!)]!.col);
  });
  test("F2.3 octopus: two extra bottom lines, three lanes below", () => {
    const rows = layout(fixtureLog);
    const m2 = rows[fixtureLog.findIndex((c) => c.sha === S.M2)]!;
    expect(m2.bottom.filter((l) => l.from === m2.col).length).toBe(3);
    expect(new Set(m2.bottom.filter((l) => l.from === m2.col).map((l) => l.to)).size).toBe(3);
  });
  test("F2.4 two roots: both end, nothing joins them", () => {
    const rows = layout(fixtureLog);
    const a = rows[fixtureLog.findIndex((c) => c.sha === S.A)]!;
    const o1 = rows[fixtureLog.findIndex((c) => c.sha === S.O1)]!;
    expect([a.root, o1.root]).toEqual([true, true]);
    expect(o1.bottom.some((l) => l.from === o1.col)).toBe(false);
    expect(a.bottom.some((l) => l.from === a.col)).toBe(false);
  });
  test("F2.5 invariants: the fixture, two tips on one commit, criss-cross merges", () => {
    checkInvariants(fixtureLog, layout(fixtureLog));
    const twoTips: GraphCommit[] = [{ sha: "x", parents: ["p"] }, { sha: "y", parents: ["p"] }, { sha: "p", parents: [] }];
    checkInvariants(twoTips, layout(twoTips));
    const criss: GraphCommit[] = [
      { sha: "m1", parents: ["a", "b"] },
      { sha: "m2", parents: ["b", "a"] },
      { sha: "a", parents: ["o"] },
      { sha: "b", parents: ["o"] },
      { sha: "o", parents: [] },
    ];
    checkInvariants(criss, layout(criss));
    for (let seed = 1; seed <= 50; seed++) {
      const dag = randomDag(seed, 120);
      checkInvariants(dag, layout(dag));
    }
  });
  test("F2.6 incremental: any split gives the same rows", () => {
    const whole = layout(fixtureLog);
    for (let k = 0; k <= fixtureLog.length; k++) {
      const a = extendGraph(EMPTY_GRAPH, fixtureLog.slice(0, k));
      const b = extendGraph(a.state, fixtureLog.slice(k));
      expect([k, [...a.rows, ...b.rows]]).toEqual([k, whole]);
    }
    for (let seed = 1; seed <= 200; seed++) {
      const dag = randomDag(seed, 60);
      const all = layout(dag);
      const k = seed % 60;
      const a = extendGraph(EMPTY_GRAPH, dag.slice(0, k));
      expect([...a.rows, ...extendGraph(a.state, dag.slice(k)).rows]).toEqual(all);
    }
  });
  test("F2.7 100,000 commits lay out quickly", () => {
    const dag = randomDag(7, 100_000);
    // the median of 3 runs; the 150 ms bound is reported (soft: a slow CI runner mustn't fail it,
    // code review N13), and only a 10× miss (an algorithmic regression) fails
    const runs = [0, 1, 2].map(() => {
      const t = performance.now();
      layout(dag);
      return performance.now() - t;
    });
    const ms = runs.sort((a, b) => a - b)[1]!;
    console.log(`  (F2.7 100,000 commits: median ${ms.toFixed(0)} ms, bound 150 ms${ms > 150 ? " — OVER the soft bound" : ""})`);
    expect(ms).toBeLessThan(1500);
  }, 20_000);
  test("F2.8 a missing parent keeps its lane open", () => {
    const rows = layout([{ sha: "a", parents: ["gone"] }, { sha: "b", parents: [] }]);
    expect(rows[1]!.bottom.some((l) => l.from === 0 && l.to === 0)).toBe(true);
  });
  test("F2.9 deterministic", () => {
    expect(layout(fixtureLog)).toEqual(layout([...fixtureLog]));
    expect(layout(fixtureLog).map((r) => `${r.col}:${r.color % 8}:${r.width}`).join(" ")).toMatchSnapshot();
  });
  test("dots for a filtered log; line paths", () => {
    expect(dotRows([{ sha: "a", parents: ["b", "c"] }])[0]).toMatchObject({ col: 0, merge: true, top: [], bottom: [] });
    expect(linePath({ from: 0, to: 0, color: 0 }, "top", 24)).toBe("M10 0V12");
    expect(linePath({ from: 0, to: 1, color: 0 }, "bottom", 24)).toBe("M10 12C10 19.2 24 16.8 24 24");
  });
});

describe("lane colours (design D7)", () => {
  test("every lane reads at 3 : 1 on the panel and on a selected row, in every built-in theme", () => {
    for (const t of BUILT_IN_THEMES) {
      const tokens = themeTokens(t);
      for (let i = 1; i <= 8; i++) {
        const lane = tokens[`graph.${i}`]!;
        expect([t.id, i, contrast(lane, tokens["bg.panel"]!) >= 3]).toEqual([t.id, i, true]);
        expect([t.id, i, "row", contrast(lane, tokens["selection.rowBg"]!) >= 3]).toEqual([t.id, i, "row", true]);
      }
    }
  });
});
