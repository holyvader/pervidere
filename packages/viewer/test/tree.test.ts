import { describe, expect, test } from "bun:test";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { buildTree, changesTree, openKeys, type TreeNode } from "../src/graph/tree.ts";
import { branchOptions } from "../src/lib/branches.ts";

const mod = (path: string): GraphNode => ({ id: path, kind: "module", name: path.split("/").pop()!, filePath: path });
const ext = (spec: string): GraphNode => ({ id: `ext:${spec}`, kind: "external", name: spec, filePath: spec });
const snap = (nodes: GraphNode[]): Snapshot => ({ nodes: Object.fromEntries(nodes.map((n) => [n.id, n])), edges: [] }) as unknown as Snapshot;
const filter = { excluded: new Set<string>(), hideAll: false };
const names = (list: TreeNode[]): unknown => list.map((n) => (n.children.length ? { [n.name]: names(n.children) } : n.name));

describe("libraries in the tree", () => {
  test("nested by package; a package imported by one path stays one row", () => {
    const s = snap([mod("src/a.ts"), ext("next/link"), ext("next/navigation"), ext("zod"), ext("@scope/ui"), ext("@scope/ui/icons"), ext("node:fs"), ext("node:path")]);
    const libs = buildTree(s, filter).find((n) => n.kind === "libraries")!;
    expect(names(libs.children)).toEqual([{ "@scope/ui": ["icons"] }, { next: ["link", "navigation"] }, { node: ["fs", "path"] }, "zod"]);
    expect(libs.children.find((n) => n.name === "next")).toMatchObject({ kind: "package", key: "pkg:next" });
    // the bare package imported too: its own row holds the paths
    expect(libs.children.find((n) => n.name === "@scope/ui")).toMatchObject({ kind: "library", id: "ext:@scope/ui" });
    // a subpath keeps its specifier as the path (the filter matches it)
    expect(libs.children.find((n) => n.name === "next")!.children[0]).toMatchObject({ path: "next/link", id: "ext:next/link" });
  });
});

describe("routes in the tree", () => {
  test("a route under its parent shows only its own part; its path stays the whole URL", () => {
    const route = (dir: string, url: string, name: string, segmentKind: string, parent?: string): GraphNode =>
      ({ id: `route:/${dir}`, kind: "route", name, filePath: dir ? `src/app/${dir}` : "src/app", route: { url, segment: dir.split("/").pop()!, segmentKind, params: [], kind: "page", files: {}, parent: parent === undefined ? undefined : `route:/${parent}` } }) as unknown as GraphNode;
    const l = "[base]/[locale]";
    const nodes = [
      route("", "/", "/", "root"),
      route(l, `/${l}`, `/${l}`, "dynamic", ""),
      route(`${l}/(auth)`, `/${l}`, `/${l} (auth)`, "group", l),
      route(`${l}/(auth)/reservations`, `/${l}/reservations`, `/${l}/reservations`, "static", `${l}/(auth)`),
      route(`${l}/(auth)/reservations/[id]`, `/${l}/reservations/[id]`, `/${l}/reservations/[id]`, "dynamic", `${l}/(auth)/reservations`),
    ];
    const routes = (list: GraphNode[]) => buildTree(snap(list), filter).find((n) => n.kind === "routes")!.children;
    expect(names(routes(nodes))).toEqual([{ "/": [{ [l]: [{ "(auth)": [{ reservations: ["[id]"] }] }] }] }]);
    expect(routes(nodes)[0]!.children[0]!.children[0]!.children[0]!.path).toBe(`/${l}/reservations`);
    // no parent to read the rest from: the whole URL
    expect(names(routes([route(l, `/${l}`, `/${l}`, "dynamic")]))).toEqual([`/${l}`]);
  });
});

describe("every project file in the tree", () => {
  test("files the scan didn't model are plain rows by their path, dotfiles too; a scanned file once", () => {
    const s = snap([mod("src/a.ts")]);
    const tree = buildTree(s, filter, { files: ["src/a.ts", "README.md", ".gitignore", "src/notes.yml", "../outside.txt"] });
    expect(names(tree)).toEqual([{ src: ["a.ts", "notes.yml"] }, ".gitignore", "README.md"]);
    expect(tree.find((n) => n.name === ".gitignore")).toMatchObject({ kind: "file", key: "file:.gitignore", path: ".gitignore", plain: true });
    expect(tree[0]!.children.find((n) => n.name === "a.ts")).toMatchObject({ id: "src/a.ts" });
    expect(tree[0]!.children.find((n) => n.name === "a.ts")!.plain).toBeUndefined();
    // the changes view keeps only changed elements: plain rows have none
    expect(changesTree(tree, (n) => !!n.id)).toHaveLength(1);
  });
});

describe("ignored files in the tree", () => {
  test("ignored files dimmed; an ignored folder one row, its contents once read, its subfolders lazy in turn", () => {
    const s = snap([mod("src/a.ts")]);
    const files = { files: ["src/a.ts"], ignoredFiles: [".env"], ignoredDirs: ["node_modules"] };
    const before = buildTree(s, filter, files);
    expect(before.find((n) => n.name === ".env")).toMatchObject({ plain: true, ignored: true });
    const nm = before.find((n) => n.name === "node_modules")!;
    expect(nm).toMatchObject({ kind: "folder", ignored: true, lazy: true });
    expect(nm.children).toEqual([expect.objectContaining({ placeholder: true, name: "Loading…" })]);
    const after = buildTree(s, filter, { ...files, loaded: { node_modules: { files: [".package-lock.json"], dirs: ["react"] } } });
    const loaded = after.find((n) => n.name === "node_modules")!;
    // (a lazy folder holding one folder isn't merged into it: it's opened on its own)
    expect(names([loaded])).toEqual([{ node_modules: [{ react: ["Loading…"] }, ".package-lock.json"] }]);
    expect(loaded.children[0]).toMatchObject({ path: "node_modules/react", lazy: true, ignored: true });
    expect(loaded.children[1]).toMatchObject({ path: "node_modules/.package-lock.json", plain: true, ignored: true });
    const failed = buildTree(s, filter, { ...files, loaded: { node_modules: { files: [], dirs: [], error: "EACCES" } } });
    expect(failed.find((n) => n.name === "node_modules")!.children[0]!.name).toBe("Couldn't read it: EACCES");
  });
});

describe("the changes tree", () => {
  test("only what changed, with the folders down to it, single-folder chains merged", () => {
    const s = snap([mod("src/lib/a.ts"), mod("src/lib/b.ts"), mod("src/ui/c.tsx"), mod("README.md")]);
    const changed = new Set(["src/lib/a.ts"]);
    const tree = changesTree(buildTree(s, filter), (n) => !!n.id && changed.has(n.id));
    expect(names(tree)).toEqual([{ "src/lib": ["a.ts"] }]);
    expect([...openKeys(tree)]).toEqual(["dir:src/lib"]);
  });
});

describe("branch options", () => {
  test("grouped by prefix: plain names first, then feat/ fix/…, then remotes", () => {
    const b = (name: string, remote = false) => ({ name, remote, sha: "0", subject: "s" });
    const opts = branchOptions([b("fix/b"), b("main"), b("feat/x"), b("origin/feat/y", true), b("origin/main", true), b("feat/a")] as never, (n) => n);
    expect(opts.map((o) => [o.value, o.group])).toEqual([
      ["main", "Branches"],
      ["feat/a", "feat"],
      ["feat/x", "feat"],
      ["fix/b", "fix"],
      ["origin/main", "Remote branches"],
      ["origin/feat/y", "origin/feat"],
    ]);
  });
});

describe("branch rows", () => {
  test("remote dim, own last part bold; in a prefix group just the rest; second line: author (bold) · subject", async () => {
    const { branchParts } = await import("../src/lib/branches.ts");
    expect(branchParts("origin/feat/login-page", true)).toEqual([{ text: "origin/", tone: "dim" }, { text: "feat/" }, { text: "login-page", tone: "strong" }]);
    expect(branchParts("main")).toEqual([{ text: "main", tone: "strong" }]);
    expect(branchParts("feat/x")).toEqual([{ text: "feat/" }, { text: "x", tone: "strong" }]);
    const [o] = branchOptions([{ name: "origin/fix/a", remote: true, sha: "0", subject: "Fix the footer", author: "Ann", ref: "", date: "" }], (n) => n);
    expect(o!.detail).toBe("Fix the footer");
    expect(o!.detailLead).toBe("Ann");
    expect(o!.label).toBe("origin/fix/a");
    expect(o!.group).toBe("origin/fix");
    expect(o!.parts).toEqual([{ text: "a", tone: "strong" }]);
    const [n] = branchOptions([{ name: "feat/ui/top-nav", remote: false, sha: "0", subject: "s", ref: "", date: "" }], (x) => x);
    expect(n!.parts).toEqual([{ text: "ui/" }, { text: "top-nav", tone: "strong" }]);
  });
});

test("remote label: https, scp-like ssh and ssh URLs as host/path", async () => {
  const { remoteLabel } = await import("../src/lib/branches.ts");
  expect(remoteLabel("https://github.com/owner/repo.git")).toBe("github.com/owner/repo");
  expect(remoteLabel("git@github.com:owner/repo.git")).toBe("github.com/owner/repo");
  expect(remoteLabel("https://user@gitlab.example.com/group/sub/repo")).toBe("gitlab.example.com/group/sub/repo");
});

describe("files outside the project", () => {
  test("a monorepo sibling the scan followed (../..) isn't listed in the Project tree", () => {
    const s = snap([mod("src/a.ts"), mod("../../packages/analytics/src/ClickstreamBaseEvent.ts"), mod("../shared/x.ts")]);
    expect(names(buildTree(s, filter))).toEqual([{ src: ["a.ts"] }]);
  });
});
