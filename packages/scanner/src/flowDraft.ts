import { AGENT_ENGINES, type AgentEngine, type LoopGraph } from "@pervidere/schema";
import { agentsFolder, BUILTIN_AGENTS, skillsFolder } from "./agentLibrary.ts";
import { type Answer, projectRoot } from "./agentLibrary.ts";
import { type LoopsContext, parseLoop } from "./agentLoops.ts";
import { MODEL_NAME } from "./askOnce.ts";

/*
 * Flows drawn by an assistant (Bart, 2026-12-25). Two ways, one format (`FLOW_FORMAT`): in a conversation
 * the assistant ends its answer with a ```pervidere-flow block (`flowRule`, in every turn's rules), and
 * the flow editor asks for one with POST /api/agent/flow-draft {path, ask, graph?, …} → {text}, a question
 * outside any conversation. The viewer reads both (lib/flowDraft.ts), and only ever makes an unsaved draft.
 */

export const FLOW_FENCE = "pervidere-flow";
/** The largest request: a flow of 64 KB, what the project has, and the ask. */
export const FLOW_DRAFT_BODY_MAX = 256 * 1024;
export const ASK_MAX = 8000;

/** The app's own roles a step can have. */
const ROLES = BUILTIN_AGENTS.map((a) => `${a.name}: ${a.description.replace(/\.$/, "")}`).join("; ");

/** What a flow is made of, as told to an assistant. The app's own steps, nothing else. */
export const FLOW_FORMAT = [
  'A flow is JSON: {"name", "description", "max", "limit", "start", "nodes": [], "edges": [], "notes": []}.',
  "name: lowercase letters, digits and dashes. description: one line. max: rounds per step, 1 to 10 (5 when it doesn't matter). limit: optional, minutes of work before a run stops, 5 to 480. start: the id of the first step: an event, an action, an agent or a script.",
  "nodes: at most 30, each with id (lowercase letters, digits, dashes), kind and label (a short name, one line). The kinds:",
  '- {"kind": "event", "on"}: starts the flow, or waits in the middle of it. on: "schedule" (only starts a flow, with "every": {"every": "hours", "hours": 1|2|3|4|6|8|12} or {"every": "day"|"weekdays", "at": "HH:MM"} or {"every": "week", "day": 0 to 6 with 0 = Sunday, "at": "HH:MM"}, in this computer\'s time), "commit", "push", "request" (a PR / MR opened), "merged" (into main), "ciFailed", "feedback" (someone answered on the user\'s PR / MR), "reviewAsked", "mainMoved", "testsFailed", "contractBroken", "appError", "ticket" (assigned to the user in Jira or Linear).',
  '  Events about files, which only start a flow: "folderAdded", "fileAdded", "fileChanged", "fileOver" (a file went over a limit). Each has "files": {"where", "after"}. where: a path from the project\'s folder, * for any name and ** for any folders ("src/features/*", "src/**/*.ts"); look at the project before you choose it. after: "turn" (an assistant finished its work; the usual one), "commit" or "push"; a change the user makes by hand never counts. "folderAdded" may have "uncovered": true (only a folder with no contract). "fileOver" also has "measure": "lines" (in a file), "functions" (in a file), "methods" (in a class) "functionLines" (in a function), "imports" (the project\'s files a file imports) or "importedBy" (the files that import it), and "limit": the most there may be.',
  '  Events about the project\'s architecture have "files" too, with "where" ("**" is every file) and "after": "importForbidden" (an import that an import rule of the contracts forbids appeared) and "ruleLoosened" (such a rule was removed, weakened or got an exception). These two may have "rules": the IDs of the only import rules to look at, as written in the contracts. Use them only in a project whose contracts have import rules. "importCycle" (files started to import each other in a circle; "folders": true for folders) and "packageAdded" (a package.json got a new dependency; "dev": true for devDependencies too) need no contracts, nor does "apiChanged" (an export of the files in "where", such as "src/*/index.ts", is gone or has another signature).',
  `- {"kind": "agent", "agent", "skill"?, "instructions", "readOnly"?, "fresh"?}: an AI step. agent: a role the project or the user has, or one of the app's own (${ROLES}), by its exact name, or "" for the default. skill: a skill the project or the user has, by its exact name, when the step is that skill's job; left out otherwise. instructions: what to do in this step. readOnly: true when it must not edit. fresh: true to start without remembering its earlier rounds.`,
  '- {"kind": "script", "script"}: runs a package.json script by its exact name; passes on exit 0.',
  '- {"kind": "contracts"}: checks that the project\'s contracts still hold; never the start, only in a project that has contracts.',
  '- {"kind": "human", "instructions"}: a checkpoint: the flow waits for the user\'s yes; instructions is the question.',
  '- {"kind": "action", "do"}: "commit", "push" or "request" (opens a PR / MR), done by the app. push and request always ask the user first by themselves, so they need no checkpoint before them. A request needs a push before it.',
  '- {"kind": "parallel", "join": "all"|"any"}: 2 to 4 agent steps at once; each of them has "group": the parallel step\'s id, "readOnly": true, and no connection of its own.',
  '- {"kind": "end"}: optional; a flow also ends where nothing follows.',
  'edges: at most 60, each {"from", "to", "when", "max"?}. when: "always", "pass" or "fail" (a script, contracts, a checkpoint, an action, or an agent, which is then asked for a verdict). One edge per when from a step, and an event has just one, "always". An edge that goes back may have max, 1 to 10: how many times it may be taken. When "fail" has no edge, a failure ends the flow.',
  'notes: up to 5 short things you decided because the user didn\'t say, each {"about": a few words, "text": one sentence, "step"?: a step\'s id}. Write them, the labels and the instructions in the user\'s language.',
  "Use only these kinds, events, actions and fields. Keep the flow as small as the task allows. Never put a git commit, a push or opening a request in an agent's instructions: use the action steps.",
].join("\n");

/** Told to the assistant in every conversation (agent.ts). */
export const flowRule = (engine: AgentEngine = "claude") => [
  "Flows: this app runs flows, chains of steps that start by hand, on a schedule or when something happens (a commit, a failed CI, a broken contract, a file an assistant made too big, an import the contracts forbid). Only when the user asks you to make or change a flow, answer with a sentence or two about it and then exactly one fenced block whose language is " + FLOW_FENCE + " and whose content is the flow. The app draws it and opens it in its flow editor as an unsaved draft: the user looks at it, saves it, and turns it on or runs it. So never write into .claude/loops yourself, and never say that the flow is saved, on or running.",
  `Before you draw, read package.json for the scripts and ${agentsFolder(engine)} and ~/${agentsFolder(engine)} for the roles, and ${skillsFolder(engine)} and ~/${skillsFolder(engine)} for the skills. To change a flow, read .claude/loops/<name>.json (or ~/.claude/loops/<name>.json) and answer with the whole flow under the same name, keeping the ids and every step the user didn't ask to change.`,
  FLOW_FORMAT,
].join("\n");

const SYSTEM = "You draw flows for Pervidere, an app where a flow is a chain of steps for AI agents, scripts and the user. You answer with one JSON object, the flow, and nothing else: no prose, no code fence.";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const fail = (status: number, error: string): Answer => ({ status, body: { error } });
const names = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= 400).slice(0, max) : []);

export interface FlowAsk {
  ask: string;
  /** The open flow, to change; a new one has only its name. */
  graph: LoopGraph;
  /** "name: what it does". */
  roles: string[];
  /** "name: what it does". */
  skills?: string[];
  scripts: string[];
  contracts: boolean;
  /** What was wrong with the last answer, and that answer. */
  again?: { problems: string[]; text: string };
}

export function flowPrompt(a: FlowAsk): string {
  // places are the editor's: the assistant neither sees nor sets them
  const nodes = a.graph.nodes.map(({ x: _x, y: _y, ...n }) => n);
  const edges = a.graph.edges.map(({ id: _id, ...e }) => e);
  const { version: _v, layout: _l, handoff: _h, ...rest } = a.graph;
  return [
    FLOW_FORMAT,
    `This project's scripts: ${a.scripts.join(", ") || "none"}.`,
    `The roles there are: ${a.roles.length ? `\n${a.roles.map((r) => `- ${r}`).join("\n")}` : 'none, so every agent is "".'}`,
    `The skills there are: ${a.skills?.length ? `\n${a.skills.map((r) => `- ${r}`).join("\n")}` : "none."}`,
    a.contracts ? "The project has contracts." : "The project has no contracts: no contracts step.",
    nodes.length
      ? `The flow as it is now:\n${JSON.stringify({ ...rest, nodes, edges }, null, 1)}\n\nChange it as the user asks and answer with the whole flow, under the same name. Keep the ids, and every step and connection the user didn't ask to change exactly as they are. Notes only about what you changed.`
      : `Draw a new flow named "${a.graph.name}".`,
    `The user asks:\n${a.ask}`,
    a.again ? `You answered this before:\n${a.again.text}\n\nIt can't be used:\n${a.again.problems.map((p) => `- ${p}`).join("\n")}\nAnswer with the whole flow again, with that put right.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The fake assistant's flow (PERVIDERE_FAKE_AGENT=1): a new one, or the open one on Mondays with a checkpoint instead of the request. */
export function fakeFlow(name: string, from?: LoopGraph): Record<string, unknown> {
  if (from?.nodes.length) {
    const gone = new Set(from.nodes.filter((n) => n.kind === "action" && n.do === "request").map((n) => n.id));
    const kept = from.nodes.filter((n) => !gone.has(n.id)).map((n) => (n.kind === "event" && n.on === "schedule" ? { ...n, every: { every: "week", day: 1, at: "07:00" } } : n));
    return {
      name,
      description: from.description,
      max: from.max,
      start: from.start,
      nodes: [...kept, { id: "look", kind: "human", label: "Look at it", instructions: "Is this right?" }],
      edges: from.edges.map((e) => (gone.has(e.to) ? { ...e, to: "look" } : e)).filter((e) => !gone.has(e.from)),
      notes: [{ about: "Mondays", text: "The time stays 7:00.", step: from.start }],
    };
  }
  return {
    name,
    description: "Updates the packages on weekdays",
    max: 5,
    start: "when",
    nodes: [
      { id: "when", kind: "event", on: "schedule", label: "Schedule", every: { every: "weekdays", at: "07:00" } },
      { id: "update", kind: "agent", label: "Update packages", agent: "", instructions: "Update the packages. Leave major versions alone and list them." },
      { id: "tests", kind: "script", label: "Tests", script: "test" },
      { id: "fix", kind: "agent", label: "Fix", agent: "", instructions: "Make the tests pass again." },
      { id: "commit", kind: "action", label: "Commit changes", do: "commit" },
      { id: "push", kind: "action", label: "Push branch", do: "push" },
      { id: "request", kind: "action", label: "Open PR / MR", do: "request" },
    ],
    edges: [
      { from: "when", to: "update", when: "always" },
      { from: "update", to: "tests", when: "always" },
      { from: "tests", to: "commit", when: "pass" },
      { from: "tests", to: "fix", when: "fail", max: 2 },
      { from: "fix", to: "tests", when: "always" },
      { from: "commit", to: "push", when: "always" },
      { from: "push", to: "request", when: "pass" },
    ],
    notes: [
      { about: "When it runs", text: "7:00 is this computer's time.", step: "when" },
      { about: "If two fixes don't help", text: "The flow ends there: no commit, no PR.", step: "tests" },
    ],
  };
}
/** The same in a conversation's answer (the fake agent's `[[flow <name>]]`). */
export const flowBlock = (flow: unknown) => `\`\`\`${FLOW_FENCE}\n${JSON.stringify(flow, null, 2)}\n\`\`\``;

/** POST /api/agent/flow-draft: the assistant's flow as it wrote it. Nothing is saved anywhere. */
export async function flowDraftRequest(method: string | undefined, contentType: string, body: unknown, ctx: LoopsContext = {}, signal?: AbortSignal): Promise<Answer> {
  if (method !== "POST") return fail(405, "POST only");
  if (!contentType.startsWith("application/json")) return fail(415, "Content-Type must be application/json");
  if (!isObj(body)) return fail(400, "Invalid JSON body");
  if (typeof body.path !== "string" || !body.path) return fail(400, "path is required");
  const root = projectRoot(body.path);
  if (typeof root !== "string") return root;
  if (ctx.knownRoot && !ctx.knownRoot(root)) return fail(400, "Not an open project");
  if (typeof body.ask !== "string" || !body.ask.trim() || body.ask.length > ASK_MAX) return fail(400, `ask: up to ${ASK_MAX} characters`);
  const engine = body.engine ?? "claude";
  if (!AGENT_ENGINES.includes(engine as AgentEngine)) return fail(400, "engine must be claude, codex or gemini");
  if (body.model !== undefined && (typeof body.model !== "string" || !MODEL_NAME.test(body.model))) return fail(400, "model must be a model name");
  const graph = parseLoop(body.graph);
  if (typeof graph === "string") return fail(400, graph);
  const again = isObj(body.again) && typeof body.again.text === "string" ? { text: body.again.text.slice(0, 64 * 1024), problems: names(body.again.problems, 20) } : undefined;
  const ask = body.ask.trim();
  const { fakeAgentOn } = await import("./fakeAgent.ts");
  if (fakeAgentOn()) {
    // [[slow]] waits to be stopped, [[bad]] is unusable once, [[never]] always
    if (ask.includes("[[slow]]")) await new Promise<void>((done) => (setTimeout(done, 8000), signal?.addEventListener("abort", () => done())));
    if (ask.includes("[[never]]") || (ask.includes("[[bad]]") && !again)) return { status: 200, body: { text: "I can't draw that." } };
    return { status: 200, body: { text: JSON.stringify(fakeFlow(graph.name, graph)) } };
  }
  const { askOnce } = await import("./askOnce.ts");
  const text = await askOnce({
    root,
    prompt: flowPrompt({ ask, graph, roles: names(body.roles, 100), skills: names(body.skills, 100), scripts: names(body.scripts, 200), contracts: body.contracts === true, ...(again ? { again } : {}) }),
    system: SYSTEM,
    engine: engine as AgentEngine,
    ...(typeof body.model === "string" ? { model: body.model } : {}),
    what: "draw the flow",
    timeout: 240_000,
    ...(signal ? { signal } : {}),
  });
  return typeof text === "string" ? { status: 200, body: { text } } : text;
}
