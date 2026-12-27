/*
 * Every /api/git route, for both servers: each part keeps its own (gitBranchRoutes, gitLog, gitWrite,
 * gitCommit), and this file only gathers them. Nothing in the scanner imports it, so the parts can use each other.
 */

export * from "./gitApi.ts";
export { GIT_BRANCH_BODY_MAX, GIT_BRANCH_ROUTES, gitBranchBodyMax, gitBranchRequest } from "./gitBranchRoutes.ts";
export { gitCreateBranch, gitSetProvider, readBranchIssues } from "./gitBranch.ts";
export { GIT_LOG_ROUTES, gitLogRequest } from "./gitLog.ts";
export { GIT_WRITE_BODY_MAX, GIT_WRITE_ROUTES, gitBranchAt, gitInit, gitSwitch, gitSwitchCheck, gitWriteRequest, type GitWriteCtx } from "./gitWrite.ts";
export { GIT_COMMIT_BODY_MAX, GIT_COMMIT_ROUTES, gitCommit, gitCommitMessage, gitCommitRequest, gitPush } from "./gitCommit.ts";
