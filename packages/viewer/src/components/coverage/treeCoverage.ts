import type { GraphNode, Snapshot } from "@rae/schema";
import type { ConditionCoverage, FileCoverage } from "@rae/schema/coverage";
import { type KeyboardEvent, useMemo } from "react";
import type { CallSite } from "../../graph/callTree.ts";
import type { StackNode } from "../../graph/renderStack.ts";
import { rowFor, useCoverage, useFilesCoverage, useLensOn } from "../../lib/coverage.ts";
import { type CallCov, callRowCoverage, elementCoverage, pillChip, type RowCov, renderRowCoverage } from "../../lib/coverageLens.ts";
import { useDebugger } from "../../lib/debugger.ts";
import { formatCondition } from "../../lib/conditions.ts";

/*
 * The trees' side of the lens (F13, F14): each row's coverage from the files the rows need (fetched in
 * one batch, cached per run), and F7 / ⇧F7 between the rows that didn't run.
 */

const own = (n: GraphNode | undefined, summaries: ReturnType<typeof useCoverage.getState>["summaries"], fcs: Map<string, FileCoverage | null>) => (n ? elementCoverage(n, rowFor(n.filePath, { summaries }), fcs.get(n.filePath)) : undefined);

/** Render tree rows → their coverage (undefined while the lens is off). */
export function useRenderTreeCoverage(snapshot: Snapshot | undefined, nodes: readonly StackNode[]): Map<StackNode, RowCov> | undefined {
  const on = useLensOn();
  const summaries = useCoverage((s) => s.summaries);
  const files = useMemo(() => {
    if (!on || !snapshot) return [];
    const set = new Set<string>();
    for (const n of nodes) {
      for (const s of n.sites ?? []) set.add(s.file);
      const el = snapshot.nodes[n.id];
      if (el && el.kind !== "external") set.add(el.filePath);
    }
    return [...set].sort();
  }, [on, snapshot, nodes]);
  const fcs = useFilesCoverage(files, on);
  return useMemo(() => {
    if (!on || !snapshot) return undefined;
    const out = new Map<StackNode, RowCov>();
    for (const n of nodes) {
      const el = snapshot.nodes[n.id];
      const site = n.sites?.[0];
      const parent = site ? fcs.get(site.file) : undefined;
      out.set(n, renderRowCoverage(n, el?.name ?? n.tag ?? n.id, parent?.data, own(el, summaries, fcs), parent?.staleLines));
    }
    return out;
  }, [on, snapshot, nodes, fcs, summaries]);
}

/** A `when` pill's chip: the worst of its conditions over the elements under it (D5: one per row). */
export function pillCoverage(cov: Map<StackNode, RowCov> | undefined, items: readonly StackNode[], texts: readonly string[]): { chip?: ConditionCoverage; lines: string[] } {
  if (!cov) return { lines: [] };
  const all: ConditionCoverage[] = [];
  const lines: string[] = [];
  // A30: the same words decided at two places (`{open && <A/>}` … `{open && <B/>}`) are two branches: no chip
  const where = new Map<string, Set<string>>();
  for (const k of items) {
    const rc = cov.get(k);
    if (!rc) continue;
    (k.conditions ?? []).forEach((c, i) => {
      const cc = rc.conds[i];
      const text = formatCondition(c);
      if (!cc || !texts.includes(text)) return;
      all.push(cc);
      if (c.at) where.set(text, (where.get(text) ?? new Set()).add(`${c.at.line}:${c.at.col}`));
      lines.push(`${cc.state === "covered" ? "●" : cc.state === "partial" ? "◐" : "○"} ${text}: ${cc.hint} (${cc.chip})`);
    });
  }
  const split = [...where.values()].some((at) => at.size > 1);
  return { chip: split ? undefined : pillChip(all), lines };
}

/** Call tree rows → their coverage. */
export function useCallTreeCoverage(snapshot: Snapshot | undefined, rows: readonly { id: string; site?: CallSite }[]): Map<string, CallCov> | undefined {
  const on = useLensOn();
  const summaries = useCoverage((s) => s.summaries);
  const files = useMemo(() => {
    if (!on || !snapshot) return [];
    const set = new Set<string>();
    for (const r of rows) {
      const from = r.site ? snapshot.nodes[r.site.from]?.filePath : undefined;
      if (from) set.add(from);
      const el = snapshot.nodes[r.id];
      if (el && el.kind !== "external") set.add(el.filePath);
    }
    return [...set].sort();
  }, [on, snapshot, rows]);
  const fcs = useFilesCoverage(files, on);
  return useMemo(() => {
    if (!on || !snapshot) return undefined;
    const out = new Map<string, CallCov>();
    for (const r of rows) {
      const from = r.site ? snapshot.nodes[r.site.from]?.filePath : undefined;
      const caller = from ? fcs.get(from) : undefined;
      out.set(`${r.site?.from ?? ""}|${r.site?.line ?? ""}|${r.id}`, callRowCoverage(r.site, caller?.data, undefined, own(snapshot.nodes[r.id], summaries, fcs), caller?.staleLines));
    }
    return out;
  }, [on, snapshot, rows, fcs, summaries]);
}
export const callKey = (r: { id: string; site?: CallSite }) => `${r.site?.from ?? ""}|${r.site?.line ?? ""}|${r.id}`;

/**
 * F7 / ⇧F7 in a tree while the lens is on: focus the next / previous row that didn't run (missed or
 * partial), wrapping; not while the debugger is paused (D7). True when it moved.
 */
export function stepRows(e: KeyboardEvent<HTMLElement>, list: HTMLElement | null): boolean {
  if (e.key !== "F7" || e.metaKey || e.ctrlKey || e.altKey || !list) return false;
  if (useCoverage.getState().mode === "off" || useDebugger.getState().status?.paused) return false;
  const rows = [...list.querySelectorAll<HTMLElement>('[role=treeitem][data-cov="missed"], [role=treeitem][data-cov="partial"]')];
  if (!rows.length) return false;
  const all = [...list.querySelectorAll<HTMLElement>("[role=treeitem]")];
  const here = all.indexOf(document.activeElement as HTMLElement);
  const pos = (el: HTMLElement) => all.indexOf(el);
  const next = e.shiftKey ? ([...rows].reverse().find((r) => pos(r) < here) ?? rows[rows.length - 1]) : (rows.find((r) => pos(r) > here) ?? rows[0]);
  next?.focus();
  next?.scrollIntoView({ block: "nearest" });
  e.preventDefault();
  return true;
}
