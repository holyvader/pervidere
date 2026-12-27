import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentFromText, BUILTIN_AGENTS, FILE_MAX, LIST_MAX, libraryRequest, parseFrontmatter, readLibrary, removeEntry, saveEntry, VERDICT_PROTOCOL, writeFrontmatter, yamlScalar } from "../src/agentLibrary.ts";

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
    expect(lib.skills).toEqual([{ name: "greet", description: "Says hi", source: "project", file: join(p, ".claude", "skills", "greet", "SKILL.md"), body: "Say hi.", id: "greet" }]);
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
    expect(err({ description: "a\nb" })).toBe("description must be one line");
    expect(err({ description: "x".repeat(1001) })).toBe("description must be up to 1000 characters");
    expect(err({ prompt: undefined })).toBe("prompt is required");
    expect(err({ prompt: "x".repeat(FILE_MAX + 1) })).toBe("prompt must be up to 256 KB");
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
    expect(readLibrary(p, home).skills.map((s) => [s.name, s.body])).toEqual(skillTemplates.map((t) => [t.name, t.body]).toSorted() as [string, string][]);
  });
});
