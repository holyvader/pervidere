import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { HookCallback, Options, query as sdkQuery, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { promptParts } from "./agentAttachments.ts";

/*
 * A stand-in for the Agent SDK's `query` (PERVIDERE_FAKE_AGENT=1): no Claude Code, no login, no network.
 * It echoes the options it was given (`fake-options {…}`, sorted JSON) and obeys directives written
 * in the prompt, so the panel's features can be tested end to end:
 *
 *   [[write <relpath> [turn=N]]]   an Edit: appends `// fake edit <n>` (creates the file), runs PostToolUse
 *   [[bash <cmd>]]                 asks canUseTool("Bash", {command})
 *   [[always <cmd>]]               the same, offering a "don't ask again" rule: `fake-bash allowed always <n rules>` when taken
 *   [[ask]]                        asks canUseTool("AskUserQuestion", FAKE_QUESTIONS): `fake-answers <JSON {answers, response}>`,
 *                                  or `fake-answers denied: <message>`
 *   [[mcp]]                        the MCP servers' commands, as Claude Code tells them (`commands_changed`): one, `/mcp__shop__orders`
 *   [[form]] / [[form url]]        an MCP server's form, or its page (onElicitation): `fake-form <JSON of the answer>`
 *   [[plan]]                       asks canUseTool("ExitPlanMode", {plan}); an `interrupt` deny ends the turn
 *   [[todos]]                      TodoWrite twice (all pending → the first completed)
 *   [[verdict done|changes [turn=N]]]  `VERDICT: DONE` / `VERDICT: CHANGES\n- fix it`
 *   [[sleep <ms>]]                 waits (a stop ends it)
 *   [[background <ms> <desc>]]     answers with a command left running in the background; it ends after ms, and Claude says
 *                                  `fake-background ended` in an answer of its own (a stop ends it)
 *   [[where]]                      `fake-where {cwd, worktree, branch, configRoot}` (no git process: `.git` read as a file)
 *   [[settings]]                   `fake-settings {model, permissionMode, effort, instructions}` (the user's settings as sent)
 *   [[say <text>]]                 Claude's text is <text> (the arguments joined by one space)
 *   [[flow <name> [broken]]]       an answer that ends with a drawn flow (flowDraft.ts), or with one that can't be read
 *   [[worktree <branch> [task…]]]  an answer that asks the app for a worktree (worktreeRule.ts); `broken` as the branch: one that can't be read
 *   [[echo]]                       `fake-prompt <JSON of the whole prompt>`, `[[` written `[ [` and `VERDICT:` written
 *                                  `VERDICT -`, so an echo is never obeyed again nor read as a verdict
 *   [[next <directive>]]           obeyed on the session's next prompt instead (two of them: the next two, one each)
 *   [[suggest <text>]]             what the user may write next, a moment after the answer (only when asked for: `promptSuggestions`)
 *   [[fail]]                       the turn ends with an error result (`ok: false`)
 *   [[barrier <n> [ms]]]           waits until n fake turns of this process are at a barrier at once: `fake-barrier met <n>`;
 *                                  alone for ms (default 5000, at most 60000): `fake-barrier timeout <k>/<n>` (proves overlap)
 *   [[stamp]]                      `fake-stamp {"start", "now", "active"}` (active = fake turns running now)
 *   [[put <relpath> <text…>]]      a Write: the file's whole content becomes the text + newline
 *   [[setline <relpath> <n> <text…>]]  an Edit of line n of an existing file (`fake-error no such line` when it has none)
 *   [[rm <relpath>]]               removes a regular file (as an Edit tool would: hooks, the folder rule)
 *   [[shput <relpath> <text…>]]    a Bash command that writes the file (a formatter, a codegen): asks like [[bash]],
 *                                  no edit hook runs (only a relative path inside the folder, no `..`)
 *
 * A message with images or PDFs inline (agentAttachments.ts) also gets `fake-attachments images=N documents=M dirs=K`
 * (K = the working directories added for its saved files).
 *
 * `turn=N` acts only when the prompt's `Round N of` / `Iteration N of` / `Review round N` marker says N (none = 1);
 * `step=<label>` only when the prompt's `step "<label>"` marker (a loop graph step's prompt) names that label:
 * the step's label, not its id (the same for the templates), and only a label of lowercase letters, digits
 * and dashes can be targeted.
 * `[[write]]` runs the turn's PreToolUse hooks first (a `deny` → a failed tool result, `fake-edit denied: <reason>`).
 * It takes an absolute path too (still no `..`): the hooks judge it, and one outside the turn's folder that
 * they let through is never written (`fake-edit denied: outside the folder`).
 */

export const FAKE_PLAN = "# Fake plan\n1. One\n2. Two";
export const FAKE_COST = 0.01;
/** Two of Claude's questions: one with previews, one that takes several answers. */
export const FAKE_QUESTIONS = [
  {
    question: "Where should the filters go?", header: "Layout", multiSelect: false,
    options: [
      { label: "Sidebar", description: "Always in view, takes 240 px of width", preview: "+------+-----------+\n| [x]A | results   |\n| [ ]B |           |\n+------+-----------+" },
      { label: "Top bar", description: "More room for results, filters scroll away", preview: "+------------------+\n| [x]A [ ]B        |\n+------------------+\n| results          |\n+------------------+" },
    ],
  },
  {
    question: "Which filters do you want first?", header: "Filters", multiSelect: true,
    options: [
      { label: "Price", description: "A range slider" },
      { label: "Brand", description: "A list with search" },
      { label: "Rating", description: "Four stars and up" },
    ],
  },
];
export const FAKE_FORM = {
  type: "object",
  properties: {
    team: { type: "string", title: "Team", enum: ["web", "api"], enumNames: ["Web", "API"] },
    points: { type: "integer", title: "Points", minimum: 1, maximum: 8 },
    note: { type: "string", title: "Note" },
  },
  required: ["team", "points"],
};

/** Whether the fake agent is on: the variable must be exactly "1". */
export const fakeAgentOn = (env: Record<string, string | undefined> = process.env) => env.PERVIDERE_FAKE_AGENT === "1";

export interface Directive {
  name: string;
  args: string[];
  turn?: number;
  /** Acts only in the prompt of the loop step with this label. */
  step?: string;
}

/** The directives in a prompt, in order. */
export function parseDirectives(prompt: string): Directive[] {
  const out: Directive[] = [];
  for (const m of prompt.matchAll(/\[\[(\w+)((?:[^\]]|\](?!\]))*)\]\]/g)) {
    const words = (m[2] ?? "").trim().split(/\s+/).filter(Boolean);
    const turnArg = words.find((w) => /^turn=\d+$/.test(w));
    const stepArg = words.find((w) => /^step=[a-z0-9][a-z0-9-]*$/.test(w));
    const args = words.filter((w) => w !== turnArg && w !== stepArg);
    out.push({ name: m[1]!, args, ...(turnArg ? { turn: Number(turnArg.slice(5)) } : {}), ...(stepArg ? { step: stepArg.slice(5) } : {}) });
  }
  return out;
}

/** Which turn of a loop the prompt is: its `Round N of` (a loop graph's step) / `Iteration N of` / `Review round N` marker, else 1. */
export function promptTurn(prompt: string): number {
  const m = /Round (\d+) of|Iteration (\d+) of|Review round (\d+)/.exec(prompt);
  return m ? Number(m[1] ?? m[2] ?? m[3]) : 1;
}

/** The loop step a prompt is for: its first `step "<label>"` marker (lib/loopGraph.ts `stepPrompt`). */
export const promptStep = (prompt: string): string | undefined => /step "([^"]+)"/.exec(prompt)?.[1];

/** What `[[echo]]` says: the prompt as JSON, defused (no directive, no verdict left in it). */
export const echoPrompt = (prompt: string) => `fake-prompt ${JSON.stringify(prompt.replaceAll("[[", "[ [").replaceAll("VERDICT:", "VERDICT -"))}`;

/** A path the fake may write: relative, without `..`; absolute too with `abs` (PERVIDERE_FAKE_AGENT=1 only), still without `..`. */
export const safeFakePath = (p: string, abs = false) => !!p && (abs || (!isAbsolute(p) && !p.startsWith("\\"))) && !p.split(/[\\/]/).includes("..");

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
/** Fake turns running now (`[[stamp]]`'s `active`). */
let active = 0;
/** Turns waiting at a barrier, by its size. */
const barriers = new Map<number, Set<() => void>>();

/** `[[barrier n ms]]`: resolves "met" once n turns wait at once, "timeout k/n" after ms alone; a stop rejects. */
export function barrier(n: number, ms: number, signal?: AbortSignal): Promise<string> {
  return new Promise((ok, fail) => {
    if (signal?.aborted) return fail(new Error("Aborted"));
    const set = barriers.get(n) ?? new Set<() => void>();
    barriers.set(n, set);
    const done = () => {
      clearTimeout(t);
      signal?.removeEventListener("abort", onAbort);
      set.delete(release);
    };
    const release = () => {
      done();
      ok(`fake-barrier met ${n}`);
    };
    const t = setTimeout(() => {
      const k = set.size;
      done();
      ok(`fake-barrier timeout ${k}/${n}`);
    }, ms);
    const onAbort = () => {
      done();
      fail(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    set.add(release);
    if (set.size >= n) for (const r of [...set].slice(0, n)) r();
  });
}

/** The PreToolUse hooks' decision on an edit, as Claude Code applies it: the first `deny` wins (a hook that throws denies only with `onFailure: "block"`). */
async function preToolUse(o: Options, tool: string, input: Record<string, unknown>, id: string, sessionId: string, cwd: string, signal?: AbortSignal): Promise<string | undefined> {
  for (const matcher of o.hooks?.PreToolUse ?? []) {
    if (matcher.matcher && !new RegExp(`^(${matcher.matcher})$`).test(tool)) continue;
    for (const hook of matcher.hooks as HookCallback[]) {
      try {
        const r = (await hook({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: id, session_id: sessionId, transcript_path: "", cwd } as never, id, { signal: signal ?? new AbortController().signal })) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
        if (r?.hookSpecificOutput?.permissionDecision === "deny") return r.hookSpecificOutput.permissionDecisionReason || "denied by a hook";
      } catch (e) {
        if ((matcher as { onFailure?: string }).onFailure === "block") return `hook failed: ${(e as Error).message}`;
      }
    }
  }
  return undefined;
}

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
export function settingsOf(o: Options): { model: string | null; permissionMode: string | null; effort: string | null; instructions: string; blockWritesOutsideWorkingDirectories?: true } {
  const sp = o.systemPrompt;
  const append = sp && typeof sp === "object" && "append" in sp ? (sp.append ?? "") : "";
  const at = append.indexOf(INSTRUCTIONS_MARK);
  // a writer lane's non-hook guard (A3), reported only when set
  const block = typeof o.settings === "object" && (o.settings as { blockWritesOutsideWorkingDirectories?: boolean }).blockWritesOutsideWorkingDirectories === true;
  return { model: o.model ?? null, permissionMode: o.permissionMode ?? null, effort: (o.effort as string | undefined) ?? null, instructions: at < 0 ? "" : append.slice(at + INSTRUCTIONS_MARK.length).trim(), ...(block ? { blockWritesOutsideWorkingDirectories: true as const } : {}) };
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

async function* run(input: string | AsyncIterable<unknown>, o: Options): AsyncGenerator<SDKMessage> {
  active++;
  try {
    // a message with images / PDFs (agentAttachments.ts): its text is the prompt, and the fake says what came inline
    const { text: prompt, images, documents } = await promptParts(input);
    yield* turnOf(prompt, o, images || documents ? `fake-attachments images=${images} documents=${documents} dirs=${(o.additionalDirectories ?? []).length}` : undefined);
  } finally {
    active--;
  }
}

/** `[[next …]]` directives waiting, by session. */
const later = new Map<string, Directive[]>();

async function* turnOf(prompt: string, o: Options, inline?: string): AsyncGenerator<SDKMessage> {
  const sessionId = o.resume ?? randomUUID();
  const cwd = o.cwd ?? process.cwd();
  const signal = o.abortController?.signal;
  const t0 = Date.now();
  const base = { uuid: randomUUID(), session_id: sessionId, parent_tool_use_id: null };
  const msg = (m: Record<string, unknown>) => ({ ...base, uuid: randomUUID(), ...m }) as unknown as SDKMessage;
  const text = (t: string) => msg({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: t }] } });
  const toolUse = (id: string, name: string, input: unknown) => msg({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
  const toolResult = (id: string, isError = false) => msg({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: isError ? "error" : "ok", is_error: isError }] } });
  const ask = async (tool: string, input: Record<string, unknown>, id: string, extra: Record<string, unknown> = {}): Promise<{ behavior: string; interrupt?: boolean; message?: string; updatedInput?: Record<string, unknown>; updatedPermissions?: unknown[] }> =>
    (await o.canUseTool?.(tool, input, { signal: signal ?? new AbortController().signal, toolUseID: id, ...extra } as never)) ?? { behavior: "deny" };

  // `[[ranas <mode>]]`: Claude Code reports another mode than asked (auto mode not available…)
  const ranAs = parseDirectives(prompt).find((d) => d.name === "ranas")?.args[0];
  const mode = ranAs ?? o.permissionMode ?? "default";
  // as Claude Code: edits ask in default mode; commands ask unless bypassing (or auto, whose classifier allows)
  const editsAsk = mode === "default";
  const commandsAsk = mode !== "bypassPermissions" && mode !== "auto";
  yield msg({ type: "system", subtype: "init", model: o.model ?? "fake-model", cwd, permissionMode: mode, tools: [], mcp_servers: [], apiKeySource: "none", claude_code_version: "fake", slash_commands: [] });
  if (prompt.includes("[[mcp]]")) {
    yield msg({ type: "system", subtype: "commands_changed", commands: [{ name: "shop:orders (MCP)", description: "Lists the orders", argumentHint: "" }] });
    yield msg({ type: "system", subtype: "init", model: o.model ?? "fake-model", cwd, permissionMode: mode, tools: [], mcp_servers: [{ name: "shop", status: "connected" }], apiKeySource: "none", claude_code_version: "fake", slash_commands: [] });
  }
  // Claude Code's /compact: the summary's boundary, no text
  if (/^\/compact(\s|$)/.test(prompt)) yield msg({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 120_000, post_tokens: 8_000 } });
  yield text(echoOptions(o));
  if (inline) yield text(inline);
  const turn = promptTurn(prompt);
  const step = promptStep(prompt);
  let last = "Done.";
  let failed = false;
  let left: { ms: number; description: string } | undefined;
  const own = parseDirectives(prompt);
  const waiting = later.get(sessionId) ?? [];
  const kept = waiting.shift();
  waiting.push(...own.filter((d) => d.name === "next" && d.args.length).map((d) => ({ name: d.args[0]!, args: d.args.slice(1) })));
  later.set(sessionId, waiting);
  for (const d of [...own, ...(kept ? [kept] : [])]) {
    if (signal?.aborted) throw new Error("Aborted");
    if (d.turn !== undefined && d.turn !== turn) continue;
    if (d.step !== undefined && d.step !== step) continue;
    if (d.name === "write" || d.name === "put" || d.name === "setline" || d.name === "rm") {
      const rel = d.args[0] ?? "";
      // an absolute path (PERVIDERE_FAKE_AGENT=1 only): the hooks judge it like Claude Code's, but the fake
      // itself never writes outside its folder (S4 end to end: an isolated thread's lane aiming at the main checkout)
      if (!safeFakePath(rel, fakeAgentOn())) {
        yield text((last = "fake-error bad path"));
        continue;
      }
      const abs = isAbsolute(rel) ? rel : join(cwd, rel);
      // what the edit does, checked before any tool call (a missing line writes nothing)
      let change: (() => void) | undefined;
      const tool = d.name === "put" ? "Write" : "Edit";
      if (d.name === "write") change = () => (mkdirSync(dirname(abs), { recursive: true }), appendFileSync(abs, `// fake edit ${++edits}\n`));
      else if (d.name === "put") change = () => (mkdirSync(dirname(abs), { recursive: true }), writeFileSync(abs, `${d.args.slice(1).join(" ")}\n`));
      else if (d.name === "setline") {
        const n = Number(d.args[1]);
        let lines: string[] | undefined;
        try {
          lines = lstatSync(abs).isFile() ? readFileSync(abs, "utf8").split("\n") : undefined;
        } catch {
          lines = undefined;
        }
        if (!lines || !Number.isInteger(n) || n < 1 || n > lines.length - (lines.at(-1) === "" ? 1 : 0)) {
          yield text((last = "fake-error no such line"));
          continue;
        }
        const out = lines;
        out[n - 1] = d.args.slice(2).join(" ");
        change = () => writeFileSync(abs, out.join("\n"));
      } else {
        let file = false;
        try {
          file = lstatSync(abs).isFile();
        } catch {
          file = false;
        }
        if (!file) {
          yield text((last = "fake-error no such file"));
          continue;
        }
        change = () => unlinkSync(abs);
      }
      const id = `fake-${randomUUID()}`;
      const input = { file_path: abs, old_string: "", new_string: "// fake edit" };
      yield toolUse(id, tool, input);
      // as Claude Code: PreToolUse hooks decide before the permission mode does
      const denied = await preToolUse(o, tool, input, id, sessionId, cwd, signal);
      if (denied) {
        yield toolResult(id, true);
        yield text((last = `fake-edit denied: ${denied}`));
        continue;
      }
      const up = relative(cwd, abs);
      if (!up || up === ".." || up.startsWith(`..${sep}`) || isAbsolute(up)) {
        yield toolResult(id, true);
        yield text((last = "fake-edit denied: outside the folder"));
        continue;
      }
      if (editsAsk && (await ask(tool, input, id)).behavior !== "allow") {
        yield toolResult(id, true);
        yield text((last = "fake-edit denied"));
        continue;
      }
      change();
      for (const matcher of o.hooks?.PostToolUse ?? []) {
        if (matcher.matcher && !new RegExp(`^(${matcher.matcher})$`).test(tool)) continue;
        for (const hook of matcher.hooks as HookCallback[])
          await hook({ hook_event_name: "PostToolUse", tool_name: tool, tool_input: { file_path: abs }, tool_response: {}, tool_use_id: id, session_id: sessionId, transcript_path: "", cwd } as never, id, { signal: signal ?? new AbortController().signal });
      }
      yield toolResult(id);
    } else if (d.name === "bash") {
      const command = d.args.join(" ");
      const id = `fake-${randomUUID()}`;
      yield toolUse(id, "Bash", { command });
      const r = commandsAsk ? await ask("Bash", { command }, id) : { behavior: "allow" };
      yield toolResult(id, r.behavior !== "allow");
      yield text((last = `fake-bash ${r.behavior === "allow" ? "allowed" : "denied"}`));
    } else if (d.name === "always") {
      const command = d.args.join(" ");
      const id = `fake-${randomUUID()}`;
      yield toolUse(id, "Bash", { command });
      const suggestions = [{ type: "addRules", behavior: "allow", destination: "localSettings", rules: [{ toolName: "Bash", ruleContent: `${d.args[0]}:*` }] }];
      const r = await ask("Bash", { command }, id, { suggestions });
      yield toolResult(id, r.behavior !== "allow");
      yield text((last = r.behavior === "allow" ? `fake-bash allowed${r.updatedPermissions ? ` always ${r.updatedPermissions.length}` : ""}` : `fake-bash denied: ${r.message}`));
    } else if (d.name === "ask") {
      const id = `fake-${randomUUID()}`;
      yield toolUse(id, "AskUserQuestion", { questions: FAKE_QUESTIONS });
      const r = await ask("AskUserQuestion", { questions: FAKE_QUESTIONS }, id);
      yield toolResult(id, r.behavior !== "allow");
      yield text((last = r.behavior === "allow" ? `fake-answers ${JSON.stringify({ answers: r.updatedInput?.answers, response: r.updatedInput?.response })}` : `fake-answers denied: ${r.message}`));
    } else if (d.name === "form") {
      const request = d.args[0] === "url" ? { serverName: "tracker", message: "Sign in to Tracker to go on", mode: "url" as const, url: "https://example.com/sign-in" } : { serverName: "tracker", message: "A few details for the new ticket", mode: "form" as const, requestedSchema: FAKE_FORM };
      const r = await o.onElicitation?.(request, { signal: signal ?? new AbortController().signal, requestId: randomUUID() });
      yield text((last = `fake-form ${JSON.stringify(r)}`));
    } else if (d.name === "shput") {
      const rel = d.args[0] ?? "";
      const command = `printf '%s\\n' ${JSON.stringify(d.args.slice(1).join(" "))} > ${rel}`;
      const id = `fake-${randomUUID()}`;
      yield toolUse(id, "Bash", { command });
      if (!rel || isAbsolute(rel) || rel.split(/[\\/]/).includes("..")) {
        yield toolResult(id, true);
        yield text((last = "fake-bash denied: outside the folder"));
        continue;
      }
      const r = commandsAsk ? await ask("Bash", { command }, id) : { behavior: "allow" };
      if (r.behavior === "allow") {
        const abs = join(cwd, rel);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, `${d.args.slice(1).join(" ")}\n`);
      }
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
    } else if (d.name === "flow") {
      const { fakeFlow, flowBlock } = await import("./fakeFlow.ts");
      yield text((last = `I drew the flow.\n\n${d.args[1] === "broken" ? flowBlock({ name: d.args[0], nodes: "none" }) : flowBlock(fakeFlow(d.args[0] ?? "drawn"))}`));
    } else if (d.name === "worktree") {
      const { worktreeBlock } = await import("./worktreeRule.ts");
      const [branch, ...task] = d.args;
      yield text((last = `I'll go on in a worktree of its own.\n\n${worktreeBlock(branch === "broken" ? { branch: "no spaces allowed" } : { branch, ...(task.length ? { task: task.join(" ") } : {}) })}`));
    } else if (d.name === "echo") {
      yield text((last = echoPrompt(prompt)));
    } else if (d.name === "fail") {
      failed = true;
      break;
    } else if (d.name === "barrier") {
      const n = Math.max(1, Math.min(Math.round(Number(d.args[0])) || 1, 16));
      const ms = Math.max(0, Math.min(Number(d.args[1]) || 5000, 60_000));
      yield text((last = await barrier(n, ms, signal)));
    } else if (d.name === "stamp") {
      yield text((last = `fake-stamp ${JSON.stringify({ start: t0, now: Date.now(), active })}`));
    } else if (d.name === "background") {
      left = { ms: Math.min(Number(d.args[0]) || 0, 60_000), description: d.args.slice(1).join(" ") };
    } else if (d.name === "sleep") {
      await sleep(Math.min(Number(d.args[0]) || 0, 60_000), signal);
    }
  }
  const bg = left;
  const tasks = (list: string[]) => msg({ type: "system", subtype: "background_tasks_changed", tasks: list.map((description) => ({ task_id: "fake", task_type: "local_bash", description })), uuid: crypto.randomUUID(), session_id: "fake" });
  if (bg) yield tasks([bg.description]);
  if (failed) {
    yield msg({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["fake failure"], num_turns: 1, total_cost_usd: FAKE_COST, duration_ms: Date.now() - t0, duration_api_ms: 0, usage: {}, modelUsage: {}, permission_denials: [] });
    return;
  }
  // a plan's rate-limit notice, as a subscription login gets them
  yield msg({ type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: FAKE_LIMITS.session / 100, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, uuid: crypto.randomUUID(), session_id: "fake" });
  yield msg({ type: "result", subtype: "success", result: last, is_error: false, num_turns: 1, total_cost_usd: FAKE_COST, duration_ms: Date.now() - t0, duration_api_ms: 0, usage: FAKE_USAGE, modelUsage: {}, permission_denials: [] });
  const next = own.find((d) => d.name === "suggest");
  if (next && o.promptSuggestions && !bg) {
    await sleep(300, signal);
    yield msg({ type: "prompt_suggestion", suggestion: next.args.join(" ") });
  }
  if (!bg) return;
  await sleep(bg.ms, signal);
  yield tasks([]);
  yield text((last = "fake-background ended"));
  yield msg({ type: "result", subtype: "success", result: last, is_error: false, num_turns: 1, total_cost_usd: FAKE_COST * 2, duration_ms: 1000, duration_api_ms: 0, usage: FAKE_USAGE, modelUsage: {}, permission_denials: [] });
}

/** What a fake turn reports it used (its result's `usage`). */
export const FAKE_USAGE = { input_tokens: 1200, output_tokens: 340, cache_read_input_tokens: 8000, cache_creation_input_tokens: 500 };
/** The fake plan's meters, % used. */
export const FAKE_LIMITS = { session: 38, weekly: 12, opus: 25 };
/** The usage endpoint's answer (`usage_EXPERIMENTAL…`), as the CLI passes it on. */
const fakeUsage = async () => {
  const at = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
  return {
    rate_limits_available: true,
    rate_limits: {
      limits: [
        { kind: "session", group: "session", percent: FAKE_LIMITS.session, resets_at: at(1), severity: "normal", is_active: true },
        { kind: "weekly_all", group: "weekly", percent: FAKE_LIMITS.weekly, resets_at: at(90), severity: "normal", is_active: false },
        { kind: "weekly_scoped", group: "weekly", percent: FAKE_LIMITS.opus, resets_at: at(90), scope: { model: { display_name: "Opus" } }, severity: "normal", is_active: false },
      ],
    },
  };
};

/** `query`'s shape: `{ prompt, options }` → the session's messages. */
export const fakeQuery = ((p: { prompt: string | AsyncIterable<unknown>; options?: Options }) =>
  Object.assign(run(p.prompt, p.options ?? {}), { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: fakeUsage })) as unknown as typeof sdkQuery;
