import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloneEvent } from "@pervidere/schema";
import {
  cloneFailure,
  cloneTarget,
  cloneUrlProblem,
  folderNameProblem,
  forgetCloneListings,
  listCloneRepos,
  listEndpoint,
  loginHint,
  matchesSearch,
  overallPercent,
  parseAuthStatus,
  parseCloneProgress,
  parseGhRepos,
  parseGlabProjects,
  repoNameOf,
  startClone,
} from "../src/clone.ts";
import { resetToolPaths } from "../src/hostCli.ts";

/* Clone a repository from the user's GitHub / GitLab logins (G2). */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-clone-")));
const saved = { on: process.env.PERVIDERE_FAKE_HOST, file: process.env.PERVIDERE_FAKE_HOST_FILE, hosts: process.env.PERVIDERE_FAKE_HOST_HOSTS };
afterAll(() => {
  for (const [k, v] of Object.entries({ PERVIDERE_FAKE_HOST: saved.on, PERVIDERE_FAKE_HOST_FILE: saved.file, PERVIDERE_FAKE_HOST_HOSTS: saved.hosts })) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetToolPaths();
  forgetCloneListings();
  rmSync(tmp, { recursive: true, force: true });
});

describe("auth status", () => {
  test("gh 2.40+: hosts, accounts, protocol, a failing host", () => {
    const out = `github.com
  ✓ Logged in to github.com account octocat (keyring)
  - Active account: true
  - Git operations protocol: ssh
  - Token: gho_****

ghe.corp.test
  X Failed to log in to ghe.corp.test account bart (default)
  - The token in default is invalid.
`;
    expect(parseAuthStatus(out)).toEqual([
      { host: "github.com", authed: true, account: "octocat", protocol: "ssh" },
      { host: "ghe.corp.test", authed: false, why: "Failed to log in to ghe.corp.test account bart (default)" },
    ]);
  });
  test("glab: self-hosted host, protocol sentence, API failure", () => {
    const out = `gitlab.com
  ✓ Logged in to gitlab.com as bart (/x/config.yml)
  ✓ Git operations for gitlab.com configured to use ssh protocol.
  ✓ API calls for gitlab.com are made over https protocol.
git.corp.test
  x git.corp.test: API call failed: 401
  ✓ Git operations for git.corp.test configured to use https protocol.
`;
    const hosts = parseAuthStatus(out);
    expect(hosts[0]).toEqual({ host: "gitlab.com", authed: true, account: "bart", protocol: "ssh" });
    expect(hosts[1]).toMatchObject({ host: "git.corp.test", authed: false, protocol: "https" });
    expect(hosts[1]!.why).toContain("API call failed");
  });
  test("nothing logged in: no hosts; login hints", () => {
    expect(parseAuthStatus("You are not logged into any GitHub hosts. To log in, run: gh auth login")).toEqual([]);
    expect(loginHint("gh", "github.com")).toBe("gh auth login");
    expect(loginHint("glab", "git.corp.test")).toBe("glab auth login --hostname git.corp.test");
  });
});

describe("listing parse", () => {
  test("GitHub repos", () => {
    const r = parseGhRepos(
      [
        { name: "app", full_name: "acme/app", description: "The app", private: true, visibility: "private", default_branch: "main", pushed_at: "2026-12-01T00:00:00Z", clone_url: "https://github.com/acme/app.git", ssh_url: "git@github.com:acme/app.git", html_url: "https://github.com/acme/app", fork: true },
        { name: "broken" },
      ],
      "github.com",
    );
    expect(r).toEqual([
      { host: "github.com", provider: "github", name: "app", fullPath: "acme/app", description: "The app", visibility: "private", defaultBranch: "main", updatedAt: "2026-12-01T00:00:00Z", httpsUrl: "https://github.com/acme/app.git", sshUrl: "git@github.com:acme/app.git", webUrl: "https://github.com/acme/app", fork: true },
    ]);
    expect(() => parseGhRepos({ message: "Bad credentials" }, "github.com")).toThrow();
  });
  test("GitLab projects", () => {
    const [p] = parseGlabProjects([{ name: "Demo", path_with_namespace: "qt/ca/demo", visibility: "internal", http_url_to_repo: "https://h/qt/ca/demo.git", ssh_url_to_repo: "git@h:qt/ca/demo.git", last_activity_at: "2026-11-01T00:00:00Z", archived: true }], "h");
    expect(p).toMatchObject({ provider: "gitlab", name: "Demo", fullPath: "qt/ca/demo", visibility: "internal", archived: true, sshUrl: "git@h:qt/ca/demo.git" });
  });
  test("endpoints and search", () => {
    expect(listEndpoint("gh", 2)).toBe("user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&per_page=100&page=2");
    expect(listEndpoint("glab", 1, "a b")).toBe("projects?membership=true&order_by=last_activity_at&per_page=100&page=1&search=a%20b");
    const repo = parseGhRepos([{ name: "web-shop", full_name: "acme/web-shop", description: "Checkout", clone_url: "https://x/y.git" }], "github.com")[0]!;
    expect(matchesSearch(repo, "shop acme")).toBe(true);
    expect(matchesSearch(repo, "checkout")).toBe(true);
    expect(matchesSearch(repo, "billing")).toBe(false);
  });
});

describe("the fake CLIs' hosts and repos", () => {
  test("every host, a self-hosted GitLab, a signed-out host, server-side filter", async () => {
    const world = join(tmp, "world.json");
    writeFileSync(
      world,
      JSON.stringify({
        gh: "ok",
        glab: "ok",
        hosts: { glab: ["git.corp.test"] },
        configured: { gh: ["ghe.old.test"] },
        protocols: { "gitlab.com": "ssh" },
        repos: {
          "github.com": [{ path: "acme/web", description: "Shop", visibility: "public", updatedAt: "2026-12-10T00:00:00Z" }, ...Array.from({ length: 120 }, (_, i) => ({ path: `acme/r${i}`, updatedAt: "2026-01-01T00:00:00Z" }))],
          "gitlab.com": [{ path: "bart/notes" }],
          "git.corp.test": [{ path: "qt/ca/demo", visibility: "internal" }],
        },
      }),
    );
    process.env.PERVIDERE_FAKE_HOST = "1";
    process.env.PERVIDERE_FAKE_HOST_FILE = world;
    delete process.env.PERVIDERE_FAKE_HOST_HOSTS;
    resetToolPaths();
    const l = await listCloneRepos({ refresh: true });
    expect(l.fake).toBe(true);
    expect(l.missing).toEqual([]);
    const byHost = Object.fromEntries(l.hosts.map((h) => [h.host, h]));
    expect(byHost["github.com"]).toMatchObject({ state: "ok", count: 121, provider: "github", account: "bart", protocol: "https" });
    expect(byHost["gitlab.com"]).toMatchObject({ state: "ok", count: 1, protocol: "ssh" });
    expect(byHost["git.corp.test"]).toMatchObject({ state: "ok", provider: "gitlab", tool: "glab" });
    expect(byHost["ghe.old.test"]).toMatchObject({ state: "signed-out" });
    expect(byHost["ghe.old.test"]!.error).toContain("gh auth login --hostname ghe.old.test");
    // newest first; paged past 100
    expect(l.repos[0]!.fullPath).toBe("acme/web");
    expect(l.repos.length).toBe(123);
    const q = await listCloneRepos({ q: "demo" });
    expect(q.repos.map((r) => r.fullPath)).toEqual(["qt/ca/demo"]);
  });
  test("a CLI logged in nowhere says how to sign in; a missing one is listed", async () => {
    const world = join(tmp, "world2.json");
    writeFileSync(world, JSON.stringify({ gh: "unauthed", glab: "missing" }));
    process.env.PERVIDERE_FAKE_HOST_FILE = world;
    resetToolPaths();
    const l = await listCloneRepos({ refresh: true });
    expect(l.missing).toEqual(["glab"]);
    expect(l.hosts).toEqual([{ host: "github.com", provider: "github", tool: "gh", protocol: "https", state: "signed-out", error: "Sign in: run `gh auth login`" }]);
  });
});

describe("where a clone may go", () => {
  test("URLs", () => {
    for (const ok of ["https://github.com/a/b.git", "git@github.com:a/b.git", "ssh://git@h:2222/g/p.git", "file:///tmp/x.git", "http://gitlab.local/a/b"]) expect(cloneUrlProblem(ok)).toBeUndefined();
    for (const bad of ["", "-uhttps://x", "ext::sh -c touch% /tmp/pwned", "fd::17", "https://x/a b", "ftp://h/x", "https://h/", "git@h:-oProxyCommand=x"]) expect(cloneUrlProblem(bad)).toBeString();
    expect(repoNameOf("git@github.com:acme/app.git")).toBe("app");
    expect(repoNameOf("https://h/qt/ca/demo/")).toBe("demo");
  });
  test("folder names", () => {
    expect(folderNameProblem("app")).toBeUndefined();
    for (const bad of ["", ".", "..", "a/b", "a\\b", "-x", ".hidden", "x".repeat(256)]) expect(folderNameProblem(bad)).toBeString();
  });
  test("parent folder: exists, inside a root, writable; the folder is new", () => {
    const root = join(tmp, "root");
    mkdirSync(join(root, "taken"), { recursive: true });
    const url = "https://github.com/a/b.git";
    expect(cloneTarget({ url, parentDir: root, folderName: "b" }, [root])).toEqual({ url, parent: root, name: "b", dest: join(root, "b") });
    expect(cloneTarget({ url, parentDir: root, folderName: "taken" }, [root])).toEqual({ error: "taken already exists in that folder: pick another name" });
    expect(cloneTarget({ url, parentDir: join(root, "nope"), folderName: "b" }, [root])).toMatchObject({ error: expect.stringContaining("doesn't exist") });
    expect(cloneTarget({ url, parentDir: "relative/dir", folderName: "b" }, [root])).toMatchObject({ error: "Choose the folder to clone into" });
    expect(cloneTarget({ url, parentDir: "/", folderName: "b" }, [root])).toMatchObject({ error: expect.stringContaining("inside your home folder") });
    if (process.getuid?.() !== 0) {
      const ro = join(root, "ro");
      mkdirSync(ro);
      chmodSync(ro, 0o555);
      expect(cloneTarget({ url, parentDir: ro, folderName: "b" }, [root])).toMatchObject({ error: expect.stringContaining("can't write") });
    }
  });
});

describe("progress", () => {
  test("git's \\r updates", () => {
    const text = "Cloning into 'x'...\nremote: Enumerating objects: 12, done.\nremote: Counting objects:  50% (6/12)\rReceiving objects:  45% (450/1000), 1.20 MiB | 2.00 MiB/s\rReceiving objects: 100% (1000/1000), 2.4 MiB | 2 MiB/s, done.\nResolving deltas:  30% (3/10)\r";
    const p = parseCloneProgress(text);
    expect(p.map((x) => x.phase)).toEqual(["Connecting", "Enumerating objects", "Counting objects", "Receiving objects", "Receiving objects", "Resolving deltas"]);
    expect(p[3]).toEqual({ phase: "Receiving objects", percent: 45, detail: "450/1000, 1.20 MiB | 2.00 MiB/s" });
    expect(p[5]).toEqual({ phase: "Resolving deltas", percent: 30, detail: "3/10" });
    expect(overallPercent({ phase: "Receiving objects", percent: 100 })).toBe(80);
    expect(overallPercent({ phase: "Resolving deltas", percent: 100 })).toBe(92);
    expect(overallPercent({ phase: "Updating files", percent: 100 })).toBe(100);
  });
  test("failures say what to do", () => {
    expect(cloneFailure("Cloning into 'x'...\nfatal: repository 'https://h/x/' not found\n")).toBe("repository 'https://h/x/' not found");
    expect(cloneFailure("git@h: Permission denied (publickey).\nfatal: Could not read from remote repository.")).toContain("SSH couldn't sign in");
    expect(cloneFailure("fatal: could not read Username for 'https://h': terminal prompts disabled")).toContain("gh auth setup-git");
  });
});

describe("clone", () => {
  const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  const src = join(tmp, "src");
  mkdirSync(src);
  g(src, "init", "-q", "-b", "main");
  writeFileSync(join(src, "package.json"), '{"name":"fixture-app"}');
  g(src, "add", ".");
  g(src, "commit", "-qm", "one");
  g(tmp, "clone", "-q", "--bare", src, join(tmp, "bare.git"));
  const dest = join(tmp, "dest");
  mkdirSync(dest);

  const runClone = (body: unknown) => {
    const events: CloneEvent[] = [];
    const r = startClone("POST", "application/json", body, (e) => events.push(e));
    return { r, events };
  };
  test("refusals before anything runs", () => {
    expect(startClone("GET", "", {}, () => {})).toMatchObject({ status: 405 });
    expect(startClone("POST", "text/plain", {}, () => {})).toMatchObject({ status: 415 });
    expect(runClone({ url: "ext::sh", parentDir: dest, folderName: "x" }).r).toMatchObject({ status: 400 });
  });
  test("clones a local bare repository into a new folder", async () => {
    const { r, events } = runClone({ url: `file://${join(tmp, "bare.git")}`, parentDir: dest, folderName: "app" });
    expect("job" in r).toBe(true);
    if ("job" in r) await r.job.done;
    expect(events[0]).toEqual({ type: "started", dest: join(dest, "app") });
    expect(events.at(-1)).toEqual({ type: "done", path: join(dest, "app") });
    expect(existsSync(join(dest, "app", "package.json"))).toBe(true);
  });
  test("a failed clone leaves no folder", async () => {
    const { r, events } = runClone({ url: `file://${join(tmp, "missing.git")}`, parentDir: dest, folderName: "gone" });
    if ("job" in r) await r.job.done;
    expect(events.at(-1)?.type).toBe("error");
    expect(existsSync(join(dest, "gone"))).toBe(false);
  });
  test("cancel kills git and removes the partial folder", async () => {
    const { r, events } = runClone({ url: `file://${join(tmp, "bare.git")}`, parentDir: dest, folderName: "cancelled" });
    if (!("job" in r)) throw new Error("not started");
    r.job.cancel();
    await r.job.done;
    expect(events.at(-1)).toEqual({ type: "cancelled" });
    expect(existsSync(join(dest, "cancelled"))).toBe(false);
  });
});
