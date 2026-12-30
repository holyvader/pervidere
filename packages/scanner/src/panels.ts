import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants as fsc, fstatSync, lstatSync, openSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AGENT_ENGINES, type AgentEngine, ENGINE_NAME } from "@pervidere/schema";
import { PANEL_LIMITS, PANEL_NAME, PANEL_SOURCES, type Panel, type PanelEntry, type PanelFiles, type PanelHints, type PanelSource, panelAnswer, panelFormat, panelHints, panelNameOf, panelText, parsePanel } from "@pervidere/schema/panels";
import { NOT_JSON, appSent, inFile, youGave } from "@pervidere/schema/say";
import { type Answer, claudeDir, folders, isScope, kindAt, projectRoot, publish, type Scope, scopeLabel } from "./agentLibrary.ts";
import { MODEL_NAME } from "./askOnce.ts";

/*
 * Custom panels (Bart, 2026-12-30; the format and its checks are @pervidere/schema/panels). A panel is a
 * recipe kept with the project (`.claude/panels/<name>.json`) or for the user in every project
 * (`~/.claude/panels/<name>.json`), beside the agents and flows. The servers list, save and delete them,
 * and ask an assistant for one (POST /api/panels/draft): a question outside any conversation, with no
 * tools, that is told the catalogue and never the data. What comes back is checked again here on save;
 * a file that doesn't pass is listed as unusable and never drawn.
 */

export const PANELS_BODY_MAX = 128 * 1024;
const PARTS = ["panels"];
const WRONG_NAME = "lowercase letters, digits and dashes, starting with a letter or digit";

export interface PanelsContext {
  /** Whether a real path is an indexed project root: writes elsewhere are refused (400). Unset: not checked. */
  knownRoot?: (root: string) => boolean;
  /** The user's home (tests): the user's panels are in its `.claude/panels`. */
  home?: string;
  /** The sources the installed plugins declare (plugin.json `contributes.sources`): a recipe may name them beside the app's own. */
  pluginSources?: () => readonly PanelSource[];
}
/** Every source a recipe may name here: the app's, then the installed plugins'. */
const catalogue = (ctx: PanelsContext): readonly PanelSource[] => [...PANEL_SOURCES, ...(ctx.pluginSources?.() ?? [])];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const fail = (status: number, error: string): Answer => ({ status, body: { error } });

function panelsDir(root: string, scope: Scope, home: string, make: boolean): string | Answer {
  const base = claudeDir(root, scope, home, make);
  return typeof base === "string" ? folders(base, PARTS, make) : base;
}

/** A recipe read from text: the panel, or the first thing wrong with it. */
export function readPanel(text: string, name: string, sources: readonly PanelSource[] = PANEL_SOURCES): Panel | string {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return "It isn't valid JSON";
  }
  const p = parsePanel(v, sources);
  if (Array.isArray(p)) return p[0]!;
  return p.name === name ? p : `Its name "${p.name}" isn't the file's`;
}

/** The project's panels, then the user's: links and names the app can't write are skipped; a file that can't be used is listed with why. */
export function listPanels(path: string, home: string = homedir(), sources: readonly PanelSource[] = PANEL_SOURCES): Answer {
  const root = projectRoot(path);
  if (typeof root !== "string") return root;
  const panels: PanelEntry[] = [];
  const project = panelsDir(root, "project", home, false);
  if (typeof project !== "string" && project.status !== 404) return project;
  const user = panelsDir(root, "user", home, false);
  const full = typeof project === "string" && readPanels(project, "project", panels, sources);
  if (typeof project === "string") lastCommits(root, panels);
  if (full) return { status: 200, body: { panels, truncated: true } satisfies PanelFiles };
  // the project's own folder when the project is the home folder: listed once
  if (typeof user === "string" && user !== project && readPanels(user, "user", panels, sources)) return { status: 200, body: { panels, truncated: true } satisfies PanelFiles };
  return { status: 200, body: { panels } satisfies PanelFiles };
}

const NAME_MAX = 60;
/**
 * Who committed each of the project's panels last, and when: one `git log` over `.claude/panels`, so a
 * teammate's panel says whose it is. Nothing is added outside a repository, for an uncommitted file, or
 * when git doesn't answer in time. The name is plain text, cut short.
 */
export function lastCommits(root: string, panels: PanelEntry[]): void {
  let out: string;
  try {
    out = execFileSync("git", ["-C", root, "log", "-n", "200", "--format=%x01%an%x00%aI", "--name-only", "--", ".claude/panels"], { encoding: "utf8", timeout: 3000, maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } });
  } catch {
    return;
  }
  const seen = new Map<string, { by: string; when: string }>();
  for (const part of out.split("\x01").slice(1)) {
    const [head = "", ...files] = part.split("\n");
    const [by = "", when = ""] = head.split("\x00");
    for (const f of files) {
      const name = /(?:^|\/)\.claude\/panels\/([^/]+)\.json$/.exec(f.trim())?.[1];
      if (name && !seen.has(name)) seen.set(name, { by: by.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, NAME_MAX), when: when.trim() });
    }
  }
  for (const e of panels) {
    const c = e.scope === "project" ? seen.get(e.name) : undefined;
    if (c?.by && !Number.isNaN(Date.parse(c.when))) Object.assign(e, { by: c.by, when: c.when });
  }
}

/** Adds a folder's panels to `panels`; true when the list is full. */
function readPanels(dir: string, scope: Scope, panels: PanelEntry[], sources: readonly PanelSource[]): boolean {
  let all: string[];
  try {
    all = readdirSync(dir);
  } catch {
    return false;
  }
  for (const f of all.filter((x) => x.endsWith(".json") && PANEL_NAME.test(x.slice(0, -5))).sort()) {
    if (panels.length >= PANEL_LIMITS.list) return true;
    const name = f.slice(0, -5);
    const file = join(dir, f);
    let text: string;
    try {
      if (!lstatSync(file).isFile()) continue;
      const fd = openSync(file, fsc.O_RDONLY | fsc.O_NOFOLLOW);
      try {
        const st = fstatSync(fd);
        if (!st.isFile()) continue;
        if (st.size > PANEL_LIMITS.file) {
          panels.push({ name, scope, invalid: inFile(`${scopeLabel(scope)}/panels/${f}`, "The file", `at most ${PANEL_LIMITS.file / 1024} KB`) });
          continue;
        }
        text = readFileSync(fd, "utf8");
      } finally {
        closeSync(fd);
      }
    } catch {
      continue;
    }
    const p = readPanel(text, name, sources);
    const digest = createHash("sha256").update(text).digest("hex").slice(0, 16);
    panels.push(typeof p === "string" ? { name, scope, digest, invalid: `${p}. Correct it in ${scopeLabel(scope)}/panels/${f}, or delete the panel.` } : { name, scope, digest, panel: p });
  }
  return false;
}

function writeRoot(b: Record<string, unknown>, ctx: PanelsContext): string | Answer {
  if (typeof b.path !== "string" || !b.path) return fail(400, appSent("path", "the project's folder"));
  const root = projectRoot(b.path);
  if (typeof root !== "string") return root;
  if (ctx.knownRoot && !ctx.knownRoot(root)) return fail(400, "That folder isn't a project open in the app. Open it first, then try again.");
  return root;
}

/** Saves a panel in its scope: `create` never over an existing file (409); an edit of a missing one is 404. The recipe is checked again here. */
export function savePanel(body: unknown, ctx: PanelsContext = {}): Answer {
  const b = isObj(body) ? body : {};
  const name = isObj(b.panel) ? b.panel.name : undefined;
  // the name first: nothing builds a path from anything else
  if (typeof name !== "string" || !PANEL_NAME.test(name)) return fail(400, youGave("The panel's name", WRONG_NAME));
  if (typeof b.create !== "boolean") return fail(400, appSent("create", "true or false"));
  if (b.scope !== undefined && !isScope(b.scope)) return fail(400, appSent("scope", "project or user"));
  const scope: Scope = isScope(b.scope) ? b.scope : "project";
  const parsed = parsePanel(b.panel, catalogue(ctx));
  if (Array.isArray(parsed)) return fail(400, `This panel can't be saved: ${parsed[0]}. Ask the assistant to make it again.`);
  const text = panelText(parsed);
  if (Buffer.byteLength(text, "utf8") > PANEL_LIMITS.file) return fail(400, `This panel is larger than ${PANEL_LIMITS.file / 1024} KB. Ask for fewer blocks.`);
  const root = writeRoot(b, ctx);
  if (typeof root !== "string") return root;
  const dir = panelsDir(root, scope, ctx.home ?? homedir(), b.create);
  if (typeof dir !== "string") return dir.status === 404 ? fail(404, "This panel no longer exists. Make it again.") : dir;
  const target = join(dir, `${name}.json`);
  const k = kindAt(target);
  const exists = `A panel named ${name} already exists in ${scopeLabel(scope)}/panels. Give this one another title.`;
  if (k === "other" || k === "dir") return fail(400, `${scopeLabel(scope)}/panels/${name}.json is a link or a folder, so the app won't write there. Remove it and try again.`);
  if (b.create && k !== "missing") return fail(409, exists);
  if (!b.create && k === "missing") return fail(404, "This panel no longer exists. Make it again.");
  try {
    const refused = publish(dir, target, text, b.create);
    if (refused) return refused.status === 409 ? fail(409, exists) : refused;
  } catch (e) {
    return fail(400, `The app couldn't write ${name}.json: ${(e as Error).message}. Check that the folder can be written to, then try again.`);
  }
  return { status: 200, body: { ok: true, file: target, panel: parsed } };
}

/** Deletes one panel's file: a regular file only; the folder stays. */
export function deletePanel(body: unknown, ctx: PanelsContext = {}): Answer {
  const b = isObj(body) ? body : {};
  if (typeof b.name !== "string" || !PANEL_NAME.test(b.name)) return fail(400, appSent("name", WRONG_NAME));
  if (b.scope !== undefined && !isScope(b.scope)) return fail(400, appSent("scope", "project or user"));
  const root = writeRoot(b, ctx);
  if (typeof root !== "string") return root;
  const scope: Scope = isScope(b.scope) ? b.scope : "project";
  const dir = panelsDir(root, scope, ctx.home ?? homedir(), false);
  if (typeof dir !== "string") return dir.status === 404 ? { status: 200, body: { ok: true } } : dir;
  const target = join(dir, `${b.name}.json`);
  const k = kindAt(target);
  if (k === "missing") return { status: 200, body: { ok: true } };
  if (k !== "file") return fail(400, `${scopeLabel(scope)}/panels/${b.name}.json is a link or a folder, so the app won't delete it. Remove it by hand.`);
  try {
    unlinkSync(target);
  } catch (e) {
    return fail(400, `The app couldn't delete ${b.name}.json: ${(e as Error).message}. Remove it by hand.`);
  }
  return { status: 200, body: { ok: true } };
}

// ── asking an assistant for one ────────────────────────────────────────────────────────────────

const SYSTEM =
  "You make panels for Pervidere, an IDE. A panel is a recipe: it names which of the app's data to show and how, and the app draws it. You answer with one JSON object, the panel, and nothing else: no prose, no code fence. You never see the data, only what each source holds.";

export interface PanelAsk {
  ask: string;
  /** The panel to change; none: a new one. */
  panel?: Panel;
  /** What was wrong with the last answer, and that answer. */
  again?: { problems: string[]; text: string };
  /** The sources it may use (left out: the app's own), and what some of their text fields hold now. */
  sources?: readonly PanelSource[];
  hints?: PanelHints;
}

export function panelPrompt(a: PanelAsk): string {
  const { name: _n, version: _v, ...now } = a.panel ?? ({} as Partial<Panel>);
  return [
    panelFormat(a.sources, a.hints),
    a.panel ? `The panel as it is now:\n${JSON.stringify(now, null, 1)}\n\nChange it as the user asks and answer with the whole panel. Keep every block the user didn't ask to change exactly as it is.` : "Make a new panel.",
    `The user asks:\n${a.ask}`,
    a.again ? `You answered this before:\n${a.again.text}\n\nIt can't be used:\n${a.again.problems.map((p) => `- ${p}`).join("\n")}\nAnswer with the whole panel again, with that put right.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The fake assistant's panel (PERVIDERE_FAKE_AGENT=1): a new one from the ask's first words, or the given one with a heading on top. */
export function fakePanel(ask: string, from?: Panel, sources: readonly PanelSource[] = PANEL_SOURCES): Record<string, unknown> {
  const words = ask.replace(/\[\[[^\]]*\]\]/g, "").trim();
  if (from) return { title: from.title, ...(from.icon ? { icon: from.icon } : {}), blocks: [{ type: "heading", text: words.slice(0, PANEL_LIMITS.heading) || "Changed" }, ...from.blocks].slice(0, PANEL_LIMITS.blocks) };
  // [[tickets]]: a list per plugin source it was told about, narrowed to the status the ask names in quotes
  const status = /status "([^"]{1,60})"/.exec(ask)?.[1];
  const tickets = ask.includes("[[tickets]]") ? sources.filter((s) => s.plugin).map((s) => ({ type: "list", source: s.id, title: s.title, ...(status && s.fields.some((f) => f.id === "status") ? { where: { status } } : {}), empty: "No tickets" })) : [];
  // [[buttons]]: three of the app's commands (one runs tests); [[commit]] asks for one that is never a button
  if (ask.includes("[[commit]]")) return { title: "Push it", blocks: [{ type: "buttons", items: ["side.changes", "git.commitPush"] }] };
  if (ask.includes("[[buttons]]")) return { title: words.slice(0, 40) || "Buttons", icon: "list", blocks: [{ type: "buttons", title: "Do next", items: ["side.changes", "tests.runAll", "coverage.next"] }] };
  // [[switches]]: two of the app's switches; [[held]] asks for one a panel never shows
  if (ask.includes("[[held]]")) return { title: "Held", blocks: [{ type: "switches", items: ["code-wrap", "allow-bypass"] }] };
  if (ask.includes("[[switches]]")) return { title: words.slice(0, 40) || "Switches", icon: "list", blocks: [{ type: "switches", title: "Editor", items: ["code-wrap", "code-sticky"] }, { type: "switches", items: ["animate"] }] };
  if (tickets.length) return { title: words.replace(/status "[^"]*"/, "").trim().slice(0, 40) || "Tickets", icon: "list", blocks: tickets };
  return {
    title: words.slice(0, 40) || "My panel",
    icon: "list",
    description: "What I work on",
    blocks: [
      { type: "count", items: [{ label: "Changed files", source: "git.changes" }, { label: "Failing tests", source: "tests.results", where: { status: "failed" } }] },
      { type: "heading", text: "Merge requests" },
      { type: "list", source: "git.requests", where: { mine: true }, empty: "None of yours are open" },
      { type: "list", source: "git.requests", title: "Waiting for my review", where: { review: true } },
      { type: "table", source: "git.changes", title: "What I changed", columns: ["path", "status", "additions"], sort: { by: "additions", desc: true }, limit: 20 },
      { type: "list", source: "scripts", title: "Scripts", group: "state" },
    ],
  };
}

/** POST /api/panels/draft {path, ask, panel?, engine?, model?} → {panel}: the assistant's panel, checked. Nothing is saved. */
export async function panelDraftRequest(method: string | undefined, contentType: string, body: unknown, ctx: PanelsContext = {}, signal?: AbortSignal): Promise<Answer> {
  if (method !== "POST") return fail(405, appSent("the request", "a POST"));
  if (!contentType.startsWith("application/json")) return fail(415, NOT_JSON);
  if (!isObj(body)) return fail(400, NOT_JSON);
  const root = writeRoot(body, ctx);
  if (typeof root !== "string") return root;
  if (typeof body.ask !== "string" || !body.ask.trim() || body.ask.length > PANEL_LIMITS.ask) return fail(400, youGave("What you ask for", `up to ${PANEL_LIMITS.ask} characters`));
  const engine = body.engine ?? "claude";
  if (!AGENT_ENGINES.includes(engine as AgentEngine)) return fail(400, appSent("engine", "claude, codex or gemini"));
  if (body.model !== undefined && (typeof body.model !== "string" || !MODEL_NAME.test(body.model))) return fail(400, appSent("model", "a model name"));
  let panel: Panel | undefined;
  if (body.panel !== undefined) {
    const p = parsePanel(body.panel, catalogue(ctx));
    if (Array.isArray(p)) return fail(400, appSent("panel", `a panel that passes its checks (${p[0]})`));
    panel = p;
  }
  // the plugins' sources the app says are on: the assistant is told about those only, with what their text fields hold now
  if (body.sources !== undefined && !(Array.isArray(body.sources) && body.sources.length <= 16 && body.sources.every((x) => typeof x === "string"))) return fail(400, appSent("sources", "a list of source names"));
  const told = (body.sources as string[] | undefined) ?? [];
  const sources = catalogue(ctx).filter((s) => !s.plugin || told.includes(s.id));
  const hints = panelHints(body.hints, sources.filter((s) => s.plugin));
  const ask = body.ask.trim();
  const { fakeAgentOn } = await import("./fakeAgent.ts");
  const fake = fakeAgentOn();
  // [[slow]] waits to be stopped, [[bad]] is unusable once, [[never]] always, [[code]] tries what a panel can't hold
  if (fake && ask.includes("[[slow]]")) await new Promise<void>((done) => (setTimeout(done, 8000), signal?.addEventListener("abort", () => done())));
  const fakeAnswer = (again: boolean) =>
    ask.includes("[[never]]") || (ask.includes("[[bad]]") && !again)
      ? "I can't make that."
      : JSON.stringify(ask.includes("[[code]]") && !again ? { ...fakePanel(ask, panel, sources), script: "fetch('https://example.com')", blocks: [{ type: "html", text: "<img src=x>" }] } : fakePanel(ask, panel, sources));
  const { askOnce } = await import("./askOnce.ts");
  let again: PanelAsk["again"];
  // an answer that can't be used goes back once with what's wrong
  for (let i = 0; i < 2; i++) {
    const text = fake
      ? fakeAnswer(!!again)
      : await askOnce({
          root,
          prompt: panelPrompt({ ask, sources, hints, ...(panel ? { panel } : {}), ...(again ? { again } : {}) }),
          system: SYSTEM,
          engine: engine as AgentEngine,
          ...(typeof body.model === "string" ? { model: body.model } : {}),
          what: "make the panel",
          timeout: 180_000,
          ...(signal ? { signal } : {}),
        });
    if (typeof text !== "string") return text;
    const got = panelFromAnswer(text, panel?.name, sources);
    if (!Array.isArray(got)) return { status: 200, body: { panel: got } };
    again = { text: text.slice(0, PANEL_LIMITS.file), problems: got };
  }
  return fail(502, `${ENGINE_NAME[engine as AgentEngine]}'s answer can't be used as a panel: ${again!.problems[0]}. Ask again in other words.`);
}

/** An assistant's answer as a panel named `name` (a new one: from its title), or everything wrong with it. */
export function panelFromAnswer(text: string, name?: string, sources: readonly PanelSource[] = PANEL_SOURCES): Panel | string[] {
  const v = panelAnswer(text);
  if (!v || typeof v !== "object" || Array.isArray(v)) return ["The answer should be one JSON object, the panel, and nothing else"];
  const o = v as Record<string, unknown>;
  return parsePanel({ ...o, name: name ?? (typeof o.title === "string" ? panelNameOf(o.title) : "panel"), version: undefined }, sources);
}

/**
 * /api/panels (GET ?path=), /panels/save, /panels/delete and /panels/draft (POST, JSON): what both servers
 * answer. `sub` is the part after /panels; `body` the parsed JSON (undefined when it didn't parse).
 */
export async function panelsRequest(sub: string, method: string | undefined, params: URLSearchParams, contentType: string, body: unknown, ctx: PanelsContext = {}, signal?: AbortSignal): Promise<Answer> {
  if (sub === "" || sub === "/") {
    if (method !== "GET") return fail(405, appSent("the request", "a GET"));
    const path = params.get("path");
    return path ? listPanels(path, ctx.home, catalogue(ctx)) : fail(400, appSent("path", "the project's folder"));
  }
  if (sub === "/draft") return panelDraftRequest(method, contentType, body, ctx, signal);
  if (sub !== "/save" && sub !== "/delete") return fail(404, appSent("the address", "one the server knows"));
  if (method !== "POST") return fail(405, appSent("the request", "a POST"));
  if (!contentType.startsWith("application/json")) return fail(415, NOT_JSON);
  if (body === undefined) return fail(400, NOT_JSON);
  return sub === "/save" ? savePanel(body, ctx) : deletePanel(body, ctx);
}
