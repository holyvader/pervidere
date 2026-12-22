import { afterEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { historyEntries, projectInRepo } from "../src/components/menus/historyMenu.tsx";
import { plainRowMenu } from "../src/components/menus/fileTreeMenu.tsx";
import { navigateGroup } from "../src/components/menus/elementMenu.tsx";
import { useGitLog } from "../src/lib/gitLog.ts";
import { useGitStatus } from "../src/lib/gitStatus.ts";
import { useExplorer } from "../src/store.ts";

/* "Show history" (spec F10.5): in the menus of a project in a repository, absent outside one. */
const repo = { root: "/p", head: "a".repeat(40), branch: "main" };
const labels = (m: MenuEntry[]) => m.map((e) => (e.type === "separator" ? "|" : e.label));
const snap = { rootDir: "/p", nodes: { "m:src/App.tsx": { id: "m:src/App.tsx", kind: "module", name: "App.tsx", filePath: "src/App.tsx" } }, edges: [] };

function setRepo(inRepo: boolean) {
  useExplorer.setState({ snapshot: snap as never });
  useGitStatus.setState({ dir: "/p", status: { repo: inRepo ? (repo as never) : null, against: "head", files: [] } });
}
afterEach(() => {
  useGitStatus.setState({ dir: undefined, status: undefined });
  useGitLog.setState({ dir: undefined, refs: undefined });
});

describe("Show history", () => {
  test("in a repository: a file, a folder; never the project's root", () => {
    setRepo(true);
    expect(projectInRepo()).toBe(true);
    expect(labels(historyEntries("src/App.tsx"))).toEqual(["Show history"]);
    expect(labels(historyEntries("src/components/", { folder: true }))).toEqual(["Show history of this folder"]);
    expect(historyEntries("")).toEqual([]);
    expect(historyEntries(".")).toEqual([]);
  });
  test("the Project tree's rows and the element menu carry it", () => {
    setRepo(true);
    expect(labels(plainRowMenu({ path: "README.md", folder: false } as never)).slice(0, 2)).toEqual(["Open", "Show history"]);
    expect(labels(plainRowMenu({ path: "src", folder: true } as never))).toContain("Show history of this folder");
    expect(labels(navigateGroup("m:src/App.tsx"))).toContain("Show history");
  });
  test("outside a repository (repo: null) the entry is absent everywhere", () => {
    setRepo(false);
    expect(projectInRepo()).toBe(false);
    expect(historyEntries("src/App.tsx")).toEqual([]);
    expect(labels(plainRowMenu({ path: "README.md", folder: false } as never))).not.toContain("Show history");
    expect(labels(navigateGroup("m:src/App.tsx"))).not.toContain("Show history");
  });
  test("the Git panel's refs count when the Changes view hasn't read the project", () => {
    useExplorer.setState({ snapshot: snap as never });
    useGitStatus.setState({ dir: undefined, status: undefined });
    useGitLog.setState({ dir: "/p", refs: { repo: repo as never, local: [], remote: [], tags: [] } });
    expect(projectInRepo()).toBe(true);
  });
});
