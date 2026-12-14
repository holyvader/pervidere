import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/* Code review N7: the plugin views follow the motion rule (no bare durations) and use DS tokens, not inline Chakra variables. */
const dir = join(import.meta.dir, "../src/components/plugins");

describe("plugin views' styles (code review N7)", () => {
  test("transitions and animations use the motion variables, never a bare NNNms", () => {
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".css"))) {
      const bare = [...readFileSync(join(dir, f), "utf8").matchAll(/(?:transition|animation)[^;{}]*?\b\d+(?:\.\d+)?m?s\b/g)].map((m) => m[0]);
      expect([f, bare]).toEqual([f, []]);
    }
  });
  test("no inline styles with Chakra's CSS variables in the plugin components", () => {
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".tsx"))) {
      const inline = readFileSync(join(dir, f), "utf8").match(/style=\{\{[^}]*var\(--chakra-[^}]*\}\}/g) ?? [];
      expect([f, inline]).toEqual([f, []]);
    }
  });
});
