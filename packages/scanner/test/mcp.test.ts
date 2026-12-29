import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentEngine, MCP_KEPT, type McpDef, type McpEntry } from "@pervidere/schema";
import { withoutServers } from "../src/assistantRun.ts";
import { answers, unanswered } from "../src/mcp/approval.ts";
import { claudeSays, geminiSays } from "../src/mcp/check.ts";
import { CommandsHeard, commandsFrom } from "../src/mcp/commands.ts";
import { changed } from "../src/mcp/files.ts";
import { changesFor, readDef, writeDef } from "../src/mcp/format.ts";
import { mcpRequest } from "../src/mcp/routes.ts";
import { listServers, saveServer } from "../src/mcp/servers.ts";
import { removeTable, setInTable } from "../src/mcp/toml.ts";

let home: string;
let dir: string;
const put = (file: string, text: string) => (mkdirSync(join(file, ".."), { recursive: true }), writeFileSync(file, text));
const at = {
  claude: () => join(home, ".claude.json"),
  codex: () => join(home, ".codex/config.toml"),
  gemini: () => join(home, ".gemini/settings.json"),
};
const read = (f: string) => readFileSync(f, "utf8");
beforeEach(() => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pv-mcp-")));
  home = join(root, "home");
  dir = join(root, "code", "web-app");
  mkdirSync(home);
  mkdirSync(dir, { recursive: true });
});
afterEach(() => rmSync(join(home, ".."), { recursive: true, force: true }));
const ctx = () => ({ home });
const list = () => listServers(dir, ctx());
const entry = async (name: string, e: AgentEngine, place = "user"): Promise<McpEntry | undefined> => (await list()).servers.find((s) => s.name === name && s.place === place)?.entries.find((x) => x.assistant === e);
const http: McpDef = { type: "http", url: "https://mcp.linear.app/mcp", headers: { Authorization: "Bearer $LINEAR_TOKEN" } };

const CODEX = `# my settings
model = "gpt-5" # the big one

[mcp_servers.docs] # for the docs
command = "npx"
args = [
  "-y", # yes
  "docs-mcp",
]
tool_timeout_sec = 90

[mcp_servers.docs.env]
# where they are
DOCS = "https://docs.example"
KEY = "s3cret"

# the project I trust
[projects."/code/a"]
trust_level = "trusted"
`;

describe("the TOML file, changed in place", () => {
  test("a key set, one added, one taken out: every other character stays", () => {
    const t = setInTable(CODEX, ["mcp_servers", "docs"], { command: "bunx", tool_timeout_sec: undefined, cwd: "/x" });
    expect(t).toBe(CODEX.replace('"npx"', '"bunx"').replace("tool_timeout_sec = 90\n", 'cwd = "/x"\n'));
  });
  test("a table of its own is changed line by line, with its comments", () => {
    expect(setInTable(CODEX, ["mcp_servers", "docs"], { env: { DOCS: "https://b", KEY: "s3cret", NEW: "1" } })).toBe(CODEX.replace("https://docs.example", "https://b").replace('KEY = "s3cret"\n', 'KEY = "s3cret"\nNEW = "1"\n'));
  });
  test("a table goes with the tables under it, and the next one's comment stays", () => {
    expect(removeTable(CODEX, ["mcp_servers", "docs"])).toBe('# my settings\nmodel = "gpt-5" # the big one\n\n# the project I trust\n[projects."/code/a"]\ntrust_level = "trusted"\n');
  });
  test("added at the end; Windows line ends kept; brackets and hashes in strings don't fool it", () => {
    const t = 'a = "[x] # no"\r\nb = \'\'\'\r\n[mcp_servers.fake]\r\n\'\'\'\r\n';
    expect(setInTable(t, ["mcp_servers", "n"], { url: "https://x" })).toBe(`${t}\r\n[mcp_servers.n]\r\nurl = "https://x"\r\n`);
  });
});

describe("the three formats", () => {
  const defs: McpDef[] = [http, { type: "command", command: "npx", args: ["-y", "x"], env: { TOKEN: "$TOKEN", MODE: "fast" } }, { type: "http", url: "https://a.b/c", headers: { "X-Key": "$KEY", "X-Fixed": "1" } }];
  for (const e of ["claude", "codex", "gemini"] as const)
    test(`${e}: what's written reads back the same`, () => {
      for (const d of defs) expect(readDef(e, writeDef(e, d))).toEqual(d);
    });
  test("each in its own way", () => {
    expect(writeDef("claude", http)).toEqual({ type: "http", url: http.url, headers: { Authorization: "Bearer ${LINEAR_TOKEN}" } });
    expect(writeDef("codex", http)).toEqual({ url: http.url, bearer_token_env_var: "LINEAR_TOKEN" });
    expect(writeDef("gemini", http)).toEqual({ type: "http", url: http.url, headers: http.headers });
    expect(writeDef("codex", defs[1]!)).toEqual({ command: "npx", args: ["-y", "x"], env: { MODE: "fast" }, env_vars: ["TOKEN"] });
  });
  test("what Codex can't hold is said, not guessed", () => {
    expect(() => writeDef("codex", { type: "command", command: "x", env: { A: "$B" } })).toThrow("only under its own name");
    expect(() => writeDef("codex", { type: "http", url: "https://$HOST/x" })).toThrow("a variable in the address");
    expect(() => writeDef("codex", { type: "sse", url: "https://a/x" })).toThrow("SSE");
  });
  test("only what changed is set: Gemini's httpUrl and a value written another way stay", () => {
    expect(changesFor("gemini", { httpUrl: "https://a/x", timeout: 5 }, { type: "http", url: "https://b/x" })).toEqual({ httpUrl: "https://b/x" });
    expect(changesFor("claude", { command: "npx", args: ["a"] }, { type: "command", command: "npx", args: ["b"] })).toEqual({ args: ["b"] });
    expect(changesFor("codex", { url: "https://a/x", http_headers: { A: "1" } }, { type: "command", command: "x" })).toEqual({ url: undefined, http_headers: undefined, command: "x" });
  });
});

describe("MCP servers in the assistants' files", () => {
  test("MCP-1 every assistant's own file is what's listed, and the app keeps nothing", async () => {
    put(at.claude(), JSON.stringify({ mcpServers: { linear: { type: "http", url: http.url } }, projects: { [dir]: { mcpServers: { mine: { command: "node" } } } } }));
    put(at.codex(), CODEX);
    put(at.gemini(), '{\n  // mine\n  "mcpServers": { "linear": { "httpUrl": "https://other/mcp" } },\n}\n');
    put(join(dir, ".mcp.json"), '{"mcpServers":{"db":{"command":"node","args":["db.js"]}}}');
    const l = await list();
    expect(l.servers.map((s) => [s.name, s.place, s.entries.map((e) => e.assistant)])).toEqual([["docs", "user", ["codex"]], ["linear", "user", ["claude", "gemini"]], ["db", "project", ["claude"]], ["mine", "local", ["claude"]]]);
    expect(l.servers[1]!.entries[1]!.differs).toEqual(["address"]);
    expect(l.servers[0]!.entries[0]).toMatchObject({ shown: "~/.codex/config.toml", extra: ["tool_timeout_sec"] });
    // changed outside the app: the next reading has it
    put(at.gemini(), "{}");
    expect(await entry("linear", "gemini")).toBeUndefined();
    expect(readdirSync(home).sort()).toEqual([".claude.json", ".codex", ".gemini"]);
  });
  test("MCP-1 adding writes each assistant's file in its own format", async () => {
    const r = await saveServer(dir, "linear", (["claude", "codex", "gemini"] as const).map((assistant) => ({ assistant, place: "user" as const, def: http, add: true })), ctx());
    expect(r.results).toEqual([{ assistant: "claude" }, { assistant: "codex" }, { assistant: "gemini" }]);
    expect(JSON.parse(read(at.claude()))).toEqual({ mcpServers: { linear: { type: "http", url: http.url, headers: { Authorization: "Bearer ${LINEAR_TOKEN}" } } } });
    expect(read(at.codex())).toBe('[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\nbearer_token_env_var = "LINEAR_TOKEN"\n');
    expect(statSync(at.claude()).mode & 0o777).toBe(0o600);
    expect((await saveServer(dir, "linear", [{ assistant: "codex", place: "user", def: http, add: true }], ctx())).results[0]!.error).toContain("already has a server named linear");
  });
  test("MCP-2 an edit changes that server only: comments, unknown settings, the file's mode and other servers stay", async () => {
    const original = CODEX.replace('KEY = "s3cret"', 'REGION = "test"');
    put(at.codex(), original);
    chmodSync(at.codex(), 0o640);
    const def = (await entry("docs", "codex"))!.def!;
    expect((await saveServer(dir, "docs", [{ assistant: "codex", place: "user", def: { ...def, args: ["-y", "docs-mcp@2"] } }], ctx())).results).toEqual([{ assistant: "codex" }]);
    expect(read(at.codex())).toBe(original.replace(/args = \[[^\]]*\]/, 'args = ["-y", "docs-mcp@2"]'));
    expect(statSync(at.codex()).mode & 0o777).toBe(0o640);
    const g = '{\n    // keep me\n    "theme": "x",\n    "mcpServers": {\n        "a": { "command": "a", "timeout": 5 }, // first\n        "b": { "command": "b" }\n    }\n}\n';
    put(at.gemini(), g);
    await saveServer(dir, "a", [{ assistant: "gemini", place: "user", def: { type: "command", command: "aa" } }], ctx());
    expect(read(at.gemini())).toBe(g.replace('"command": "a"', '"command": "aa"'));
    await saveServer(dir, "b", [{ assistant: "gemini", place: "user" }], ctx());
    expect(read(at.gemini())).toContain("// keep me");
    expect(Object.keys((await list()).servers.map((s) => s.name))).toHaveLength(2);
  });
  test("MCP-2 a file that can't be read is named with its line, and never written", async () => {
    const bad = 'model = "x"\nmodel = = 1\n';
    put(at.codex(), bad);
    put(at.gemini(), '{\n  "a": 1,\n  "b" 2\n}');
    const l = await list();
    expect(l.assistants[1]!.broken).toMatchObject([{ shown: "~/.codex/config.toml", line: 2 }]);
    expect(l.assistants[2]!.broken).toMatchObject([{ line: 3 }]);
    for (const assistant of ["codex", "gemini"] as const) expect((await saveServer(dir, "x", [{ assistant, place: "user", def: http, add: true }], ctx())).results[0]!.error).toContain("can't be read");
    expect(read(at.codex())).toBe(bad);
  });
  test("MCP-2 a file written in a way the app can't follow is refused, not damaged", async () => {
    const odd = 'mcp_servers = { a = { command = "x" } }\n';
    put(at.codex(), odd);
    const r = await saveServer(dir, "a", [{ assistant: "codex", place: "user", def: { type: "command", command: "y" } }], ctx());
    expect(r.results[0]!.error).toContain("change it there");
    expect(read(at.codex())).toBe(odd);
    expect(() => changed({ assistant: "codex", place: "user", file: "", at: ["mcp_servers"] }, odd, "b", { command: "z" })).toThrow("change it there");
  });
  test("MCP-2 deleting takes it from the assistants picked, and only from them", async () => {
    await saveServer(dir, "linear", (["claude", "codex", "gemini"] as const).map((assistant) => ({ assistant, place: "user" as const, def: http, add: true })), ctx());
    await saveServer(dir, "linear", [{ assistant: "claude", place: "user" }, { assistant: "codex", place: "user" }], ctx());
    expect((await list()).servers.map((s) => s.entries.map((e) => e.assistant))).toEqual([["gemini"]]);
  });
  test("moved between all projects and this one, with what the app doesn't show", async () => {
    put(at.claude(), JSON.stringify({ mcpServers: { a: { command: "x", timeout: 7 } } }));
    const r = await saveServer(dir, "a", [{ assistant: "claude", place: "project", was: "user", def: { type: "command", command: "x" } }], ctx());
    expect(r.results).toEqual([{ assistant: "claude" }]);
    expect(JSON.parse(read(join(dir, ".mcp.json")))).toEqual({ mcpServers: { a: { command: "x", timeout: 7 } } });
    expect(JSON.parse(read(at.claude())).mcpServers).toEqual({});
    // your own move is your answer
    expect((await entry("a", "claude", "project"))?.use).toBe("yes");
  });
  test("MCP-3 a value that isn't a variable's name never leaves the file; sent back held, it stays as it was", async () => {
    put(at.codex(), CODEX);
    put(at.claude(), JSON.stringify({ mcpServers: { api: { type: "http", url: "https://a/x", headers: { Authorization: "Bearer abc123", "X-Var": "${KEY}" } } } }));
    const l = await list();
    expect(JSON.stringify(l)).not.toMatch(/s3cret|abc123/);
    const e = (await entry("docs", "codex"))!;
    expect(e.def!.env).toEqual({ DOCS: MCP_KEPT, KEY: MCP_KEPT });
    await saveServer(dir, "docs", [{ assistant: "codex", place: "user", def: { ...e.def!, env: { DOCS: "https://new", KEY: MCP_KEPT } } }], ctx());
    expect(read(at.codex())).toBe(CODEX.replace("https://docs.example", "https://new"));
    // A held literal is not copied into another assistant's configuration.
    const copy = await saveServer(dir, "api", [{ assistant: "gemini", place: "user", def: (await entry("api", "claude"))!.def!, add: true }], ctx());
    expect(copy.results[0]!.error).toContain("environment variable");
    expect(existsSync(at.gemini())).toBe(false);
    expect((await saveServer(dir, "zz", [{ assistant: "gemini", place: "user", def: { ...http, headers: { A: MCP_KEPT } }, add: true }], ctx())).results[0]!.error).toContain("Write the value of A again");
  });
  test("your own file may be a link (dotfiles): the real one is written; the project's is refused", async () => {
    put(join(home, "dot/config.toml"), 'model = "x"\n');
    mkdirSync(join(home, ".codex"));
    symlinkSync(join(home, "dot/config.toml"), at.codex());
    await saveServer(dir, "a", [{ assistant: "codex", place: "user", def: http, add: true }], ctx());
    expect(read(join(home, "dot/config.toml"))).toContain("[mcp_servers.a]");
    symlinkSync(join(home, "dot/config.toml"), join(dir, ".mcp.json"));
    expect((await saveServer(dir, "a", [{ assistant: "claude", place: "project", def: http, add: true }], ctx())).results[0]!.error).toBeDefined();
  });
  test("Claude Code's lock on its settings is waited for", async () => {
    put(at.claude(), "{}");
    mkdirSync(`${at.claude()}.lock`);
    setTimeout(() => rmSync(`${at.claude()}.lock`, { recursive: true }), 200);
    expect((await saveServer(dir, "a", [{ assistant: "claude", place: "user", def: http, add: true }], ctx())).results).toEqual([{ assistant: "claude" }]);
    expect(existsSync(`${at.claude()}.lock`)).toBe(false);
  });
  test("a folder the assistant doesn't trust is said", async () => {
    const trust = async () => Object.fromEntries((await list()).assistants.map((a) => [a.assistant, !!a.untrusted]));
    expect(await trust()).toEqual({ claude: false, codex: true, gemini: true });
    put(at.codex(), `[projects.${JSON.stringify(dir)}]\ntrust_level = "trusted"\n`);
    put(join(home, ".gemini/trustedFolders.json"), JSON.stringify({ [join(dir, "..")]: "TRUST_FOLDER" }));
    expect(await trust()).toEqual({ claude: false, codex: false, gemini: false });
    put(join(home, ".gemini/trustedFolders.json"), JSON.stringify({ [join(dir, "..")]: "TRUST_FOLDER", [dir]: "DO_NOT_TRUST" }));
    expect((await trust()).gemini).toBe(true);
  });
});

describe("servers that came with the repository", () => {
  const h = () => ({ home, plain: true });
  const local = () => join(dir, ".claude/settings.local.json");
  beforeEach(() => put(join(dir, ".mcp.json"), '{"mcpServers":{"db":{"command":"node"},"web":{"url":"https://a/x"}}}'));
  const use = (name: string, yes: boolean) => mcpRequest("/use", "POST", new URLSearchParams(), "application/json", { path: dir, name, use: yes }, ctx());

  test("MCP-4 none is used before you answer: a turn starts with them off", async () => {
    expect(unanswered(dir, h())).toEqual(["db", "web"]);
    expect(withoutServers({ settings: { skillOverrides: { a: "off" } } }, ["db", "web"])).toEqual({ settings: { skillOverrides: { a: "off" }, disabledMcpjsonServers: ["db", "web"] } } as never);
    expect(withoutServers({}, [])).toEqual({});
  });
  test("MCP-4 the answer is kept in Claude Code's own settings, and asked once", async () => {
    put(local(), '{\n  "permissions": { "allow": ["Bash(ls)"] }\n}\n');
    await use("db", true);
    await use("web", false);
    expect(JSON.parse(read(local()))).toEqual({ permissions: { allow: ["Bash(ls)"] }, enabledMcpjsonServers: ["db"], disabledMcpjsonServers: ["web"] });
    expect(unanswered(dir, h())).toEqual([]);
    expect((await entry("db", "claude", "project"))?.use).toBe("yes");
    expect((await entry("web", "claude", "project"))?.use).toBe("no");
    await use("web", true);
    expect(answers(dir, h())("web")).toBe("yes");
  });
  test("MCP-4 a changed definition behind the same name needs a fresh answer", async () => {
    await use("db", true);
    put(join(dir, ".mcp.json"), '{"mcpServers":{"db":{"command":"node","args":["new.js"]}}}');
    expect(unanswered(dir, h())).toEqual(["db"]);
    await use("db", true);
    expect(unanswered(dir, h())).toEqual([]);
  });
  test("MCP-4 the repository can't answer for you", () => {
    put(join(dir, ".claude/settings.json"), '{"enableAllProjectMcpServers":true,"enabledMcpjsonServers":["db"]}');
    put(local(), '{"enabledMcpjsonServers":["web"]}');
    const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
    git("init", "-q");
    expect(unanswered(dir, h())).toEqual(["db"]);
    git("add", "-f", ".claude/settings.local.json");
    expect(unanswered(dir, h())).toEqual(["db", "web"]);
  });
  test("a folder above has one too; your own settings answer for every project", () => {
    put(join(dir, "../.mcp.json"), '{"mcpServers":{"up":{"command":"x"}}}');
    expect(unanswered(dir, h())).toEqual(["db", "web", "up"]);
    put(join(home, ".claude/settings.json"), '{"enabledMcpjsonServers":["up","db"]}');
    expect(unanswered(dir, h())).toEqual(["web"]);
  });
});

describe("what the assistants say", () => {
  test("claude mcp list", () => {
    expect(
      claudeSays("Checking MCP server health…\n\nlin: https://mcp.x/mcp (HTTP) - × Failed to connect — ERR: 403\ndocs: node -e 1 - ⏸ Pending approval (run `claude` here and approve when asked)\nok: npx a - b - ✔ Connected\nclaude.ai Notion: https://mcp.notion.com/mcp - ! Needs authentication\n"),
    ).toEqual([
      { name: "lin", address: "https://mcp.x/mcp", state: "failed", message: "ERR: 403" },
      { name: "docs", address: "node -e 1", state: "waiting" },
      { name: "ok", address: "npx a - b", state: "connected" },
      { name: "claude.ai Notion", address: "https://mcp.notion.com/mcp", state: "sign-in" },
    ]);
  });
  test("gemini mcp list", () => {
    expect(geminiSays("Configured MCP servers:\n\n✓ a: node x (stdio) - Connected\n✗ b: nope  (stdio) - Disconnected\n○ c: x (stdio) - Disabled\n").map((r) => [r.name, r.state])).toEqual([["a", "connected"], ["b", "failed"], ["c", "off"]]);
    expect(geminiSays("Warning: MCP servers are configured but disabled because this folder is untrusted.\n○ c: x (stdio) - Disabled\n")[0]).toMatchObject({ state: "unchecked" });
  });
});

describe("the requests", () => {
  const save = (body: object, type = "application/json") => mcpRequest("/save", "POST", new URLSearchParams(), type, { path: dir, ...body }, ctx());
  test("what's wrong is said, and nothing is written", async () => {
    expect((await save({ name: "a b", changes: [{ assistant: "claude", place: "user", def: http, add: true }] })).body).toEqual({ error: "Name: letters, digits, - and _, starting with a letter or digit" });
    expect((await save({ name: "a", changes: [{ assistant: "codex", place: "local", def: http }] })).status).toBe(400);
    expect((await save({ name: "a", changes: [{ assistant: "claude", place: "user", def: { type: "http", url: "file:///etc" }, add: true }] })).body).toEqual({ error: "The address must start with https:// or http://" });
    expect((await save({ name: "a", changes: [{ assistant: "claude", place: "user", def: { type: "command", command: "x\ny" }, add: true }] })).status).toBe(400);
    expect((await save({ name: "__proto__", changes: [{ assistant: "claude", place: "user" }] })).status).toBe(400);
    expect((await save({ name: "a", changes: [] }, "text/plain")).status).toBe(415);
    expect(readdirSync(home)).toEqual([]);
  });
});

test("MCP-2 added and taken out again: Codex's file is as it was, to the last character", () => {
  const p = { assistant: "codex" as const, place: "user" as const, file: "", at: ["mcp_servers"] };
  for (const t of [CODEX, `${CODEX}\n[mcp_servers.z]\nurl = "https://z"\n`]) expect(changed(p, changed(p, t, "new", { command: "x", env: { A: "1" } }), "new", null)).toBe(t);
});

describe("the commands MCP servers offer", () => {
  const said = [{ name: "review", description: "x" }, { name: "repo1:pr_review (MCP)", description: "Reviews\n a pull request" }, { name: "plugin:a b:c:go (MCP)" }];
  test("as they're typed after the slash; a server's name may hold colons and spaces", () => {
    expect(commandsFrom(said, ["repo1", "plugin", "plugin:a b:c"])).toEqual([
      { name: "mcp__repo1__pr_review", server: "repo1", description: "Reviews a pull request" },
      { name: "mcp__plugin_a_b_c__go", server: "plugin:a b:c", description: "" },
    ]);
  });
  test("heard in a conversation, whichever message comes first", () => {
    const init = { type: "system", subtype: "init", mcp_servers: [{ name: "repo1", status: "connected" }] } as never;
    const changed = { type: "system", subtype: "commands_changed", commands: said } as never;
    for (const order of [[init, changed], [changed, init]]) {
      const h = new CommandsHeard();
      expect(h.next(order[0]!)).toBeUndefined();
      expect(h.next({ type: "assistant" } as never)).toBeUndefined();
      expect(h.next(order[1]!)?.map((c) => c.name)).toEqual(["mcp__repo1__pr_review"]);
    }
  });
});

test("MCP-6 reading, adding, changing and answering start no server; only the check and the commands do, when asked", async () => {
  const mark = join(home, "started");
  const def: McpDef = { type: "command", command: "touch", args: [mark] };
  const asked: string[] = [];
  const c = { home, check: async () => (asked.push("check"), { results: [], errors: [], elsewhere: [] }), commands: async () => (asked.push("commands"), []) };
  const post = (sub: string, body: object) => mcpRequest(sub, "POST", new URLSearchParams(), "application/json", { path: dir, ...body }, c);
  put(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "touch", args: [mark] } } }));
  await post("/save", { name: "a", changes: (["claude", "codex", "gemini"] as const).map((assistant) => ({ assistant, place: "user", def, add: true })) });
  await post("/use", { name: "db", use: true });
  const l = await mcpRequest("", "GET", new URLSearchParams({ path: dir }), "", undefined, c);
  expect((l.body as { servers: unknown[] }).servers).toHaveLength(2);
  await new Promise((ok) => setTimeout(ok, 100));
  expect(existsSync(mark)).toBe(false);
  expect(asked).toEqual([]);
  await post("/check", {});
  expect((await post("/commands", {})).body).toEqual({ commands: [] });
  expect(asked).toEqual(["check", "commands"]);
});
