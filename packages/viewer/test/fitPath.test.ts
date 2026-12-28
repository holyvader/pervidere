import { describe, expect, test } from "bun:test";
import { cutPath, DOTS, isLongPath } from "../src/lib/fitPath.ts";

const LONG = "packages/core/offers/src/containers/ProductDetails/containers/ProductCustomerRequest.tsx:60";
const shown = (path: string, room: number) => {
  const cut = cutPath(path, (s) => s.length <= room);
  if (cut) expect(cut.head + cut.gone + cut.tail).toBe(path); // nothing lost: it's what a copy gives
  return cut && cut.head + DOTS + cut.tail;
};

describe("IDE-61 a path too long for its line loses folders in its middle", () => {
  test("as few as it takes, both ends stay", () => {
    expect(shown(LONG, 80)).toBe("packages/core/offers/src/containers/.../containers/ProductCustomerRequest.tsx:60");
    expect(shown(LONG, 45)).toBe("packages/.../ProductCustomerRequest.tsx:60");
    expect(shown(LONG, 35)).toBe(".../ProductCustomerRequest.tsx:60");
  });
  test("the file's name stays even when it doesn't fit alone", () => {
    expect(shown(LONG, 5)).toBe(".../ProductCustomerRequest.tsx:60");
  });
  test("never longer than the room when something shorter exists, at every width", () => {
    for (let room = 33; room < LONG.length; room++) expect(shown(LONG, room)!.length).toBeLessThanOrEqual(room);
  });
  test("what a path starts from stays with its first folder", () => {
    expect(shown("/Users/someone/projects/shop/src/App.tsx", 20)).toBe("/Users/.../App.tsx");
    expect(shown("../../packages/viewer/src/App.tsx", 27)).toBe("../../packages/.../App.tsx");
    expect(shown("~/projects/shop/src/App.tsx", 24)).toBe("~/projects/.../App.tsx");
  });
  test("a folder's closing slash", () => {
    expect(shown("packages/viewer/src/components/agent/", 25)).toBe("packages/.../agent/");
  });
  test("nothing to leave out", () => {
    expect(shown("App.tsx", 3)).toBeUndefined();
    expect(shown("a/b/App.tsx", 3)).toBe(undefined);
  });
  test("only paths", () => {
    expect([LONG, "app/(shop)/[id]/page.tsx", "/a/b/c.ts", "@acme/ui/src/Button"].map(isLongPath)).toEqual([true, true, true, true]);
    expect(["App.tsx", "src/App.tsx", "https://a.io/b/c/d", "cat a/b/c.ts", "src/**/x/*.ts", "a/b|c/d/e"].map(isLongPath)).toEqual([false, false, false, false, false, false]);
  });
});
