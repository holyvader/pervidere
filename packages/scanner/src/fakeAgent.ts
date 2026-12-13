import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { HookCallback, Options, query as sdkQuery, SDKMessage } from "@anthropic-ai/claude-agent-sdk";

/*
 * A stand-in for the Agent SDK's `query` (RAE_FAKE_AGENT=1): no Claude Code, no login, no network.
 * It echoes the options it was given (`fake-options {…}`, sorted JSON) and obeys directives written
 * in the prompt, so the panel's features can be tested end to end:
 *
 *   [[write <relpath> [turn=N]]]   an Edit: appends `// fake edit <n>` (creates the file), runs PostToolUse
 *   [[bash <cmd>]]                 asks canUseTool("Bash", {command})
 *   [[plan]]                       asks canUseTool("ExitPlanMode", {plan}); an `interrupt` deny ends the turn
 *   [[todos]]                      TodoWrite twice (all pending → the first completed)
 *   [[verdict done|changes [turn=N]]]  `VERDICT: DONE` / `VERDICT: CHANGES\n- fix it`
 *   [[sleep <ms>]]                 waits (a stop ends it)
 *   [[where]]                      `fake-where {cwd, worktree, branch, configRoot}` (no git process: `.git` read as a file)
 *   [[settings]]                   `fake-settings {model, permissionMode, effort, instructions}` (the user's settings as sent)
 *   [[say <text>]]                 Claude's text is <text> (the arguments joined by one space)
 *   [[echo]]                       `fake-prompt <JSON of the whole prompt>`, `[[` written `[ [` and `VERDICT:` written
 *                                  `VERDICT -`, so an echo is never obeyed again nor read as a verdict
 *   [[fail]]                       the turn ends with an error result (`ok: false`)
 *
 * `turn=N` acts only when the prompt's `Round N of` / `Iteration N of` / `Review round N` marker says N (none = 1).
 */

export const FAKE_PLAN = "# Fake plan\n1. One\n2. Two";
export const FAKE_COST = 0.01;

/** Whether the fake agent is on: the variable must be exactly "1". */
export const fakeAgentOn = (env: Record<string, string | undefined> = process.env) => env.RAE_FAKE_AGENT === "1";

export interface Directive {
  name: string;
  args: string[];
  turn?: number;
}

/** The directives in a prompt, in order. */
export function parseDirectives(prompt: string): Directive[] {
  const out: Directive[] = [];
  for (const m of prompt.matchAll(/\[\[(\w+)((?:[^\]]|\](?!\]))*)\]\]/g)) {
    const words = (m[2] ?? "").trim().split(/\s+/).filter(Boolean);
    const turnArg = words.find((w) => /^turn=\d+$/.test(w));
    const args = words.filter((w) => w !== turnArg);
    out.push({ name: m[1]!, args, ...(turnArg ? { turn: Number(turnArg.slice(5)) } : {}) });
  }
  return out;
}

/** Which turn of a loop the prompt is: its `Round N of` (a loop graph's step) / `Iteration N of` / `Review round N` marker, else 1. */
export function promptTurn(prompt: string): number {
  const m = /Round (\d+) of|Iteration (\d+) of|Review round (\d+)/.exec(prompt);
  return m ? Number(m[1] ?? m[2] ?? m[3]) : 1;
}

/** What `[[echo]]` says: the prompt as JSON, defused (no directive, no verdict left in it). */
export const echoPrompt = (prompt: string) => `fake-prompt ${JSON.stringify(prompt.replaceAll("[[", "[ [").replaceAll("VERDICT:", "VERDICT -"))}`;

/** A path the fake may write: relative, without `..`. */
export const safeFakePath = (p: string) => !!p && !isAbsolute(p) && !p.startsWith("\\") && !p.split(/[\\/]/).includes("..");

/** The options a turn ran with, as the fake echoes them (sorted keys; absent ones left out). */
export function echoOptions(o: Options): string {
  const settings = typeof o.settings === "object" ? o.settings : undefined;
  const picked: Record<string, unknown> = {
    permissionMode: o.permissionMode,
    allowDangerouslySkipPermissions: o.allowDangerouslySkipPermissions,
    agent: o.agent,
    model: o.model,
    disallowedTools: o.disallowedTools,
    skillOverrides: settings?.skillOverrides,
    resume: o.resume,
    effort: o.effort,
  };
  const sorted = Object.fromEntries(Object.keys(picked).sort().filter((k) => picked[k] !== undefined).map((k) => [k, picked[k]]));
  return `fake-options ${JSON.stringify(sorted)}`;
}

let edits = 0;

/** The marker line the user's extra instructions follow in the appended system prompt (scanner/src/agent.ts). */
export const INSTRUCTIONS_MARK = "Instructions from the user's settings:";

/** Where a turn runs: its cwd, whether that is a linked worktree (`.git` is a file), its branch (HEAD), the config root. */
export function whereOf(o: Options): { cwd: string; worktree: boolean; branch: string | null; configRoot: string | null } {
  const cwd = o.cwd ?? process.cwd();
  let worktree = false;
  let branch: string | null = null;
  for (let d = cwd; ; d = dirname(d)) {
    const dot = join(d, ".git");
    if (existsSync(dot)) {
      try {
        let gitDir = dot;
        if (statSync(dot).isFile()) {
          worktree = true;
          const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dot, "utf8"));
          gitDir = m ? resolve(d, m[1]!.trim()) : dot;
        }
        const head = readFileSync(join(gitDir, "HEAD"), "utf8");
        branch = /^ref: refs\/heads\/(.+)$/m.exec(head)?.[1]?.trim() ?? null;
      } catch {
        /* unreadable: no branch */
      }
      break;
    }
    if (dirname(d) === d) break;
  }
  return { cwd, worktree, branch, configRoot: o.projectConfigRoot ?? null };
}

/** The settings a turn ran with, as `[[settings]]` reports them. */
export function settingsOf(o: Options): { model: string | null; permissionMode: string | null; effort: string | null; instructions: string } {
  const sp = o.systemPrompt;
  const append = sp && typeof sp === "object" && "append" in sp ? (sp.append ?? "") : "";
  const at = append.indexOf(INSTRUCTIONS_MARK);
  return { model: o.model ?? null, permissionMode: o.permissionMode ?? null, effort: (o.effort as string | undefined) ?? null, instructions: at < 0 ? "" : append.slice(at + INSTRUCTIONS_MARK.length).trim() };
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((ok, fail) => {
    if (signal?.aborted) return fail(new Error("Aborted"));
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      ok();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      fail(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

async function* run(prompt: string, o: Options): AsyncGenerator<SDKMessage> {
  const sessionId = o.resume ?? randomUUID();
  const cwd = o.cwd ?? process.cwd();
  const signal = o.abortController?.signal;
  const t0 = Date.now();
  const base = { uuid: randomUUID(), session_id: sessionId, parent_tool_use_id: null };
  const msg = (m: Record<string, unknown>) => ({ ...base, uuid: randomUUID(), ...m }) as unknown as SDKMessage;
  const text = (t: string) => msg({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: t }] } });
  const toolUse = (id: string, name: string, input: unknown) => msg({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
  const toolResult = (id: string, isError = false) => msg({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: isError ? "error" : "ok", is_error: isError }] } });
  const ask = async (tool: string, input: Record<string, unknown>, id: string): Promise<{ behavior: string; interrupt?: boolean }> =>
    (await o.canUseTool?.(tool, input, { signal: signal ?? new AbortController().signal, toolUseID: id } as never)) ?? { behavior: "deny" };

  // `[[ranas <mode>]]`: Claude Code reports another mode than asked (auto mode not available…)
  const ranAs = parseDirectives(prompt).find((d) => d.name === "ranas")?.args[0];
  const mode = ranAs ?? o.permissionMode ?? "default";
  // as Claude Code: edits ask in default mode; commands ask unless bypassing (or auto, whose classifier allows)
  const editsAsk = mode === "default";
  const commandsAsk = mode !== "bypassPermissions" && mode !== "auto";
  yield msg({ type: "system", subtype: "init", model: o.model ?? "fake-model", cwd, permissionMode: mode, tools: [], mcp_servers: [], apiKeySource: "none", claude_code_version: "fake", slash_commands: [] });
  yield text(echoOptions(o));
  const turn = promptTurn(prompt);
  let last = "Done.";
  let failed = false;
  for (const d of parseDirectives(prompt)) {
    if (signal?.aborted) throw new Error("Aborted");
    if (d.turn !== undefined && d.turn !== turn) continue;
    if (d.name === "write") {
      const rel = d.args[0] ?? "";
      if (!safeFakePath(rel)) {
        yield text((last = "fake-error bad path"));
        continue;
      }
      const id = `fake-${randomUUID()}`;
      const abs = join(cwd, rel);
      yield toolUse(id, "Edit", { file_path: abs, old_string: "", new_string: "// fake edit" });
      if (editsAsk && (await ask("Edit", { file_path: abs, old_string: "", new_string: "// fake edit" }, id)).behavior !== "allow") {
        yield toolResult(id, true);
        yield text((last = "fake-edit denied"));
        continue;
      }
      mkdirSync(dirname(abs), { recursive: true });
      appendFileSync(abs, `// fake edit ${++edits}\n`);
      for (const matcher of o.hooks?.PostToolUse ?? []) {
        if (matcher.matcher && !new RegExp(`^(${matcher.matcher})$`).test("Edit")) continue;
        for (const hook of matcher.hooks as HookCallback[])
          await hook({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: abs }, tool_response: {}, tool_use_id: id, session_id: sessionId, transcript_path: "", cwd } as never, id, { signal: signal ?? new AbortController().signal });
      }
      yield toolResult(id);
    } else if (d.name === "bash") {
      const command = d.args.join(" ");
      const id = `fake-${randomUUID()}`;
      yield toolUse(id, "Bash", { command });
      const r = commandsAsk ? await ask("Bash", { command }, id) : { behavior: "allow" };
      yield toolResult(id, r.behavior !== "allow");
      yield text((last = `fake-bash ${r.behavior === "allow" ? "allowed" : "denied"}`));
    } else if (d.name === "plan") {
      const id = `fake-${randomUUID()}`;
      yield toolUse(id, "ExitPlanMode", { plan: FAKE_PLAN });
      const r = await ask("ExitPlanMode", { plan: FAKE_PLAN }, id);
      yield toolResult(id, r.behavior !== "allow");
      if (r.behavior === "deny" && r.interrupt) break;
    } else if (d.name === "todos") {
      const items = ["Read the code", "Change it"];
      const one = `fake-${randomUUID()}`;
      yield toolUse(one, "TodoWrite", { todos: items.map((content) => ({ content, status: "pending", activeForm: content })) });
      yield toolResult(one);
      const two = `fake-${randomUUID()}`;
      yield toolUse(two, "TodoWrite", { todos: items.map((content, i) => ({ content, status: i === 0 ? "completed" : "pending", activeForm: content })) });
      yield toolResult(two);
    } else if (d.name === "verdict") {
      yield text((last = d.args[0] === "done" ? "VERDICT: DONE" : "VERDICT: CHANGES\n- fix it"));
    } else if (d.name === "where") {
      yield text((last = `fake-where ${JSON.stringify(whereOf(o))}`));
    } else if (d.name === "settings") {
      yield text((last = `fake-settings ${JSON.stringify(settingsOf(o))}`));
    } else if (d.name === "say") {
      yield text((last = d.args.join(" ")));
    } else if (d.name === "echo") {
      yield text((last = echoPrompt(prompt)));
    } else if (d.name === "fail") {
      failed = true;
      break;
    } else if (d.name === "sleep") {
      await sleep(Math.min(Number(d.args[0]) || 0, 60_000), signal);
    }
  }
  if (failed) {
    yield msg({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["fake failure"], num_turns: 1, total_cost_usd: FAKE_COST, duration_ms: Date.now() - t0, duration_api_ms: 0, usage: {}, modelUsage: {}, permission_denials: [] });
    return;
  }
  yield msg({ type: "result", subtype: "success", result: last, is_error: false, num_turns: 1, total_cost_usd: FAKE_COST, duration_ms: Date.now() - t0, duration_api_ms: 0, usage: {}, modelUsage: {}, permission_denials: [] });
}

/** `query`'s shape: `{ prompt, options }` → the session's messages. */
export const fakeQuery = ((p: { prompt: string | AsyncIterable<unknown>; options?: Options }) => run(typeof p.prompt === "string" ? p.prompt : "", p.options ?? {})) as unknown as typeof sdkQuery;
