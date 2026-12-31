import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { themeDraftRequest, themePrompt } from "../src/themeDraft.ts";

const colours = ["background: Panels (Interface, required)"];
const ask = (body: unknown, method = "POST", type = "application/json") => themeDraftRequest(method, type, body);

describe("asking for a theme", () => {
  const was = process.env.PERVIDERE_FAKE_AGENT;
  beforeAll(() => void (process.env.PERVIDERE_FAKE_AGENT = "1"));
  afterAll(() => void (was === undefined ? delete process.env.PERVIDERE_FAKE_AGENT : (process.env.PERVIDERE_FAKE_AGENT = was)));

  test("IDE-209 each assistant is asked the same way, with no project named", async () => {
    for (const engine of ["claude", "codex", "gemini"]) {
      const r = await ask({ ask: "Library", engine, colours });
      expect(r.status).toBe(200);
      expect(JSON.parse((r.body as { text: string }).text).label).toBe("Library");
    }
  });

  test("a request that isn't one is refused before anyone is asked", async () => {
    expect((await ask({}, "GET")).status).toBe(405);
    expect((await ask({}, "POST", "text/plain")).status).toBe(415);
    for (const bad of [undefined, {}, { ask: " ", engine: "claude", colours }, { ask: "a".repeat(2001), engine: "claude", colours }, { ask: "a", engine: "other", colours }, { ask: "a", engine: "claude", colours: [] }, { ask: "a", engine: "claude", colours, model: "--x y" }, { ask: "a", engine: "claude", colours, theme: "x" }, { ask: "a", engine: "claude", colours, again: { text: 1 } }])
      expect((await ask(bad)).status).toBe(400);
  });
});

test("the words sent hold the colours, the theme to change and what was wrong", () => {
  const p = themePrompt({ ask: "less yellow", colours, theme: { label: "Mine" }, again: { text: "no", problems: ["it is prose"] } });
  for (const s of [colours[0]!, '"Mine"', "less yellow", "it is prose"]) expect(p).toContain(s);
});

test("IDE-210 it is asked in an empty folder of its own, never in the project", () => {
  const src = readFileSync(join(import.meta.dir, "../src/themeDraft.ts"), "utf8");
  expect(src).toContain('mkdtempSync(join(tmpdir(), "pv-theme-"))');
  expect(src).not.toMatch(/reads:|body\.(path|root)/);
});
