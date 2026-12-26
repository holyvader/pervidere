import { clientAppBoundaries } from "../boundary.ts";
import type { FrameworkAdapter } from "../types.ts";

/**
 * React: components, hooks and JSX render trees (still found by the core extractor for now). Active in
 * every project, as the fallback label ("react") and the fallback boundaries (a client-rendered app).
 */
export const reactAdapter: FrameworkAdapter<{ other: boolean }> = {
  id: "react",
  name: "React",
  version: 1,
  // (an Angular app without React isn't a React one, though its files are read the same)
  detect: (p) => ({ other: !p.deps.react && !!(p.deps["@angular/core"] ?? p.above["@angular/core"]) }),
  listed: (f) => !f.other,
  label: () => "react",
  boundaries: (ctx) => clientAppBoundaries(ctx, () => false),
};
