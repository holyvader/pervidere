import type { FrameworkAdapter } from "../types.ts";

/**
 * React: components, hooks and JSX render trees (still found by the core extractor for now). Active in
 * every project, as the fallback label ("react").
 */
export const reactAdapter: FrameworkAdapter<{ other: boolean }> = {
  id: "react",
  name: "React",
  version: 1,
  // (an Angular or Vue app without React isn't a React one, though its files are read the same)
  detect: (p) => ({ other: !p.deps.react && ["@angular/core", "vue", "nuxt"].some((d) => p.deps[d] ?? p.above[d]) }),
  listed: (f) => !f.other,
  label: () => "react",
};
