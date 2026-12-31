import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { WorkspacePolicy, bodyLimit, projectIdentity, sessionMatches } from "../src/security.ts";
import { atomicText, projectFile } from "../src/projectAccess.ts";
import { cloneUrlProblem } from "../src/clone.ts";
import { ambiguousEntry } from "../src/agentLibrary.ts";
import { codeRequest, searchFiles } from "../src/codeNav.ts";
import { credentialProblem } from "../src/mcp/format.ts";
import { matchesType, saveAttachments } from "../src/agentAttachments.ts";
import { parseHistory, writeHistory, historyFile } from "../src/agentHistory.ts";

let tmp: string, root: string, home: string, policy: WorkspacePolicy;
const put = (path: string, text = "one") => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-policy-")));
  root = join(tmp, "project");
  home = join(tmp, "home");
  mkdirSync(root);
  mkdirSync(home);
  policy = new WorkspacePolicy(p => p === root);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));
const post = (route: string, data = {}) => policy.check(new URL("http://localhost/api/" + route), "POST", { path: root, project: root, root, ...data });
const trust = () => post("workspace/trust", { trust: true, digest: projectIdentity(root).digest });

test("SEC-4 reading and saving are independent from permission to launch tools", async () => {
  expect(post("code/save")).toBeUndefined();
  expect((await codeRequest("save", new URLSearchParams(), "POST", { path: root, file: "a.ts", text: "one" })).status).toBe(200);
  let starts = 0;
  const launch = () => { if (!post("code/format")) starts++; };
  launch();
  expect(starts).toBe(0);
  for (const route of ["scripts/run","terminal/open","tests/run","tests/run-changed","debug","agent","git/commit","threads","mcp/check","preview","agent/flow-draft","panels/draft"])
    expect(post(route)?.status).toBe(403);
  expect(trust()?.status).toBe(200);
  launch();
  expect(post("terminal/open", { cwd: home })?.status).toBe(403);
  post("workspace/trust", { trust: false });
  launch();
  expect(starts).toBe(1);
});

for (const engine of ["claude", "codex", "gemini"] as const) {
  test(`SEC-4 ${engine} skills: an ambiguous one is told, and a change after the review has to be reviewed`, () => {
    const rel = (engine === "claude" ? ".claude" : ".agents") + "/skills/sample/SKILL.md";
    put(join(root, rel));
    put(join(home, rel));
    expect(ambiguousEntry(engine, root, undefined, ["sample"], home)).toBe("sample");
    const {digest} = projectIdentity(root);
    put(join(root, rel), "two");
    expect(post("workspace/trust", { trust: true, digest })?.status).toBe(403);
    expect(post("agent")?.status).toBe(403);
    trust();
    // once trusted it stays so, whatever changes
    put(join(root, rel), "three");
    put(join(tmp, ".mcp.json"), "{}");
    expect(post("agent")).toBeUndefined();
  });
}

test("SEC-4 trust is kept for the next start, until the project is restricted or another folder takes its place", () => {
  const store = join(tmp, "data/trusted-projects.json");
  const start = () => (policy = new WorkspacePolicy(p => p === root, undefined, undefined, store));
  start();
  expect(post("agent")?.status).toBe(403);
  trust();
  expect(statSync(store).mode & 0o077).toBe(0);
  start();
  expect(post("agent")).toBeUndefined();
  post("workspace/trust", { trust: false });
  start();
  expect(post("agent")?.status).toBe(403);
  trust();
  renameSync(root, join(tmp, "moved"));
  mkdirSync(root);
  start();
  expect(post("agent")?.status).toBe(403);
  for (const text of ["not json", "null", JSON.stringify({ trusted: { [root]: true }, made: { [root]: null } })]) {
    writeFileSync(store, text);
    start();
    expect(post("agent")?.status).toBe(403);
  }
});

test("SEC-4 sessions and indexed project roots are separate", () => {
  expect(sessionMatches("session", "session")).toBe(true);
  for (const value of [null, "expired", "sessiøn", ""]) expect(sessionMatches("session", value)).toBe(false);
  expect(post("workspace/trust", {path: home, trust: true, digest: projectIdentity(home).digest})?.status).toBe(403);
  expect(post("code/save?path=" + encodeURIComponent(home))?.status).toBe(403);
  expect(bodyLimit("/api/agent")).toBeGreaterThan(bodyLimit("/api/agent/history"));
  expect(bodyLimit("/api/agent")).toBeLessThan(50 * 1024 * 1024);
});

test("SEC-5 saves preserve permissions, outside links and protected names stay out", async () => {
  put(join(home, "a.ts"));
  symlinkSync(home, join(root, "other"));
  symlinkSync(join(home, "a.ts"), join(root, "a.ts"));
  for (const name of ["a.ts", "other/a.ts", "../home/a.ts", ".Git/config", ".SSH/config", join(home, "a.ts")]) {
    expect(() => projectFile(root, name)).toThrow();
    expect(() => projectFile(root, name, true)).toThrow();
  }
  writeFileSync(join(root, "local.ts"), "one", { mode: 0o600 });
  atomicText(projectFile(root, "local.ts", true), "two");
  expect(statSync(join(root, "local.ts")).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(home, "a.ts"), "utf8")).toBe("one");
  expect((await searchFiles(root, "one")).locations).toHaveLength(0);
  expect((await searchFiles(root, "two", {}, AbortSignal.abort())).error).toMatch(/cancelled/);
});

test("MCP and Git reject literal credential fields and preserve references and SSH names", () => {
  expect(credentialProblem({ type: "command", command: "service", env: { API_KEY: "literal" } })).toBeTruthy();
  expect(credentialProblem({ type: "command", command: "service", args: ["--token", "literal"] })).toBeTruthy();
  expect(credentialProblem({ type: "command", command: "service", env: { API_KEY: "$TOKEN" } })).toBeUndefined();
  for (const url of ["https://user@host/repo", "https://host/repo?token=literal", "ssh://user:pass@host/repo"])
    expect(cloneUrlProblem(url)).toBeTruthy();
  expect(cloneUrlProblem("ssh://git@host/repo")).toBeUndefined();
  expect(cloneUrlProblem("git@host:repo")).toBeUndefined();
});

test("SEC-6 an attachment shared by two histories is kept until its last reference is removed", () => {
  expect(matchesType("image/png", Buffer.from("plain text"))).toBe(false);
  const id = randomUUID();
  const dir = join(tmp, "agent-history"), store = join(tmp, "agent-attachments");
  saveAttachments(store, [{ id, name: "note.txt", type: "text/plain", data: "YQ==" }]);
  const history = parseHistory({ past: [], current: { id: "c", startedAt: "today", items: [{ kind: "user", files: [{ id, thumb: "data:image/png;base64,test" }] }] } });
  if ("error" in history) throw Error(history.error);
  for (const p of [home, root]) writeHistory(dir, p, history);
  expect(readFileSync(historyFile(dir, home), "utf8")).not.toContain("data:image");
  writeHistory(dir, root, { past: [] });
  expect(existsSync(join(store, id))).toBe(true);
  writeHistory(dir, home, { past: [] });
  expect(existsSync(join(store, id))).toBe(false);
});

const reviewed = () => policy.check(new URL("http://localhost/api/workspace/trust?path=" + encodeURIComponent(root)), "GET", undefined)!.body as { files: string[]; notes: { file: string; why: string; to?: string }[]; trusted: boolean };

test("SEC-8 linked assistant files are named and followed, and a change behind a link after the review has to be reviewed", () => {
  put(join(root, "AGENTS.md"));
  symlinkSync("AGENTS.md", join(root, "CLAUDE.md"));
  symlinkSync("nowhere.md", join(root, "GEMINI.md"));
  put(join(home, "shared/review/SKILL.md"));
  mkdirSync(join(root, ".claude"));
  symlinkSync(join(home, "shared"), join(root, ".claude/skills"));
  // a link back up: counted once, never followed around
  symlinkSync(home, join(home, "shared/loop"));
  const r = reviewed();
  expect(r.notes).toContainEqual({ file: "CLAUDE.md", why: "link", to: "AGENTS.md" });
  expect(r.notes).toContainEqual({ file: "GEMINI.md", why: "broken", to: "nowhere.md" });
  expect(r.notes).toContainEqual({ file: ".claude/skills", why: "outside", to: join(home, "shared") });
  expect(r.files).toContain(".claude/skills/review/SKILL.md");
  expect(JSON.stringify(r)).not.toContain("parts");
  const late = () => {
    const { digest } = projectIdentity(root);
    return () => post("workspace/trust", { trust: true, digest })?.status;
  };
  let approve = late();
  put(join(home, "shared/review/SKILL.md"), "two");
  expect(approve()).toBe(403);
  // the link leads elsewhere, to the same text
  approve = late();
  put(join(home, "other/review/SKILL.md"), "two");
  rmSync(join(root, ".claude/skills"));
  symlinkSync(join(home, "other"), join(root, ".claude/skills"));
  expect(approve()).toBe(403);
  expect(trust()?.status).toBe(200);
  expect(post("agent")).toBeUndefined();
});

test("SEC-8 a project with very many or very big assistant files can be trusted, and a change after the review counts", () => {
  for (let i = 0; i < 2100; i++) put(join(root, `.claude/commands/${String(i).padStart(4, "0")}.md`));
  put(join(root, ".claude/skills/big/data.bin"), "x".repeat(17 * 1024 * 1024));
  expect(reviewed().notes).toEqual([{ file: ".claude/skills", why: "large" }, { file: ".claude/commands", why: "large" }]);
  const { digest } = projectIdentity(root);
  put(join(root, ".claude/commands/2099.md"), "longer");
  expect(post("workspace/trust", { trust: true, digest })?.status).toBe(403);
  trust();
  expect(post("agent")).toBeUndefined();
});

test("SEC-4 a refusal says which folder to trust", () => {
  expect(post("agent")?.body).toMatchObject({ code: "restricted", root });
});

test("SEC-9 a folder read as a backend: its code and its review, nothing else", () => {
  policy = new WorkspacePolicy(p => p === root, undefined, p => p === home);
  const get = (route: string, path = home) => policy.check(new URL(`http://localhost/api/${route}?path=${encodeURIComponent(path)}`), "GET", undefined);
  expect(get("git/source")).toBeUndefined();
  expect(get("workspace/trust")?.status).toBe(200);
  expect(get("git/source", tmp)?.status).toBe(403);
  expect(get("git/log")?.status).toBe(403);
  const { digest } = projectIdentity(home);
  policy.check(new URL("http://localhost/api/workspace/trust"), "POST", { path: home, trust: true, digest });
  for (const route of ["code/save", "agent", "scripts/run", "git/commit", "git/source"]) expect(policy.check(new URL("http://localhost/api/" + route), "POST", { path: home })?.status).toBe(403);
});

test("SEC-7 a worktree the app makes is trusted while its project is, whatever their assistant files", () => {
  const tree = join(tmp, "tree");
  const store = join(tmp, "data/trusted-projects.json");
  put(join(root, "CLAUDE.md"));
  put(join(tree, "CLAUDE.md"), "two");
  const start = () => (policy = new WorkspacePolicy(p => p === root || p === tree, undefined, undefined, store));
  start();
  const run = () => policy.check(new URL("http://localhost/api/agent"), "POST", { path: tree })?.status;
  const review = () => (policy.check(new URL("http://localhost/api/workspace/trust?path=" + encodeURIComponent(tree)), "GET", undefined)?.body as { trusted?: boolean }).trusted;
  trust();
  // made another way: reviewed like any folder
  expect(run()).toBe(403);
  policy.inherit(tree, root);
  expect(run()).toBeUndefined();
  expect(review()).toBe(true);
  // it stays so, as its project does
  put(join(tree, "CLAUDE.md"), "three");
  start();
  expect(run()).toBeUndefined();
  // it ends with the project's
  post("workspace/trust", { trust: false });
  expect(run()).toBe(403);
  trust();
  expect(run()).toBeUndefined();
  // restricted by itself, it stays so, and the project keeps its own
  policy.check(new URL("http://localhost/api/workspace/trust"), "POST", { path: tree, trust: false });
  expect(run()).toBe(403);
  expect(post("agent")).toBeUndefined();
});

test("SEC-10 the app's own copy follows its project's trust, another branch needs the same assistant files", () => {
  const copy = join(tmp, "copy");
  const branch = join(tmp, "branch");
  put(join(root, ".claude/loops/fix.json"));
  mkdirSync(copy);
  mkdirSync(branch);
  policy = new WorkspacePolicy(p => p === root || p === copy, p => (p === copy ? root : undefined));
  policy.branch(branch, root);
  const at = (route: string, path: string) => policy.check(new URL("http://localhost/api/" + route), "POST", { path })?.status;
  expect(at("git/commit", copy)).toBe(403);
  trust();
  for (const route of ["git/commit", "git/commit-message", "agent", "tests/run"]) expect(at(route, copy)).toBeUndefined();
  for (const route of ["scripts/run", "preview"]) expect(at(route, branch)).toBe(403);
  put(join(branch, ".claude/loops/fix.json"));
  expect(at("scripts/run", branch)).toBeUndefined();
  post("workspace/trust", { trust: false });
  expect(at("git/commit", copy)).toBe(403);
  expect(at("scripts/run", branch)).toBe(403);
});

test("SEC-7 a worktree made from another one, or from a thread's copy, follows the project, also once that one is gone", () => {
  const [first, second, copy, third] = ["first", "second", "copy", "third"].map((n) => join(tmp, n)) as [string, string, string, string];
  for (const d of [first, second, copy, third]) mkdirSync(d);
  policy = new WorkspacePolicy(() => true, (p) => (p === copy ? root : undefined));
  const run = (path: string) => policy.check(new URL("http://localhost/api/agent"), "POST", { path })?.status;
  trust();
  policy.inherit(first, root);
  policy.inherit(second, first);
  policy.inherit(third, copy);
  rmSync(first, { recursive: true });
  rmSync(copy, { recursive: true });
  for (const d of [second, third]) expect(run(d)).toBeUndefined();
  post("workspace/trust", { trust: false });
  for (const d of [second, third]) expect(run(d)).toBe(403);
});

test("SEC-7 another folder at the same path isn't trusted, nor worktrees made from each other", () => {
  const tree = join(tmp, "tree");
  mkdirSync(tree);
  policy = new WorkspacePolicy(p => p === root || p === tree);
  const run = () => policy.check(new URL("http://localhost/api/agent"), "POST", { path: tree })?.status;
  trust();
  policy.inherit(tree, root);
  expect(run()).toBeUndefined();
  renameSync(tree, join(tmp, "old"));
  mkdirSync(tree);
  expect(run()).toBe(403);
  post("workspace/trust", { trust: false });
  policy.inherit(tree, root);
  policy.inherit(root, tree);
  expect(run()).toBe(403);
});

test("FILE-5 files are pasted from another folder only when that one is a project of the app too", () => {
  const worktree = join(tmp, "worktree");
  mkdirSync(worktree);
  const paste = (from: unknown) => policy.check(new URL("http://localhost/api/code/file"), "POST", { path: root, from, action: "copy", file: "a.ts", to: "a.ts" });
  policy = new WorkspacePolicy((p) => p === root || p === worktree);
  expect(paste(worktree)).toBeUndefined();
  expect(paste(undefined)).toBeUndefined();
  for (const from of [home, join(tmp, "gone"), "", 1]) expect(paste(from)?.status).toBe(403);
});
