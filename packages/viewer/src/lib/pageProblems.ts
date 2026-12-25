/*
 * Errors of the page in Preview (its script reports them: scanner/src/preview/hook.ts), for a flow's "App
 * error" step (lib/flowSignals.ts). Kept by nobody: only who listens hears them.
 */
export interface PageProblem {
  href: string;
  text: string;
  stack?: string;
}
export const pageProblems = new Set<(p: PageProblem) => void>();
