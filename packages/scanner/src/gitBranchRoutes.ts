import { NOT_JSON } from "@pervidere/schema/say";
import { type Answer, err } from "./answer.ts";
import { gitBranchIssue, gitCreateBranch, gitSetProvider } from "./gitBranch.ts";
import type { ThreadsCtx } from "./threads.ts";

/* The routes about branches, worktrees, setup and packages: what both servers send here. Apart from gitBranch.ts, which those parts use. */

/** The routes of `gitBranchRequest` (both servers send these here). */
export const GIT_BRANCH_ROUTES = new Set(["/branch", "/branch-issue", "/provider", "/worktrees", "/worktree", "/worktree-remove", "/worktree-prune", "/setup", "/setup-env", "/packages"]);

/** POST /api/git/branch {path, name, issue?}, /api/git/branch-issue {path, branch, issue?} and /api/git/provider {path, remote, provider}: what both servers answer. */
export async function gitBranchRequest(sub: string, method: string | undefined, contentType: string, body: unknown, ctx: ThreadsCtx): Promise<Answer> {
  if (method !== "POST") return err(405, "invalid", "POST only");
  if (!contentType.startsWith("application/json")) return err(415, "invalid", NOT_JSON);
  const b = body as Record<string, unknown> | undefined;
  if (!b || typeof b !== "object") return err(400, "invalid", "Invalid JSON body");
  if (sub === "/branch") return gitCreateBranch(ctx, b.path, b.name, b.issue);
  if (sub === "/branch-issue") return gitBranchIssue(ctx, b.path, b.branch, b.issue);
  if (sub === "/provider") return gitSetProvider(ctx, b.path, b.remote, b.provider);
  // the Projects panel (worktrees.ts)
  const wt = await import("./worktrees.ts");
  if (sub === "/worktrees") return wt.listWorktrees(ctx, b.paths);
  if (sub === "/worktree") return wt.gitCreateWorktree(ctx, b.path, b.branch, b.base, b.issue, b.chat);
  if (sub === "/worktree-remove") return wt.gitRemoveWorktree(ctx, b.path, b.tree, b.branch, b.force);
  if (sub === "/worktree-prune") return wt.gitPruneWorktrees(b.path);
  // the Welcome tab (setup.ts)
  const setup = await import("./setup.ts");
  if (sub === "/setup") return setup.setupInfo(ctx, b.path);
  if (sub === "/setup-env") return setup.copyEnv(ctx, b.path);
  if (sub === "/packages") return (await import("./packages.ts")).packagesInfo(ctx, b.path, b.subfolders !== false);
  return err(404, "invalid", "Not found");
}

/** Every route's body stays small, but the Projects panel's list (64 folders of up to 4 KB each). */
export const GIT_BRANCH_BODY_MAX = 4 * 1024;

export const gitBranchBodyMax = (sub: string) => (sub === "/worktrees" ? 300 * 1024 : GIT_BRANCH_BODY_MAX);
