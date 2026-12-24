import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codeRequest, fileAction } from "../src/codeNav.ts";

const top = mkdtempSync(join(tmpdir(), "pv-fa-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));
const root = join(top, "app");
const trash = join(top, "Trash");
mkdirSync(join(root, "src"), { recursive: true });
mkdirSync(trash);
mkdirSync(join(top, "outside"));
writeFileSync(join(root, "package.json"), "{}\n");

test("FILE-3 new file and folder (nested paths too); never over an existing one", () => {
  expect(fileAction(root, "new-file", "docs/notes.md")).toEqual({ ok: true, path: "docs/notes.md" });
  expect(readFileSync(join(root, "docs/notes.md"), "utf8")).toBe("");
  expect(fileAction(root, "new-folder", "a/b/c").ok).toBe(true);
  expect(existsSync(join(root, "a/b/c"))).toBe(true);
  expect(fileAction(root, "new-file", "package.json")).toEqual({ ok: false, error: "package.json already exists" });
});

test("FILE-3 rename / move a file or a folder; not into itself, not over another", () => {
  writeFileSync(join(root, "src/x.json"), '{"x":1}');
  expect(fileAction(root, "rename", "src/x.json", "src/y.json").ok).toBe(true);
  expect(readFileSync(join(root, "src/y.json"), "utf8")).toBe('{"x":1}');
  expect(fileAction(root, "rename", "a", "a/b/inside").error).toBe("A folder can't go inside itself");
  expect(fileAction(root, "rename", "src/y.json", "package.json").error).toBe("package.json already exists");
  expect(fileAction(root, "rename", "docs", "notes").ok).toBe(true);
  expect(existsSync(join(root, "notes/notes.md"))).toBe(true);
});

test("copy a file or a whole folder", () => {
  expect(fileAction(root, "copy", "src/y.json", "src/y copy.json").ok).toBe(true);
  expect(readFileSync(join(root, "src/y copy.json"), "utf8")).toBe('{"x":1}');
  expect(fileAction(root, "copy", "notes", "notes copy").ok).toBe(true);
  expect(existsSync(join(root, "notes copy/notes.md"))).toBe(true);
  expect(existsSync(join(root, "notes/notes.md"))).toBe(true);
});

test("FILE-4 delete a file or a folder: to the Trash when there is one, else removed", () => {
  expect(fileAction(root, "delete", "notes copy", undefined, { trash })).toEqual({ ok: true, path: "notes copy", trashed: true });
  expect(existsSync(join(trash, "notes copy/notes.md"))).toBe(true);
  expect(fileAction(root, "delete", "src/y copy.json", undefined, { trash: join(top, "none") })).toEqual({ ok: true, path: "src/y copy.json", trashed: false });
  expect(existsSync(join(root, "src/y copy.json"))).toBe(false);
  expect(fileAction(root, "delete", "missing.txt").ok).toBe(false);
});

test("FILE-2 nothing outside the project, in .git, or through a link leading out", () => {
  expect(fileAction(root, "new-file", "../evil.txt").ok).toBe(false);
  expect(fileAction(root, "new-file", "/etc/evil").ok).toBe(false);
  expect(fileAction(root, "new-file", ".git/hooks/pre-commit").ok).toBe(false);
  expect(fileAction(root, "copy", "package.json", "../out.json").ok).toBe(false);
  symlinkSync(join(top, "outside"), join(root, "link"));
  expect(fileAction(root, "new-file", "link/x.txt")).toEqual({ ok: false, error: "That isn't inside the project" });
  expect(existsSync(join(top, "outside/x.txt"))).toBe(false);
  expect(fileAction(root, "delete", "")).toEqual({ ok: false, error: "A path inside the project is required" });
});

test("/api/code/file: POST only, a known action", async () => {
  expect((await codeRequest("file", new URLSearchParams(), "GET")).status).toBe(405);
  expect((await codeRequest("file", new URLSearchParams(), "POST", { path: root, action: "chmod", file: "a" })).status).toBe(400);
  const r = await codeRequest("file", new URLSearchParams(), "POST", { path: root, action: "new-file", file: "src/z.md" });
  expect(r).toEqual({ status: 200, body: { ok: true, path: "src/z.md" } });
});
