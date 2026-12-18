import { describe, expect, test } from "bun:test";
import type { StackNode } from "../src/graph/renderStack.ts";
import { hangGone, oldSpot, placeByOld } from "../src/lib/allChanges.ts";

const OLD = `import { Card } from "./Card";
import { Banner } from "./Banner";
import { loadUser, track } from "./api";

export function Header() {
  return <h1>hi</h1>;
}

export function Page({ id }: { id: string }) {
  const user = loadUser(id);
  track("page");
  return (
    <main>
      <Header />
      <Card title={user.name} onOpen={() => (x > 1 ? 1 : 2)}>
        <Banner tone="warm" />
        <Footer />
      </Card>
      <Aside />
    </main>
  );
}
`;

describe("where the old text had a removed element", () => {
  test("rendered: the declaration it was in, the elements open around it, every tag's first place", () => {
    const s = oldSpot(OLD, "Banner", "render")!;
    expect(s.host).toBe("Page");
    expect(s.inside).toEqual(["main", "Card"]);
    expect(s.tags.get("Header")! < s.at).toBe(true);
    expect(s.tags.get("Footer")! > s.at).toBe(true);
    // a self-closing sibling before it isn't around it
    expect(oldSpot(OLD, "Aside", "render")!.inside).toEqual(["main"]);
  });
  test("used: its call, not its import; the calls around it in order", () => {
    const s = oldSpot(OLD, "track", "use")!;
    expect(s.host).toBe("Page");
    expect(s.calls.get("loadUser")! < s.at).toBe(true);
    expect(OLD.slice(s.at, s.at + 6)).toBe("track(");
  });
  test("not written: none", () => {
    expect(oldSpot(OLD, "Nope", "render")).toBeUndefined();
  });
});

describe("putting it back", () => {
  test("before the first one the old text wrote after it; new ones keep their places; else last", () => {
    const at = new Map([["a", 10], ["c", 30]]);
    expect(placeByOld(["a", "new", "c"], "B", 20, (x) => at.get(x))).toEqual(["a", "new", "B", "c"]);
    expect(placeByOld(["a", "c"], "Z", 99, (x) => at.get(x))).toEqual(["a", "c", "Z"]);
    expect(placeByOld(["a", "c"], "_", 1, (x) => at.get(x))).toEqual(["_", "a", "c"]);
  });
  test("a render tree branch: down into the element it was inside, among its children by the old order", () => {
    const leaf = (id: string): StackNode => ({ id, via: "renders", kids: [], leaves: 1 });
    const card: StackNode = { ...leaf("Card"), kids: [leaf("Footer")] };
    const page: StackNode = { ...leaf("Page"), kids: [leaf("Header"), card, leaf("Aside")] };
    const spot = oldSpot(OLD, "Banner", "render")!;
    const out = hangGone(page, leaf("gone|Banner"), spot, (k) => k.id.replace("gone|", ""));
    expect(out.kids.map((k) => k.id)).toEqual(["Header", "Card", "Aside"]);
    expect(out.kids[1]!.kids.map((k) => k.id)).toEqual(["gone|Banner", "Footer"]);
    // only the path it changes is copied
    expect(page.kids[1]!.kids).toHaveLength(1);
    expect(out.kids[0]).toBe(page.kids[0]);
    // nothing open around it that the branch shows: among the branch's own children
    const flat = hangGone({ ...page, kids: [leaf("Header"), leaf("Aside")] }, leaf("gone|Banner"), spot, (k) => k.id.replace("gone|", ""));
    expect(flat.kids.map((k) => k.id)).toEqual(["Header", "gone|Banner", "Aside"]);
  });
});
