import { describe, expect, test } from "bun:test";
import type { GitCommitFile } from "@pervidere/schema";
import { allDirs, fileRows, filesTitle, OUTSIDE_KEY } from "../src/lib/gitCommitFiles.ts";
import { linkSegments } from "../src/lib/gitRequestLinks.ts";

const f = (path: string, extra: Partial<GitCommitFile> = {}): GitCommitFile => ({ path, status: "modified", additions: 1, deletions: 0, ...extra });
const show = (rows: ReturnType<typeof fileRows>) => rows.map((r) => (r.kind === "dir" ? `${"  ".repeat(r.depth)}${r.label}/` : r.kind === "outside" ? `[outside ${r.count}]` : `${"  ".repeat(r.depth)}${r.label}`));

describe("the files tree (F7)", () => {
  const files = [f("src/components/ui/Button.tsx"), f("src/App.tsx"), f("README.md"), f("src/odd dir/-#100% ü.ts", { status: "added" }), f("../shared/x.ts", { outside: true })];
  test("folders first, single-child chains compacted, outside files in their own group", () => {
    expect(show(fileRows(files))).toEqual(["src/", "  components/ui/", "    Button.tsx", "  odd dir/", "    -#100% ü.ts", "  App.tsx", "README.md", "[outside 1]", "  ../shared/x.ts"]);
  });
  test("flat: full paths sorted, outside still apart", () => {
    expect(show(fileRows(files, { flat: true }))).toEqual(["README.md", "src/App.tsx", "src/components/ui/Button.tsx", "src/odd dir/-#100% ü.ts", "[outside 1]", "  ../shared/x.ts"]);
  });
  test("closed folders and the outside group fold", () => {
    expect(show(fileRows(files, { closed: new Set(["src", OUTSIDE_KEY]) }))).toEqual(["src/", "README.md", "[outside 1]"]);
    expect(allDirs(files)).toEqual(["src", "src/components/ui", "src/odd dir"]);
  });
  test("the title says when the list is cut", () => {
    expect(filesTitle(2000, 2100)).toBe("2,100 files changed: showing the first 2,000");
    expect(filesTitle(1)).toBe("1 file changed");
    expect(filesTitle(3, 3)).toBe("3 files changed");
  });
});

describe("links in commit bodies", () => {
  test("URLs and #N on GitHub; not inside words or URLs", () => {
    expect(linkSegments("See https://x.dev/a#12 and #12, not abc#12.", "github")).toEqual([
      { text: "See " },
      { text: "https://x.dev/a#12", url: "https://x.dev/a#12" },
      { text: " and " },
      { text: "#12", request: 12 },
      { text: ", not abc#12." },
    ]);
  });
  test("!N on GitLab; #N stays text there; no provider: URLs only", () => {
    expect(linkSegments("Fixes !7 and #3", "gitlab")).toEqual([{ text: "Fixes " }, { text: "!7", request: 7 }, { text: " and #3" }]);
    expect(linkSegments("#3 http://a.b", undefined)).toEqual([{ text: "#3 " }, { text: "http://a.b", url: "http://a.b" }]);
  });
  test("numbers out of bounds stay text (F9.7)", () => {
    expect(linkSegments("fix #123456789012345678901234567890 see #0", "github").some((s) => "request" in s)).toBe(false);
  });
});
