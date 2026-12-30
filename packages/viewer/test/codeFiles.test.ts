import { describe, expect, test } from "bun:test";
import { fileQuery, insideProject, projectFile, quickOpenFiles, quickOpenMarks } from "../src/lib/codeFiles.ts";
import { isIgnored } from "../src/lib/projectFiles.ts";

describe("projectFile: the Code view's tabs are files inside the project, relative", () => {
  const root = "/work/app";
  test("a relative path stays", () => {
    expect(projectFile(root, "app/page.tsx")).toBe("app/page.tsx");
    expect(projectFile(root, "./app/page.tsx")).toBe("app/page.tsx");
  });
  test("an absolute path inside the project becomes relative", () => {
    expect(projectFile(root, "/work/app/app/page.tsx")).toBe("app/page.tsx");
    expect(projectFile(`${root}/`, "/work/app/lib/x.ts")).toBe("lib/x.ts");
    expect(projectFile("C:\\work\\app", "C:\\work\\app\\lib\\x.ts")).toBe("lib/x.ts");
  });
  test("outside the project, climbing out, or not a path: none", () => {
    expect(projectFile(root, "/work/application/x.ts")).toBeUndefined();
    expect(projectFile(root, "/etc/hosts")).toBeUndefined();
    expect(projectFile(root, "../x.ts")).toBeUndefined();
    expect(projectFile(root, "app/../../x.ts")).toBeUndefined();
    expect(projectFile(undefined, "/work/app/x.ts")).toBeUndefined();
    expect(projectFile(root, "")).toBeUndefined();
    expect(projectFile(root, 42)).toBeUndefined();
  });
});

describe("insideProject", () => {
  test("relative paths inside the scanned folder only", () => {
    expect(insideProject("src/a.ts")).toBe(true);
    expect(insideProject("..config.ts")).toBe(true);
    expect(insideProject("../../packages/analytics/src/x.ts")).toBe(false);
    expect(insideProject("/abs/x.ts")).toBe(false);
    expect(insideProject("C:\\x.ts")).toBe(false);
    expect(insideProject("")).toBe(false);
  });
});

describe("quickOpenFiles: quick open's file rows", () => {
  const files = ["app/page.tsx", "app/layout.tsx", "lib/a.ts"];
  const extra = ["app/notes.gql", "app/page.tsx"]; // the server may list a file the snapshot has too

  test("no query: open tabs first (latest first), then the project's files A-Z, then the not-imported ones", () => {
    expect(quickOpenFiles(files, ["lib/a.ts"], extra, "")).toEqual([{ file: "lib/a.ts" }, { file: "app/layout.tsx" }, { file: "app/page.tsx" }, { file: "app/notes.gql", note: "not imported" }]);
  });

  test("an open tab that is a not-imported file is listed once, as a tab, still noted (B2)", () => {
    const rows = quickOpenFiles(files, ["app/page.tsx", "app/notes.gql"], extra, "");
    expect(rows.map((r) => r.file)).toEqual(["app/notes.gql", "app/page.tsx", "app/layout.tsx", "lib/a.ts"]);
    expect(rows[0]).toEqual({ file: "app/notes.gql", note: "not imported" });
    expect(new Set(rows.map((r) => r.file)).size).toBe(rows.length);
  });

  test("with a query: matching project files, then matching not-imported files, each once", () => {
    expect(quickOpenFiles(files, ["app/notes.gql"], extra, "notes")).toEqual([{ file: "app/notes.gql", note: "not imported" }]);
    expect(quickOpenFiles(files, ["app/notes.gql"], extra, "page")).toEqual([{ file: "app/page.tsx" }]);
  });
});

describe("IDE-123 quick open finds what .gitignore ignores", () => {
  const modelled = ["src/page.tsx", "src/env/local.ts"];
  const others = ["package.json"];
  const ignored = [".env.local", "dist/page.js", "dist/index.js"];
  const found = (q: string, tabs: string[] = []) => quickOpenFiles(modelled, tabs, [], q, others, ignored);

  test("IDE-123 by name and by folder, with a note", () => {
    expect(found(".env.local")).toEqual([{ file: ".env.local", note: "ignored" }]);
    expect(found("dist/ind")[0]).toEqual({ file: "dist/index.js", note: "ignored" });
  });
  test("IDE-123 the project's own file first when both match as well", () => {
    expect(found("page").map((r) => r.file).slice(0, 2)).toEqual(["src/page.tsx", "dist/page.js"]);
    expect(found("envlocal").map((r) => r.file)[0]).toBe(".env.local");
  });
  test("IDE-123 nothing typed: after every other file, an open one among the tabs, each once", () => {
    expect(found("", [".env.local"]).map((r) => r.file)).toEqual([".env.local", "src/env/local.ts", "src/page.tsx", "package.json", "dist/index.js", "dist/page.js"]);
  });
  test("IDE-123 one the scan read is listed once, still noted", () => {
    expect(quickOpenFiles(["gen/a.ts"], [], [], "a.ts", [], ["gen/a.ts"])).toEqual([{ file: "gen/a.ts", note: "ignored" }]);
    expect(quickOpenFiles(["gen/a.ts", "src/b.ts"], [], [], "", [], ["gen/a.ts"]).map((r) => r.file)).toEqual(["src/b.ts", "gen/a.ts"]);
  });
  test("IDE-123 a recent file is known as ignored, alone or inside an ignored folder", () => {
    const list = { files: [], ignoredFiles: [".env.local"], ignoredDirs: ["dist"] };
    expect([".env.local", "dist/a/b.js", "distant.ts", "gone.ts"].map((f) => isIgnored(list, f))).toEqual([true, true, false, false]);
  });
});

describe("quickOpenMarks: the letters ⌘P bolds in a file's name or its dimmed folder path", () => {
  test("a match in the name bolds only the name", () => {
    expect(quickOpenMarks("src/app/page.tsx", "pag")).toEqual({ name: [0, 1, 2], dir: [] });
  });
  test("a match spread over the path bolds folder letters and name letters, each counted from its own start", () => {
    // "s" + "a" in src/app, then "x" in page.tsx (the name alone has no "s…a…x")
    expect(quickOpenMarks("src/app/page.tsx", "sax")).toEqual({ name: [7], dir: [0, 4] });
  });
  test("no query, no marks", () => {
    expect(quickOpenMarks("src/app/page.tsx", "  ")).toEqual({ name: [], dir: [] });
  });
});

describe("fileQuery: a file with its line", () => {
  test("path:line, path:line:column, TypeScript's (line,column)", () => {
    expect(fileQuery("services/CustomerAccountApiService/client.ts:398")).toEqual({ query: "services/CustomerAccountApiService/client.ts", line: 398 });
    expect(fileQuery("client.ts:398:12")).toEqual({ query: "client.ts", line: 398, col: 11 });
    expect(fileQuery("client.ts(398,12)")).toEqual({ query: "client.ts", line: 398, col: 11 });
    expect(fileQuery("client.ts:0")).toEqual({ query: "client.ts", line: 1 });
  });
  test("quotes, ./ and a line still being typed", () => {
    expect(fileQuery("'./services/client.ts:398'")).toEqual({ query: "services/client.ts", line: 398 });
    expect(fileQuery("client.ts:")).toEqual({ query: "client.ts" });
    expect(fileQuery("app/(shop)/page.tsx")).toEqual({ query: "app/(shop)/page.tsx" });
    expect(fileQuery(" ")).toEqual({ query: "" });
  });
  test("a path typed as it is comes first", () => {
    const files = ["src/services/CustomerAccountApiService/client.tsx.ts", "a/services/x/CustomerAccountApiService/client.ts", "src/services/CustomerAccountApiService/client.ts"];
    expect(quickOpenFiles(files, [], [], "services/CustomerAccountApiService/client.ts")[0]?.file).toBe("src/services/CustomerAccountApiService/client.ts");
  });
});
