import { describe, expect, test } from "bun:test";
import type { Snapshot } from "@rae/schema";
import { addRecent, addressFor, displayParts, nameFor, nextTag, pageSuggestions, parseAddressInput, pathOfPattern, type PreviewAddress, RECENT_MAX, saveAddress } from "../src/lib/previewAddress.ts";

const PL: PreviewAddress = { id: "pl", name: "PL", url: "http://itkpl.ca.local:3000", tag: 1 };
const CZ: PreviewAddress = { id: "cz", name: "CZ", url: "http://itkcz.ca.local:3000", connect: "http://localhost:3000", tag: 2 };

describe("the address field", () => {
  test("a whole URL, with or without the scheme, gives an origin and a path; a path alone keeps the origin", () => {
    expect(parseAddressInput("http://itkpl.ca.local:3000/offers?x=1")).toEqual({ origin: "http://itkpl.ca.local:3000", path: "/offers?x=1" });
    expect(parseAddressInput("itkpl.ca.local:3000/offers")).toEqual({ origin: "http://itkpl.ca.local:3000", path: "/offers" });
    expect(parseAddressInput("localhost:5173")).toEqual({ origin: "http://localhost:5173", path: "/" });
    expect(parseAddressInput("/offers/crete")).toEqual({ path: "/offers/crete" });
    expect(parseAddressInput("offers")).toEqual({ path: "/offers" });
    expect(parseAddressInput("  ")).toBeUndefined();
    expect(parseAddressInput("ftp://x.test/")).toBeUndefined();
  });

  test("a named address's name switches to it", () => {
    expect(parseAddressInput("cz", [PL, CZ])).toEqual({ origin: "http://itkcz.ca.local:3000", path: "", address: CZ });
  });

  test("shown as host (no scheme) then path", () => {
    expect(displayParts("http://itkpl.ca.local:3000", "/offers")).toEqual({ host: "itkpl.ca.local:3000", path: "/offers" });
    expect(displayParts("http://localhost:3000", "")).toEqual({ host: "localhost:3000", path: "/" });
  });
});

describe("named addresses", () => {
  test("the chip: the address whose origin is the target's, the chosen one first when two share it", () => {
    const PL2 = { ...PL, id: "pl2", name: "PL b" };
    expect(addressFor([PL, CZ], "http://itkcz.ca.local:3000/")?.id).toBe("cz");
    expect(addressFor([PL, PL2], "http://itkpl.ca.local:3000", "pl2")?.id).toBe("pl2");
    expect(addressFor([PL, CZ], "http://localhost:3000")).toBeUndefined();
  });

  test("saving: names stay unique, URLs become origins, an empty connect is dropped", () => {
    let list = saveAddress([], { id: "a", name: "PL", url: "http://itkpl.ca.local:3000/x", connect: " ", tag: 1 });
    expect(list).toEqual([{ id: "a", name: "PL", url: "http://itkpl.ca.local:3000", connect: undefined, tag: 1 }]);
    list = saveAddress(list, { id: "b", name: "pl", url: "http://itkcz.ca.local:3000", connect: "http://localhost:3000/", tag: 2 });
    expect(list.map((a) => [a.name, a.connect])).toEqual([
      ["PL", undefined],
      ["pl 2", "http://localhost:3000"],
    ]);
    expect(saveAddress(list, { ...list[0]!, name: "Poland" }).map((a) => a.name)).toEqual(["Poland", "pl 2"]);
  });

  test("a new address gets the least used tag and a name from its host", () => {
    expect(nextTag([PL, CZ])).toBe(3);
    expect(nextTag([PL, CZ, { ...PL, tag: 3 }, { ...PL, tag: 4 }, { ...PL, tag: 3 }])).toBe(1);
    expect(nameFor("http://itkpl.ca.local:3000")).toBe("itkpl");
    expect(nameFor("http://localhost:3000")).toBe("dev");
  });
});

describe("suggestions", () => {
  const s = {
    nodes: {
      a: { id: "a", kind: "route", name: "/", filePath: "app/page.tsx", route: { url: "/", segment: "", segmentKind: "static", params: [], kind: "page", files: {} } },
      b: { id: "b", kind: "route", name: "offers", filePath: "app/offers/page.tsx", route: { url: "/offers", segment: "offers", segmentKind: "static", params: [], kind: "page", files: {} } },
      c: { id: "c", kind: "route", name: "[slug]", filePath: "app/offers/[slug]/page.tsx", route: { url: "/offers/[slug]", segment: "[slug]", segmentKind: "dynamic", params: ["slug"], kind: "page", files: {} } },
      d: { id: "d", kind: "route", name: "api", filePath: "app/api/route.ts", route: { url: "/api", segment: "api", segmentKind: "static", params: [], kind: "api", files: {} } },
    },
    edges: [],
  } as unknown as Snapshot;

  test("pages whose URL holds the typed path, starting with it first, never API routes", () => {
    expect(pageSuggestions(s, "/off").map((p) => p.url)).toEqual(["/offers", "/offers/[slug]"]);
    expect(pageSuggestions(s, "slug").map((p) => p.url)).toEqual(["/offers/[slug]"]);
    expect(pageSuggestions(s, "").map((p) => p.url)).toEqual(["/", "/offers", "/offers/[slug]"]);
    expect(pageSuggestions(s, "/api")).toEqual([]);
  });

  test("a pattern goes to the part before its first parameter", () => {
    expect(pathOfPattern("/offers/[slug]")).toBe("/offers/");
    expect(pathOfPattern("/posts/$id")).toBe("/posts/");
    expect(pathOfPattern("/offers")).toBe("/offers");
  });

  test("recent pages: newest first, each once, at most RECENT_MAX", () => {
    let r = addRecent([], "http://a/1", 1);
    r = addRecent(r, "http://a/2", 2);
    r = addRecent(r, "http://a/1", 3);
    expect(r).toEqual([
      { url: "http://a/1", at: 3 },
      { url: "http://a/2", at: 2 },
    ]);
    for (let i = 0; i < 20; i++) r = addRecent(r, `http://a/x${i}`, i);
    expect(r.length).toBe(RECENT_MAX);
  });
});
