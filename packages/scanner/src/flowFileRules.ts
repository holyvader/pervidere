import { inFlow } from "@pervidere/schema/say";
import { FILE_EVENT_KINDS, type FlowFileEventKind, type FlowFileRule, type FlowFiles, flowFilesProblem, RULE_KINDS } from "@pervidere/schema";

/* A flow's file events as a request or a flow's file gives them: read, or why they can't be. */

/** A file event's settings, or what's wrong with them (agentLoops.ts reads a flow's file with it). */
export function parseFlowFiles(on: FlowFileEventKind, v: unknown): FlowFiles | string {
  const f = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Partial<FlowFiles>;
  const bad = flowFilesProblem(on, f);
  if (bad) return bad;
  return { where: f.where!, after: f.after!, ...(on === "folderAdded" && f.uncovered === true ? { uncovered: true as const } : {}), ...(on === "fileOver" ? { measure: f.measure!, limit: f.limit! } : {}), ...(RULE_KINDS.includes(on) && f.rules ? { rules: [...f.rules] } : {}), ...(on === "importCycle" && f.folders === true ? { folders: true as const } : {}), ...(on === "packageAdded" && f.dev === true ? { dev: true as const } : {}) };
}

/** The rules of a request; an error when one can't be read. */
export function parseRules(v: unknown): FlowFileRule[] | string {
  if (!Array.isArray(v) || v.length > 60) return "A flow can watch up to 60 kinds of file events. Remove some of them in the flow's editor.";
  const out: FlowFileRule[] = [];
  for (const r of v as (Record<string, unknown> | null)[]) {
    const on = r?.on as FlowFileEventKind;
    if (!FILE_EVENT_KINDS.includes(on)) return inFlow("a file event (on)", `one of ${FILE_EVENT_KINDS.join(", ")}`);
    const f = parseFlowFiles(on, r);
    if (typeof f === "string") return f;
    out.push({ on, ...f });
  }
  return out;
}
