import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteFile } from "../src/codeNav.ts";

const top = mkdtempSync(join(tmpdir(), "pv-del-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));
const root = join(top, "app");
const trash = join(top, "Trash");
mkdirSync(join(root, "src"), { recursive: true });
mkdirSync(trash);
mkdirSync(join(top, "outside"));

test("FILE-4 a project file goes to the Trash (a name taken there: numbered)", () => {
  writeFileSync(join(trash, "a.ts"), "older");
  writeFileSync(join(root, "src/a.ts"), "export const a = 1;\n");
  expect(deleteFile(root, "src/a.ts", trash)).toEqual({ deleted: true, trashed: true });
  expect(existsSync(join(root, "src/a.ts"))).toBe(false);
  expect(readFileSync(join(trash, "a 2.ts"), "utf8")).toBe("export const a = 1;\n");
});

test("no Trash: removed", () => {
  writeFileSync(join(root, "src/b.json"), "{}");
  expect(deleteFile(root, "src/b.json", join(top, "no-trash"))).toEqual({ deleted: true, trashed: false });
  expect(existsSync(join(root, "src/b.json"))).toBe(false);
});

test("FILE-2 never a folder, a missing file, or one reached through a link leading out", () => {
  expect(deleteFile(root, "src", trash).deleted).toBe(false);
  expect(deleteFile(root, "src/none.ts", trash).deleted).toBe(false);
  writeFileSync(join(top, "outside/secret.ts"), "x");
  symlinkSync(join(top, "outside"), join(root, "linked"));
  const r = deleteFile(root, "linked/secret.ts", trash);
  expect(r).toMatchObject({ deleted: false, error: "The file isn't inside the project" });
  expect(existsSync(join(top, "outside/secret.ts"))).toBe(true);
});
