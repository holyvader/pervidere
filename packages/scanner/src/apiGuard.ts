import { NOT_JSON } from "@pervidere/schema/say";
import { bodyLimit } from "./security.ts";
import { testsGate, TESTS_BODY_MAX } from "./tests.ts";
import { contractsGate, contractsBodyMax } from "./contractsRoutes.ts";
import { GIT_BRANCH_ROUTES, gitBranchBodyMax, GIT_COMMIT_ROUTES, GIT_COMMIT_BODY_MAX, GIT_WRITE_ROUTES, GIT_WRITE_BODY_MAX } from "./gitRoutes.ts";
import { pluginsBodyMax } from "./plugins.ts";
import { MCP_BODY_MAX } from "./mcp/routes.ts";
import { THREADS_BODY_MAX } from "./threadsFinish.ts";
import { CLONE_BODY_MAX } from "./clone.ts";
import { LOOPS_BODY_MAX } from "./agentLoops.ts";
import { FLOW_DRAFT_BODY_MAX } from "./flowDraft.ts";
import { FLOW_FILES_BODY_MAX } from "./flowFiles.ts";
import { PANELS_BODY_MAX } from "./panels.ts";

/** Check protocol errors before reading. Apply each route's smaller budget before decoding JSON. */
export function requestBudget(path: string, method: string | undefined, type: string) {
  const area = path.split("/")[2] ?? "";
  const sub = path.slice(5 + area.length);
  if (area === "tests" && (sub === "/watch" || sub === "/events")) return { status: 405, body: { error: "GET only" } };
  if (area === "tests") return testsGate(sub, method, type) ?? TESTS_BODY_MAX;
  if (area === "contracts") return contractsGate(sub, method, type) ?? contractsBodyMax(sub);
  if (area === "plugins") return pluginsBodyMax(sub);
  if (area === "mcp") return MCP_BODY_MAX;
  if (area === "threads") return THREADS_BODY_MAX;
  if (area === "clone") return CLONE_BODY_MAX;
  if (area === "panels") return PANELS_BODY_MAX;
  if (area === "git" && method === "POST") {
    if (!type.startsWith("application/json")) return { status: 415, body: { error: NOT_JSON } };
    if (GIT_BRANCH_ROUTES.has(sub)) return gitBranchBodyMax(sub);
    if (GIT_COMMIT_ROUTES.has(sub)) return GIT_COMMIT_BODY_MAX;
    if (GIT_WRITE_ROUTES.has(sub)) return GIT_WRITE_BODY_MAX;
  }
  if (path.startsWith("/api/agent/loops")) return LOOPS_BODY_MAX;
  if (path === "/api/agent/flow-draft") return FLOW_DRAFT_BODY_MAX;
  if (path.startsWith("/api/agent/flow-files/")) return FLOW_FILES_BODY_MAX;
  return bodyLimit(path);
}
