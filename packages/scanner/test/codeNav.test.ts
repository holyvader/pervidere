import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { closeCodeNav, codeRequest, completionsAt, completionDetail, signatureHelp, fileProblems, findDefinition, findImplementations, renameSymbol, findTypeDefinition, findUsages, hoverInfo, isCodeOp, parseCodeNavQuery, propShapes, searchFiles, setBuffer, textHash } from "../src/codeNav.ts";

const root = join(import.meta.dir, "../../fixtures/next-app");

afterAll(() => closeCodeNav());

describe("code navigation (tsgo)", () => {
  test("go to declaration follows an import to the declaration", async () => {
    // app/page.tsx line 16: `<TodoList userId={user.id} />`
    const r = await findDefinition(root, "app/page.tsx", 16, 9, "t1");
    expect(r.error).toBeUndefined();
    expect(r.name).toBe("TodoList");
    expect(r.locations).toHaveLength(1);
    expect(r.locations[0]).toMatchObject({ file: "components/TodoList.tsx", line: 4, col: 22, endCol: 30 });
  }, 60_000);

  test("a library's declaration is marked outside the project", async () => {
    const r = await findDefinition(root, "app/page.tsx", 1, 10, "t1");
    expect(r.name).toBe("Suspense");
    expect(r.locations.length).toBeGreaterThan(0);
    expect(r.locations.every((l) => l.outside)).toBe(true);
  }, 60_000);

  test("find usages lists imports, usages and the declaration", async () => {
    // app/page.tsx line 7: `const user = await getUser();`
    const r = await findUsages(root, "app/page.tsx", 7, 22, "t1");
    expect(r.name).toBe("getUser");
    const where = r.locations.map((l) => `${l.file}:${l.line}:${l.role}`);
    expect(where).toContain("app/page.tsx:2:import");
    expect(where).toContain("app/page.tsx:7:usage");
    expect(where).toContain("lib/data.ts:6:declaration");
  }, 60_000);

  test("no name at the position: nothing", async () => {
    const r = await findDefinition(root, "app/page.tsx", 5, 0, "t1");
    expect(r.locations).toEqual([]);
  }, 60_000);

  test("hover: what it is, its type and docs", async () => {
    expect(await hoverInfo(root, "app/page.tsx", 7, 22, "t1")).toMatchObject({ name: "getUser", kind: "function", type: "() => Promise<User | null>" });
    expect(await hoverInfo(root, "app/page.tsx", 7, 9, "t1")).toMatchObject({ name: "user", kind: "const", type: "User | null" });
    const lib = await hoverInfo(root, "app/page.tsx", 1, 10, "t1");
    expect(lib.docs).toContain("fallback");
  }, 60_000);

  test("go to type definition sees through `| null`", async () => {
    const r = await findTypeDefinition(root, "app/page.tsx", 7, 9, "t1");
    expect(r.locations).toHaveLength(1);
    expect(r.locations[0]).toMatchObject({ file: "lib/data.ts", line: 3 });
  }, 60_000);

  test("problems: TypeScript's errors with their places", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-problems-"));
    writeFileSync(join(dir, "tsconfig.json"), `{ "compilerOptions": { "strict": true, "noEmit": true } }`);
    writeFileSync(join(dir, "bad.ts"), `const a: number = "x";\nexport const b = a;\n`);
    const r = await fileProblems(dir, "bad.ts", "p1");
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatchObject({ line: 1, col: 6, endLine: 1, endCol: 7, severity: "error", code: 2322 });
    closeCodeNav();
  }, 60_000);

  test("semantic colours: parameters, type parameters and module-level variables, declared and used", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-semantic-"));
    writeFileSync(join(dir, "tsconfig.json"), `{ "compilerOptions": { "strict": true, "noEmit": true, "jsx": "preserve" } }`);
    const code = [
      "export const LIMIT = 2;",
      "const make = <T,>(unpack: (v: T) => T) => ({ a: unpack });",
      "export function initials({ first }: { first: string }, last: string): string {",
      "  return first.slice(0, LIMIT) + last;",
      "}",
      "const Box = (p: { x: number }) => <div>{p.x}</div>;",
      "export const el = <Box x={LIMIT} />;",
      "export { make };",
    ].join("\n");
    writeFileSync(join(dir, "a.tsx"), code);
    const r = await fileProblems(dir, "a.tsx", "s1");
    const lines = code.split("\n");
    const got = (r.semantic ?? []).map((t) => `${t.kind}:${t.line}:${lines[t.line - 1]!.slice(t.col, t.col + t.len)}`);
    expect(got).toEqual(
      expect.arrayContaining(["global:1:LIMIT", "tparam:2:T", "param:2:unpack", "param:3:first", "param:3:last", "param:4:first", "param:4:last", "global:4:LIMIT", "param:6:p", "global:7:el", "global:7:LIMIT"]),
    );
    // functions keep their colour (make, Box, initials), a JSX tag its component's; a property isn't a parameter
    expect(got.some((g) => /:(make|Box|initials)$/.test(g))).toBe(false);
    expect(got).not.toContain("param:4:slice");
    closeCodeNav();
  }, 60_000);

  test("find in files: plain, whole word, regex, case", async () => {
    const plain = await searchFiles(root, "getUser");
    expect(plain.locations.map((l) => `${l.file}:${l.line}`)).toEqual(expect.arrayContaining(["app/page.tsx:2", "app/page.tsx:7", "lib/data.ts:6"]));
    expect(plain.locations.every((l) => !l.file.includes(".explorer"))).toBe(true);
    const word = await searchFiles(root, "user", { word: true, caseSensitive: true, include: "app/page" });
    expect(word.locations.every((l) => l.text.slice(l.col, l.endCol) === "user")).toBe(true);
    const re = await searchFiles(root, "get(User|Todos)\\(", { regex: true });
    expect(re.locations.length).toBeGreaterThan(1);
    expect((await searchFiles(root, "(", { regex: true })).error).toBeDefined();
  });

  test("one handler for every route", async () => {
    expect((await codeRequest("nope", new URLSearchParams(`path=${root}`))).status).toBe(404);
    expect((await codeRequest("problems", new URLSearchParams(`path=${root}&file=../x.ts`))).status).toBe(400);
    expect((await codeRequest("search", new URLSearchParams(`path=${root}&q=TodoList`))).status).toBe(200);
  });

  const shapes = () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-rename-"));
    writeFileSync(join(dir, "tsconfig.json"), `{ "compilerOptions": { "strict": true, "noEmit": true, "module": "esnext", "moduleResolution": "bundler", "target": "es2022" } }`);
    writeFileSync(
      join(dir, "shape.ts"),
      [
        `export interface Shape { area(): number; name: string }`,
        `export class Square implements Shape { name = "sq"; area() { return 1; } }`,
        `export const circle: Shape = { name: "c", area: () => 3 };`,
        `export function total(value: number) { return { value }; }`,
        ``,
      ].join("\n"),
    );
    writeFileSync(join(dir, "use.ts"), [`import { Square, total, type Shape } from "./shape";`, `const s: Shape = new Square();`, `const { value } = total(2);`, `console.log(s.area(), value);`, ``].join("\n"));
    return dir;
  };

  test("go to implementation: classes and objects of an interface, a member's overrides", async () => {
    const dir = shapes();
    const of = async (line: number, col: number) => (await findImplementations(dir, "use.ts", line, col, "i")).locations.map((l) => `${l.file}:${l.line}`);
    expect(await of(1, 30)).toEqual(expect.arrayContaining(["shape.ts:2", "shape.ts:3", "use.ts:2"]));
    expect(await of(4, 15)).toEqual(["shape.ts:2"]); // s.area() → Square's area
    expect(await of(3, 19)).toEqual(["shape.ts:4"]); // a function: its declaration
    closeCodeNav();
  }, 60_000);

  test("rename: everywhere, imports included; a destructured local keeps its key", async () => {
    const dir = shapes();
    const plan = await renameSymbol(dir, "shape.ts", 2, 14, "Box", false, "r");
    expect(plan.edits.map((e) => `${e.file}:${e.line}`)).toEqual(["shape.ts:2", "use.ts:1", "use.ts:2"]);
    expect(readFileSync(join(dir, "use.ts"), "utf8")).toContain("Square"); // a preview writes nothing
    expect((await renameSymbol(dir, "shape.ts", 2, 14, "Box", true, "r")).applied).toEqual({ places: 3, files: 2 });
    expect(readFileSync(join(dir, "use.ts"), "utf8")).toContain("import { Box, total");
    expect((await renameSymbol(dir, "use.ts", 3, 8, "v", true, "r")).applied).toEqual({ places: 2, files: 1 });
    const use = readFileSync(join(dir, "use.ts"), "utf8");
    expect(use).toContain("const { value: v } = total(2);");
    expect(use).toContain("console.log(s.area(), v);");
    expect(readFileSync(join(dir, "shape.ts"), "utf8")).toContain("return { value };");
    expect((await renameSymbol(dir, "use.ts", 4, 2, "log2", false, "r")).refused).toContain("outside the project");
    expect((await renameSymbol(dir, "use.ts", 4, 22, "class", false, "r")).refused).toContain("valid name");
    closeCodeNav();
  }, 60_000);

  test("editing: problems and completions answer on the unsaved text; save checks the disk first", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-edit-"));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["*.ts"] }));
    writeFileSync(join(dir, "a.ts"), "export interface Shape { area: number; label: string }\nexport const s: Shape = { area: 1, label: \"x\" };\n");
    expect((await fileProblems(dir, "a.ts", "e")).problems).toEqual([]);
    // typed, not saved: an error while typing; the disk is untouched
    const typed = "export interface Shape { area: number; label: string }\nexport const s: Shape = { area: \"no\", label: \"x\" };\ns.\n";
    setBuffer(dir, "a.ts", typed);
    const problems = (await fileProblems(dir, "a.ts", "e")).problems;
    expect(problems.some((p) => p.line === 2 && p.severity === "error")).toBe(true);
    expect(readFileSync(join(dir, "a.ts"), "utf8")).not.toContain("no");
    const labels = (await completionsAt(dir, "a.ts", 3, 2, "e")).items.map((i) => i.label);
    expect(labels).toContain("area");
    expect(labels).toContain("label");
    // save: refused when the disk changed since the editor read it; else written, the buffer dropped
    const opened = readFileSync(join(dir, "a.ts"), "utf8");
    writeFileSync(join(dir, "a.ts"), `${opened}// elsewhere\n`);
    const conflict = await codeRequest("save", new URLSearchParams(), "POST", { path: dir, file: "a.ts", text: typed, expected: textHash(opened) });
    expect(conflict.status).toBe(409);
    const fixed = typed.replace('"no"', "2").replace("s.\n", "");
    const ok = await codeRequest("save", new URLSearchParams(), "POST", { path: dir, file: "a.ts", text: fixed });
    expect(ok).toEqual({ status: 200, body: { saved: true } });
    expect(readFileSync(join(dir, "a.ts"), "utf8")).toBe(fixed);
    expect((await fileProblems(dir, "a.ts", "e")).problems).toEqual([]);
    // dropping a buffer: the disk's text again
    setBuffer(dir, "a.ts", "export const n: number = 'x';\n");
    expect((await fileProblems(dir, "a.ts", "e")).problems).toHaveLength(1);
    expect((await codeRequest("buffer", new URLSearchParams(), "POST", { path: dir, file: "a.ts", text: null })).status).toBe(200);
    expect((await fileProblems(dir, "a.ts", "e")).problems).toEqual([]);
    expect((await codeRequest("buffer", new URLSearchParams(), "GET")).status).toBe(405);
    expect((await codeRequest("save", new URLSearchParams(), "POST", { path: dir, file: "../x.ts", text: "" })).status).toBe(400);
    closeCodeNav();
  }, 60_000);

  test("inside quotes: the strings the contextual type allows (typed message keys, unions, JSX attributes)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-strings-"));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, jsx: "preserve" }, include: ["*.ts", "*.tsx"] }));
    writeFileSync(
      join(dir, "a.tsx"),
      [
        "type Join<K, P> = K extends string ? (P extends string ? `${K}.${P}` : never) : never;",
        "type Keys<T> = { [K in keyof T & string]: T[K] extends string ? K : Join<K, Keys<T[K]>> }[keyof T & string];",
        "type Msgs = { home: { title: string; body: string }; reservationDetails: { future: { services: { seatManager: { title: string } } } } };",
        'declare function t(k: Keys<Omit<Msgs, "x">>): string;',
        't("");',
        't("reservationDetails.fu");',
        'function B(p: { size: "sm" | "md" }) { return null; }',
        'export const x = <B size="" />;',
        "",
      ].join("\n"),
    );
    const at = async (line: number, col: number, word: string) => (await completionsAt(dir, "a.tsx", line, col, "s", word)).items;
    const keys = await at(5, 3, "");
    expect(keys.map((i) => i.label).sort()).toEqual(["home.body", "home.title", "reservationDetails.future.services.seatManager.title"]);
    expect(keys.every((i) => i.kind === "string")).toBe(true);
    expect((await at(6, 22, "reservationDetails.fu")).map((i) => i.label)).toEqual(["reservationDetails.future.services.seatManager.title"]);
    expect((await at(8, 26, "")).map((i) => i.label).sort()).toEqual(["md", "sm"]);
    closeCodeNav();
  }, 60_000);

  test("module paths list folders and files by their last part; a default export imports as default; an overtaken request isn't run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-paths-"));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, module: "esnext", moduleResolution: "bundler" }, include: ["**/*.ts"] }));
    mkdirSync(join(dir, "components"));
    writeFileSync(join(dir, "components", "btn.ts"), "export default function FancyButton() { return 1; }\nexport const named = 2;\n");
    writeFileSync(join(dir, "a.ts"), ['import x from "./components/b";', "Fanc", 'import y from "./";', ""].join("\n"));
    const files = (await completionsAt(dir, "a.ts", 1, 29, "p", "b")).items;
    expect(files.map((i) => [i.label, i.kind])).toEqual([["btn", "file"]]);
    const folders = (await completionsAt(dir, "a.ts", 3, 17, "p", "")).items;
    expect(folders.find((i) => i.label === "components")?.kind).toBe("folder");
    const fancy = (await completionsAt(dir, "a.ts", 2, 4, "p", "Fanc")).items.find((i) => i.label === "FancyButton");
    expect(fancy).toMatchObject({ import: "./components/btn", importDefault: true });
    const named = (await completionsAt(dir, "a.ts", 2, 0, "p", "", true)).items.find((i) => i.label === "named");
    expect(named?.importDefault).toBeUndefined();
    // two at once: the first, overtaken before its turn, answers nothing
    const [first, second] = await Promise.all([completionsAt(dir, "a.ts", 2, 4, "p", "Fanc"), completionsAt(dir, "a.ts", 2, 4, "p", "Fanc")]);
    expect(first).toEqual({ items: [], incomplete: true });
    expect(second.items.length).toBeGreaterThan(0);
    closeCodeNav();
  }, 60_000);

  test("parameter hints: the call around the caret, its overloads, the argument, optional and rest parameters, @param docs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-sig-"));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, lib: ["es2022"] }, include: ["*.ts"] }));
    writeFileSync(
      join(dir, "a.ts"),
      [
        "/** Adds things.\n * @param a - the first\n * @param b the second */",
        "function add(a: number, b?: string, ...rest: boolean[]): number { return a; }",
        "function ov(x: string): string;",
        "function ov(x: number, y: number): number;",
        "function ov(x: unknown, y?: unknown) { return x; }",
        "add(Math.max(1, 2), 'x');",
        "ov(1, 2);",
        "const z = 1;",
        "",
      ].join("\n"),
    );
    const outer = await signatureHelp(dir, "a.ts", 8, 21, "g");
    expect(outer.signatures?.[0]).toMatchObject({ name: "add", returns: "number", docs: "Adds things.", params: [{ label: "a: number", docs: "the first" }, { label: "b?: string", docs: "the second" }, { label: "...rest: boolean[]" }] });
    expect(outer).toMatchObject({ param: 1, line: 8, col: 4 });
    // inside the inner call: Math.max, its second argument
    const inner = await signatureHelp(dir, "a.ts", 8, 16, "g");
    expect(inner.signatures?.[0]?.name).toBe("max");
    expect(inner.param).toBe(1);
    const ov = await signatureHelp(dir, "a.ts", 9, 6, "g");
    expect(ov.signatures?.map((x) => x.params.map((p) => p.label).join(", "))).toEqual(["x: string", "x: number, y: number"]);
    expect(ov).toMatchObject({ active: 1, param: 1 });
    expect(await signatureHelp(dir, "a.ts", 10, 8, "g")).toEqual({});
    expect((await codeRequest("signature", new URLSearchParams({ path: dir, file: "a.ts", line: "9", col: "3" }))).status).toBe(200);
    closeCodeNav();
  }, 60_000);

  test("parameter hints while typing: after `, `, not inside a callback's body (unless asked), no error candidate, patterns as written; props written by their type", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-sig2-"));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, jsx: "preserve", lib: ["es2022"] }, include: ["*.tsx"] }));
    writeFileSync(
      join(dir, "a.tsx"),
      [
        "declare namespace JSX { interface Element {} interface IntrinsicElements {} }",
        "declare function add(a: number, b?: string): number;",
        "function ov(x: number): number;",
        "function ov(x: string, y: boolean): string;",
        "function ov(x: unknown, y?: unknown): unknown { return x; }",
        "declare function useEffect(fn: () => void, deps?: unknown[]): void;",
        "declare function useQuery({ key, enabled }: { key: string; enabled?: boolean }): number;",
        "add(1, );",
        "useEffect(() => {",
        "  add(2);",
        "  ",
        "}, []);",
        'ov("a", );',
        "useQuery({ key: 'a' });",
        "type Variant = 'primary' | 'ghost';",
        "function Btn(p: { variant?: Variant; onClick?: () => void; disabled?: boolean; title?: string }): JSX.Element { return null!; }",
        "const el = <Btn  />;",
        "",
      ].join("\n"),
    );
    // `add(1, |)`: the second argument
    expect(await signatureHelp(dir, "a.tsx", 8, 7, "h")).toMatchObject({ param: 1 });
    // a blank line in useEffect's body: nothing; asked by hand: useEffect
    expect(await signatureHelp(dir, "a.tsx", 11, 2, "h")).toEqual({});
    expect((await signatureHelp(dir, "a.tsx", 11, 2, "h", true)).signatures?.[0]?.name).toBe("useEffect");
    // after the inner call closed: still nothing (not useEffect)
    expect(await signatureHelp(dir, "a.tsx", 10, 8, "h")).toEqual({});
    // `ov("a", |)`: the two-parameter overload, never a mix of them
    const ov = await signatureHelp(dir, "a.tsx", 13, 8, "h");
    expect(ov.signatures?.map((x) => x.params.map((p) => p.label).join(", "))).toEqual(["x: number", "x: string, y: boolean"]);
    expect(ov).toMatchObject({ active: 1, param: 1 });
    expect((await signatureHelp(dir, "a.tsx", 14, 12, "h")).signatures?.[0]?.params[0]?.label).toBe("{ key, enabled }: { key: string; enabled?: boolean | undefined; }");
    const props = (await completionsAt(dir, "a.tsx", 17, 16, "h", "", true)).items;
    const attr = Object.fromEntries(props.filter((i) => i.attr).map((i) => [i.label.replace("?", ""), i.attr]));
    expect(attr).toMatchObject({ variant: "string", title: "string", onClick: "expr", disabled: "bare" });
    closeCodeNav();
  }, 60_000);

  test("⌃Space right after `<` (a JSX tag): the components, though nothing is typed (auto-import data prepared when TypeScript wants it)", async () => {
    const lines = ['import { TodoList } from "@/components/TodoList";', "export function Z() {", "  return (<div>", "    <", "  </div>);", "}", ""];
    setBuffer(root, "components/ZzTag.tsx", lines.join("\n"));
    try {
      const r = await completionsAt(root, "components/ZzTag.tsx", 4, 5, "t1", "");
      expect(r.error).toBeUndefined();
      expect(r.tag).toBe(true);
      const labels = r.items.map((i) => i.label);
      expect(labels).toContain("TodoList");
      // components and HTML elements only: no keywords, no plain values (`arguments`, `Z`'s locals)
      expect(labels).not.toContain("arguments");
      expect(labels).not.toContain("const");
      expect(r.items.find((i) => i.label === "div")?.kind).toBe("tag");
      // no types (React's `ComponentProps`…), and the closing tag's name at `</`
      const co = await completionsAt(root, "components/ZzTag.tsx", 4, 5, "t1", "", true);
      expect(co.items.every((i) => i.kind !== "interface" && i.kind !== "type" && i.kind !== "enum")).toBe(true);
      setBuffer(root, "components/ZzTag.tsx", ['import { TodoList } from "@/components/TodoList";', "export function Z() {", "  return (<section>", "  </", "  );", "}", ""].join("\n"));
      const close = await completionsAt(root, "components/ZzTag.tsx", 4, 4, "t1", "");
      expect(close.items.map((i) => [i.label, i.kind])).toEqual([["section>", "tag"]]);
      // the unused import: a hint, not a problem
      const pr = await fileProblems(root, "components/ZzTag.tsx", "t1");
      expect(pr.hints?.some((h) => h.tag === "unused" && h.line === 1)).toBe(true);
      // typing on asks again: names to import come once something is typed
      expect(r.incomplete).toBe(true);
    } finally {
      setBuffer(root, "components/ZzTag.tsx", null);
    }
  }, 60_000);

  test("prop shapes for Edit props: literal unions through aliases, booleans, numbers, functions, nodes, a package's props last", async () => {
    const src = [
      'type Tone = "info" | "warn";',
      "type P = { tone: Tone; level?: 1 | 2 | null; on: boolean; n: number; label: string; onPick: (id: string) => void; icon?: React.ReactNode; tags: string[]; user: { id: number } } & Pick<React.HTMLAttributes<HTMLDivElement>, \"title\">;",
      "export function ZzShape(p: P) { return <div>{p.n}</div>; }",
      "",
    ].join("\n");
    setBuffer(root, "components/ZzShape.tsx", src);
    try {
      const r = await propShapes(root, "components/ZzShape.tsx", 3, 17, "t1");
      expect(r.error).toBeUndefined();
      const by = Object.fromEntries((r.props ?? []).map((p) => [p.name, p]));
      expect(by.tone).toMatchObject({ kind: "enum", values: ["info", "warn"] });
      expect(by.level).toMatchObject({ kind: "enum", optional: true, values: [1, 2, null] });
      expect(by.on?.kind).toBe("boolean");
      expect(by.n?.kind).toBe("number");
      expect(by.label?.kind).toBe("string");
      expect(by.onPick?.kind).toBe("function");
      expect(by.icon?.kind).toBe("node");
      expect(by.tags?.kind).toBe("array");
      expect(by.user?.kind).toBe("object");
      expect(by.title).toMatchObject({ kind: "string", from: "react" });
      expect(r.props?.at(-1)?.name).toBe("title");
    } finally {
      setBuffer(root, "components/ZzShape.tsx", null);
    }
  }, 60_000);

  test("a component's docs beside the list carry its own props, required first", async () => {
    const src = [
      'type P = { /** Shown above the list. */ title?: string; /** How many. */ count: number; onPick: (id: string) => void } & React.HTMLAttributes<HTMLDivElement>;',
      "export function ZzCard(p: P) { return <div>{p.count}</div>; }",
      "export const x = <ZzCard />;",
      "",
    ].join("\n");
    setBuffer(root, "components/ZzProps.tsx", src);
    try {
      const d = await completionDetail(root, "components/ZzProps.tsx", 3, 20, "ZzCard", "t1");
      expect(d.props?.map((p) => [p.name, !!p.optional])).toEqual([["count", false], ["onPick", false], ["title", true]]);
      expect(d.props?.find((p) => p.name === "title")).toMatchObject({ type: "string", docs: "Shown above the list." });
      // one not imported yet: from its module
      const far = await completionDetail(root, "app/page.tsx", 16, 9, "TodoItem", "t1", "@/components/TodoItem");
      expect(far.props?.map((p) => p.name)).toContain("todo");
    } finally {
      setBuffer(root, "components/ZzProps.tsx", null);
    }
  }, 60_000);

  test("the editor's hash is the server's", () => {
    expect(textHash("")).toBe("0-811c9dc5");
    expect(textHash("héllo")).toBe(textHash("héllo"));
    expect(textHash("a")).not.toBe(textHash("b"));
  });

  test("rename writes only on a POST", async () => {
    const r = await codeRequest("rename", new URLSearchParams(`path=${root}&file=app/page.tsx&line=7&col=22&to=x&apply=1`), "GET");
    expect(r.status).toBe(405);
  });

  test("operations by name", () => {
    expect(isCodeOp("hover")).toBe(true);
    expect(isCodeOp("toString")).toBe(false);
  });

  test("query parsing refuses paths leaving the project", () => {
    expect(parseCodeNavQuery(new URLSearchParams("path=/x&file=../etc/passwd&line=1&col=0"))).toHaveProperty("error");
    expect(parseCodeNavQuery(new URLSearchParams("path=/x&file=a.ts&line=0&col=0"))).toHaveProperty("error");
    expect(parseCodeNavQuery(new URLSearchParams("path=/x&file=a.ts&line=3&col=2&rev=r"))).toEqual({ root: "/x", file: "a.ts", line: 3, col: 2, rev: "r" });
  });
});

describe("typing while the checker reads the text", () => {
  test("a dot typed meanwhile: the list after it is the value's members, never the names in scope", async () => {
    const file = "lib/data.ts";
    const start = readFileSync(join(root, file), "utf8");
    const text = (typed: string) => `${start}\nconst abc = 12;\n${typed}\n`;
    const line = text("").split("\n").length - 1;
    await fileProblems(root, file, "typing");
    try {
      // the keys land at different moments of the checker's update
      for (const wait of [0, 1, 2, 4, 8, 16]) {
        setBuffer(root, file, text(`ab /* ${wait} */`));
        const early = fileProblems(root, file, "typing");
        await new Promise((r) => (wait ? setTimeout(r, wait) : setImmediate(r)));
        setBuffer(root, file, text("abc."));
        await early;
        const r = await completionsAt(root, file, line, 4, "typing");
        const names = r.items.map((i) => i.label);
        expect(names).toContain("toFixed");
        expect(names).not.toContain("abc");
      }
    } finally {
      setBuffer(root, file, null);
    }
  }, 60_000);
});
