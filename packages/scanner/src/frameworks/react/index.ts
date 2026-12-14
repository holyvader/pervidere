import { clientAppBoundaries } from "../boundary.ts";
import type { FrameworkAdapter } from "../types.ts";

/**
 * React: components, hooks and JSX render trees (still found by the core extractor for now). Active in
 * every project, as the fallback label ("react") and the fallback boundaries (a client-rendered app).
 */
export const reactAdapter: FrameworkAdapter = {
  id: "react",
  name: "React",
  version: 1,
  detect: () => ({}),
  label: () => "react",
  boundaries: (ctx) => clientAppBoundaries(ctx, () => false),
};
