import type { Framework, FileRole, FrameworkInfo, Snapshot } from "@pervidere/schema";
import { angularAdapter } from "./angular/index.ts";
import { codeRouterAdapter, wouterAdapter } from "./code-routes/index.ts";
import { clientAppBoundaries } from "./boundary.ts";
import { backendAdapter, backendLibraries } from "./backend/index.ts";
import { databaseAdapter } from "./database/index.ts";
import { electronAdapter } from "./electron/index.ts";
import { expoRouterAdapter } from "./expo-router/index.ts";
import { nestAdapter } from "./nest/index.ts";
import { nextAdapter } from "./next/index.ts";
import { reactAdapter } from "./react/index.ts";
import { reactRouterAdapter } from "./react-router/index.ts";
import { vueAdapter } from "./vue/index.ts";
import { solidAdapter } from "./solid/index.ts";
import { trpcAdapter } from "./trpc/index.ts";
import { svelteAdapter } from "./svelte/index.ts";
import { tanstackRouterAdapter } from "./tanstack-router/index.ts";
import type { DetectedFramework, FrameworkAdapter, GraphContext, ProjectContext, ProjectProbe } from "./types.ts";

export type { DetectedFramework, FrameworkAdapter, GraphContext, ProjectContext, ProjectProbe } from "./types.ts";

/**
 * The adapters the scanner knows, in order of precedence: for what only one may decide (the label,
 * a file's role, the boundaries) the first active one that has it wins; graph passes run in this order.
 */
export const ADAPTERS: FrameworkAdapter[] = [nextAdapter as unknown as FrameworkAdapter, reactRouterAdapter as unknown as FrameworkAdapter, tanstackRouterAdapter as unknown as FrameworkAdapter, codeRouterAdapter as unknown as FrameworkAdapter, wouterAdapter as unknown as FrameworkAdapter, expoRouterAdapter as unknown as FrameworkAdapter, angularAdapter as unknown as FrameworkAdapter, vueAdapter as unknown as FrameworkAdapter, svelteAdapter as unknown as FrameworkAdapter, solidAdapter as unknown as FrameworkAdapter, trpcAdapter as unknown as FrameworkAdapter, nestAdapter as unknown as FrameworkAdapter, ...(backendLibraries as unknown as FrameworkAdapter[]), backendAdapter as unknown as FrameworkAdapter, electronAdapter as unknown as FrameworkAdapter, databaseAdapter as unknown as FrameworkAdapter, reactAdapter as unknown as FrameworkAdapter];

const byId = new Map(ADAPTERS.map((a) => [a.id, a]));

/** The adapters' versions, part of SCAN_VERSION: a changed adapter makes projects be read again. */
export const ADAPTERS_VERSION = ADAPTERS.map((a) => `${a.id}@${a.version}`).join(",");

/** Which adapters a project uses, with what each found. */
export function detectFrameworks(probe: ProjectProbe): DetectedFramework[] {
  const out: DetectedFramework[] = [];
  for (const a of ADAPTERS) {
    const features = a.detect(probe);
    if (features) out.push({ id: a.id, features });
  }
  return out;
}

/** The active adapters, each with its features. */
export function activeAdapters(project: Pick<ProjectContext, "frameworks">): { adapter: FrameworkAdapter; features: Record<string, unknown> }[] {
  return project.frameworks.flatMap((d) => {
    const adapter = byId.get(d.id);
    return adapter ? [{ adapter, features: d.features }] : [];
  });
}

/** The snapshot's `framework` label: the first active adapter's that has one. */
export function frameworkLabel(project: Pick<ProjectContext, "frameworks">): Framework {
  for (const { adapter, features } of activeAdapters(project)) {
    const label = adapter.label?.(features);
    if (label) return label;
  }
  return "react";
}

/** The active adapters as the snapshot lists them (`frameworks`). */
export function frameworkInfos(project: Pick<ProjectContext, "frameworks">): FrameworkInfo[] {
  return activeAdapters(project)
    .filter(({ adapter, features }) => adapter.listed?.(features) !== false)
    .map(({ adapter }) => ({ id: adapter.id, name: adapter.name }));
}

/** Snapshot-level fields the active adapters own. */
export function snapshotFields(project: Pick<ProjectContext, "frameworks">): Partial<Pick<Snapshot, "next">> {
  return Object.assign({}, ...activeAdapters(project).map(({ adapter, features }) => adapter.snapshot?.(features) ?? {}));
}

/** A file's role: the first active adapter that answers. */
export function roleOf(absPath: string, project: ProjectContext): FileRole | undefined {
  for (const { adapter, features } of activeAdapters(project)) {
    const r = adapter.roleOf?.(absPath, features, project);
    if (r) return r;
  }
  return undefined;
}

/** Boundaries (the first adapter that has them), then every adapter's graph pass, in order. */
export function runGraphPasses(ctx: GraphContext) {
  const active = activeAdapters(ctx.project);
  const b = active.find(({ adapter }) => adapter.boundaries);
  // no framework that says otherwise: an app in the browser, but for the files any adapter knows as the server's
  if (b) b.adapter.boundaries!(ctx, b.features);
  else clientAppBoundaries(ctx, (f) => active.some(({ adapter, features }) => adapter.serverFile?.(f, features, ctx)));
  for (const { adapter, features } of active) adapter.graph?.(ctx, features);
}
