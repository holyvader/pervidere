import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { historyFile, parseHistory, readHistory, writeHistory } from "../src/agentHistory.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "pv-history-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const conv = (id: string, text = "hi") => ({ id, startedAt: "2026-11-29T10:00:00.000Z", title: text, items: [{ kind: "user", text }] });

describe("conversations kept with the project", () => {
  test("one file per project; read back as written; none yet: empty", () => {
    const dir = join(root, "agent-history");
    const a = join(root, "a");
    const b = join(root, "b");
    mkdirSync(a);
    mkdirSync(b);
    expect(readHistory(dir, a)).toEqual({ past: [] });
    writeHistory(dir, a, { current: conv("c1"), past: [conv("p1", "older")] });
    expect(readHistory(dir, a)).toEqual({ current: conv("c1"), past: [conv("p1", "older")] });
    expect(readHistory(dir, b)).toEqual({ past: [] });
    expect(historyFile(dir, a)).not.toBe(historyFile(dir, b));
    expect(existsSync(`${historyFile(dir, a)}.tmp`)).toBe(false);
  });
  test("what the page sends is checked: shape, and at most 50 past ones", () => {
    expect(parseHistory({ past: "x" })).toHaveProperty("error");
    expect(parseHistory({ current: { id: 1 }, past: [] })).toHaveProperty("error");
    const many = Array.from({ length: 70 }, (_, i) => conv(`p${i}`));
    const ok = parseHistory({ current: conv("c"), past: many });
    expect("error" in ok ? 0 : ok.past.length).toBe(50);
  });
});
