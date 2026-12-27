import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitBranchFlow, GitCommitDetails, GitLocate, GitLogPage, GitRefs, GitResolve } from "@pervidere/schema";
import { gitStats, readOnlyRefusal, resetGitPath } from "../src/git.ts";
import { clearGitLogCache, dateParam, gitLogRequest, isLogRef, LOG_PREFIX, logArgs, parseDecorations, parseFollowNames, parseLog, parseLogQuery, parseTrack, resolveCandidates, setLogTimeout } from "../src/gitLog.ts";
import { repoPath } from "../src/repoPath.ts";
import { CLEAN_ENV, makeGitFixture } from "./gitFixture.ts";

/* The Git panel's read API (spec F1, review A2–A7, A18–A20). */
const tmp = mkdtempSync(join(tmpdir(), "pv-gitlog-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const fx = makeGitFixture(join(tmp, "a"));
const S = fx.shas;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...CLEAN_ENV } }).trim();

async function call<T>(sub: string, params: Record<string, string | string[]>, root = fx.root): Promise<{ status: number; body: T }> {
  const sp = new URLSearchParams();
  if (root) sp.set("path", root);
  for (const [k, v] of Object.entries(params)) for (const x of [v].flat()) sp.append(k, x);
  const r = await gitLogRequest(sub, "GET", sp);
  return r as { status: number; body: T };
}
const log = async (params: Record<string, string | string[]> = {}, root = fx.root) => (await call<GitLogPage>("/log", { limit: "1000", ...params }, root)).body;
const name = (sha: string) => Object.entries(S).find(([, v]) => v === sha)?.[0] ?? sha.slice(0, 7);

describe("pure parts", () => {
  test("decorations, tracking, refs, dates", () => {
    expect(parseDecorations("HEAD -> refs/heads/main, refs/remotes/origin/main, refs/remotes/origin/HEAD, tag: refs/tags/v1.0, refs/stash, refs/pervidere/fetch/1-1")).toEqual([
      { kind: "head", name: "main" },
      { kind: "remote", name: "origin/main" },
      { kind: "tag", name: "v1.0" },
    ]);
    expect(parseDecorations("HEAD, refs/heads/x")).toEqual([{ kind: "head", name: "HEAD" }, { kind: "local", name: "x" }]);
    expect(parseTrack("[ahead 1, behind 2]")).toEqual({ ahead: 1, behind: 2 });
    expect(parseTrack("[gone]")).toEqual({ gone: true });
    expect(parseTrack("")).toEqual({});
    for (const ok of ["HEAD", "a".repeat(40), "refs/heads/feat/x", "refs/remotes/origin/main", "refs/tags/v1.0"]) expect(isLogRef(ok)).toBe(true);
    for (const no of ["--output=/tmp/x", "-n", "main..x", "a b", "x\0y", "main", "refs/heads/-x", "refs/notes/x", "g".repeat(40), "refs/heads/a..b"]) expect([no, isLogRef(no)]).toEqual([no, false]);
    expect(dateParam("2026-01-05", true)).toBe("2026-01-05T23:59:59");
    expect(dateParam("2026-02-30", false)).toBe(false);
    expect(dateParam("yesterday; rm -rf", false)).toBe(false);
  });
  test("F10.2 follow names parse", () => {
    const a = "a".repeat(40);
    const b = "b".repeat(40);
    expect([...parseFollowNames(`\x01${a}\0\nsrc/new name.ts\0\x01${b}\0\nsrc/old-name.ts\0`)]).toEqual([
      [a, "src/new name.ts"],
      [b, "src/old-name.ts"],
    ]);
    expect(parseFollowNames("").size).toBe(0);
  });
  test("F1.8 a record with every odd character but NUL parses", () => {
    const odd = "Tab\there \"q\" <b>x</b> 🚀 Zoë\r\n|%x00";
    const out = `${"a".repeat(40)}\0${"b".repeat(40)} ${"c".repeat(40)}\0Zoë Ünïcode\0z@x\0d1\0d2\0HEAD -> refs/heads/m\0${odd}\0${"d".repeat(40)}\0\0A\0a@x\0d1\0d2\0\0\0`;
    const list = parseLog(out);
    expect(list.map((c) => [c.subject, c.parents.length, c.author])).toEqual([
      [odd, 2, "Zoë Ünïcode"],
      ["", 0, "A"],
    ]);
  });
  test("F1.6 hostile queries are refused by parseLogQuery", () => {
    const q = (s: string) => parseLogQuery(new URLSearchParams(s));
    for (const s of ["ref=--output=/tmp/x", "ref=-n", "ref=main..x", "ref=a%20b", "ref=x%00y", "file=/etc/passwd", "file=a%00b", "file=a%0Ab", "limit=0", "limit=1e9", "limit=1001", "skip=-1", "since=yesterday;%20rm%20-rf", "since=2026-01-05&until=2026-01-03", "fp=zz", `${Array.from({ length: 21 }, () => "ref=HEAD").join("&")}`, "author=a%0Ab", `grep=${"x".repeat(201)}`]) {
      expect([s, "error" in q(s)]).toEqual([s, true]);
    }
    const okq = q("author=--all&grep=-n%201&ref=HEAD&file=src/App.tsx&follow=1");
    expect("error" in okq).toBe(false);
    // user text only inside one --key=value argument
    const args = logArgs(okq as never, "src/App.tsx", { skip: 0, max: 10 });
    expect(args).toContain("--author=--all");
    expect(args).toContain("--grep=-n 1");
    expect(args.slice(args.indexOf("--end-of-options"))).toEqual(["--end-of-options", "HEAD", "--", "src/App.tsx"]);
  });
  test("resolve candidates and path containment", () => {
    expect(resolveCandidates(" 1A2B3C4 ")).toEqual({ sha: "1a2b3c4", name: "1A2B3C4" });
    expect(resolveCandidates("ab")).toEqual({ name: "ab" });
    expect(resolveCandidates("; rm -rf /")).toEqual({});
    expect(resolveCandidates("--all")).toEqual({});
    expect("error" in resolveCandidates("a\nb")).toBe(true);
    expect(repoPath(fx.root, fx.root, "src/App.tsx")).toBe("src/App.tsx");
    expect(repoPath(fx.root, fx.root, "../../outside")).toBeUndefined();
    expect(repoPath(fx.root, fx.root, "/etc/passwd")).toBeUndefined();
  });
  test("F1.14 / A23 every command the reads build passes the read-only guard", () => {
    const q = parseLogQuery(new URLSearchParams("author=a&file=x&follow=1")) as never;
    for (const args of [logArgs(q, "x", { skip: 5, max: 10 }), logArgs(q, "x", { skip: 0, max: 10, names: true }), logArgs(q, undefined, { skip: 0, max: 10, locate: true }), ["for-each-ref", "--count=2001", "refs/heads"], ["cat-file", "--batch-check=%(objectname)"], ["rev-parse", "--disambiguate=abcd"], ["show", "--format=", "-z", "--name-status", "x"], ["merge-base", "a", "b"], ["rev-list", "--ancestry-path", "a..b"], ["config", "--get", "user.name"], ["symbolic-ref", "-q", "HEAD"], ["status", "--porcelain"]]) {
      expect([args[0], readOnlyRefusal(fx.root, args)]).toEqual([args[0], undefined]);
    }
    expect(LOG_PREFIX).toContain("--decorate-refs=HEAD");
  });
});

describe("refs and log against the fixture", () => {
  test("F1.1 /refs", async () => {
    const { status, body: r } = await call<GitRefs>("/refs", {});
    expect(status).toBe(200);
    expect(r.local.map((b) => b.name).sort()).toEqual(["exp/x", "feat/login", "feat/search", "fix/typo", "main", "old/skew", "orphan/docs"]);
    const by = (n: string) => r.local.find((b) => b.name === n)!;
    expect(by("main").current).toBe(true);
    expect([by("feat/search").upstream, by("feat/search").ahead, by("feat/search").behind]).toEqual(["origin/feat/search", 1, undefined]);
    expect(by("exp/x").gone).toBe(true);
    expect(by("feat/login").base?.ahead).toBe(0);
    expect(by("feat/login").base!.behind).toBeGreaterThan(0);
    expect(by("fix/typo").base).toEqual({ ahead: 1, behind: Number(git(fx.root, "rev-list", "--count", `${S.T}..main`)) });
    expect(r.remote.map((b) => b.name)).toContain("origin/release/1.0");
    expect(r.remote.some((b) => b.name.endsWith("/HEAD"))).toBe(false);
    expect(r.tags.map((t) => [t.name, t.annotated, t.sha])).toEqual([
      ["v1.0", true, S.M1],
      ["v0.1", false, S.B],
    ]);
    expect([r.base, r.me, r.head?.branch, r.fingerprint?.length]).toEqual(["main", "Alice Example", "main", 32]);
  });
  test("F1.2 /log: every commit once, children before parents, parents in order, labels", async () => {
    const p = await log();
    const all = git(fx.root, "rev-list", "--branches", "--remotes", "--tags", "HEAD").split("\n");
    expect(p.commits.length).toBe(all.length);
    expect(new Set(p.commits.map((c) => c.sha)).size).toBe(all.length);
    const at = new Map(p.commits.map((c, i) => [c.sha, i]));
    for (const c of p.commits) for (const parent of c.parents) expect(at.get(parent)! > at.get(c.sha)!).toBe(true);
    expect(p.commits.find((c) => c.sha === S.M2)!.parents).toEqual([S.H, S.R1, S.X1]);
    const tip = p.commits.find((c) => c.sha === S.I)!;
    expect(tip.refs).toContainEqual({ kind: "head", name: "main" });
    expect(tip.refs).toContainEqual({ kind: "remote", name: "origin/main" });
    expect(p.commits.find((c) => c.sha === S.M1)!.refs).toContainEqual({ kind: "tag", name: "v1.0" });
    expect([p.more, p.filtered]).toEqual([false, false]);
    // clock skew: K (older date) still comes before its parent B
    expect(at.get(S.K!)! < at.get(S.B!)!).toBe(true);
  });
  test("F1.3 pages concatenate to the whole; F1.4 a stale fp", async () => {
    const whole = (await log()).commits.map((c) => c.sha);
    const got: string[] = [];
    let fp = "";
    for (let skip = 0; ; skip += 5) {
      const p = (await call<GitLogPage>("/log", { limit: "5", skip: String(skip), ...(fp ? { fp } : {}) })).body;
      if (fp) expect(p.fingerprint).toBe(fp);
      fp = p.fingerprint;
      got.push(...p.commits.map((c) => c.sha));
      if (!p.more) break;
    }
    expect(got).toEqual(whole);
    const copy = makeGitFixture(join(tmp, "stale"), { bulk: false });
    const first = (await call<GitLogPage>("/log", { limit: "5" }, copy.root)).body;
    git(copy.root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "new");
    await Bun.sleep(1100); // the fingerprint is memoised for 1 s
    const later = (await call<GitLogPage>("/log", { limit: "5", skip: "5", fp: first.fingerprint }, copy.root)).body;
    expect([later.stale, later.commits.length]).toEqual([true, 0]);
  });
  test("F1.5 filters", async () => {
    const shas = async (p: Record<string, string | string[]>) => (await log(p)).commits.map((c) => name(c.sha));
    expect((await shas({ ref: "refs/heads/feat/search" })).sort()).toEqual(["A", "B", "C", "D", "E", "F", "G", "G2", "M1"].sort());
    expect(new Set((await log({ author: "bob" })).commits.map((c) => c.author))).toEqual(new Set(["Bob Builder"]));
    expect((await shas({ grep: "login" })).sort()).toEqual(["C", "D", "M1"].sort());
    expect((await shas({ since: "2026-01-03", until: "2026-01-05" })).sort()).toEqual(["C", "D", "M1", "O2"].sort());
    expect(await shas({ file: "src/App.tsx" })).toEqual(git(fx.root, "log", "--topo-order", "--format=%H", "--branches", "--remotes", "--tags", "HEAD", "--", "src/App.tsx").split("\n").map(name));
    expect(await shas({ file: "src/new-name.ts", follow: "1" })).toEqual(["E", "A"]);
    // F10.2 before the rename each commit names the file's old path
    expect((await log({ file: "src/new-name.ts", follow: "1" })).commits.map((c) => [name(c.sha), c.path])).toEqual([
      ["E", undefined],
      ["A", "src/old-name.ts"],
    ]);
    expect(await shas({ file: "src/new-name.ts" })).toEqual(["E"]);
    for (const k of ["author=x", "grep=x", "since=2026-01-01", "until=2026-01-30", "file=README.md"]) {
      const [kk, v] = k.split("=");
      expect([k, (await log({ [kk!]: v! })).filtered]).toEqual([k, true]);
    }
    // A4: literal pathspecs; a folder has no --follow
    expect((await log({ file: "src/*.tsx" })).commits).toEqual([]);
    expect((await log({ file: ":(exclude)src" })).commits).toEqual([]);
    expect((await log({ file: "src/components", follow: "1" })).commits.length).toBeGreaterThan(2);
  });
  test("F10 file history pages past a rename (--follow with paging, code review B1)", async () => {
    const repo = join(tmp, "follow-pages");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    const commit = (m: string) => git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "-am", m);
    for (let i = 1; i <= 3; i++) {
      writeFileSync(join(repo, "a.txt"), `${"line\n".repeat(20)}${i}\n`);
      if (i === 1) git(repo, "add", "a.txt");
      commit(`a${i}`);
    }
    git(repo, "mv", "a.txt", "b.txt");
    commit("rename");
    for (let i = 4; i <= 5; i++) {
      writeFileSync(join(repo, "b.txt"), `${"line\n".repeat(20)}${i}\n`);
      commit(`b${i}`);
    }
    const whole = (await log({ file: "b.txt", follow: "1" }, repo)).commits.map((c) => c.subject);
    expect(whole).toEqual(["b5", "b4", "rename", "a3", "a2", "a1"]);
    const got: [string, string | undefined][] = [];
    for (let skip = 0; ; skip += 2) {
      const p = (await call<GitLogPage>("/log", { file: "b.txt", follow: "1", limit: "2", skip: String(skip) }, repo)).body;
      got.push(...p.commits.map((c): [string, string | undefined] => [c.subject, c.path]));
      if (!p.more) break;
      expect(skip).toBeLessThan(10);
    }
    expect(got).toEqual([
      ["b5", undefined],
      ["b4", undefined],
      ["rename", undefined],
      ["a3", "a.txt"],
      ["a2", "a.txt"],
      ["a1", "a.txt"],
    ]);
    // locate under the same query still finds a commit from before the rename
    expect((await call<GitLocate>("/locate", { sha: git(repo, "rev-parse", "HEAD~5"), file: "b.txt", follow: "1" }, repo)).body).toEqual({ index: 5 });
  });
  test("a ref of the filter that's gone is named in the answer (code review B3)", async () => {
    const p = await log({ ref: ["refs/heads/gone/x", "refs/heads/main"] });
    expect([p.commits.length, p.code, p.ref]).toEqual([0, "bad_ref", "refs/heads/gone/x"]);
    expect(p.error).toContain("bad revision");
  });
  test("F1.6 hostile input answers 400 with no git process", async () => {
    const before = gitStats.calls;
    const cases: [string, Record<string, string | string[]>][] = [
      ["/log", { ref: "--output=/tmp/x" }],
      ["/log", { ref: "-n" }],
      ["/log", { ref: "main..x" }],
      ["/log", { ref: "a b" }],
      ["/log", { ref: "x\0y" }],
      ["/log", { limit: "0" }],
      ["/log", { limit: "1e9" }],
      ["/log", { skip: "-1" }],
      ["/log", { since: "yesterday; rm -rf" }],
      ["/log", { ref: Array.from({ length: 21 }, () => "HEAD") }],
      ["/log", { file: "/etc/passwd" }],
      ["/log", { file: "a\0b" }],
      ["/log", { file: "a\nb" }],
      ["/commit", { sha: "--all" }],
      ["/commit", { sha: "g123" }],
      ["/commit", { sha: S.D!, against: "main" }],
      ["/locate", { sha: "HEAD" }],
      ["/resolve", { q: "a\nb" }],
      ["/branch-flow", { ref: "main" }],
    ];
    for (const [sub, p] of cases) expect([sub, JSON.stringify(p).slice(0, 60), (await call(sub, p)).status]).toEqual([sub, JSON.stringify(p).slice(0, 60), 400]);
    expect(gitStats.calls).toBe(before);
    expect((await call("/log", {}, "")).status).toBe(400);
    // contained but outside the repository: refused after the (process-free) containment check
    expect((await call("/log", { file: "../../outside" })).status).toBe(400);
    expect(gitStats.calls).toBe(before);
    // option-looking text is text
    expect((await call<GitLogPage>("/log", { author: "--all" })).body.commits).toEqual([]);
    expect((await call<GitLogPage>("/log", { grep: "-n 1" })).status).toBe(200);
  });
  test("F1.7 user config doesn't change the answer (A5)", async () => {
    const cfg = makeGitFixture(join(tmp, "cfg"));
    for (const [k, v] of [["log.showSignature", "true"], ["color.ui", "always"], ["log.decorate", "short"], ["i18n.logOutputEncoding", "latin1"], ["core.quotePath", "true"], ["log.mailmap", "true"], ["log.excludeDecoration", "refs/tags/"], ["log.follow", "true"], ["log.abbrevCommit", "true"]]) git(cfg.root, "config", k!, v!);
    clearGitLogCache();
    for (const p of [{}, { file: "src/App.tsx" }, { ref: "refs/heads/feat/login" }] as Record<string, string>[]) expect(JSON.stringify(await log(p, cfg.root))).toBe(JSON.stringify(await log(p)));
    const c1 = (await call<GitCommitDetails>("/commit", { sha: S.W1! }, cfg.root)).body;
    const c2 = (await call<GitCommitDetails>("/commit", { sha: S.W1! })).body;
    expect(JSON.stringify(c1)).toBe(JSON.stringify(c2));
  });
  test("F1.8 odd subjects survive", async () => {
    const p = await log();
    expect(p.commits.find((c) => c.sha === S.W2)!.subject).toBe("");
    expect(p.commits.find((c) => c.sha === S.W1)!.subject).toBe("Tab\there \"quotes\" <b>html</b> 🚀");
    expect(p.commits.find((c) => c.sha === S.W1)!.author).toBe("Zoë Ünïcode");
  });
});

describe("commit, resolve, locate, flow", () => {
  test("F1.9 /commit", async () => {
    const m1 = (await call<GitCommitDetails>("/commit", { sha: S.M1! })).body;
    expect(m1.commit!.parents).toEqual([S.B, S.D]);
    expect(m1.commit!.body).toBe("Add login");
    expect(m1.against).toBe(S.B);
    expect(m1.files.map((f) => f.path).sort()).toEqual(git(fx.root, "diff", "--name-only", S.B!, S.M1!).split("\n").sort());
    expect(m1.branches).toContain("main");
    const p2 = (await call<GitCommitDetails>("/commit", { sha: S.M1!, against: S.D! })).body;
    expect(p2.files).toEqual([]);
    const e = (await call<GitCommitDetails>("/commit", { sha: S.E! })).body;
    expect(e.files).toEqual([{ path: "src/new-name.ts", status: "renamed", from: "src/old-name.ts", additions: 0, deletions: 0 }]);
    const a = (await call<GitCommitDetails>("/commit", { sha: S.A! })).body;
    expect(a.against).toBeUndefined();
    expect(a.files.every((f) => f.status === "added")).toBe(true);
    expect(a.files.map((f) => f.path).sort()).toEqual(git(fx.root, "ls-tree", "-r", "--name-only", S.A!).split("\n").sort());
    const big = (await call<GitCommitDetails>("/commit", { sha: S.BIG! })).body;
    expect([big.files.length, big.filesTruncated]).toEqual([2000, 2100]);
    const d = (await call<GitCommitDetails>("/commit", { sha: S.D! })).body;
    expect(d.commit!.body.split("\n\n").length).toBe(3);
    expect(d.files.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual(
      git(fx.root, "show", "--numstat", "--format=", S.D!)
        .split("\n")
        .map((l) => l.split("\t"))
        .map(([ad, de, p]) => [p, "modified", Number(ad), Number(de)]),
    );
    // A7: against must be a parent
    expect((await call("/commit", { sha: S.M1!, against: S.A! })).status).toBe(400);
  });
  test("a root commit lists its files whatever log.showRoot says (code review N8)", async () => {
    const repo = join(tmp, "showroot");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "log.showRoot", "false");
    writeFileSync(join(repo, "a.txt"), "a\n");
    git(repo, "add", "a.txt");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "first");
    const d = (await call<GitCommitDetails>("/commit", { sha: git(repo, "rev-parse", "HEAD") }, repo)).body;
    expect(d.files).toEqual([{ path: "a.txt", status: "added", additions: 1, deletions: 0 }]);
  });
  test("files outside a sub-folder project are marked outside", async () => {
    const r = (await call<GitCommitDetails>("/commit", { sha: S.D! }, join(fx.root, "src"))).body;
    expect(r.files.find((f) => f.path === "components/Login.tsx")?.outside).toBeUndefined();
    const readme = (await call<GitCommitDetails>("/commit", { sha: S.T! }, join(fx.root, "src"))).body;
    expect(readme.files).toEqual([{ path: "../README.md", status: "modified", additions: 1, deletions: 1, outside: true }]);
  });
  test("F1.10 /resolve, at most 4 processes each (A2)", async () => {
    const res = async (q: string) => {
      const before = gitStats.calls;
      const r = (await call<GitResolve>("/resolve", { q })).body;
      expect([q, gitStats.calls - before <= 4]).toEqual([q, true]);
      return r;
    };
    expect((await res(S.D!)).matches.map((m) => [m.kind, m.commit.sha])).toEqual([["commit", S.D]]);
    expect((await res(S.D!.slice(0, 7))).matches.map((m) => m.commit.sha)).toEqual([S.D]);
    expect((await res(` ${S.D!.slice(0, 7).toUpperCase()} `)).matches.map((m) => m.commit.sha)).toEqual([S.D]);
    expect((await res(git(fx.root, "rev-parse", `${S.D}^{tree}`))).matches).toEqual([]);
    expect((await res("feat/search")).matches.map((m) => [m.kind, m.commit.sha])).toEqual([["branch", S.G2]]);
    expect((await res("v1.0")).matches.map((m) => [m.kind, m.commit.sha])).toEqual([["tag", S.M1]]);
    expect((await res("origin/release/1.0")).matches.map((m) => [m.kind, m.commit.sha])).toEqual([["remote", S.R1]]);
    expect((await res("feat")).matches).toEqual([]); // A2a: prefixes of names don't match
    expect((await res("nope")).matches).toEqual([]);
    expect((await res("ab")).matches).toEqual([]);
    // HEAD and relative revisions, as IntelliJ's Go to takes them (code review N7)
    expect((await res("HEAD")).matches.map((m) => m.commit.sha)).toEqual([git(fx.root, "rev-parse", "HEAD")]);
    expect((await res("HEAD~1")).matches.map((m) => m.commit.sha)).toEqual([git(fx.root, "rev-parse", "HEAD~1")]);
    expect((await res("feat/search^")).matches.map((m) => m.commit.sha)).toEqual([git(fx.root, "rev-parse", "feat/search^")]);
    expect((await res("main~999")).matches).toEqual([]);
    expect((await res("HEAD~1:README.md")).matches).toEqual([]);
  });
  test("F1.11 /locate", async () => {
    const whole = (await log()).commits.map((c) => c.sha);
    expect((await call<GitLocate>("/locate", { sha: S.D! })).body).toEqual({ index: whole.indexOf(S.D!) });
    expect((await call<GitLocate>("/locate", { sha: S.D!, ref: "refs/heads/feat/search" })).body.index).toBeGreaterThanOrEqual(0);
    expect((await call<GitLocate>("/locate", { sha: S.T!, ref: "refs/heads/feat/search" })).body).toEqual({ index: -1 });
    // A3: under file + follow, a commit from before the rename is found
    expect((await call<GitLocate>("/locate", { sha: S.A!, file: "src/new-name.ts", follow: "1" })).body).toEqual({ index: 1 });
  });
  test("A20 /branch-flow", async () => {
    const flow = async (ref: string) => (await call<GitBranchFlow>("/branch-flow", { ref })).body;
    const login = await flow("refs/heads/feat/login");
    expect([login.forkPoint?.sha, login.mergedBy?.sha, login.base]).toEqual([S.B, S.M1, "main"]);
    const typo = await flow("refs/heads/fix/typo");
    expect([typo.forkPoint?.sha, typo.mergedBy]).toEqual([S.E, undefined]);
    expect((await flow("refs/heads/exp/x")).mergedBy?.sha).toBe(S.M2);
    expect((await flow("refs/remotes/origin/release/1.0")).mergedBy?.sha).toBe(S.M2);
    expect((await flow("refs/heads/orphan/docs")).forkPoint).toBeUndefined();
  });
  test("/ancestor: whether a commit is on another's line, for a range the filtered log can't tell (impl review N5)", async () => {
    const anc = async (older: string, newer: string) => (await call<{ ancestor?: boolean; error?: string }>("/ancestor", { older, newer })).body;
    expect(await anc(S.B!, S.D!)).toEqual({ ancestor: true });
    expect(await anc(S.D!, S.B!)).toEqual({ ancestor: false });
    expect(await anc(S.D!, git(fx.root, "rev-parse", "refs/heads/orphan/docs"))).toEqual({ ancestor: false });
    expect(await anc(S.E!, git(fx.root, "rev-parse", "refs/heads/feat/login"))).toEqual({ ancestor: false }); // fix/typo's fork point, off feat/login
    expect(await anc(S.D!, S.D!)).toEqual({ ancestor: true });
    // not a sha → 400 before any git process; an unknown commit is an error, not "unrelated"
    const before = gitStats.calls;
    expect((await call("/ancestor", { older: "HEAD", newer: S.D! })).status).toBe(400);
    expect((await call("/ancestor", { older: S.B! })).status).toBe(400);
    expect(gitStats.calls).toBe(before);
    expect((await anc("f".repeat(40), S.D!)).error).toBeTruthy();
  });
  test("A20 /branch-flow: a fast-forwarded branch has no merge commit (code review S2)", async () => {
    const repo = join(tmp, "ff-flow");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    const commit = (m: string) => git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", m);
    commit("A");
    git(repo, "switch", "-q", "-c", "feat");
    commit("B");
    git(repo, "switch", "-q", "main");
    git(repo, "merge", "-q", "--ff-only", "feat");
    commit("C");
    const f = (await call<GitBranchFlow>("/branch-flow", { ref: "refs/heads/feat" }, repo)).body;
    expect({ merged: f.mergedBy?.subject, fork: f.forkPoint?.subject, inBase: f.inBase, base: f.base }).toEqual({ merged: undefined, fork: undefined, inBase: true, base: "main" });
  });
  test("F1.12 not a repo, no commit yet, no git, no path", async () => {
    const plain = join(tmp, "plain");
    mkdirSync(plain);
    expect((await log({}, plain)).repo).toBeNull();
    expect((await call<GitRefs>("/refs", {}, plain)).body.repo).toBeNull();
    const empty = join(tmp, "empty");
    mkdirSync(empty);
    git(empty, "init", "-q");
    expect((await log({}, empty)).error).toBe("This repository has no commit yet");
    expect((await call<GitRefs>("/refs", {}, empty)).body.error).toBe("This repository has no commit yet");
    process.env.PERVIDERE_FAKE_NO_GIT = "1";
    resetGitPath();
    try {
      expect((await log()).error).toContain("git isn't installed");
      expect((await call<GitRefs>("/refs", {})).body.error).toContain("git isn't installed");
    } finally {
      delete process.env.PERVIDERE_FAKE_NO_GIT;
      resetGitPath();
    }
  });
  test("F1.13 the repository is untouched by every endpoint", async () => {
    const state = () => [git(fx.root, "rev-parse", "HEAD"), git(fx.root, "symbolic-ref", "HEAD"), git(fx.root, "status", "--porcelain=v2"), git(fx.root, "stash", "list"), readFileSync(join(fx.root, ".git/index")).toString("base64"), git(fx.root, "for-each-ref")].join("\n--\n");
    const before = state();
    clearGitLogCache();
    await call("/refs", {});
    await log({ file: "src/App.tsx", follow: "1" });
    await call("/commit", { sha: S.M2! });
    await call("/resolve", { q: S.D!.slice(0, 5) });
    await call("/locate", { sha: S.D! });
    await call("/branch-flow", { ref: "refs/heads/exp/x" });
    expect(state()).toBe(before);
  });
  test("F1.17 a timed-out git log is an error in a 200", async () => {
    clearGitLogCache();
    setLogTimeout(1);
    try {
      const r = await call<GitLogPage>("/log", { grep: "unlikely-to-be-cached" });
      expect([r.status, r.body.error]).toEqual([200, "git log timed out"]);
    } finally {
      setLogTimeout(30_000);
    }
  });
});

describe("a big repository (F1.16, F1.10 ambiguous, F1.11 beyond)", () => {
  const big = makeGitFixture(join(tmp, "big"), { big: 20000, bulk: false });
  const timed = async <T>(what: string, bound: number, f: () => Promise<T>): Promise<T> => {
    const t = performance.now();
    const r = await f();
    const ms = performance.now() - t;
    console.log(`  (${what}: ${ms.toFixed(0)} ms, bound ${bound} ms)`);
    expect(ms).toBeLessThan(bound * 3); // A16: reported, hard-fail at 3×
    return r;
  };
  test("timings", async () => {
    clearGitLogCache();
    await timed("first page cold", 1500, () => call("/log", { limit: "200" }, big.root));
    await timed("first page cached", 100, () => call("/log", { limit: "200" }, big.root));
    const deep = await timed("page at skip=15000", 1500, () => call<GitLogPage>("/log", { limit: "200", skip: "15000" }, big.root));
    expect(deep.body.commits.length).toBe(200);
    await timed("/refs", 500, () => call("/refs", {}, big.root));
  }, 60_000);
  test("an ambiguous prefix lists both; a commit past 10,000 is beyond", async () => {
    const all = git(big.root, "rev-list", "--all").split("\n");
    const seen = new Map<string, string>();
    let pair: [string, string] | undefined;
    for (const s of all) {
      const k = s.slice(0, 4);
      if (seen.has(k)) {
        pair = [seen.get(k)!, s];
        break;
      }
      seen.set(k, s);
    }
    expect(pair).toBeDefined();
    const r = (await call<GitResolve>("/resolve", { q: pair![0].slice(0, 4) }, big.root)).body;
    expect(r.ambiguous).toBe(true);
    expect(r.matches.map((m) => m.commit.sha)).toEqual(expect.arrayContaining(pair!));
    const order = git(big.root, "log", "--topo-order", "--format=%H", "--branches", "--remotes", "--tags", "HEAD").split("\n");
    expect((await call<GitLocate>("/locate", { sha: order[15000]! }, big.root)).body).toEqual({ index: -1, beyond: true });
    expect((await call<GitLocate>("/locate", { sha: order[5000]! }, big.root)).body).toEqual({ index: 5000 });
  }, 60_000);
});
