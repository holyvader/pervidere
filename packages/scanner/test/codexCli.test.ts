import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexQuery } from "../src/codexQuery.ts";
import { ENGINE_MODE_RULES } from "../src/engines.ts";

// Opt in with PERVIDERE_TEST_CODEX=/path/to/codex. A real app-server, an empty Codex
// home and a local Responses endpoint. No account, external model or repository required.
const cli = process.env.PERVIDERE_TEST_CODEX;
test.skipIf(!cli)("Codex CLI sends the current instructions to the model after resuming", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pv-codex-")));
  const home = join(root, "codex");
  const cwd = join(root, "project");
  const previous = process.env.CODEX_HOME;
  const prompts: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname !== "/v1/responses") return new Response("{}", { status: 404 });
      const body = await req.json() as { input: { role?: string; content?: unknown }[] };
      const messages = body.input.filter((m) => m.role === "developer" && JSON.stringify(m).includes("pv-marker-"));
      prompts.push(JSON.stringify(messages.at(-1)) ?? "");
      const id = String(prompts.length);
      const item = { type: "message", id: "msg_" + id, role: "assistant", status: "completed", content: [{ type: "output_text", text: "OK" }] };
      const events = [
        { type: "response.created", response: { id } },
        { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response: { id, status: "completed", output: [item] } },
      ];
      return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  try {
    mkdirSync(home);
    mkdirSync(cwd);
    process.env.CODEX_HOME = home;
    writeFileSync(join(home, "config.toml"), `model_provider="fixture"
model="gpt-6.2-sol"
project_doc_max_bytes=0
[model_providers.fixture]
name="fixture"
base_url="http://127.0.0.1:${server.port}/v1"
wire_api="responses"
requires_openai_auth=false
[projects.${JSON.stringify(cwd)}]
trust_level="trusted"
`);
    let resume: string | undefined;
    for (const [i, mode] of (["plan", "edit", "edit", "ask"] as const).entries()) {
      const systemPrompt = `${ENGINE_MODE_RULES[mode]}\npv-marker-${i}`;
      const stream = codexQuery("Continue", { cwd, resume, systemPrompt }, { path: cli!, mode, log: () => {} });
      let result = false;
      for await (const event of stream) {
        if (event.type === "system" && event.subtype === "init") {
          if (resume) expect(event.session_id).toBe(resume);
          resume = event.session_id;
        }
        if (event.type === "result") result = !event.is_error;
      }
      expect(resume).toBeTruthy();
      expect(result).toBe(true);
      expect(prompts.at(-1)).toContain(`pv-marker-${i}`);
      expect(prompts.at(-1)).toContain(ENGINE_MODE_RULES[mode].split(".")[0]!);
    }
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    server.stop(true);
    rmSync(root, { force: true, recursive: true });
  }
}, 30_000);
