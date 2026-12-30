import { youGave } from "@pervidere/schema/say";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentFromText, BUILTIN_AGENTS, copyEntry, FILE_MAX, LIST_MAX, libraryRequest, parseFrontmatter, readLibrary, removeEntry, saveEntry, VERDICT_PROTOCOL, writeFrontmatter, yamlScalar } from "../src/agentLibrary.ts";

let root: string;
let home: string;
let n = 0;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "pv-library-")));
  home = join(root, "home");
  mkdirSync(home);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A fresh project folder. */
const project = () => {
  const p = join(root, `p${++n}`);
  mkdirSync(p);
  return p;
};
const agent = (path: string, extra: Record<string, unknown> = {}) => ({ path, kind: "agent", create: true, name: "doc-writer", description: "Writes docs", prompt: "Write the docs.", ...extra });
const ctx = () => ({ home });

describe("frontmatter", () => {
  const file = [
    "---",
    "name: my-agent",
    "description: Old text",
    "# a comment",
    "tools:",
    "  - Read",
    "  - Grep",
    "hooks:",
    "  PreToolUse:",
    "    - matcher: Bash",
    "model: sonnet",
    "---",
    "",
    "The prompt.",
    "",
  ].join("\n");

  test("reads scalars, unquotes, sees lists and blocks", () => {
    const fm = parseFrontmatter(file);
    expect(fm.data).toEqual({ name: "my-agent", description: "Old text", model: "sonnet" });
    expect(fm.complex).toEqual({ tools: ["Read", "Grep"], hooks: undefined });
    expect(parseFrontmatter('---\ndescription: "Fix: things"\nother: \'it\'\'s\'\n---\nx').data).toEqual({ description: "Fix: things", other: "it's" });
    expect(parseFrontmatter("no frontmatter").has).toBe(false);
  });

  test("F4.7: a hooks block and list-form tools round-trip byte for byte, only the description line changes; tools is locked", () => {
    const a = agentFromText(file, "x", "project");
    expect(a.locked).toEqual(["tools"]);
    expect(a.tools).toEqual(["Read", "Grep"]);
    const out = writeFrontmatter(file, { name: "my-agent", description: "New text", model: "sonnet", tools: "Bash" }, a.locked, a.prompt);
    expect(out).toBe(file.replace("description: Old text", "description: New text"));
  });

  test("YAML safety: risky descriptions are quoted, and read back the same", () => {
    for (const d of ["Fix: things", "#tag", "*bold*", "- dash", "[x]", "'q'", "true", "123", "a #b", "ends:"]) {
      expect(yamlScalar(d)).toBe(JSON.stringify(d));
      const out = writeFrontmatter("---\n---\n", { description: d }, [], "p");
      expect(parseFrontmatter(out).data.description).toBe(d);
    }
    expect(yamlScalar("Plain words, fine")).toBe("Plain words, fine");
  });

  test("a model the form can't offer is locked and kept", () => {
    const text = "---\nname: a\nmodel: claude-sonnet-4-5[1m]\n---\nP\n";
    const a = agentFromText(text, "a", "project");
    expect(a.locked).toEqual(["model"]);
    expect(writeFrontmatter(text, { model: "" }, a.locked, "P")).toBe(text);
    expect(agentFromText("---\nmodel: inherit\n---\n", "a", "project").locked).toEqual(["model"]);
    expect(agentFromText("---\nmodel: opus\n---\n", "a", "project").locked).toBeUndefined();
  });
});

describe("readLibrary", () => {
  test("built-ins, project and user agents and skills", () => {
    const p = project();
    mkdirSync(join(p, ".claude", "agents"), { recursive: true });
    writeFileSync(join(p, ".claude", "agents", "mine.md"), "---\nname: mine\ndescription: Mine\ntools: Read, Grep\n---\nDo it.\n");
    mkdirSync(join(p, ".claude", "skills", "greet"), { recursive: true });
    writeFileSync(join(p, ".claude", "skills", "greet", "SKILL.md"), "---\nname: greet\ndescription: Says hi\n---\nSay hi.\n");
    const lib = readLibrary(p, home);
    expect(lib.agents.filter((a) => a.source === "builtin").map((a) => a.name)).toEqual(BUILTIN_AGENTS.map((a) => a.name));
    expect(lib.agents.find((a) => a.name === "mine")).toMatchObject({ source: "project", tools: ["Read", "Grep"], prompt: "Do it." });
    expect(lib.skills.filter((s) => s.source !== "builtin")).toEqual([{ name: "greet", description: "Says hi", source: "project", file: join(p, ".claude", "skills", "greet", "SKILL.md"), body: "Say hi.", id: "greet" }]);
  });

  test("names Claude Code can't be asked for are flagged invalid; the file or folder is the entry's id", () => {
    const p = project();
    mkdirSync(join(p, ".claude", "agents"), { recursive: true });
    writeFileSync(join(p, ".claude", "agents", "My Agent.md"), "---\ndescription: Spaced\n---\nX\n");
    writeFileSync(join(p, ".claude", "agents", "foo.md"), "---\nname: bar\ndescription: Renamed\n---\nX\n");
    mkdirSync(join(p, ".claude", "skills", "MySkill"), { recursive: true });
    writeFileSync(join(p, ".claude", "skills", "MySkill", "SKILL.md"), "---\ndescription: No name\n---\nX\n");
    mkdirSync(join(p, ".claude", "skills", "folder"), { recursive: true });
    writeFileSync(join(p, ".claude", "skills", "folder", "SKILL.md"), "---\nname: other\n---\nX\n");
    const lib = readLibrary(p, home);
    expect(lib.agents.find((a) => a.id === "My Agent")).toMatchObject({ name: "My Agent", invalid: expect.any(String) });
    expect(lib.agents.find((a) => a.id === "foo")).toMatchObject({ name: "bar" });
    expect(lib.agents.find((a) => a.id === "foo")?.invalid).toBeUndefined();
    expect(lib.skills.find((s) => s.id === "MySkill")).toMatchObject({ name: "MySkill", invalid: expect.any(String) });
    expect(lib.skills.find((s) => s.id === "folder")).toMatchObject({ name: "other" });
    // what is listed valid is what a turn accepts
    const { parseAgentRequest } = require("../src/agent.ts") as typeof import("../src/agent.ts");
    for (const a of lib.agents) expect("error" in parseAgentRequest({ path: p, prompt: "x", agent: a.name })).toBe(!!a.invalid);
    for (const k of lib.skills) expect("error" in parseAgentRequest({ path: p, prompt: "x", skillsOff: [k.name] })).toBe(!!k.invalid);
  });

  test("F3.5: a project reviewer.md replaces the built-in reviewer", () => {
    const p = project();
    mkdirSync(join(p, ".claude", "agents"), { recursive: true });
    writeFileSync(join(p, ".claude", "agents", "reviewer.md"), "---\nname: reviewer\ndescription: Ours\n---\nReview.\n");
    const reviewers = readLibrary(p, home).agents.filter((a) => a.name === "reviewer");
    expect(reviewers).toHaveLength(1);
    expect(reviewers[0]!.source).toBe("project");
  });

  test("caps: 200 per kind and source, files over 256 KB skipped, both flagged", () => {
    const p = project();
    const dir = join(p, ".claude", "agents");
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < LIST_MAX + 5; i++) writeFileSync(join(dir, `a${String(i).padStart(3, "0")}.md`), "---\ndescription: x\n---\n");
    const lib = readLibrary(p, home);
    expect(lib.agents.filter((a) => a.source === "project")).toHaveLength(LIST_MAX);
    expect(lib.truncated).toBe(true);
    const q = project();
    mkdirSync(join(q, ".claude", "agents"), { recursive: true });
    writeFileSync(join(q, ".claude", "agents", "big.md"), "x".repeat(FILE_MAX + 1));
    const big = readLibrary(q, home);
    expect(big.agents.some((a) => a.name === "big")).toBe(false);
    expect(big.truncated).toBe(true);
  });
});

describe("write rules", () => {
  test("1: JSON only (415); GET lists, other methods 405", () => {
    const p = project();
    expect(libraryRequest("/save", "POST", new URLSearchParams(), "text/plain", agent(p), ctx()).status).toBe(415);
    expect(libraryRequest("/save", "GET", new URLSearchParams(), "application/json", agent(p), ctx()).status).toBe(405);
    expect(libraryRequest("/save", "POST", new URLSearchParams(), "application/json", undefined, ctx()).status).toBe(400);
    const list = libraryRequest("", "GET", new URLSearchParams({ path: p }), "", undefined, ctx());
    expect(list.status).toBe(200);
    expect((list.body as { agents: unknown[] }).agents.length).toBe(BUILTIN_AGENTS.length);
  });

  test("2: kind and name checked before any path; single-line fields; charset on model and tools", () => {
    const p = project();
    expect(saveEntry(agent(p, { name: "../x" }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { name: "Bad" }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { kind: "plugin" }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { description: "a\nmodel: opus" }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { model: "opus\r" }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { model: "*alias" }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { tools: ["Read", "x\ny"] }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { tools: ["&anchor"] }), ctx()).status).toBe(400);
    expect(existsSync(join(p, ".claude"))).toBe(false);
  });

  test("2: each refusal names what's wrong (a missing description, a prompt too long)", () => {
    const p = project();
    const err = (extra: Record<string, unknown>) => (saveEntry(agent(p, extra), ctx()).body as { error: string }).error;
    expect(err({ description: undefined })).toBe("description is required");
    expect(err({ description: "a\nb" })).toBe(youGave("The description", "one line"));
    expect(err({ description: "x".repeat(1001) })).toBe(youGave("The description", "up to 1000 characters"));
    expect(err({ prompt: undefined })).toBe("prompt is required");
    expect(err({ prompt: "x".repeat(FILE_MAX + 1) })).toBe(youGave("The instructions", "up to 256 KB"));
    expect(existsSync(join(p, ".claude"))).toBe(false);
  });

  test("3: the project must be a folder", () => {
    const f = join(root, "a-file");
    writeFileSync(f, "x");
    expect(saveEntry(agent(f), ctx()).status).toBe(400);
    expect(saveEntry(agent(join(root, "missing")), ctx()).status).toBe(400);
  });

  test("4: links on the way are refused", () => {
    const p = project();
    const elsewhere = join(root, `elsewhere${n}`);
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(p, ".claude"));
    expect(saveEntry(agent(p), ctx()).status).toBe(400);
    expect(readdirSync(elsewhere)).toEqual([]);
    const q = project();
    mkdirSync(join(q, ".claude", "agents"), { recursive: true });
    symlinkSync(join(elsewhere, "target.md"), join(q, ".claude", "agents", "doc-writer.md"));
    expect(saveEntry(agent(q), ctx()).status).toBe(400);
    expect(saveEntry(agent(q, { create: false }), ctx()).status).toBe(400);
    expect(existsSync(join(elsewhere, "target.md"))).toBe(false);
    const s = project();
    mkdirSync(join(s, ".claude", "skills"), { recursive: true });
    symlinkSync(elsewhere, join(s, ".claude", "skills", "greet"));
    expect(saveEntry({ ...agent(s), kind: "skill", name: "greet" }, ctx()).status).toBe(400);
  });

  test("5 + 6: create writes the file through a temp (none left), 409 when it exists; edit 404 when missing", () => {
    const p = project();
    const r = saveEntry(agent(p, { model: "sonnet", tools: ["Read", "Grep"] }), ctx());
    expect(r).toEqual({ status: 200, body: { ok: true, file: join(p, ".claude", "agents", "doc-writer.md") } });
    const file = join(p, ".claude", "agents", "doc-writer.md");
    const text = readFileSync(file, "utf8");
    expect(text).toBe("---\nname: doc-writer\ndescription: Writes docs\nmodel: sonnet\ntools: Read, Grep\n---\n\nWrite the docs.\n");
    expect(readdirSync(join(p, ".claude", "agents"))).toEqual(["doc-writer.md"]);
    expect(saveEntry(agent(p, { description: "Other" }), ctx())).toEqual({ status: 409, body: { error: "already exists" } });
    expect(readFileSync(file, "utf8")).toBe(text);
    const edited = saveEntry(agent(p, { create: false, description: "Better docs" }), ctx());
    expect(edited.status).toBe(200);
    expect(readFileSync(file, "utf8")).toContain("description: Better docs\n");
    expect(saveEntry(agent(p, { create: false, name: "ghost" }), ctx()).status).toBe(404);
    expect(existsSync(join(p, ".claude", "agents", "ghost.md"))).toBe(false);
  });

  test("an edit keeps what the form doesn't know", () => {
    const p = project();
    mkdirSync(join(p, ".claude", "agents"), { recursive: true });
    const file = join(p, ".claude", "agents", "doc-writer.md");
    writeFileSync(file, "---\nname: doc-writer\ndescription: Old\ntools:\n  - Read\ncolor: blue\n---\nPrompt\n");
    expect(saveEntry(agent(p, { create: false, description: "New", tools: ["Bash"], prompt: "Prompt" }), ctx()).status).toBe(200);
    expect(readFileSync(file, "utf8")).toBe("---\nname: doc-writer\ndescription: New\ntools:\n  - Read\ncolor: blue\n---\nPrompt\n");
  });

  test("edit and delete address the file or folder (id), not the frontmatter name", () => {
    const p = project();
    mkdirSync(join(p, ".claude", "agents"), { recursive: true });
    const foo = join(p, ".claude", "agents", "foo.md");
    writeFileSync(foo, "---\nname: bar\ndescription: Old\n---\nX\n");
    expect(saveEntry(agent(p, { create: false, name: "bar", id: "foo", description: "New", prompt: "X" }), ctx()).status).toBe(200);
    expect(readFileSync(foo, "utf8")).toBe("---\nname: bar\ndescription: New\n---\nX\n");
    expect(existsSync(join(p, ".claude", "agents", "bar.md"))).toBe(false);
    // a spaced file name, as listed
    const spaced = join(p, ".claude", "agents", "My Agent.md");
    writeFileSync(spaced, "---\ndescription: Old\n---\nX\n");
    expect(saveEntry(agent(p, { create: false, name: "My Agent", id: "My Agent", description: "New", prompt: "X" }), ctx()).status).toBe(200);
    expect(readFileSync(spaced, "utf8")).toBe("---\ndescription: New\n---\nX\n");
    expect(removeEntry({ path: p, kind: "agent", id: "My Agent" }, ctx()).status).toBe(200);
    expect(existsSync(spaced)).toBe(false);
    expect(removeEntry({ path: p, kind: "agent", name: "bar", id: "foo" }, ctx()).status).toBe(200);
    expect(existsSync(foo)).toBe(false);
    // a skill folder that differs from its name
    mkdirSync(join(p, ".claude", "skills", "folder"), { recursive: true });
    writeFileSync(join(p, ".claude", "skills", "folder", "SKILL.md"), "---\nname: other\n---\nX\n");
    expect(saveEntry({ ...agent(p), kind: "skill", create: false, name: "other", id: "folder", description: "D", prompt: "X" }, ctx()).status).toBe(200);
    expect(readFileSync(join(p, ".claude", "skills", "folder", "SKILL.md"), "utf8")).toBe("---\nname: other\ndescription: D\n---\nX\n");
    expect(removeEntry({ path: p, kind: "skill", id: "folder" }, ctx()).status).toBe(200);
    expect(existsSync(join(p, ".claude", "skills", "folder"))).toBe(false);
    // ids are one path segment
    for (const id of ["../x", "a/b", "..", ".hidden", ""]) {
      expect(removeEntry({ path: p, kind: "agent", id }, ctx()).status).toBe(400);
      expect(saveEntry(agent(p, { create: false, id }), ctx()).status).toBe(400);
    }
  });

  test("7: delete removes a regular file; a skill's folder only when empty", () => {
    const p = project();
    expect(saveEntry({ ...agent(p), kind: "skill", name: "greet", description: "Says hi", prompt: "Say hi." }, ctx()).status).toBe(200);
    expect(readFileSync(join(p, ".claude", "skills", "greet", "SKILL.md"), "utf8")).toBe("---\nname: greet\ndescription: Says hi\n---\n\nSay hi.\n");
    expect(removeEntry({ path: p, kind: "skill", name: "greet" }, ctx())).toEqual({ status: 200, body: { ok: true } });
    expect(existsSync(join(p, ".claude", "skills", "greet"))).toBe(false);
    expect(saveEntry({ ...agent(p), kind: "skill", name: "kept" }, ctx()).status).toBe(200);
    writeFileSync(join(p, ".claude", "skills", "kept", "notes.txt"), "mine");
    expect(removeEntry({ path: p, kind: "skill", name: "kept" }, ctx()).status).toBe(200);
    expect(existsSync(join(p, ".claude", "skills", "kept", "notes.txt"))).toBe(true);
    expect(saveEntry(agent(p), ctx()).status).toBe(200);
    expect(removeEntry({ path: p, kind: "agent", name: "doc-writer" }, ctx()).status).toBe(200);
    expect(existsSync(join(p, ".claude", "agents", "doc-writer.md"))).toBe(false);
    expect(removeEntry({ path: p, kind: "agent", name: "../x" }, ctx()).status).toBe(400);
    expect(removeEntry({ path: p, kind: "agent", name: "nothing" }, ctx()).status).toBe(404);
    // a folder where the file should be is refused, never removed
    mkdirSync(join(p, ".claude", "agents", "dir.md"));
    expect(removeEntry({ path: p, kind: "agent", name: "dir" }, ctx()).status).toBe(400);
    expect(lstatSync(join(p, ".claude", "agents", "dir.md")).isDirectory()).toBe(true);
  });

  test("8: 409 while a session runs; built-in agents are read-only (403)", () => {
    const p = project();
    expect(saveEntry(agent(p), { ...ctx(), running: p }).status).toBe(409);
    expect(removeEntry({ path: p, kind: "agent", name: "doc-writer" }, { ...ctx(), running: p }).status).toBe(409);
    expect(saveEntry(agent(p, { create: false, name: "reviewer" }), ctx()).status).toBe(403);
    expect(removeEntry({ path: p, kind: "agent", name: "reviewer" }, ctx()).status).toBe(403);
    // a project agent may take a built-in's name: it replaces it
    expect(saveEntry(agent(p, { name: "reviewer" }), ctx()).status).toBe(200);
  });

  test("scope: user entries are saved, edited and deleted in ~/.claude", () => {
    const p = project();
    const userAgent = join(home, ".claude", "agents", "doc-writer.md");
    expect(saveEntry(agent(p, { scope: "user" }), ctx()).status).toBe(200);
    expect(existsSync(userAgent)).toBe(true);
    expect(existsSync(join(p, ".claude", "agents", "doc-writer.md"))).toBe(false);
    expect(readLibrary(p, home).agents.find((a) => a.name === "doc-writer")?.source).toBe("user");
    expect(saveEntry(agent(p, { scope: "user", create: false, description: "Better docs" }), ctx()).status).toBe(200);
    expect(readFileSync(userAgent, "utf8")).toContain("description: Better docs");
    // a project edit doesn't reach the user's file
    expect(saveEntry(agent(p, { create: false }), ctx()).status).toBe(404);
    expect(removeEntry({ path: p, kind: "agent", name: "doc-writer", scope: "user" }, ctx()).status).toBe(200);
    expect(existsSync(userAgent)).toBe(false);
    expect(saveEntry({ path: p, kind: "skill", create: true, name: "notes", description: "d", prompt: "p", scope: "user" }, ctx()).status).toBe(200);
    expect(existsSync(join(home, ".claude", "skills", "notes", "SKILL.md"))).toBe(true);
    expect(removeEntry({ path: p, kind: "skill", name: "notes", scope: "user" }, ctx()).status).toBe(200);
    expect(existsSync(join(home, ".claude", "skills", "notes"))).toBe(false);
    expect(saveEntry(agent(p, { scope: "team" }), ctx()).status).toBe(400);
    rmSync(join(home, ".claude"), { recursive: true });
  });

  test("scope: moving keeps the lines the form doesn't edit, removes the old file, never overwrites (409)", () => {
    const p = project();
    mkdirSync(join(p, ".claude", "agents"), { recursive: true });
    const from = join(p, ".claude", "agents", "mover.md");
    writeFileSync(from, "---\nname: mover\ndescription: d\nhooks:\n  PreToolUse: []\ncolor: blue\n---\n\nPrompt\n");
    const move = (extra: Record<string, unknown> = {}) => saveEntry(agent(p, { create: false, id: "mover", name: "mover", scope: "user", from: "project", description: "moved", ...extra }), ctx());
    expect(move().status).toBe(200);
    const to = join(home, ".claude", "agents", "mover.md");
    expect(existsSync(from)).toBe(false);
    const text = readFileSync(to, "utf8");
    expect(text).toContain("color: blue");
    expect(text).toContain("PreToolUse");
    expect(text).toContain("description: moved");
    // back to the project, then again over an existing user file: refused, nothing lost
    expect(saveEntry(agent(p, { create: false, id: "mover", name: "mover", scope: "project", from: "user" }), ctx()).status).toBe(200);
    writeFileSync(to, "---\nname: mover\n---\nmine\n");
    expect(move().status).toBe(409);
    expect(existsSync(from)).toBe(true);
    expect(readFileSync(to, "utf8")).toContain("mine");
    // a skill whose folder holds more than SKILL.md isn't moved
    mkdirSync(join(p, ".claude", "skills", "kit"), { recursive: true });
    writeFileSync(join(p, ".claude", "skills", "kit", "SKILL.md"), "---\nname: kit\n---\nx\n");
    writeFileSync(join(p, ".claude", "skills", "kit", "run.sh"), "echo\n");
    expect(saveEntry({ path: p, kind: "skill", create: false, id: "kit", name: "kit", description: "", prompt: "x", scope: "user", from: "project" }, ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { create: true, from: "user" }), ctx()).status).toBe(400);
    rmSync(join(home, ".claude"), { recursive: true });
  });
});

describe("the built-in security and accessibility reviews", () => {
  const of = (name: string) => BUILTIN_AGENTS.find((a) => a.name === name)!;
  test("IDE-28 they only read, go through every point, and end with the verdict a flow reads", () => {
    for (const a of [of("security-reviewer"), of("accessibility-reviewer")]) {
      expect(a.tools).toEqual(["Read", "Grep", "Glob"]);
      expect(a.prompt).toEndWith(VERDICT_PROTOCOL);
    }
    for (let i = 1; i <= 10; i++) expect(of("security-reviewer").prompt).toContain(`- A${String(i).padStart(2, "0")} `);
    // WCAG 2.2: what it added at A and AA that code can show, and nothing it took out (4.1.1 Parsing)
    for (const c of ["1.4.3", "2.1.1", "2.4.11", "2.5.7", "2.5.8", "3.3.7", "3.3.8", "4.1.2"]) expect(of("accessibility-reviewer").prompt).toContain(c);
    expect(of("accessibility-reviewer").prompt).not.toContain("4.1.1");
  });
  test("a role file of the same name takes the place of the built-in one", () => {
    const p = project();
    mkdirSync(join(p, ".claude", "agents"), { recursive: true });
    writeFileSync(join(p, ".claude", "agents", "security-reviewer.md"), "---\nname: security-reviewer\ndescription: Ours\n---\nX\n");
    expect(readLibrary(p, home).agents.filter((a) => a.name === "security-reviewer").map((a) => a.source)).toEqual(["project"]);
  });
  test("a new skill's starting points can be saved as they are", async () => {
    const p = project();
    const { skillTemplates = [] } = readLibrary(p, home);
    expect(skillTemplates.map((t) => t.name)).toEqual(["security-check", "accessibility-check"]);
    for (const t of skillTemplates) {
      const r = await libraryRequest("/save", "POST", new URLSearchParams(), "application/json", { path: p, kind: "skill", create: true, name: t.name, description: t.description, prompt: t.body }, { home });
      expect(r.status).toBe(200);
    }
    expect(readLibrary(p, home).skills.filter((s) => s.source !== "builtin").map((s) => [s.name, s.body])).toEqual(skillTemplates.map((t) => [t.name, t.body]).toSorted() as [string, string][]);
  });
});

describe("Codex's and Gemini's own files", () => {
  const put = (p: string, f: string, text: string) => {
    mkdirSync(join(p, f, ".."), { recursive: true });
    writeFileSync(join(p, f), text);
  };
  const read = (p: string, f: string) => readFileSync(join(p, f), "utf8");
  const lib = (p: string, e: "codex" | "gemini") => readLibrary(p, home, e);

  test("LIB-1 each assistant's agents and skills are listed from its own folders", () => {
    const p = project();
    put(p, ".claude/agents/a-claude.md", "---\nname: a-claude\n---\nx");
    put(p, ".codex/agents/a-codex.toml", 'name = "a-codex"\ndescription = "C"\nsandbox_mode = "read-only"\ndeveloper_instructions = "Do C."\n');
    put(p, ".gemini/agents/a-gemini.md", "---\nname: a-gemini\ndescription: G\n---\nDo G.");
    put(p, ".agents/skills/both/SKILL.md", "---\nname: both\ndescription: S\n---\nshared");
    put(p, ".gemini/skills/both/SKILL.md", "---\nname: both\ndescription: S\n---\nown");
    put(p, ".gemini/skills/mine/SKILL.md", "---\nname: mine\ndescription: S\n---\nown");
    const own = (e: "codex" | "gemini") => lib(p, e).agents.filter((a) => a.source === "project").map((a) => [a.name, a.place, a.prompt, a.readOnly]);
    expect(own("codex")).toEqual([["a-codex", ".codex/agents/a-codex.toml", "Do C.", true]]);
    expect(own("gemini")).toEqual([["a-gemini", ".gemini/agents/a-gemini.md", "Do G.", undefined]]);
    expect(lib(p, "codex").skills.filter((s) => s.source === "project").map((s) => s.name)).toEqual(["both"]);
    // one name in both of Gemini's folders: the one it uses
    expect(lib(p, "gemini").skills.filter((s) => s.source === "project").map((s) => [s.name, s.body])).toEqual([["both", "shared"], ["mine", "own"]]);
    // the built-in ones, limited in each one's own words
    expect(lib(p, "codex").agents.find((a) => a.name === "reviewer")).toMatchObject({ readOnly: true });
    expect(lib(p, "gemini").agents.find((a) => a.name === "reviewer")?.tools).toContain("read_file");
    put(p, ".codex/agents/broken.toml", "name = = 1\n");
    expect(lib(p, "codex").agents.find((a) => a.name === "broken")?.invalid).toContain("isn't valid TOML");
  });

  test("LIB-2 an agent is saved in the assistant's own format, and an edit keeps the rest of its file", () => {
    const p = project();
    const save = (engine: string, extra: Record<string, unknown> = {}) => saveEntry(agent(p, { engine, ...extra }), ctx());
    expect(save("codex", { prompt: 'Say """hi""" and C:\\temp\tnow.\nThen "stop"', readOnly: true, model: "gpt-x" }).status).toBe(200);
    expect(lib(p, "codex").agents.find((a) => a.name === "doc-writer")).toMatchObject({ prompt: 'Say """hi""" and C:\\temp\tnow.\nThen "stop"', readOnly: true, model: "gpt-x", description: "Writes docs" });
    expect(read(p, ".codex/agents/doc-writer.toml")).toContain('developer_instructions = """\n');
    expect(save("codex", {}).status).toBe(409);
    expect(save("codex", { name: "other", description: " " }).status).toBe(400);

    const kept = '# mine\nname = "k"\ndescription = "K"\ndeveloper_instructions = \'\'\'\nOld\'\'\'\nnickname_candidates = ["Ada"]\n\n[mcp_servers.x]\ncommand = "y"\n';
    put(p, ".codex/agents/k.toml", kept);
    const edit = (extra: Record<string, unknown>) => saveEntry({ path: p, engine: "codex", kind: "agent", create: false, id: "k", name: "k", description: "K", prompt: "Old", ...extra }, ctx());
    expect(edit({ description: "New" }).status).toBe(200);
    expect(read(p, ".codex/agents/k.toml")).toBe(kept.replace('"K"', '"New"'));
    // a file that starts with a table
    put(p, ".codex/agents/t.toml", '[mcp_servers.x]\ncommand = "y"\n');
    expect(saveEntry({ path: p, engine: "codex", kind: "agent", create: false, id: "t", name: "t", description: "T", prompt: "Do T" }, ctx()).status).toBe(200);
    expect(lib(p, "codex").agents.find((a) => a.id === "t")).toMatchObject({ description: "T", prompt: "Do T" });
    expect(read(p, ".codex/agents/t.toml")).toContain('[mcp_servers.x]\ncommand = "y"\n');

    expect(save("gemini", { tools: ["read_file", "mcp_*"] }).status).toBe(200);
    expect(read(p, ".gemini/agents/doc-writer.md")).toContain('tools: ["read_file", "mcp_*"]');
    const g = lib(p, "gemini").agents.find((a) => a.name === "doc-writer")!;
    expect([g.tools, g.locked]).toEqual([["read_file", "mcp_*"], undefined]);
    expect(saveEntry({ path: p, engine: "gemini", kind: "skill", create: true, name: "s", description: "S", prompt: "Do" }, ctx()).status).toBe(200);
    expect(existsSync(join(p, ".gemini/skills/s/SKILL.md"))).toBe(true);
    expect(saveEntry({ path: p, engine: "codex", kind: "skill", create: true, name: "s", description: "S", prompt: "Do" }, ctx()).status).toBe(200);
    expect(existsSync(join(p, ".agents/skills/s/SKILL.md"))).toBe(true);
    // Gemini reads that folder too: it is edited and deleted where it is
    expect(saveEntry({ path: p, engine: "gemini", kind: "skill", create: true, name: "s", description: "S", prompt: "Do" }, ctx()).status).toBe(409);
    expect(removeEntry({ path: p, engine: "codex", kind: "agent", id: "k" }, ctx()).status).toBe(200);
    expect(existsSync(join(p, ".codex/agents/k.toml"))).toBe(false);
    // moved to the user's folder
    expect(saveEntry({ path: p, engine: "codex", kind: "agent", create: false, id: "doc-writer", name: "doc-writer", description: "D", prompt: "P", from: "project", scope: "user" }, ctx()).status).toBe(200);
    expect(existsSync(join(home, ".codex/agents/doc-writer.toml"))).toBe(true);
    expect(removeEntry({ path: p, engine: "codex", kind: "agent", id: "doc-writer", scope: "user" }, ctx()).status).toBe(200);
  });

  test("ENG-4 a role's skills are kept in each assistant's own way, and an edit changes only them", () => {
    const p = project();
    const save = (engine: string, extra: Record<string, unknown> = {}) => saveEntry(agent(p, { engine, skills: ["notes", "tests"], ...extra }), ctx());
    for (const e of ["claude", "codex", "gemini"] as const) {
      expect(save(e).status).toBe(200);
      expect(readLibrary(p, home, e).agents.find((a) => a.name === "doc-writer")).toMatchObject({ skills: ["notes", "tests"], prompt: "Write the docs." });
    }
    expect(read(p, ".claude/agents/doc-writer.md")).toContain('skills: ["notes", "tests"]');
    // Codex and Gemini have no such field: a line of the instructions, which works without the app too
    for (const f of [".codex/agents/doc-writer.toml", ".gemini/agents/doc-writer.md"]) expect(read(p, f)).toContain("Skills of this role: notes, tests. Use them");
    expect(read(p, ".gemini/agents/doc-writer.md").split("---")[1]).not.toContain("skills");
    const edit = (engine: string, extra: Record<string, unknown>) => saveEntry({ path: p, engine, kind: "agent", create: false, id: "doc-writer", name: "doc-writer", description: "Writes docs", prompt: "Write the docs.", ...extra }, ctx());
    for (const e of ["claude", "codex", "gemini"] as const) {
      // an edit that says nothing of them leaves them
      expect(edit(e, {}).status).toBe(200);
      expect(readLibrary(p, home, e).agents.find((a) => a.name === "doc-writer")?.skills).toEqual(["notes", "tests"]);
      expect(edit(e, { skills: [] }).status).toBe(200);
      expect(readLibrary(p, home, e).agents.find((a) => a.name === "doc-writer")).toMatchObject({ prompt: "Write the docs." });
      expect(readLibrary(p, home, e).agents.find((a) => a.name === "doc-writer")?.skills).toBeUndefined();
    }
    // Claude Code's docs write them one a line: kept as they are until they change
    const listed = "---\nname: l\nskills:\n  - notes\n  - tests\nhooks:\n  x: y\n---\n\nP\n";
    put(p, ".claude/agents/l.md", listed);
    const l = (skills: string[]) => saveEntry({ path: p, kind: "agent", create: false, id: "l", name: "l", description: "", prompt: "P", skills }, ctx());
    l(["notes", "tests"]);
    expect(read(p, ".claude/agents/l.md")).toBe(listed);
    l(["notes"]);
    expect(read(p, ".claude/agents/l.md")).toBe('---\nname: l\nskills: ["notes"]\nhooks:\n  x: y\n---\n\nP\n');
    expect(save("codex", { name: "bad", skills: ["../x"] }).status).toBe(400);
    // given to another: with its skills, saying which of them that one lacks
    save("claude", { name: "giver" });
    const r = copyEntry({ path: p, kind: "agent", id: "giver", scope: "project", engine: "claude", to: "codex" }, ctx());
    expect((r.body as { warning: string }).warning).toBe("Codex doesn't have its skills notes, tests yet");
    expect(lib(p, "codex").agents.find((a) => a.name === "giver")?.skills).toEqual(["notes", "tests"]);
  });

  test("LIB-5 a name in any words is kept in each assistant's own file, beside the ID, and the rest of the file stays", () => {
    const files = { claude: [".claude/agents/d.md", ".claude/skills/d/SKILL.md"], codex: [".codex/agents/d.toml", ".agents/skills/d/SKILL.md"], gemini: [".gemini/agents/d.md", ".gemini/skills/d/SKILL.md"] } as const;
    const NAME = 'Żółty: "docs" # 1';
    for (const engine of ["claude", "codex", "gemini"] as const) {
      const p = project();
      for (const [i, kind] of (["agent", "skill"] as const).entries()) {
        const file = files[engine][i]!;
        const get = () => (kind === "agent" ? readLibrary(p, home, engine).agents : readLibrary(p, home, engine).skills).find((x) => x.name === "d" && x.source === "project");
        const save = (extra: Record<string, unknown>) => saveEntry({ path: p, engine, kind, create: false, id: "d", name: "d", description: "D", prompt: "Do it.", ...extra }, ctx()).status;
        expect(save({ create: true, id: undefined, title: NAME })).toBe(200);
        expect(get()).toMatchObject({ name: "d", title: NAME });
        const first = read(p, file);
        // one saved by a form that doesn't know of names keeps it
        expect(save({})).toBe(200);
        expect(read(p, file)).toBe(first);
        expect(save({ title: "Two words" })).toBe(200);
        expect(get()?.title).toBe("Two words");
        // the ID again: nothing is written
        expect(save({ title: "d" })).toBe(200);
        expect(get()?.title).toBeUndefined();
        expect(read(p, file)).not.toMatch(/display|title|metadata/i);
        for (const title of ["a\nb", "x".repeat(81), 3]) expect(save({ title })).toBe(400);
      }
    }
    const p = project();
    // what else is in a skill's metadata stays, and an unusual one is refused, not broken
    const skill = (meta: string) => put(p, ".claude/skills/m/SKILL.md", `---\nname: m\ndescription: M\n${meta}license: MIT\n---\n\nx\n`);
    const name = (title: string) => saveEntry({ path: p, kind: "skill", create: false, id: "m", name: "m", description: "M", prompt: "x", title }, ctx()).status;
    skill('metadata:\n    author: me\n    title: Old\n');
    expect(name("New one")).toBe(200);
    expect(read(p, ".claude/skills/m/SKILL.md")).toBe("---\nname: m\ndescription: M\nmetadata:\n    author: me\n    title: New one\nlicense: MIT\n---\n\nx\n");
    expect(name("")).toBe(200);
    expect(read(p, ".claude/skills/m/SKILL.md")).toBe("---\nname: m\ndescription: M\nmetadata:\n    author: me\nlicense: MIT\n---\n\nx\n");
    skill("metadata: {author: me}\n");
    const odd = read(p, ".claude/skills/m/SKILL.md");
    expect(name("New one")).toBe(400);
    expect(read(p, ".claude/skills/m/SKILL.md")).toBe(odd);
    // given to another assistant, it takes its name along
    put(p, ".claude/agents/c.md", "---\nname: c\ndisplay_name: Cart expert\ndescription: C\n---\nDo.");
    for (const to of ["codex", "gemini"]) expect(copyEntry({ path: p, kind: "agent", id: "c", scope: "project", engine: "claude", to }, ctx()).status).toBe(200);
    for (const e of ["codex", "gemini"] as const) expect(readLibrary(p, home, e).agents.find((x) => x.name === "c")?.title).toBe("Cart expert");
  });

  test("LIB-3 one assistant's agent or skill is given to another, never over one it has, saying what stayed behind", () => {
    const p = project();
    put(p, ".claude/agents/checker.md", "---\nname: checker\ndescription: Checks\ntools: Read, Grep\n---\n\nCheck.\n");
    put(p, ".claude/agents/runner.md", "---\nname: runner\ndescription: Runs\nmodel: opus\ntools: Read, Bash\n---\n\nRun.\n");
    put(p, ".claude/skills/pack/SKILL.md", "---\nname: pack\ndescription: Packs\n---\n\nPack.\n");
    put(p, ".claude/skills/pack/scripts/go.sh", "echo go\n");
    const copy = (kind: string, id: string, to: string, engine = "claude") => copyEntry({ path: p, kind, id, scope: "project", engine, to }, ctx());
    expect(copy("agent", "checker", "codex")).toMatchObject({ status: 200, body: { ok: true } });
    expect(lib(p, "codex").agents.find((a) => a.name === "checker")).toMatchObject({ readOnly: true, prompt: "Check." });
    expect(copy("agent", "checker", "gemini").status).toBe(200);
    expect(lib(p, "gemini").agents.find((a) => a.name === "checker")?.tools).toContain("grep_search");
    expect(copy("agent", "checker", "codex").status).toBe(409);
    expect((copy("agent", "runner", "codex").body as { warning: string }).warning).toBe("Without its model and its list of tools: set them there");
    expect(copy("skill", "pack", "codex").status).toBe(200);
    expect(read(p, ".agents/skills/pack/scripts/go.sh")).toBe("echo go\n");
    // Gemini reads .agents/skills: it has it now
    expect(copy("skill", "pack", "gemini").status).toBe(409);
    symlinkSync("/etc/hosts", join(p, ".claude/skills/pack/link"));
    rmSync(join(p, ".agents"), { recursive: true });
    expect(copy("skill", "pack", "codex").status).toBe(400);
    expect(existsSync(join(p, ".agents/skills/pack"))).toBe(false);
  });
});
