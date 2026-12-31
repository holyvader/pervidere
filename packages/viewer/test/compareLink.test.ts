import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { compareLinkMenu } from "../src/components/git/compareMenus.tsx";
import { compareLink, type LinkPlace } from "../src/lib/compareLink.ts";

const github: LinkPlace = {
  remote: { url: "git@github.com:acme/shop.git", provider: "github" },
  defaultBranch: "master",
  branches: ["master", "feat/login", "origin/feat/login/form", "origin/master"],
  requests: [{ number: 12, provider: "github", ref: "refs/pull/12/head", sha: "", title: "Fix the header", author: "ann" }],
};
const gitlab: LinkPlace = { remote: { url: "https://git.acme.dev/web/shop/app.git" }, defaultBranch: "main", branches: ["main"] };
const diff = (text: string, at = github) => {
  const l = compareLink(text, at);
  return l && "diff" in l ? l.diff : undefined;
};
const problem = (text: string, at = github) => {
  const l = compareLink(text, at);
  return l && "problem" in l ? l.problem : undefined;
};

describe("a link pasted into Compare", () => {
  test("IDE-98 a request of this repository, from any of its pages, against the newest commit of the branch it goes into", () => {
    const want = { base: "master", request: "refs/pull/12/head", latest: true, against: "merge-base" };
    for (const tail of ["", "/", "/files", "/commits/0a1b2c3", "/files#diff-1", "?w=1"]) expect(diff(`https://github.com/acme/shop/pull/12${tail}`)).toMatchObject(want);
    expect(diff(" github.com/Acme/Shop/pull/12 ")).toMatchObject(want);
    expect(compareLink("https://github.com/acme/shop/pull/12", github)).toMatchObject({ label: "#12 Fix the header", diff: { requestInfo: { title: "Fix the header", author: "ann", url: "https://github.com/acme/shop/pull/12" } } });
    // one that goes into another branch: that one
    expect(diff("https://github.com/acme/shop/pull/12", { ...github, requests: [{ ...github.requests![0]!, baseBranch: "develop" }] })).toMatchObject({ base: "develop", latest: true });
    // one that isn't in the list (closed, or not listed yet): its number
    expect(compareLink("https://github.com/acme/shop/pull/7", github)).toMatchObject({ label: "#7" });
    expect(compareLink("https://git.acme.dev/web/shop/app/-/merge_requests/3/diffs?commit_id=1", gitlab)).toMatchObject({ label: "!3", diff: { base: "main", request: "refs/merge-requests/3/head", latest: true } });
  });

  test("IDE-98 a branch, and a compare page's branch", () => {
    expect(diff("https://github.com/acme/shop/tree/feat/new")).toEqual({ base: "master", head: "feat/new", latest: true, against: "merge-base" });
    // a folder of a branch: the longest branch that is here
    expect(diff("https://github.com/acme/shop/tree/feat/login/src/App.tsx")?.head).toBe("feat/login");
    expect(diff("https://github.com/acme/shop/tree/feat/login/form")?.head).toBe("feat/login/form");
    expect(diff("https://github.com/acme/shop/compare/master...fix%2Ftypo")?.head).toBe("fix/typo");
    expect(diff("https://git.acme.dev/web/shop/app/-/tree/fix/typo?ref_type=heads", gitlab)?.head).toBe("fix/typo");
  });

  test("IDE-98 a link that can't be compared says why; words stay a search", () => {
    expect(problem("https://github.com/other/app/pull/3")).toContain("This link is from github.com/other/app, and this project is github.com/acme/shop.");
    expect(problem("https://github.com/acme/shop/issues/3")).toContain("Paste the link of a pull request");
    expect(problem("https://github.com/acme/shop/compare/master...eve:fix")).toContain("can't be compared");
    expect(problem(`https://github.com/acme/shop/tree/${"a".repeat(40)}`)).toContain("can't be compared");
    expect(problem("https://github.com/acme/shop/tree/master")).toContain("This is master itself");
    expect(problem("https://github.com/acme/shop/pull/3", { branches: [] })).toContain("no remote repository");
    for (const words of ["", "login", "#12", "feat/login", "v1.2/fix", "fix the header"]) expect(compareLink(words, github)).toBeUndefined();
  });

  test("its menu", () => {
    const labels = (m: ReturnType<typeof compareLinkMenu>) => m.map((e) => ("label" in e ? e.label : "│"));
    expect(labels(compareLinkMenu("https://x.dev", "master", () => {}))).toEqual(["Compare with the latest master", "Open in browser", "│", "Copy link"]);
    expect(labels(compareLinkMenu("https://x.dev", undefined))).toEqual(["Open in browser", "│", "Copy link"]);
  });
});

test("LOOK-R17 Search and Compare are icons with a name, and what they open is placed on them", async () => {
  const read = (f: string) => Bun.file(join(import.meta.dir, "../src/components", f)).text();
  const bar = await read("Toolbar.tsx");
  expect(bar).toMatch(/className="pv-topicon"\s+data-search-button=""[\s\S]*?aria-label=\{`Search files and symbols/);
  expect(await read("git/GitControls.tsx")).toMatch(/placement="bottom-end"\s+gutter=\{6\}[\s\S]*?className="pv-topicon" data-compare-button=""[^>]*aria-label="Compare"/);
  // measured in the browser: e2e/topBar.ts
  expect(await read("views/CodePalette.tsx")).toContain('document.querySelector("[data-search-button]")');
});
