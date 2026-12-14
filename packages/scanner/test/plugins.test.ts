import { afterAll, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { integrityOf, isSafeRelPath, pluginsDirFor, pluginsRequest, readCode, readPlugins, validateManifest } from "../src/plugins.ts";
import { readdirSync, readFileSync } from "node:fs";
import { codeRequest } from "../src/codeNav.ts";

const fixtures = join(import.meta.dir, "../../fixtures/plugins");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rae-plugins-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
/** A fresh plugins folder with copies of some fixtures. */
function folder(...ids: string[]) {
  const dir = join(tmp, `p${n++}`);
  mkdirSync(dir);
  for (const id of ids) cpSync(join(fixtures, id), join(dir, id), { recursive: true });
  return dir;
}
const base = { id: "x", name: "X", version: "1.0.0", apiVersion: 1 };
const errorsOf = (m: object, folderName = "x") => validateManifest({ ...base, ...m }, folderName).errors.join(" | ");

describe("the plugins folder (F0, F1)", () => {
  test("RAE_PLUGINS_DIR wins; else `plugins` beside the snapshots", () => {
    expect(pluginsDirFor("/data", "/elsewhere")).toBe("/elsewhere");
    expect(pluginsDirFor("/data", undefined)).toBe("/data/plugins");
  });
  test("a missing folder is an empty list, and isn't created (F0.2)", () => {
    const dir = join(tmp, "missing");
    expect(readPlugins(dir).plugins).toEqual([]);
    expect(existsSync(dir)).toBe(false);
  });
  test("the fixtures: the four valid ones have no errors, each invalid one exactly its reason (F1.1, F1.2)", () => {
    const list = readPlugins(fixtures);
    const by = new Map(list.plugins.map((p) => [p.id, p]));
    for (const id of ["aurora-themes", "graphql-lang", "word-count", "hostile"]) expect([id, by.get(id)!.errors]).toEqual([id, []]);
    expect(by.get("broken-json")!.errors[0]).toContain("isn't JSON");
    expect(by.get("too-new")!.incompatible).toBe(true);
    expect(by.get("mismatch")!.errors[0]).toContain('"something-else"');
    expect(by.get("Bad_Name")!.errors[0]).toContain('"Bad_Name"');
    expect(by.get("escape")!.errors[0]).toContain("outside the plugin's folder");
    expect(JSON.stringify(by.get("escape"))).not.toContain("101a2c");
    expect(by.get("word-count")!.hasCode).toBe(true);
    expect(by.get("word-count")!.files).toEqual([]);
    expect(by.get("aurora-themes")!.files.map((f) => f.path)).toEqual(["themes/aurora-dark.json", "themes/aurora-day.json"]);
  });
  test("folders starting with a dot are never listed; 51 folders → truncated at 50", () => {
    const dir = folder();
    mkdirSync(join(dir, ".tmp-x"));
    for (let i = 0; i < 51; i++) mkdirSync(join(dir, `p${String(i).padStart(2, "0")}`));
    const l = readPlugins(dir);
    expect(l.truncated).toBe(true);
    expect(l.plugins.length).toBe(50);
    expect(l.plugins.some((p) => p.id.startsWith("."))).toBe(false);
  });
});

describe("links and containment (F1.3, A14)", () => {
  test("a symlinked plugin folder is invalid and not followed", () => {
    const dir = folder();
    symlinkSync(join(fixtures, "aurora-themes"), join(dir, "aurora-themes"));
    const p = readPlugins(dir).plugins[0]!;
    expect(p.errors[0]).toContain("link");
    expect(p.files).toEqual([]);
    expect(p.manifest).toBeUndefined();
  });
  test("a symlinked theme file (or any link inside) makes it invalid, nothing read", () => {
    const dir = folder("aurora-themes");
    rmSync(join(dir, "aurora-themes/themes/aurora-dark.json"));
    symlinkSync(join(fixtures, "aurora-themes/themes/aurora-dark.json"), join(dir, "aurora-themes/themes/aurora-dark.json"));
    const p = readPlugins(dir).plugins[0]!;
    expect(p.errors).toEqual(["The plugin contains a link: refused"]);
    expect(p.files).toEqual([]);
    const dir2 = folder("graphql-lang");
    symlinkSync("/etc", join(dir2, "graphql-lang/extra"));
    expect(readPlugins(dir2).plugins[0]!.errors).toEqual(["The plugin contains a link: refused"]);
  });
  test("a manifest of 300 KB is refused; a missing named file is an error", () => {
    const dir = folder();
    mkdirSync(join(dir, "big"));
    writeFileSync(join(dir, "big/plugin.json"), JSON.stringify({ ...base, id: "big", description: "x".repeat(10), pad: "x".repeat(300 * 1024) }));
    expect(readPlugins(dir).plugins[0]!.errors[0]).toContain("too large");
    mkdirSync(join(dir, "gone"));
    writeFileSync(join(dir, "gone/plugin.json"), JSON.stringify({ ...base, id: "gone", contributes: { themes: [{ id: "t", path: "nope.json" }] } }));
    expect(readPlugins(dir).plugins[1]!.errors).toEqual(["nope.json is missing"]);
  });
  test("dot entries inside are skipped and not hashed; nesting deeper than 4 is refused", () => {
    const dir = folder("aurora-themes");
    const before = readPlugins(dir).plugins[0]!.integrity;
    writeFileSync(join(dir, "aurora-themes/.DS_Store"), "junk");
    expect(readPlugins(dir).plugins[0]!.integrity).toBe(before);
    mkdirSync(join(dir, "aurora-themes/a/b/c/d"), { recursive: true });
    writeFileSync(join(dir, "aurora-themes/a/b/c/d/e.txt"), "x");
    expect(readPlugins(dir).plugins[0]!.errors[0]).toContain("too deep");
  });
  test("named paths: relative, no .., no backslash, no leading slash or dot segment", () => {
    for (const p of ["../x.json", "a/../b.json", "a\\b.json", "/etc/passwd", ".hidden/x.json", "a//b.json", ""]) expect([p, isSafeRelPath(p)]).toEqual([p, false]);
    for (const p of ["themes/a.json", "main.js", "a/b/c/d.json"]) expect([p, isSafeRelPath(p)]).toEqual([p, true]);
  });
});

describe("integrity (F1.4)", () => {
  test("changes with any file's bytes or name, and is stable across runs", () => {
    const dir = folder("word-count");
    const root = join(dir, "word-count");
    const a = integrityOf(root);
    expect(integrityOf(root)).toBe(a);
    writeFileSync(join(root, "main.js"), "x", { flag: "a" });
    const b = integrityOf(root);
    expect(b).not.toBe(a);
    cpSync(join(root, "main.js"), join(root, "main2.js"));
    rmSync(join(root, "main.js"));
    expect(integrityOf(root)).not.toBe(b);
  });
});

describe("the code and its integrity come from one read (A14, review S6)", () => {
  test("a main.js swapped after the first read can't pair new code with the old integrity", () => {
    const dir = folder("word-count");
    const root = join(dir, "word-count");
    let mainReads = 0;
    const real = fs.readFileSync;
    const spy = spyOn(fs, "readFileSync").mockImplementation(((p: fs.PathOrFileDescriptor, o?: unknown) => {
      if (String(p).endsWith(`${"/"}main.js`) && ++mainReads > 1) return o ? "swapped();" : Buffer.from("swapped();");
      return (real as (p: fs.PathOrFileDescriptor, o?: unknown) => unknown)(p, o);
    }) as typeof fs.readFileSync);
    let body: { code: string; integrity: string };
    try {
      body = readCode(dir, "word-count").body as { code: string; integrity: string };
    } finally {
      spy.mockRestore();
    }
    // the integrity of exactly the bytes returned (the other files as they are on disk)
    const h = createHash("sha256");
    for (const f of readdirSync(root, { recursive: true }).map(String).filter((f) => fs.statSync(join(root, f)).isFile()).sort()) {
      h.update(f);
      h.update("\0");
      h.update(f === "main.js" ? Buffer.from(body.code) : readFileSync(join(root, f)));
      h.update("\0");
    }
    expect(body.integrity).toBe(h.digest("hex"));
  });
});

describe("validateManifest (F1, A18)", () => {
  test("required fields, each with its reason", () => {
    expect(validateManifest({ ...base }, "x").errors).toEqual([]);
    expect(errorsOf({ id: "Bad_Name" }, "Bad_Name")).toContain("isn't a valid plugin id");
    expect(errorsOf({ id: "y" })).toContain("doesn't match its folder");
    expect(errorsOf({ name: "" })).toContain("name is required");
    expect(errorsOf({ name: "a\nb" })).toContain("name is required");
    expect(errorsOf({ name: "Preferences: Color Theme" })).toContain("colon");
    expect(errorsOf({ version: "1.0" })).toContain("version");
    expect(errorsOf({ apiVersion: 1.5 })).toContain("apiVersion");
    expect(errorsOf({ description: "x".repeat(201) })).toContain("description");
    expect(errorsOf({ main: "../main.js" })).toContain("main");
    expect(errorsOf({ main: "main.ts" })).toContain("main");
  });
  test("a newer apiVersion is incompatible, not an error; unknown keys are warnings", () => {
    const r = validateManifest({ ...base, apiVersion: 99, extra: 1, contributes: { panels: [] } }, "x");
    expect(r.errors).toEqual([]);
    expect(r.incompatible).toBe(true);
    expect(r.warnings).toEqual(['Unknown key "extra" ignored', 'Unknown contribution "panels" ignored']);
  });
  test("permissions: known ones only, and only with main", () => {
    expect(errorsOf({ main: "m.js", permissions: ["editor:read", "fs:write"] })).toContain('Unknown permission "fs:write"');
    expect(errorsOf({ permissions: ["editor:read"] })).toContain("permissions need main");
  });
  test("contributions: ids, caps, declared commands, built-in language ids", () => {
    expect(errorsOf({ contributes: { commands: [{ id: "c", title: "C" }] } })).toContain("commands need main");
    expect(errorsOf({ main: "m.js", contributes: { commands: [{ id: "c", title: "C" }, { id: "c", title: "D" }] } })).toContain("declared twice");
    expect(errorsOf({ main: "m.js", contributes: { statusItems: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }] } })).toContain("at most 3");
    expect(errorsOf({ main: "m.js", contributes: { statusItems: [{ id: "a", command: "nope" }] } })).toContain("isn't declared");
    expect(errorsOf({ main: "m.js", contributes: { menus: { "editor/context": [{ command: "nope" }] } } })).toContain("isn't declared");
    expect(errorsOf({ contributes: { languages: [{ id: "css", label: "CSS", extensions: [".css2"], grammar: "g.json" }] } })).toContain("built in");
    expect(errorsOf({ contributes: { languages: [{ id: "x", label: "X", extensions: ["graphql"], grammar: "g.json" }] } })).toContain("extensions");
    expect(errorsOf({ contributes: { themes: [{ id: 'a"b', path: "t.json" }] } })).toContain("isn't valid");
    expect(errorsOf({ contributes: { themes: Array.from({ length: 21 }, (_, i) => ({ id: `t${i}`, path: "t.json" })) } })).toContain("at most 20");
  });
  test("a name can't be a built-in palette prefix (A18)", () => {
    for (const name of ["View", "preferences", "CODE", "Plugins"]) expect(errorsOf({ name })).toContain("reserved");
  });
});

describe("/api/plugins (F1.5, both servers' handler)", () => {
  const q = (s: string) => new URLSearchParams(s);
  test("the list, GET only, no-store left to the routes", () => {
    expect(pluginsRequest("", "GET", q(""), { dir: fixtures }).status).toBe(200);
    expect(pluginsRequest("/", "GET", q(""), { dir: fixtures }).status).toBe(200);
    expect(pluginsRequest("", "POST", q(""), { dir: fixtures }).status).toBe(405);
    expect(pluginsRequest("/nope", "GET", q(""), { dir: fixtures }).status).toBe(404);
  });
  test("code: the text and the list's integrity; 404 for a declarative plugin; 400 for ../x; 409 invalid", () => {
    const list = readPlugins(fixtures);
    const r = pluginsRequest("/code", "GET", q("id=word-count"), { dir: fixtures });
    expect(r.status).toBe(200);
    const body = r.body as { code: string; integrity: string };
    expect(body.code).toContain("count-words");
    expect(body.integrity).toBe(list.plugins.find((p) => p.id === "word-count")!.integrity);
    expect(pluginsRequest("/code", "GET", q("id=aurora-themes"), { dir: fixtures }).status).toBe(404);
    expect(pluginsRequest("/code", "GET", q("id=../x"), { dir: fixtures }).status).toBe(400);
    expect(pluginsRequest("/code", "GET", q(""), { dir: fixtures }).status).toBe(400);
    expect(pluginsRequest("/code", "GET", q("id=nothing-here"), { dir: fixtures }).status).toBe(404);
    expect(pluginsRequest("/code", "GET", q("id=too-new"), { dir: fixtures }).status).toBe(409);
    expect(pluginsRequest("/code", "POST", q("id=word-count"), { dir: fixtures }).status).toBe(405);
  });
  test("code reads its integrity in the same read as the code (A14)", () => {
    const dir = folder("word-count");
    const listed = readPlugins(dir).plugins[0]!.integrity;
    writeFileSync(join(dir, "word-count/main.js"), "\n", { flag: "a" });
    const r = readCode(dir, "word-count").body as { integrity: string };
    expect(r.integrity).not.toBe(listed);
    expect(r.integrity).toBe(readPlugins(dir).plugins[0]!.integrity);
  });
});

describe("/api/code/files (A16)", () => {
  test("the project's files with those extensions, imported or not; a bad ext is 400", async () => {
    const proj = join(tmp, "proj");
    mkdirSync(join(proj, "app"), { recursive: true });
    mkdirSync(join(proj, "node_modules/x"), { recursive: true });
    writeFileSync(join(proj, "app/notes.gql"), "type A { id: ID }");
    writeFileSync(join(proj, "app/schema.graphql"), "type B { id: ID }");
    writeFileSync(join(proj, "app/page.tsx"), "export {}");
    writeFileSync(join(proj, "node_modules/x/y.gql"), "");
    const r = await codeRequest("files", new URLSearchParams({ path: proj, ext: ".graphql,.gql" }));
    expect(r.status).toBe(200);
    expect((r.body as { files: string[] }).files.sort()).toEqual(["app/notes.gql", "app/schema.graphql"]);
    // an extension the code view can't read isn't listed (it would open as an empty tab)
    writeFileSync(join(proj, "app/tiny.slw"), "x");
    expect(((await codeRequest("files", new URLSearchParams({ path: proj, ext: ".slw,.gql" }))).body as { files: string[] }).files).toEqual(["app/notes.gql"]);
    expect((await codeRequest("files", new URLSearchParams({ path: proj, ext: "gql" }))).status).toBe(400);
    expect((await codeRequest("files", new URLSearchParams({ path: proj, ext: ".GQL" }))).status).toBe(400);
    expect((await codeRequest("files", new URLSearchParams({ path: proj, ext: Array.from({ length: 21 }, (_, i) => `.e${i}`).join(",") }))).status).toBe(400);
    expect((await codeRequest("files", new URLSearchParams({ ext: ".gql" }))).status).toBe(400);
    expect((await codeRequest("files", new URLSearchParams({ path: join(proj, "nope"), ext: ".gql" }))).status).toBe(400);
  });
});

describe("install and remove (F3.4, F3.5, §7.3 write rules)", () => {
  const manifest = (id: string, extra: object = {}) => JSON.stringify({ ...base, id, ...extra });
  const post = (dir: string, sub: "/install" | "/remove", body: unknown, type = "application/json") => pluginsRequest(sub, "POST", new URLSearchParams(), { dir }, type, body);
  const files = (id: string) => [{ path: "plugin.json", text: manifest(id) }, { path: "themes/t.json", text: "{}" }];
  test("installs into a fresh folder (the plugins folder made if missing), then 409 unless replace", () => {
    const dir = join(tmp, `inst${n++}`);
    expect(post(dir, "/install", { id: "aurora-two", files: files("aurora-two") }).status).toBe(200);
    expect(readFileSync(join(dir, "aurora-two/themes/t.json"), "utf8")).toBe("{}");
    expect(readdirSync(dir)).toEqual(["aurora-two"]);
    expect(post(dir, "/install", { id: "aurora-two", files: files("aurora-two") }).status).toBe(409);
    expect(post(dir, "/install", { id: "aurora-two", replace: true, files: [{ path: "plugin.json", text: manifest("aurora-two", { name: "Two" }) }] }).status).toBe(200);
    expect(readdirSync(join(dir, "aurora-two"))).toEqual(["plugin.json"]);
    expect(readdirSync(dir)).toEqual(["aurora-two"]);
  });
  test("each refused with nothing written", () => {
    const dir = folder();
    const refused: [unknown, number][] = [
      [{ id: "../x", files: files("x") }, 400],
      [{ id: "x", files: [...files("x"), { path: "../a.json", text: "" }] }, 400],
      [{ id: "x", files: [...files("x"), { path: "a\\b.json", text: "" }] }, 400],
      [{ id: "x", files: [...files("x"), { path: "/a.json", text: "" }] }, 400],
      [{ id: "x", files: [...files("x"), { path: ".git/a.json", text: "" }] }, 400],
      [{ id: "x", files: [...files("x"), { path: "a.png", text: "" }] }, 400],
      [{ id: "x", files: [...files("x"), { path: "themes/t.json", text: "" }] }, 400],
      [{ id: "x", files: [...files("x"), { path: "a.json", text: 5 }] }, 400],
      [{ id: "x", files: Array.from({ length: 65 }, (_, i) => ({ path: i ? `f${i}.json` : "plugin.json", text: i ? "" : manifest("x") })) }, 400],
      [{ id: "x", files: [{ path: "readme.md", text: "" }] }, 400],
      [{ id: "x", files: [{ path: "plugin.json", text: manifest("y") }] }, 400],
      [{ id: "x", files: [{ path: "plugin.json", text: "{" }] }, 400],
    ];
    for (const [body, status] of refused) expect([JSON.stringify(body).slice(0, 80), post(dir, "/install", body).status]).toEqual([JSON.stringify(body).slice(0, 80), status]);
    expect(post(dir, "/install", { id: "x", files: files("x") }, "text/plain").status).toBe(415);
    expect(post(dir, "/install", undefined).status).toBe(400);
    expect(pluginsRequest("/install", "GET", new URLSearchParams(), { dir }).status).toBe(405);
    expect(readdirSync(dir)).toEqual([]);
  });
  test("<plugins>/<id> being a link is refused", () => {
    const dir = folder();
    symlinkSync(join(fixtures, "aurora-themes"), join(dir, "linked"));
    expect(post(dir, "/install", { id: "linked", replace: true, files: files("linked") }).status).toBe(400);
    expect(readdirSync(join(fixtures, "aurora-themes")).includes("themes")).toBe(true);
  });
  test("remove: a real folder inside the plugins folder only; a link inside is unlinked, its target untouched", () => {
    const dir = folder("aurora-themes");
    const outside = join(tmp, `outside${n++}`);
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    symlinkSync(outside, join(dir, "aurora-themes/link"));
    symlinkSync(outside, join(dir, "alias"));
    expect(post(dir, "/remove", { id: "alias" }).status).toBe(400);
    expect(post(dir, "/remove", { id: "../x" }).status).toBe(400);
    expect(post(dir, "/remove", { id: "nope" }).status).toBe(404);
    expect(post(dir, "/remove", { id: "aurora-themes" }).status).toBe(200);
    expect(existsSync(join(dir, "aurora-themes"))).toBe(false);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
  });
});
