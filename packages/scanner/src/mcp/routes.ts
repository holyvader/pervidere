import { NOT_JSON } from "@pervidere/schema/say";
import type { McpChecked } from "@pervidere/schema";
import { type Answer, projectRoot } from "../agentLibrary.ts";
import { answer } from "./approval.ts";
import { checkServers } from "./check.ts";
import { mcpCommands } from "./commands.ts";
import { Broken } from "./files.ts";
import { isRecord } from "./format.ts";
import { homesOf, listServers, type McpContext, parseSave, saveServer } from "./servers.ts";

/* /api/mcp: the routes (servers.ts reads and changes the files, check.ts asks the assistants). */

export const fail = (status: number, error: string): Answer => ({ status, body: { error } });

export const MCP_BODY_MAX = 512 * 1024;

/** /api/mcp (GET ?path=), /save, /use, /check and /commands (POST, JSON): what both servers answer. */
export async function mcpRequest(sub: string, method: string | undefined, params: URLSearchParams, contentType: string, body: unknown, ctx: McpContext = {}): Promise<Answer> {
  if (sub === "" || sub === "/") {
    if (method !== "GET") return fail(405, "GET only");
    const path = params.get("path");
    const dir = path ? projectRoot(path) : undefined;
    return typeof dir === "object" ? dir : { status: 200, body: await listServers(dir, ctx) };
  }
  if (sub !== "/save" && sub !== "/use" && sub !== "/check" && sub !== "/commands") return fail(404, "not found");
  if (method !== "POST") return fail(405, "POST only");
  if (!contentType.startsWith("application/json")) return fail(415, NOT_JSON);
  if (!isRecord(body)) return fail(400, "Invalid JSON body");
  const dir = projectRoot(typeof body.path === "string" && body.path ? body.path : homesOf(ctx).home);
  if (typeof dir !== "string") return dir;
  if (sub === "/check") return { status: 200, body: (await (ctx.check ?? checkServers)(dir)) satisfies McpChecked };
  if (sub === "/commands") {
    try {
      return { status: 200, body: { commands: await (ctx.commands ?? mcpCommands)(dir) } };
    } catch (e) {
      return fail(502, `Claude Code couldn't say: ${(e as Error).message.slice(0, 200)}`);
    }
  }
  if (sub === "/use") {
    if (typeof body.name !== "string" || !body.name || typeof body.use !== "boolean") return fail(400, "name and use are required");
    try {
      await answer(dir, body.name, body.use);
    } catch (e) {
      return fail(400, e instanceof Broken ? `.claude/settings.local.json can't be read${e.line ? ` (line ${e.line})` : ""}: the answer wasn't kept` : (e as Error).message);
    }
    return { status: 200, body: { ok: true } };
  }
  const s = parseSave(body);
  if (typeof s === "object" && !body.path && s.changes.some((c) => c.place !== "user" || (c.was && c.was !== "user"))) return fail(400, "Open a project first");
  return typeof s === "string" ? fail(400, s) : { status: 200, body: await saveServer(dir, s.name, s.changes, ctx) };
}
