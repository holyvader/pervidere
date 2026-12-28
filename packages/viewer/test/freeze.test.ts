import { expect, test } from "bun:test";
import type { GraphNode } from "@pervidere/schema";
import { nodesOfFile } from "../src/graph/byFile.ts";
import { countNodes, hiddenHere } from "../src/graph/packages.ts";
import { freezeLine } from "../src/lib/freezeLog.ts";

const node = (id: string, filePath: string, kind = "component") => ({ id, name: id, kind, filePath }) as unknown as GraphNode;

test("what store selectors ask of a snapshot walks its elements once, however often they ask", () => {
  let walks = 0;
  const nodes = new Proxy({ a: node("a", "src/a.ts"), b: node("b", "src/a.ts"), lib: node("lib", "react-dom/client", "external") } as Record<string, GraphNode>, {
    ownKeys: (t) => (walks++, Reflect.ownKeys(t)),
  });
  for (let i = 0; i < 50; i++) {
    expect(hiddenHere(nodes, ["react-dom", "vue"])).toBe(1);
    expect(countNodes(nodes)).toBe(3);
    expect(nodesOfFile(nodes, "src/a.ts").map((n) => n.id)).toEqual(["a", "b"]);
  }
  expect(walks).toBe(3);
  expect(hiddenHere(undefined, ["react"])).toBe(0);
  expect(countNodes(undefined)).toBe(0);
});

test("a freeze is told in one line, the longest work first; a frame that only waited isn't one", () => {
  expect(freezeLine({ duration: 2100.4, blockingDuration: 2000, scripts: [{ duration: 300, invoker: "Response.json.then" }, { duration: 1700, sourceFunctionName: "setSnapshot" }] }, "not reading, 12 files")).toBe("2100 ms, not reading, 12 files: setSnapshot 1700 ms, Response.json.then 300 ms");
  expect(freezeLine({ duration: 5000, blockingDuration: 20 }, "x")).toBeUndefined();
});
