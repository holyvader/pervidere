import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codeRequest } from "../src/codeNav.ts";
import { gitSource } from "../src/gitApi.ts";

let tmp: string;
let repo: string;
let plain: string;
const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const put = (dir: string, files: Record<string, string | Uint8Array>) => {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
};
const FILES = {
  "src/App.tsx": "export const App = () => null;\n",
  "README.md": "# Hello\n",
  ".gitignore": "node_modules\n.env\n",
  ".github/workflows/ci.yml": "on: push\n",
  "docker-compose.yaml": "services: {}\n",
  "docs/diagram.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>",
  "public/logo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
  "node_modules/x/index.js": "x\n",
  ".explorer/snapshots/index.json": "{}\n",
  ".env": "SECRET=1\n",
};
const tree = async (path: string, rev?: string) => (await codeRequest("tree", new URLSearchParams({ path, ...(rev ? { rev } : {}) }))) as { status: number; body: { files: string[]; ignoredFiles: string[]; ignoredDirs: string[] } };
const dir = async (path: string, d: string) => (await codeRequest("dir", new URLSearchParams({ path, dir: d }))) as { status: number; body: { files?: string[]; dirs?: string[]; error?: string } };

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-tree-")));
  repo = join(tmp, "repo");
  plain = join(tmp, "plain");
  put(repo, FILES);
  put(plain, FILES);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo, env });
  execFileSync("git", ["add", "-A"], { cwd: repo, env });
  execFileSync("git", ["commit", "-qm", "one"], { cwd: repo, env });
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("every file of the project, for the file tree", () => {
  test("git's files: config, dotfiles, docs and images; then what .gitignore ignores, folders whole", async () => {
    const r = await tree(repo);
    expect(r.status).toBe(200);
    expect(r.body.files.sort()).toEqual([".github/workflows/ci.yml", ".gitignore", "README.md", "docker-compose.yaml", "docs/diagram.svg", "public/logo.png", "src/App.tsx"]);
    expect(r.body.ignoredFiles).toEqual([".env"]);
    // node_modules isn't walked; the app's own .explorer is one ignored folder too
    expect(r.body.ignoredDirs.sort()).toEqual([".explorer", "node_modules"]);
  });

  test("an ignored folder, one level at a time; never .git, nothing outside", async () => {
    expect((await dir(repo, "node_modules")).body).toEqual({ files: [], dirs: ["x"] });
    expect((await dir(repo, "node_modules/x")).body).toEqual({ files: ["index.js"], dirs: [] });
    for (const d of [".git", "../", "/etc", "", "nope"]) expect((await dir(repo, d)).status).toBe(400);
  });

  test("an untracked file is listed; one deleted from the disk isn't", async () => {
    put(repo, { "notes.txt": "n\n" });
    rmSync(join(repo, "README.md"));
    const files = (await tree(repo)).body.files;
    expect(files).toContain("notes.txt");
    expect(files).not.toContain("README.md");
    put(repo, { "README.md": "# Hello\n" });
    rmSync(join(repo, "notes.txt"));
  });

  test("a commit's files (rev), and a subfolder's relative to it", async () => {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    expect((await tree(repo, sha)).body.files).toContain(".gitignore");
    expect((await tree(join(repo, "src"))).body.files).toEqual(["App.tsx"]);
    expect((await tree(repo, "HEAD")).status).toBe(400);
  });

  test("outside a repository: a walk past the usual build folders, dotfiles listed", async () => {
    const r = await tree(plain);
    expect(r.body.ignoredDirs.sort()).toEqual([".explorer", "node_modules"]);
    expect(r.body.files).toContain(".gitignore");
    expect(r.body.files).toContain(".env");
    expect(r.body.files).toContain(".github/workflows/ci.yml");
    expect(r.body.files.some((f) => f.startsWith("node_modules/"))).toBe(false);
  });

  test("a missing path or a file: an error", async () => {
    expect((await codeRequest("tree", new URLSearchParams())).status).toBe(400);
    expect((await tree(join(repo, "README.md"))).status).toBe(400);
  });
});

describe("IDE-123 the ignored files quick open finds", () => {
  const ignored = async (path: string) => (await codeRequest("ignored", new URLSearchParams({ path }))) as { status: number; body: { files: string[] } };

  test("IDE-123 single ones and those inside ignored folders, not packages, caches or a checkout of its own", async () => {
    const dir = join(tmp, "ignored");
    put(dir, {
      ".gitignore": ".env.local\ngenerated/\ndist/\nnode_modules\n.next/\ntrees/\n",
      "src/a.ts": "a\n",
      ".env.local": "A=1\n",
      "src/generated/api/types.ts": "t\n",
      "dist/index.js": "d\n",
      "dist/node_modules/x/index.js": "x\n",
      "node_modules/x/index.js": "x\n",
      ".next/cache/x.js": "x\n",
      "trees/fix/.git": "gitdir: /elsewhere\n",
      "trees/fix/src/a.ts": "a\n",
    });
    // a worktree's packages are often a link to the main one's: git lists the link as a file
    symlinkSync(join(dir, "node_modules"), join(dir, "src/node_modules"));
    execFileSync("git", ["init", "-q"], { cwd: dir, env });
    const r = await ignored(dir);
    expect(r.status).toBe(200);
    expect(r.body.files.sort()).toEqual([".env.local", "dist/index.js", "src/generated/api/types.ts"]);
  });

  test("no folder: an error", async () => {
    expect((await codeRequest("ignored", new URLSearchParams())).status).toBe(400);
    expect((await ignored(join(tmp, "nope"))).status).toBe(400);
  });
});

describe("the code view opens any project file", () => {
  test("dotfiles and files of any kind as text; a binary one as a placeholder", async () => {
    expect(await gitSource(repo, "worktree", ".gitignore")).toEqual({ text: "node_modules\n.env\n" });
    expect(await gitSource(repo, "worktree", ".github/workflows/ci.yml")).toEqual({ text: "on: push\n" });
    expect(await gitSource(repo, "worktree", "docker-compose.yaml")).toEqual({ text: "services: {}\n" });
    expect(await gitSource(repo, "worktree", "public/logo.png")).toEqual({ text: "", binary: true, size: 12 });
    expect(await gitSource(plain, "worktree", "README.md")).toEqual({ text: "# Hello\n" });
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    expect(await gitSource(repo, sha, ".gitignore")).toEqual({ text: "node_modules\n.env\n" });
    expect(await gitSource(repo, sha, "public/logo.png")).toMatchObject({ binary: true });
  });

  test("never git's own store or credential folders", async () => {
    expect(await gitSource(repo, "worktree", ".git/config")).toHaveProperty("error");
    put(plain, { ".ssh/id_rsa": "key\n" });
    expect(await gitSource(plain, "worktree", ".ssh/id_rsa")).toHaveProperty("error");
    expect(await gitSource(plain, "worktree", "../repo/README.md")).toHaveProperty("error");
  });
});

describe("project images as bytes (the Markdown preview's relative images)", () => {
  const raw = (path: string, file: string, rev?: string) => codeRequest("raw", new URLSearchParams({ path, file, ...(rev ? { rev } : {}) }));
  test("an image from the working tree or a commit, typed, inert", async () => {
    const r = await raw(repo, "public/logo.png");
    expect(r.status).toBe(200);
    expect(r.raw!.type).toBe("image/png");
    expect([...r.raw!.bytes]).toEqual([...(FILES["public/logo.png"] as Uint8Array)]);
    expect(r.raw!.headers["X-Content-Type-Options"]).toBe("nosniff");
    const svg = await raw(repo, "docs/diagram.svg");
    expect(svg.raw!.type).toBe("image/svg+xml");
    expect(svg.raw!.headers["Content-Security-Policy"]).toContain("sandbox");
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    expect([...(await raw(repo, "public/logo.png", sha)).raw!.bytes]).toEqual([...(FILES["public/logo.png"] as Uint8Array)]);
    expect((await raw(join(repo, "public"), "logo.png", sha)).status).toBe(200);
  });

  test("only images, only inside the project", async () => {
    expect((await raw(repo, "README.md")).status).toBe(415);
    expect((await raw(repo, ".env")).status).toBe(415);
    expect((await raw(repo, "../x.png")).status).toBe(400);
    expect((await raw(repo, "/etc/x.png")).status).toBe(400);
    expect((await raw(repo, ".git/x.png")).status).toBe(403);
    expect((await raw(repo, "nope.png")).status).toBe(404);
    expect((await raw(repo, "public/logo.png", "HEAD")).status).toBe(400);
  });
});

describe("any project file saves as text", () => {
  test("a dotfile or YAML is written; git's own store never", async () => {
    const { readFileSync } = await import("node:fs");
    const r = await codeRequest("save", new URLSearchParams(), "POST", { path: plain, file: ".gitignore", text: "dist\n" });
    expect(r.status).toBe(200);
    expect(readFileSync(join(plain, ".gitignore"), "utf8")).toBe("dist\n");
    expect((await codeRequest("save", new URLSearchParams(), "POST", { path: plain, file: "docker-compose.yaml", text: "services: {}\n" })).status).toBe(200);
    expect((await codeRequest("save", new URLSearchParams(), "POST", { path: repo, file: ".git/config", text: "x" })).status).toBe(403);
    expect((await codeRequest("buffer", new URLSearchParams(), "POST", { path: repo, file: ".ssh/id_rsa", text: "x" })).status).toBe(403);
  });
});
