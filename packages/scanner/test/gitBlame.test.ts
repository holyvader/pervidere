import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitBlame, GitBlameOrigin } from "@pervidere/schema";
import { clearBlameCache, mentionRequest, mergeMention, parseBlamePorcelain, subjectMention } from "../src/gitBlame.ts";
import { readOnlyRefusal } from "../src/git.ts";
import { gitLogRequest } from "../src/gitLog.ts";
import { CLEAN_ENV, makeGitFixture } from "./gitFixture.ts";

/* Git blame in the Code view (GT2): the porcelain parser, the routes, the request a commit came with. */
const tmp = mkdtempSync(join(tmpdir(), "pv-blame-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const fx = makeGitFixture(join(tmp, "a"), { bulk: false, provider: "none" });
const S = fx.shas;

async function call<T>(sub: string, params: Record<string, string>, root = fx.root): Promise<{ status: number; body: T }> {
  const sp = new URLSearchParams({ path: root, ...params });
  return (await gitLogRequest(sub, "GET", sp)) as { status: number; body: T };
}

const A = "a".repeat(40);
const B = "b".repeat(40);
const ZERO = "0".repeat(40);
const PORCELAIN = [
  `${A} 1 1 2`,
  "author Alice Example",
  "author-mail <alice@acme.test>",
  "author-time 1767261600",
  "author-tz +0100",
  "committer Alice Example",
  "summary Initial commit",
  "boundary",
  "filename src/App.tsx",
  "\tline one",
  `${A} 2 2`,
  "\tline two",
  `${B} 3 3 1`,
  "author Bob Builder",
  "author-mail <bob@acme.test>",
  "author-time 1767348000",
  "author-tz -0230",
  "summary Validate the login form",
  `previous ${A} src/App.tsx`,
  "filename src/App.tsx",
  "\tline three",
  `${ZERO} 4 4 1`,
  "author Not Committed Yet",
  "author-mail <not.committed.yet>",
  "author-time 1767434400",
  "author-tz +0000",
  "summary Version of src/App.tsx from src/App.tsx",
  "filename src/App.tsx",
  "\tline four",
  `${A} 3 5 1`,
  "filename src/App.tsx",
  "\tline five",
  "",
].join("\n");

describe("pure parts", () => {
  test("porcelain: commits once each, a commit index per line, dates with their zone, previous, uncommitted", () => {
    const r = parseBlamePorcelain(PORCELAIN);
    expect(r.lines).toEqual([0, 0, 1, 2, 0]);
    expect(r.commits.map((c) => c.sha)).toEqual([A, B, ZERO]);
    expect(r.commits[0]).toMatchObject({ author: "Alice Example", email: "alice@acme.test", summary: "Initial commit", date: "2026-01-01T11:00:00+01:00" });
    expect(r.commits[0]!.uncommitted).toBeUndefined();
    expect(r.commits[1]).toMatchObject({ author: "Bob Builder", date: "2026-01-02T07:30:00-02:30", previous: { sha: A, path: "src/App.tsx" } });
    expect(r.commits[2]!.uncommitted).toBe(true);
    expect(parseBlamePorcelain("")).toEqual({ commits: [], lines: [] });
  });

  test("request mentions: squash subjects, GitHub and GitLab merges, nothing else", () => {
    expect(subjectMention("Fix typo (#9)")).toEqual({ number: 9 });
    expect(subjectMention("Fix #9 later")).toBeUndefined();
    expect(mergeMention("Merge pull request #7 from acme/feat/login", "Add login")).toEqual({ number: 7, provider: "github" });
    expect(mergeMention("Merge branch 'feat' into 'main'", "Add login\n\nSee merge request acme/demo!7")).toEqual({ number: 7, provider: "gitlab" });
    expect(mergeMention("Merge branch 'x'", "")).toBeUndefined();
    expect(mentionRequest({ number: 7, provider: "github" }, { url: "git@github.com:acme/demo.git" })).toMatchObject({ number: 7, provider: "github", url: "https://github.com/acme/demo/pull/7", ref: "refs/pull/7/head" });
    expect(mentionRequest({ number: 7 }, { url: "https://gitlab.com/acme/demo.git", provider: "gitlab" })?.url).toBe("https://gitlab.com/acme/demo/-/merge_requests/7");
    // no provider known: no request
    expect(mentionRequest({ number: 7 }, undefined)).toBeUndefined();
  });

  test("blame is a read: allowed under the read-only guard", () => {
    expect(readOnlyRefusal(fx.root, ["blame", "--porcelain", "--", "x"])).toBeUndefined();
  });
});

describe("GET /api/git/blame", () => {
  test("src/App.tsx: its lines by Alice (A, H, I) and Bob (D, through PR #7)", async () => {
    const { status, body } = await call<GitBlame>("/blame", { file: "src/App.tsx" });
    expect(status).toBe(200);
    expect(body.error).toBeUndefined();
    const shas = new Set(body.lines.map((i) => body.commits[i]!.sha));
    expect([...shas].sort()).toEqual([S.A!, S.D!, S.H!, S.I!].sort());
    const d = body.commits.find((c) => c.sha === S.D)!;
    expect(d).toMatchObject({ author: "Bob Builder", email: "bob@acme.test", summary: "Validate the login form" });
    expect(body.head).toBe(S.I!);
  });

  test("uncommitted lines are the all-zero commit; the cache follows the file", async () => {
    const f = join(fx.root, "src/App.tsx");
    appendFileSync(f, "export const DRAFT = 1;\n");
    try {
      const { body } = await call<GitBlame>("/blame", { file: "src/App.tsx" });
      const last = body.commits[body.lines.at(-1)!]!;
      expect(last.uncommitted).toBe(true);
    } finally {
      execFileSync("git", ["checkout", "--", "src/App.tsx"], { cwd: fx.root, env: { ...process.env, ...CLEAN_ENV } });
    }
    const { body } = await call<GitBlame>("/blame", { file: "src/App.tsx" });
    expect(body.commits.some((c) => c.uncommitted)).toBe(false);
  });

  test("a file not in git: every line not committed yet; outside the project refused", async () => {
    writeFileSync(join(fx.root, "new.ts"), "a\nb\n");
    const { body } = await call<GitBlame>("/blame", { file: "new.ts" });
    expect(body.lines).toEqual([0, 0]);
    expect(body.commits[0]!.uncommitted).toBe(true);
    rmSync(join(fx.root, "new.ts"));
    expect((await call("/blame", { file: "../../etc/passwd" })).status).toBe(400);
    expect((await call("/blame", { file: "/etc/passwd" })).status).toBe(400);
    expect((await call<GitBlame>("/blame", { file: "missing.ts" })).body.error).toBeTruthy();
  });
});

describe("GET /api/git/blame-origin (no host CLI: offline)", () => {
  test("a commit of a merged branch: the merge's 'Merge pull request #7'", async () => {
    clearBlameCache();
    const { body } = await call<GitBlameOrigin>("/blame-origin", { sha: S.D! });
    expect(body.via).toBe("merge");
    expect(body.merge).toBe(S.M1!);
    expect(body.requests[0]).toMatchObject({ number: 7, provider: "github", title: "Add login" });
  });
  test("a squash commit: its own '(#9)'", async () => {
    const { body } = await call<GitBlameOrigin>("/blame-origin", { sha: S.H! });
    expect(body.via).toBe("subject");
    expect(body.requests[0]).toMatchObject({ number: 9, title: "Fix typo" });
  });
  test("a commit made on the mainline: none", async () => {
    const { body } = await call<GitBlameOrigin>("/blame-origin", { sha: S.I! });
    expect(body.requests).toEqual([]);
    expect(body.via).toBeUndefined();
    expect((await call("/blame-origin", { sha: "nope" })).status).toBe(400);
  });
});
