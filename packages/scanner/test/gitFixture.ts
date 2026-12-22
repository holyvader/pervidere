/**
 * The Git panel's test repository (spec F0.1): a deterministic history with merges, an octopus, tags,
 * a remote-only branch, a gone upstream, a clock-skewed commit, a second root, odd subjects, a rename,
 * a binary file, a deletion and a commit touching 2,100 files, plus an offline "origin" whose URL reads
 * as GitHub / GitLab (`url.<bare>.insteadOf`), and the fake host's world file (PERVIDERE_FAKE_HOST=1).
 *
 * Every commit is written with plumbing (`hash-object`, a temporary index, `commit-tree`) under fixed
 * names, emails and dates and with no user or system config, so the same call gives the same shas on
 * any machine (F0.1).
 *
 *   main:        A ─ B ─────────── M1 ─ E ─ H ─ M2(octopus: H, R1, X1) ─ W1 ─ W2 ─ BIN ─ DEL ─ BIG ─ I
 *   feat/login:      └─ C ─ D ─────┘                                     tags: v0.1 (B), v1.0 (annotated, M1)
 *   feat/search:                        └─ F ─ G ─ G2     origin/feat/search = G; PR #12 → main
 *   fix/typo:                           └─ T              no upstream
 *   release/1.0:            M1 ─ R1                       remote only
 *   exp/x:                              └─ X1             upstream origin/exp/x gone
 *   old/skew:        B ─ K (dated before B)
 *   orphan/docs: O1 ─ O2                                  a second root
 *
 * CLI: bun packages/scanner/test/gitFixture.ts <dir> [--provider github|gitlab|none|selfhosted] [--big N]
 *      [--branches N] [--template <folder>] [--no-bulk]   (prints the result as JSON)
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

/** `selfhosted`: a GitLab on its own host (https://repo.example.test/qt/ca/demo.git) that the fake glab is logged in to. */
export type Provider = "github" | "gitlab" | "none" | "selfhosted";
export const SELF_HOST = "repo.example.test";

export interface GitFixtureOptions {
  provider?: Provider;
  /** Appends N commits (a merge every 50) on main with fast-import. */
  big?: number;
  /** N extra local branches (`many/b0001`…) for the Branches pane's size check. */
  branches?: number;
  /** A scannable project copied into the first commit; the feature commits edit its components. */
  template?: string;
  /** Leave out the 2,100-file commit (faster; the e2e keeps it). Default: included. */
  bulk?: boolean;
}

export interface FakeRequest {
  number: number;
  title: string;
  author: string;
  sha: string;
  headBranch: string;
  baseBranch: string;
  state: "open" | "merged" | "closed";
  mergedAt?: string;
  draft?: boolean;
  /** The Merge requests pane's fields (GT3). */
  reviewers?: string[];
  body?: string;
  updatedAt?: string;
  checks?: { name: string; state: "passed" | "failed" | "running" | "pending" | "canceled" | "skipped" }[];
  comments?: { author: string; body: string; createdAt?: string }[];
  files?: { path: string; status: "added" | "modified" | "deleted" | "renamed"; from?: string; additions?: number; deletions?: number }[];
}

export interface FakeWorld {
  gh: string;
  glab: string;
  delayMs?: number;
  requests: FakeRequest[];
  /** sha → the request numbers that brought it in. */
  commitRequests: Record<string, number[]>;
  /** Every call is appended here (one JSON argument list per line). */
  log?: string;
  /** Every call as {tool, host, env, args}. */
  hostLog?: string;
  /** Hosts besides github.com / gitlab.com each fake tool is logged in to. */
  hosts?: { gh?: string[]; glab?: string[] };
  /** Hosts in a fake tool's config that can't log in. */
  configured?: { gh?: string[]; glab?: string[] };
  /** Who each fake CLI is logged in as (default "me"). */
  me?: { gh?: string; glab?: string };
}

export interface GitFixture {
  /** The checkout (its real path). */
  root: string;
  /** The bare repository standing in for the host. */
  origin: string;
  /** The URL `remote.origin.url` says (https://github.com/acme/demo.git…). */
  url: string;
  provider: Provider;
  shas: Record<string, string>;
  /** The fake host's world (PERVIDERE_FAKE_HOST_FILE). */
  worldFile: string;
  world: FakeWorld;
}

const DAY = (d: number, h = 10) => `2026-01-${String(d).padStart(2, "0")}T${String(h).padStart(2, "0")}:00:00+00:00`;
export const PEOPLE = {
  alice: { name: "Alice Example", email: "alice@acme.test" },
  bob: { name: "Bob Builder", email: "bob@acme.test" },
  zoe: { name: "Zoë Ünïcode", email: "zoe@acme.test" },
} as const;
type Who = keyof typeof PEOPLE;

/** git with no user / system config and fixed identity: the same objects everywhere. */
export const CLEAN_ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };

function runner(cwd: string) {
  return (args: string[], opts: { env?: Record<string, string>; input?: string | Buffer } = {}) =>
    execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-c", "init.defaultBranch=main", "-c", "core.autocrlf=false", ...args], {
      cwd,
      env: { ...process.env, ...CLEAN_ENV, ...opts.env },
      input: opts.input,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
}

type Files = Map<string, string | Buffer>;

function readTemplate(dir: string): Files {
  const out: Files = new Map();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".explorer" || e.name === ".git") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.set(relative(dir, p).split(sep).join("/"), readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

const PLAIN: Record<string, string> = {
  "package.json": `{ "name": "acme-demo", "version": "0.0.0", "private": true }\n`,
  "src/App.tsx": `import { Button } from "./components/Button";\n\nexport function App() {\n  return <Button label="Hello" />;\n}\n`,
  "src/components/Button.tsx": `export const Button = ({ label }: { label: string }) => <button>{label}</button>;\n`,
  "src/components/IconButton.tsx": `import { Button } from "./Button";\n\nexport const IconButton = () => <Button label="★" />;\n`,
  "src/main.tsx": `import { App } from "./App";\n\nexport default App;\n`,
};

/** Builds the fixture in `dir` (created; it must be empty or missing). */
export function makeGitFixture(dir: string, opts: GitFixtureOptions = {}): GitFixture {
  const provider: Provider = opts.provider ?? "github";
  mkdirSync(dir, { recursive: true });
  const base = realpathSync(dir);
  const root = join(base, "demo");
  const origin = join(base, "origin.git");
  mkdirSync(root);
  const g = runner(root);
  g(["init", "-q", "-b", "main"]);
  g(["config", "user.name", PEOPLE.alice.name]);
  g(["config", "user.email", PEOPLE.alice.email]);
  g(["config", "commit.gpgsign", "false"]);

  const scratch = mkdtempSync(join(tmpdir(), "pv-fixture-"));
  const blobCache = new Map<string, string>();
  const blob = (content: string | Buffer): string => {
    const key = typeof content === "string" ? `s:${content}` : `b:${content.toString("base64")}`;
    const hit = blobCache.get(key);
    if (hit) return hit;
    const sha = g(["hash-object", "-w", "--stdin"], { input: content });
    blobCache.set(key, sha);
    return sha;
  };

  const shas: Record<string, string> = {};
  const trees: Record<string, string> = {};
  const files: Record<string, Files> = {};
  /** Writes a commit: `from`'s files (or none) with `changes` (null deletes); its sha under `name`. */
  const commit = (name: string, c: { parents: string[]; from?: string; changes: Record<string, string | Buffer | null>; who: Who; date: string; subject: string; body?: string; bulk?: [number, string] }) => {
    const index = join(scratch, `index-${name}`);
    const env = { GIT_INDEX_FILE: index };
    const start = c.from ?? c.parents[0];
    if (start) g(["read-tree", trees[start]!], { env });
    else g(["read-tree", "--empty"], { env });
    const state: Files = new Map(start ? files[start] : []);
    const lines: string[] = [];
    for (const [path, content] of Object.entries(c.changes)) {
      if (content === null) {
        lines.push(`0 ${"0".repeat(40)}\t${path}`);
        state.delete(path);
      } else {
        lines.push(`100644 ${blob(content)}\t${path}`);
        state.set(path, content);
      }
    }
    if (c.bulk) {
      const sha = blob(c.bulk[1]);
      for (let i = 0; i < c.bulk[0]; i++) lines.push(`100644 ${sha}\tbulk/f${String(i).padStart(4, "0")}.txt`);
    }
    if (lines.length) g(["update-index", "--index-info"], { env, input: lines.join("\n") + "\n" });
    const tree = g(["write-tree"], { env });
    const who = PEOPLE[c.who];
    const message = c.body ? `${c.subject}\n\n${c.body}\n` : `${c.subject}\n`;
    const sha = g(["commit-tree", tree, ...c.parents.flatMap((p) => ["-p", shas[p]!])], {
      env: { GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, GIT_AUTHOR_DATE: c.date, GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email, GIT_COMMITTER_DATE: c.date },
      input: message,
    });
    shas[name] = sha;
    trees[name] = tree;
    files[name] = state;
    return sha;
  };

  const template = opts.template ? readTemplate(resolve(opts.template)) : undefined;
  const initial: Record<string, string | Buffer> = {};
  for (const [p, t] of template ?? Object.entries(PLAIN)) initial[p] = t;
  // the history edits these two files: a template without them (next-app) gets the plain ones (test report m8)
  for (const p of ["src/App.tsx", "src/components/Button.tsx"]) initial[p] ??= PLAIN[p]!;
  initial["README.md"] = "# Demo\n\nA small project for the Git panel's tests. Teh typo is on purpose.\n";
  initial[".gitignore"] = ".explorer/\nnode_modules/\n.env\n";
  initial["src/old-name.ts"] = "export const named = 'a file that gets renamed';\nexport const lines = [1, 2, 3];\n";
  const text = (p: string) => {
    for (const n of Object.keys(shas).reverse()) {
      const v = files[n]?.get(p);
      if (v !== undefined) return v.toString();
    }
    return String(initial[p] ?? "");
  };
  const append = (p: string, line: string, at?: string) => ({ [p]: `${at !== undefined ? files[at]!.get(p)!.toString() : text(p)}${line}\n` });

  commit("A", { parents: [], changes: initial, who: "alice", date: DAY(1), subject: "Initial commit" });
  commit("B", { parents: ["A"], changes: append("src/components/Button.tsx", "export const BUTTON_VARIANTS = [\"primary\", \"ghost\"] as const;", "A"), who: "alice", date: DAY(2), subject: "Add the button variants" });
  commit("K", { parents: ["B"], changes: { "skew.txt": "committed with a clock set back\n" }, who: "zoe", date: "2025-12-30T08:00:00+00:00", subject: "Skewed clock" });
  commit("C", { parents: ["B"], changes: { "src/components/Login.tsx": "export function Login() {\n  return <form>Login</form>;\n}\n" }, who: "bob", date: DAY(3), subject: "Add login form" });
  commit("D", {
    parents: ["C"],
    changes: {
      "src/components/Login.tsx": "export function Login() {\n  return (\n    <form>\n      <input name=\"user\" required />\n      Login\n    </form>\n  );\n}\n",
      ...append("src/App.tsx", "export const LOGIN_ROUTE = \"/login\";", "B"),
    },
    who: "bob",
    date: DAY(4),
    subject: "Validate the login form",
    body: "The form checks that a user name is given before it submits.\n\nThe server still validates it: this is only a hint for people.\n\nRefs: the login story.",
  });
  // the merge's tree: main (B) with what feat/login changed
  commit("M1", {
    parents: ["B", "D"],
    from: "D",
    changes: {},
    who: "alice",
    date: DAY(5),
    subject: "Merge pull request #7 from acme/feat/login",
    body: provider === "gitlab" ? "Add login\n\nSee merge request acme/demo!7" : "Add login",
  });
  commit("R1", { parents: ["M1"], changes: { "RELEASE.md": "# Release 1.0\n" }, who: "zoe", date: DAY(6), subject: "Prepare release 1.0" });
  commit("E", { parents: ["M1"], changes: { "src/old-name.ts": null, "src/new-name.ts": text("src/old-name.ts") }, who: "alice", date: DAY(7), subject: "Rename old-name to new-name" });
  commit("F", { parents: ["E"], changes: { "src/components/Search.tsx": "export const Search = () => <input type=\"search\" />;\n" }, who: "bob", date: DAY(8), subject: "Add search box" });
  commit("G", { parents: ["F"], changes: append("src/components/Search.tsx", "export const SEARCH_DELAY = 300;"), who: "bob", date: DAY(9), subject: "Search as you type" });
  commit("G2", { parents: ["G"], changes: append("src/components/Search.tsx", "export const HIGHLIGHT = true;"), who: "bob", date: DAY(10), subject: "Highlight search matches" });
  commit("T", { parents: ["E"], changes: { "README.md": text("README.md").replace("Teh", "The") }, who: "zoe", date: DAY(11), subject: "Fix typo in README" });
  commit("X1", { parents: ["E"], changes: { "exp.txt": "an experiment\n" }, who: "bob", date: DAY(11, 14), subject: "Experiment" });
  commit("H", { parents: ["E"], changes: append("src/App.tsx", "export const TITLE = \"Demo\";", "E"), who: "alice", date: DAY(12), subject: "Fix typo (#9)" });
  commit("M2", { parents: ["H", "R1", "X1"], from: "H", changes: { "RELEASE.md": "# Release 1.0\n", "exp.txt": "an experiment\n" }, who: "alice", date: DAY(13), subject: "Merge release/1.0 and exp/x" });
  commit("W1", {
    parents: ["M2"],
    changes: { "src/odd dir/-#100% ü.ts": "export const odd = 'a path with spaces, #, %, unicode and a leading -';\n" },
    who: "zoe",
    date: DAY(14),
    subject: "Tab\there \"quotes\" <b>html</b> 🚀",
  });
  commit("W2", { parents: ["W1"], changes: { "README.md": `${files.W1!.get("README.md")}\nMore to come.\n` }, who: "alice", date: DAY(15), subject: "" });
  commit("BIN", { parents: ["W2"], changes: { "assets/logo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 1, 2, 3]) }, who: "alice", date: DAY(16), subject: "Add the logo" });
  commit("DEL", { parents: ["BIN"], changes: { "exp.txt": null }, who: "bob", date: DAY(17), subject: "Remove the experiment file" });
  let tip = "DEL";
  if (opts.bulk !== false) {
    commit("BIG", { parents: ["DEL"], changes: {}, bulk: [2100, "generated\n"], who: "alice", date: DAY(18), subject: "Generate 2,100 files" });
    tip = "BIG";
  }
  commit("I", { parents: [tip], changes: append("src/App.tsx", "export const FOOTER = \"© acme\";", "H"), who: "alice", date: DAY(19), subject: "Polish the header" });
  commit("O1", { parents: [], changes: { "docs/index.md": "# Docs\n" }, who: "zoe", date: DAY(2, 12), subject: "Start the docs" });
  commit("O2", { parents: ["O1"], changes: { "docs/getting-started.md": "# Getting started\n" }, who: "zoe", date: DAY(3, 12), subject: "Docs: getting started" });

  const refs: Record<string, string> = { main: "I", "feat/login": "D", "feat/search": "G2", "fix/typo": "T", "exp/x": "X1", "old/skew": "K", "orphan/docs": "O2" };
  for (const [b, n] of Object.entries(refs)) g(["update-ref", `refs/heads/${b}`, shas[n]!]);
  g(["update-ref", "refs/tags/v0.1", shas.B!]);
  g(["tag", "-a", "-m", "Release 1.0", "v1.0", shas.M1!], { env: { GIT_COMMITTER_NAME: PEOPLE.alice.name, GIT_COMMITTER_EMAIL: PEOPLE.alice.email, GIT_COMMITTER_DATE: DAY(5, 11) } });

  // origin: a bare repo, reached through insteadOf so the configured URL names the host
  const url = provider === "gitlab" ? "https://gitlab.com/acme/demo.git" : provider === "github" ? "https://github.com/acme/demo.git" : provider === "selfhosted" ? `https://${SELF_HOST}/qt/ca/demo.git` : "https://git.example.test/acme/demo.git";
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin], { env: { ...process.env, ...CLEAN_ENV } });
  g(["remote", "add", "origin", url]);
  g(["config", `url.${origin}.insteadOf`, url]);
  const requestRef = provider === "gitlab" || provider === "selfhosted" ? "refs/merge-requests/12/head" : "refs/pull/12/head";
  g(["push", "-q", "origin", `${shas.I}:refs/heads/main`, `${shas.D}:refs/heads/feat/login`, `${shas.G}:refs/heads/feat/search`, `${shas.R1}:refs/heads/release/1.0`, `${shas.X1}:refs/heads/exp/x`, `${shas.G}:${requestRef}`]);
  g(["fetch", "-q", "origin"]);
  g(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
  for (const b of ["main", "feat/login", "feat/search", "exp/x"]) {
    g(["config", `branch.${b}.remote`, "origin"]);
    g(["config", `branch.${b}.merge`, `refs/heads/${b}`]);
  }
  g(["push", "-q", "origin", "--delete", "exp/x"]);
  g(["fetch", "-q", "--prune", "origin"]);

  if (opts.branches) {
    const lines = Array.from({ length: opts.branches }, (_, i) => `create refs/heads/many/b${String(i).padStart(4, "0")} ${shas[i % 2 ? "G" : "T"]}`);
    g(["update-ref", "--stdin"], { input: lines.join("\n") + "\n" });
  }
  if (opts.big) appendBig(g, shas, opts.big);

  // the working tree at main
  g(["reset", "-q", "--hard", "main"]);
  rmSync(scratch, { recursive: true, force: true });

  const world: FakeWorld = {
    gh: provider === "github" ? "ok" : "missing",
    glab: provider === "gitlab" || provider === "selfhosted" ? "ok" : "missing",
    ...(provider === "selfhosted" ? { hosts: { glab: [SELF_HOST] } } : {}),
    requests: [
      {
        number: 12,
        title: "Search the list",
        author: "bob",
        sha: shas.G!,
        headBranch: "feat/search",
        baseBranch: "main",
        state: "open",
        reviewers: ["eve"],
        body: "Adds a **search field** to the list.\n\n- filters as you type\n- `Esc` clears it\n\nSee https://example.test/spec for the design.",
        checks: [
          { name: "build", state: "passed" },
          { name: "test", state: "failed" },
        ],
        comments: [{ author: "alice", body: "Looks good, one nit on the empty state." }],
        files: [
          { path: "src/Search.tsx", status: "added", additions: 24, deletions: 0 },
          { path: "src/App.tsx", status: "modified", additions: 3, deletions: 1 },
        ],
      },
      { number: 7, title: "Add login", author: "bob", sha: shas.D!, headBranch: "feat/login", baseBranch: "main", state: "merged", mergedAt: DAY(5) },
    ],
    commitRequests: { [shas.C!]: [7], [shas.D!]: [7], [shas.M1!]: [7] },
    me: { gh: "eve", glab: "eve" },
  };
  const worldFile = join(base, "fake-host.json");
  writeFileSync(worldFile, JSON.stringify(world, null, 2));
  return { root, origin, url, provider, shas, worldFile, world };
}

/**
 * `n` more commits on main with fast-import (a side commit merged back every 50): one process for
 * the lot. Each adds a line to `big.txt`; dates go up a minute at a time after the history's end.
 */
function appendBig(g: ReturnType<typeof runner>, shas: Record<string, string>, n: number) {
  const parts: string[] = [];
  let mark = 0;
  let prev = `${shas.I}`;
  const t0 = Date.parse(DAY(20)) / 1000;
  const who = `${PEOPLE.alice.name} <${PEOPLE.alice.email}>`;
  const data = (s: string) => `data ${Buffer.byteLength(s)}\n${s}\n`;
  let side = 0;
  for (let i = 1; i <= n; i++) {
    const when = `${t0 + i * 60} +0000`;
    if (i % 50 === 0 && i < n) {
      // a side commit from the previous tip, merged back by the next one
      side = ++mark;
      parts.push(`commit refs/heads/big-side\nmark :${side}\nauthor ${who} ${when}\ncommitter ${who} ${when}\n${data(`Side work ${i}`)}from ${prev}\nM 644 inline side.txt\n${data(`side ${i}\n`)}`);
      i++;
      const m = ++mark;
      const w2 = `${t0 + i * 60} +0000`;
      parts.push(`commit refs/heads/main\nmark :${m}\nauthor ${who} ${w2}\ncommitter ${who} ${w2}\n${data(`Merge side work ${i - 1}`)}from ${prev}\nmerge :${side}\nM 644 inline big.txt\n${data(`line ${i}\n`)}`);
      prev = `:${m}`;
      continue;
    }
    const m = ++mark;
    parts.push(`commit refs/heads/main\nmark :${m}\nauthor ${who} ${when}\ncommitter ${who} ${when}\n${data(`Big commit ${i}`)}from ${prev}\nM 644 inline big.txt\n${data(`line ${i}\n`)}`);
    prev = `:${m}`;
  }
  g(["fast-import", "--quiet", "--force"], { input: parts.join("") });
  g(["update-ref", "-d", "refs/heads/big-side"]);
  shas.BIGTIP = g(["rev-parse", "refs/heads/main"]);
}

// ── CLI ───────────────────────────────────────────────────────────────────────────────────────────
if (import.meta.main) {
  const args = process.argv.slice(2);
  const dir = args.find((a, i) => !a.startsWith("--") && !["--provider", "--big", "--branches", "--template"].includes(args[i - 1] ?? ""));
  if (!dir) {
    console.error("usage: bun packages/scanner/test/gitFixture.ts <dir> [--provider github|gitlab|none|selfhosted] [--big N] [--branches N] [--template <folder>] [--no-bulk]");
    process.exit(2);
  }
  const val = (k: string) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  if (existsSync(dir) && statSync(dir).isDirectory() && readdirSync(dir).length) {
    console.error(`${dir} isn't empty`);
    process.exit(2);
  }
  const fx = makeGitFixture(dir, {
    provider: (val("--provider") as Provider | undefined) ?? "github",
    big: val("--big") ? Number(val("--big")) : undefined,
    branches: val("--branches") ? Number(val("--branches")) : undefined,
    template: val("--template"),
    bulk: !args.includes("--no-bulk"),
  });
  console.log(JSON.stringify({ root: fx.root, origin: fx.origin, url: fx.url, worldFile: fx.worldFile, shas: fx.shas }, null, 2));
}

/** A copy of a template folder for tests that need one on disk. */
export const copyTemplate = (from: string, to: string) => cpSync(from, to, { recursive: true, filter: (s) => !s.includes("node_modules") && !s.includes(".explorer") });
