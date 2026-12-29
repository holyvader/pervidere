import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync, type Stats } from "node:fs";
import { dirname, join, relative } from "node:path";
import { formatterFor } from "./formatter.ts";
import { under } from "./projectAccess.ts";

export function sessionMatches(secret: string, value: string | null) {
  if (!secret || !value || value.length !== secret.length) return false;
  const got = Buffer.from(value);
  const want = Buffer.from(secret);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Only for the standalone HTTP development servers. Electron uses a private child channel. */
export function localLogin() {
  const pw = randomBytes(18).toString("base64url");
  console.error("Local Pervidere login for this run — user pervidere, password " + pw);
  const authorization = "Basic " + Buffer.from("pervidere:" + pw).toString("base64");
  return (value: string | null) => sessionMatches(authorization, value);
}

export function bodyLimit(path: string) {
  const mb = 1024 * 1024;
  if (path === "/api/agent") return 44 * mb; // 30 MiB Base64 plus prompt and metadata
  if (path === "/api/storage") return 34 * mb;
  if (path === "/api/agent/history") return 17 * mb;
  if (/^\/api\/code\/(save|format|buffer)$/.test(path)) return 16 * mb;
  if (path.startsWith("/api/plugins/")) return 5 * mb;
  if (path === "/api/agent/library/save") return 2 * mb;
  return 4 * mb;
}

const definitions = [
  "AGENTS.md", "CLAUDE.md", "GEMINI.md", ".mcp.json",
  ".claude/settings.json", ".claude/settings.local.json", ".gemini/settings.json", ".codex/config.toml",
  ".agents/skills", ".claude/skills", ".gemini/skills", ".claude/agents", ".codex/agents", ".gemini/agents",
  ".claude/commands", ".gemini/commands", ".claude/loops", ".codex/loops", ".gemini/loops",
];

/** What a review can't show as a plain file of the project: a link, or something too big to read. */
export interface AssistantNote {
  file: string;
  why: "link" | "outside" | "broken" | "large" | "unread";
  /** Where the link leads. */
  to?: string;
}

const LIMIT = { bytes: 16 * 1024 * 1024, entries: 2048, depth: 8 };

/**
 * The project's assistant files: a fingerprint of them, their names, and what to look at twice. Links are
 * followed (many projects link CLAUDE.md to AGENTS.md, or share skills), and past the limits a file counts by
 * its size and dates: the review says so instead of refusing one. Only names leave the policy, never contents.
 */
export function projectIdentity(root: string) {
  const parts = new Map<string, string>();
  const notes = new Map<string, AssistantNote>();
  let left = LIMIT.bytes;
  let count = 0;
  const note = (file: string, why: AssistantNote["why"], to?: string) => void (notes.has(file) || notes.set(file, { file, why, ...(to ? { to } : {}) }));
  const stamp = (st: Stats) => JSON.stringify([st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs]);
  const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
  const add = (rel: string, value: string) => parts.set(rel, (parts.get(rel) ?? "") + value);

  /** `top`: the assistant file or folder this belongs to, which a note about size names. `inside`: the real folders above. */
  const visit = (path: string, rel: string, top: string, inside: string[]) => {
    let st = lstatSync(path, { throwIfNoEntry: false });
    if (!st) return;
    let real = path;
    if (st.isSymbolicLink()) {
      const to = readlinkSync(path);
      add(rel, `link ${to} `);
      try {
        real = realpathSync(path);
        st = statSync(real);
      } catch {
        return note(rel, "broken", to);
      }
      const within = real === root || under(root, real);
      if (!within) add(rel, `at ${real} `);
      note(rel, within ? "link" : "outside", within ? relative(root, real) || "." : real);
    }
    const over = ++count > LIMIT.entries || inside.length > LIMIT.depth;
    if (st.isDirectory()) {
      // (a link back to a folder above: its files are counted there)
      if (inside.includes(real)) return;
      if (over) return add(rel, `folder ${stamp(st)}`), note(top, "large");
      let names: string[];
      try {
        names = readdirSync(real).sort();
      } catch {
        return add(rel, `folder ${stamp(st)}`), note(rel, "unread");
      }
      for (const n of names) visit(join(real, n), join(rel, n), top, [...inside, real]);
      return;
    }
    if (!st.isFile()) return add(rel, `other ${stamp(st)}`), note(rel, "unread");
    if (over || left < st.size) return add(rel, `file ${stamp(st)}`), note(top, "large");
    left -= st.size;
    try {
      add(rel, `text ${sha(readFileSync(real))}`);
    } catch {
      add(rel, `file ${stamp(st)}`);
      note(rel, "unread");
    }
  };
  for (const name of definitions) visit(join(root, name), name, name, []);
  // Claude may read configuration inherited from the project’s parents.
  for (let at = dirname(root); at !== root; at = dirname(at)) {
    const config = join(at, ".mcp.json");
    visit(config, config, config, []);
    if (at === dirname(at)) break;
  }
  const id = lstatSync(root);
  const hash = createHash("sha256").update(JSON.stringify([root, id.dev, id.ino]));
  for (const entry of parts) hash.update(JSON.stringify(entry));
  return { digest: hash.digest("hex"), files: [...parts.keys()], notes: [...notes.values()], parts };
}
type Identity = ReturnType<typeof projectIdentity>;

/** Whether two folders hold the same assistant files. */
const sameDefinitions = (a: Identity, b: Identity) => a.parts.size === b.parts.size && [...a.parts].every(([file, value]) => b.parts.get(file) === value);
const inode = (dir: string) => { const s = lstatSync(dir); return `${s.dev}:${s.ino}`; };

type Reply = { status: number; body: object };
const denied = (error: string): Reply => ({ status: 403, body: { error } });
/** `code` and `root` let the window ask about that folder (viewer/src/lib/workspaceTrust.ts). */
const restricted = (root: string): Reply => ({ status: 403, body: { code: "restricted", root, error: "This project is in Restricted mode, so the app runs nothing in it. Trust the project to go on: Restricted mode, in the status bar." } });
const run = new Set([
  "/api/threads", "/api/code/format", "/api/scripts/run", "/api/terminal/open", "/api/agent", "/api/agent/flow-draft",
  "/api/mcp/check", "/api/mcp/commands", "/api/tests/run", "/api/tests/run-changed",
  "/api/git/commit-message", "/api/preview", "/api/debug",
]);

/** Private to one server instance. Decisions never come from project files or renderer settings. */
export class WorkspacePolicy {
  private trusted = new Map<string, string>();
  private branches = new Map<string, string>();
  /** Worktrees the app made from a project's chat: the project, and the folder as it was made. */
  private made = new Map<string, { from: string; id: string }>();
  constructor(private known: (root: string) => boolean, private owner: (dir: string) => string | undefined = () => undefined, private backend: (dir: string) => boolean = () => false) {}

  branch(path: string, owner: string) {
    this.branches.set(realpathSync(path), realpathSync(owner));
  }

  /** A worktree just made from a chat of `owner`: trusted while its project is and their assistant files are the same. */
  inherit(path: string, owner: string) {
    const dir = realpathSync(path);
    this.made.set(dir, { from: realpathSync(owner), id: inode(dir) });
  }

  private approved(root: string, current: Identity, seen: string[] = []): boolean {
    if (this.trusted.get(root) === current.digest) return true;
    const link = this.made.get(root);
    // another folder at the same path isn't the one that was made
    if (!link || seen.includes(root) || link.id !== inode(root)) return false;
    try {
      const from = projectIdentity(link.from);
      return this.approved(link.from, from, [...seen, root]) && sameDefinitions(current, from);
    } catch {
      return false; // the project is gone, or can't be reviewed
    }
  }

  check(url: URL, method: string, input: unknown): Reply | undefined {
    if (url.pathname.includes("%") || url.pathname.includes("//")) return denied("Invalid API path");
    const path = url.pathname.replace(/\/+$/, "");
    const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    if (method === "POST" && path.startsWith("/api/code/") && path !== "/api/code/rename" && typeof b.path === "string" && url.searchParams.has("path") && b.path !== url.searchParams.get("path"))
      return denied("Project path mismatch");
    const approval = path === "/api/workspace/trust";
    const gitWrite = path.startsWith("/api/git/") && method === "POST" &&
      !["worktrees","switch-check","setup","packages","trees/remove","run-branch/remove"].includes(path.slice(9));
    const execute = run.has(path) && method === "POST" || gitWrite ||
      (path === "/api/scan" && !!(b.latest || b.diff)) ||
      (["/api/threads/fork", "/api/threads/finish", "/api/threads/fork/finish"].includes(path) && method === "POST") ||
      (path === "/api/agent/flow-files/run");
    const scoped = path === "/api/agent/history" || (path === "/api/preview-logins" && b.op !== "ticket") || path.startsWith("/api/code/") || ((path === "/api/git" || path.startsWith("/api/git/")) && (method === "GET" ? url.searchParams.has("path") : !!b.path)) ||
      path.startsWith("/api/agent/library") || path.startsWith("/api/mcp") || path === "/api/watch" ||
      path === "/api/agent/discard" || path === "/api/agent/refresh";
    if (!approval && !execute && !scoped) return;
    const directory = path === "/api/terminal/open" ? b.project : (path === "/api/debug" || path === "/api/preview-logins") ? b.root :
      method === "GET" || path === "/api/code/rename" ? url.searchParams.get("path") : b.path;
    if (!directory && !execute && !approval && (path.startsWith("/api/mcp") || path.startsWith("/api/agent/library"))) return;
    if (typeof directory !== "string" || !directory) return denied("Open a project first.");
    try {
      const dir = realpathSync(directory);
      let root = dir;
      if (!this.known(dir) && (path === "/api/scripts/run" || path === "/api/preview")) {
        root = this.branches.get(dir) ?? [...this.trusted.keys(), ...this.made.keys()].filter(p => p === dir || under(p, dir)).sort((a,b) => b.length-a.length)[0] ?? dir;
      }
      // a backend's code opens read-only without its folder being a project (BACK-4), and can be trusted from there
      const read = (approval || (path === "/api/git/source" && method === "GET")) && this.backend(dir);
      if (!read && !this.known(root)) return denied("Open this folder as a project first.");
      const owner = this.owner(root);
      if (owner) root = realpathSync(owner);
      if (!approval && !execute) return;
      if (approval && method === "POST" && b.trust === false) {
        this.trusted.delete(root);
        this.made.delete(root);
        return { status: 200, body: { trusted: false } };
      }
      const current = projectIdentity(root);
      if (this.trusted.get(root) !== current.digest) this.trusted.delete(root);
      if (approval) {
        if (method === "POST") {
          if (b.trust !== true || b.digest !== current.digest) return denied("Configuration changed. Review it again.");
          this.trusted.set(root, current.digest);
        } else if (method !== "GET") return { status: 405, body: {} };
        const info = formatterFor(root, join(root, "index.ts"));
        const tools = [info.config, info.bin, info.eslint?.config, info.eslint?.bin].filter(Boolean);
        return { status: 200, body: { digest: current.digest, files: current.files, notes: current.notes, root, tools, trusted: this.approved(root, current) } };
      }
      if (!this.approved(root, current)) return restricted(root);
      if (path === "/api/terminal/open" && typeof b.cwd === "string") {
        const cwd = realpathSync(b.cwd);
        if (cwd !== dir && !under(dir, cwd)) return denied("Choose a terminal folder in this project.");
      }
      if (root !== dir && (owner || this.branches.has(dir))) {
        // A worktree may have diverged. Do not silently inherit different instructions.
        if (!sameDefinitions(projectIdentity(dir), current))
          return denied("Assistant configuration differs in this worktree. Review it as a separate project.");
      }
    } catch (e) {
      return denied((e as Error).message);
    }
  }
}
