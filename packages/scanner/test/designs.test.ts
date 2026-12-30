import { describe, expect, test } from "bun:test";
import { designId, hasDesignLink } from "@pervidere/schema/designs";
import { parseAgentRequest } from "../src/agent.ts";
import { DESIGN_TOOLS, designDenial, designHook, readsDesigns } from "../src/designs.ts";

const LINK = "https://claude.ai/artifact/W811Jbk5oEZNTxXqzwkcnN";

test("which links are designs", () => {
  expect(designId(`${LINK}#artboard-Main`)).toBe("W811Jbk5oEZNTxXqzwkcnN");
  expect(designId("https://claude.ai/code/artifact/bcd2878f-a88d-4094-a616-8e39d8a5fd8a")).toBe("bcd2878f-a88d-4094-a616-8e39d8a5fd8a");
  for (const url of ["https://claude.ai/artifacts", "https://claude.ai/chat/bcd2878f-a88d", `x${LINK}`, "http://claude.ai/artifact/W811Jbk5oEZN"]) expect(designId(url)).toBeUndefined();
  expect(hasDesignLink(`Build (${LINK}).`)).toBe(true);
  expect(hasDesignLink("see https://claude.ai/artifacts")).toBe(false);
});

describe("ENG-6 Claude reads claude.ai designs and never publishes one", () => {
  test("ENG-6 only in a conversation that links to one, unless the user's own environment decides", () => {
    expect(readsDesigns({ prompt: "hello" }, {})).toBe(false);
    expect(readsDesigns({ prompt: `Build ${LINK}` }, {})).toBe(true);
    expect(readsDesigns({ prompt: "make the title bigger", designs: true }, {})).toBe(true);
    expect(readsDesigns({ prompt: LINK }, { CLAUDE_CODE_ARTIFACT: "0" })).toBe(false);
    expect(readsDesigns({ prompt: LINK }, { CLAUDE_CODE_DISABLE_ARTIFACT: "1" })).toBe(false);
  });
  test("ENG-6 reading goes through, everything else is refused, the built-in tools and the server's", async () => {
    const reads: [string, unknown][] = [["Artifact", { action: "read", url: LINK }], ["Artifact", { action: "list" }], ["ArtifactData", { action: "get" }], ["mcp__claude-artifacts__read_file", {}], ["mcp__claude-artifacts__list_files", {}], ["mcp__claude-artifacts__db_get", {}], ["mcp__claude-artifacts__guide", {}], ["Bash", { command: "ls" }], ["mcp__other__publish", {}]];
    const writes: [string, unknown][] = [["Artifact", { file_path: "/a.html" }], ["Artifact", { action: "publish" }], ["Artifact", { action: "delete" }], ["Artifact", null], ["ArtifactData", { action: "set" }], ["mcp__claude-artifacts__publish_files", {}], ["mcp__claude-artifacts__edit_version", {}], ["mcp__claude-artifacts__db_write", {}], ["mcp__claude-artifacts__delete_artifact", {}]];
    for (const [tool, input] of reads) expect([tool, designDenial(tool, input)]).toEqual([tool, undefined]);
    const call = (tool_name: string, tool_input: unknown) => designHook({ hook_event_name: "PreToolUse", tool_name, tool_input } as never, "t", { signal: new AbortController().signal });
    for (const [tool, input] of writes) {
      expect(new RegExp(`^(?:${DESIGN_TOOLS})$`).test(tool)).toBe(true);
      expect(await call(tool, input)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    }
  });
  test("the request says it with true or false", () => {
    expect(parseAgentRequest({ path: "/p", prompt: "x", designs: true })).toMatchObject({ designs: true });
    expect(parseAgentRequest({ path: "/p", prompt: "x", designs: "yes" })).toHaveProperty("error");
  });
});
