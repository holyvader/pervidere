import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_ID as SCHEMA_APP_ID } from "../../schema/src/legacy.ts";

const { APP_ID, carryProfile, dataFolder } = require("../legacy.cjs") as { APP_ID: string; dataFolder: (appData: string, log?: (m: string) => void) => string; carryProfile: (appData: string, userData: string, log?: (m: string) => void) => void };

let appData: string;
const put = (p: string, text: string) => {
  mkdirSync(join(appData, p, ".."), { recursive: true });
  writeFileSync(join(appData, p), text);
};
const read = (p: string) => readFileSync(join(appData, p), "utf8");
beforeEach(() => void (appData = realpathSync(mkdtempSync(join(tmpdir(), "pv-legacy-")))));
afterEach(() => rmSync(appData, { recursive: true, force: true }));

describe("the old app's data folder", () => {
  test("the identifier is the one the server uses", () => expect(APP_ID).toBe(SCHEMA_APP_ID));

  test("a new install has nothing to copy", () => {
    expect(dataFolder(appData)).toBe(join(appData, APP_ID));
    expect(existsSync(join(appData, APP_ID))).toBe(false);
  });

  test("copied once, the old one unchanged; a later launch never overwrites", () => {
    put("dev.rae.explorer/viewer-storage.json", '{"rae.theme":"1"}');
    put("dev.rae.explorer/snapshots/index.json", "[]");
    put("dev.rae.explorer/plugins/mine/plugin.json", "{}");
    put("dev.rae.explorer/trees/abc/x", "throwaway");
    expect(dataFolder(appData)).toBe(join(appData, APP_ID));
    expect(read(`${APP_ID}/viewer-storage.json`)).toBe('{"rae.theme":"1"}');
    expect(existsSync(join(appData, APP_ID, "snapshots/index.json"))).toBe(true);
    expect(existsSync(join(appData, APP_ID, "plugins/mine/plugin.json"))).toBe(true);
    expect(existsSync(join(appData, APP_ID, "trees"))).toBe(false);
    expect(existsSync(join(appData, APP_ID, "threads"))).toBe(false);
    put(`${APP_ID}/viewer-storage.json`, "newer");
    dataFolder(appData);
    expect(read(`${APP_ID}/viewer-storage.json`)).toBe("newer");
    expect(read("dev.rae.explorer/viewer-storage.json")).toBe('{"rae.theme":"1"}');
  });

  test("open worktrees stay where git knows them; once they're gone the link goes too", () => {
    const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" });
    const repo = join(appData, "repo");
    mkdirSync(repo);
    git(repo, "init", "-q");
    git(repo, "commit", "-q", "--allow-empty", "-m", "x");
    const old = join(appData, "dev.rae.explorer/threads/h/t1/tree");
    git(repo, "worktree", "add", "-q", "-b", "rae/fix-abc123", old);
    const dir = dataFolder(appData);
    expect(lstatSync(join(dir, "threads")).isSymbolicLink()).toBe(true);
    expect(realpathSync(join(dir, "threads/h/t1/tree"))).toBe(old);
    expect(git(join(dir, "threads/h/t1/tree"), "status", "--porcelain")).toBe("");
    git(repo, "worktree", "remove", "--force", old);
    rmSync(join(appData, "dev.rae.explorer/threads/h/t1"), { recursive: true, force: true });
    dataFolder(appData);
    expect(existsSync(join(dir, "threads"))).toBe(false);
    expect(existsSync(join(appData, "dev.rae.explorer/threads"))).toBe(true);
  });

  test("the old folder deleted: a link to it doesn't stay behind", () => {
    put("dev.rae.explorer/worktrees/shop/a/x", "1");
    const dir = dataFolder(appData);
    rmSync(join(appData, "dev.rae.explorer"), { recursive: true });
    dataFolder(appData);
    expect(() => lstatSync(join(dir, "worktrees"))).toThrow();
  });

  test("a copy that fails: the old folder is used, and tried again next time", () => {
    put("dev.rae.explorer/viewer-storage.json", "{}");
    execFileSync("mkfifo", [join(appData, "dev.rae.explorer/pipe")]); // can't be copied
    const said: string[] = [];
    expect(dataFolder(appData, (m) => said.push(m))).toBe(join(appData, "dev.rae.explorer"));
    expect(said).toHaveLength(1);
    expect(existsSync(join(appData, APP_ID))).toBe(false);
    expect(existsSync(join(appData, `${APP_ID}.part`))).toBe(false);
    rmSync(join(appData, "dev.rae.explorer/pipe"));
    expect(dataFolder(appData)).toBe(join(appData, APP_ID));
  });
});

describe("the old app's sign-ins", () => {
  test("cookies and site storage only, once", () => {
    put("React App Explorer/Cookies", "c");
    put("React App Explorer/Local Storage/leveldb/1", "l");
    put("React App Explorer/SingletonLock", "x");
    const to = join(appData, "Pervidere");
    carryProfile(appData, to);
    expect(read("Pervidere/Cookies")).toBe("c");
    expect(read("Pervidere/Local Storage/leveldb/1")).toBe("l");
    expect(existsSync(join(to, "SingletonLock"))).toBe(false);
    put("Pervidere/Cookies", "newer");
    carryProfile(appData, to);
    expect(read("Pervidere/Cookies")).toBe("newer");
  });

  test("the same folder: untouched", () => {
    put("React App Explorer/Cookies", "c");
    carryProfile(appData, join(appData, "React App Explorer"));
    expect(existsSync(join(appData, "React App Explorer/carried-over"))).toBe(false);
  });
});
