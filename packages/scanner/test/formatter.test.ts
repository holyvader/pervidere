import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetFormatters, formatterFor, formatText, launchOf } from "../src/formatter.ts";

const dirs: string[] = [];
/** A git repository with these files (its root is where looking up stops). */
const project = (files: Record<string, string>, outer?: Record<string, string>) => {
  const top = mkdtempSync(join(tmpdir(), "rae-fmt-"));
  dirs.push(top);
  const dir = join(top, "repo");
  mkdirSync(join(dir, ".git"), { recursive: true });
  for (const [base, set] of [[dir, files], [top, outer ?? {}]] as const)
    for (const [path, text] of Object.entries(set)) {
      mkdirSync(join(base, path, ".."), { recursive: true });
      writeFileSync(join(base, path), text);
    }
  forgetFormatters();
  return dir;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// a stand-in formatter: a JS launcher (as the real ones are) that upper-cases stdin, or fails on "bad"
const FAKE = `#!/usr/bin/env node
let t = ""; process.stdin.on("data", (d) => (t += d)); process.stdin.on("end", () => { if (t.includes("bad")) { console.error("SyntaxError: bad"); process.exit(2); } process.stdout.write(t.toUpperCase()); });`;

describe("the project's formatter", () => {
  test("the nearest config decides; indentation from it, else .editorconfig, else 2 spaces", () => {
    const dir = project({
      ".editorconfig": "root = true\n[*]\nindent_style = space\nindent_size = 4\n",
      "web/.prettierrc": `{ "useTabs": true, // tabs\n }`,
      "web/src/a.ts": "",
      "api/biome.json": `{ "formatter": { "indentStyle": "space", "indentWidth": 3 } }`,
      "api/src/b.ts": "",
      "lib/c.ts": "",
    });
    expect(formatterFor(join(dir, "web"), join(dir, "web/src/a.ts"))).toMatchObject({ name: "prettier", missing: true, indent: { tabs: true, width: 4 } });
    expect(formatterFor(dir, join(dir, "api/src/b.ts"))).toMatchObject({ name: "biome", indent: { tabs: false, width: 3 } });
    expect(formatterFor(dir, join(dir, "lib/c.ts"))).toEqual({ indent: { tabs: false, width: 4 } });
  });

  test("a package.json's prettier key and an oxfmt config count; biome's default is tabs", () => {
    const dir = project({ "a/package.json": `{ "prettier": { "tabWidth": 8 } }`, "a/x.ts": "", "b/.oxfmtrc.json": `{ "singleQuote": true }`, "b/x.ts": "", "c/biome.json": "{}", "c/x.ts": "" });
    expect(formatterFor(dir, join(dir, "a/x.ts"))).toMatchObject({ name: "prettier", indent: { width: 8, tabs: false } });
    expect(formatterFor(dir, join(dir, "b/x.ts"))).toMatchObject({ name: "oxfmt", indent: { width: 2, tabs: false } });
    expect(formatterFor(dir, join(dir, "c/x.ts"))).toMatchObject({ name: "biome", indent: { tabs: true } });
  });

  test("nothing above the repository counts: configs, .editorconfig, formatters", () => {
    const dir = project({ "src/a.ts": "" }, { ".prettierrc": "{}", ".editorconfig": "[*]\nindent_size = 8\n", "node_modules/.bin/prettier": FAKE });
    expect(formatterFor(dir, join(dir, "src/a.ts"))).toEqual({ indent: { tabs: false, width: 2 } });
    // a config inside, but the only formatter above: not installed
    const inner = project({ ".prettierrc": "{}", "src/a.ts": "" }, { "node_modules/.bin/prettier": FAKE });
    expect(formatterFor(inner, join(inner, "src/a.ts"))).toMatchObject({ name: "prettier", missing: true });
  });

  test("a formatter linked to outside the repository is refused", () => {
    const dir = project({ ".prettierrc": "{}", "src/a.ts": "" }, { "elsewhere/prettier": FAKE });
    mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
    symlinkSync(join(dir, "../elsewhere/prettier"), join(dir, "node_modules/.bin/prettier"));
    expect(formatterFor(dir, join(dir, "src/a.ts"))).toMatchObject({ name: "prettier", missing: true });
  });

  test("formats with the project's launcher, on stdin, no question first; says why when it can't", async () => {
    const dir = project({ ".prettierrc": "{}", "node_modules/.bin/prettier": FAKE, "src/a.ts": "" });
    chmodSync(join(dir, "node_modules/.bin/prettier"), 0o755);
    const file = join(dir, "src/a.ts");
    expect(formatterFor(dir, file).bin).toBe(join(dir, "node_modules/.bin/prettier"));
    expect(await formatText(dir, file, "const a = 1;\n")).toEqual({ text: "CONST A = 1;\n", formatter: "prettier" });
    const bad = await formatText(dir, file, "bad");
    expect(bad.text).toBeUndefined();
    expect(bad.error).toContain("SyntaxError");
    const none = project({ "src/a.ts": "" });
    expect((await formatText(none, join(none, "src/a.ts"), "x")).error).toContain("No formatter");
    const missing = project({ "biome.json": "{}", "a.ts": "" });
    expect((await formatText(missing, join(missing, "a.ts"), "x")).error).toContain("not installed");
  });

  test("a pnpm / npm shell shim runs the script it execs, with this runtime (not parsed as JS)", async () => {
    // pnpm's node_modules/.bin/prettier, as Bart's project had it (Bun read it as JS: "Expected ')'")
    const SHIM = `#!/bin/sh
basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")
case \`uname\` in
    *CYGWIN*) basedir=\`cygpath -w "$basedir"\`;;
esac
if [ -x "$basedir/node" ]; then
  exec "$basedir/node"  "$basedir/../prettier/bin/prettier.cjs" "$@"
else
  exec node  "$basedir/../prettier/bin/prettier.cjs" "$@"
fi
`;
    const dir = project({ ".prettierrc": "{}", "node_modules/.bin/prettier": SHIM, "node_modules/prettier/bin/prettier.cjs": FAKE, "src/a.json": "" });
    chmodSync(join(dir, "node_modules/.bin/prettier"), 0o755);
    const bin = join(dir, "node_modules/.bin/prettier");
    expect(launchOf(bin, ["--x"])).toEqual([process.execPath, [join(dir, "node_modules/prettier/bin/prettier.cjs"), "--x"]]);
    expect(await formatText(dir, join(dir, "src/a.json"), '{"a":1}')).toEqual({ text: '{"A":1}', formatter: "prettier" });
    // a shim whose script isn't there: run by sh, as written
    writeFileSync(bin, "#!/bin/sh\nexec true\n");
    expect(launchOf(bin, [])).toEqual(["/bin/sh", [bin]]);
  });

  test("Biome runs its check (lint fixes + imports), not only format", async () => {
    // echoes its arguments, so what it was asked to do shows
    const ARGS = `#!/usr/bin/env node\nprocess.stdin.resume(); process.stdin.on("end", () => process.stdout.write(process.argv.slice(2).join(" ")));`;
    const dir = project({ "biome.json": "{}", "node_modules/.bin/biome": ARGS, "a.ts": "" });
    expect((await formatText(dir, join(dir, "a.ts"), "x")).text).toBe(`check --write --stdin-file-path=${join(dir, "a.ts")}`);
    expect(formatterFor(dir, join(dir, "a.ts")).eslint).toBeUndefined();
  });

  test("ESLint's fixes run before the formatter; failing, it doesn't stop formatting", async () => {
    // a stand-in ESLint: --fix-dry-run's JSON, "var" fixed to "let"; "crash": exits 2
    const ESLINT = `#!/usr/bin/env node
let t = ""; process.stdin.on("data", (d) => (t += d)); process.stdin.on("end", () => { if (t.includes("crash")) { console.error("Oops! Something went wrong"); process.exit(2); } const out = t.replace(/\\bvar\\b/g, "let"); process.stdout.write(JSON.stringify([out === t ? { messages: [] } : { output: out, messages: [] }])); process.exit(1); });`;
    const dir = project({ ".prettierrc": "{}", "eslint.config.js": "export default [];", "node_modules/.bin/prettier": FAKE, "node_modules/.bin/eslint": ESLINT, "src/a.ts": "" });
    const file = join(dir, "src/a.ts");
    expect(formatterFor(dir, file).eslint).toEqual({ config: join(dir, "eslint.config.js"), bin: join(dir, "node_modules/.bin/eslint") });
    expect(await formatText(dir, file, "var a = 1;\n")).toEqual({ text: "LET A = 1;\n", formatter: "prettier" });
    const crashed = await formatText(dir, file, "crash");
    expect(crashed.text).toBe("CRASH");
    expect(crashed.lintError).toContain("Something went wrong");
    // ESLint alone (no formatter): its fixes are the result
    const only = project({ "eslint.config.js": "", "node_modules/.bin/eslint": ESLINT, "a.ts": "" });
    expect(await formatText(only, join(only, "a.ts"), "var b;")).toEqual({ text: "let b;" });
  });
});
