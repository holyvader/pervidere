import { describe, expect, test } from "bun:test";
import { groupByPrefix, checkoutMoved } from "../src/lib/branches.ts";

const b = (name: string, remote = false) => ({ name, remote });

describe("groupByPrefix", () => {
  test("plain names first, then prefixes A to Z, local before remote; rows without the prefix", () => {
    const groups = groupByPrefix(
      [b("feat/login"), b("main"), b("fix/footer"), b("feat/ui/nav"), b("origin/release"), b("origin/feat/search", true), b("origin/HEAD", true)].map((x) => ({ ...x, remote: x.remote || x.name.startsWith("origin/") })),
      (x) => x.name,
      (x) => x.remote,
      (remote) => (remote ? "origin" : "Branches"),
    );
    expect(groups.map((g) => [g.label, g.rows.map((r) => r.rest)])).toEqual([
      ["Branches", ["main"]],
      ["feat", ["login", "ui/nav"]],
      ["fix", ["footer"]],
      ["origin", ["release", "HEAD"]],
      ["origin/feat", ["search"]],
    ]);
  });

  test("items without a name go under the plain label", () => {
    const groups = groupByPrefix([{ head: undefined as string | undefined }, { head: "renovate/bun" }], (x) => x.head, () => false, () => "other branches");
    expect(groups.map((g) => [g.label, g.rows.length])).toEqual([["other branches", 1], ["renovate", 1]]);
  });
});

describe("checkoutMoved: the toolbar follows a switch made outside the app (fix round 1, flaky 1)", () => {
  const repo = (branch: string | undefined, head = "aaaaaaa1") => ({ root: "/p", head, ...(branch ? { branch } : {}) });
  test("another branch, another commit, detached, or the repo gone: moved", () => {
    expect(checkoutMoved(repo("eng-1"), repo("main"))).toBe(true);
    expect(checkoutMoved(repo("main"), repo("main", "bbbbbbb2"))).toBe(true);
    expect(checkoutMoved(repo("main"), repo(undefined))).toBe(true);
    expect(checkoutMoved(repo("main"), null)).toBe(true);
  });
  test("the same checkout, or a status not read yet: not moved", () => {
    expect(checkoutMoved(repo("main"), repo("main"))).toBe(false);
    expect(checkoutMoved(repo("main"), undefined)).toBe(false);
    expect(checkoutMoved(undefined, repo("main"))).toBe(false);
  });
});
