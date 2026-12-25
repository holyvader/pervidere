import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { consoleFormat, plainConsoleText, safeConsoleCss } from "../src/lib/consoleFormat.ts";
import { filterEvents, logCounts, maskSecrets, parseLog, parseJsonLine, shortPath, type ErrorEvent, type JsonEvent, type RequestEvent } from "../src/lib/logParse.ts";
import { logEventMenu } from "../src/components/output/logMenu.tsx";
import { NEXT_DEV_OUTPUT } from "./fixtures/nextDevOutput.ts";

/* Script output design A: the line parser, the filter, console.log's format string and the event menu (CLAUDE.md). */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));

describe("parseLog on a Next dev server's output", () => {
  const events = parseLog(NEXT_DEV_OUTPUT, { group: true });
  test("JSON logs, a request with fetches, the [browser] error twice as one, the rest as text", () => {
    expect(events.map((e) => `${e.kind}:${e.level}:${e.count}`)).toEqual(["json:error:1", "json:error:1", "request:info:1", "error:error:2", "text:info:1"]);
  });
  test("an ECS line: level, time, message, error type and message, its stack, the other fields flattened", () => {
    const j = events[0] as JsonEvent;
    expect(j).toMatchObject({ message: "[CustomerAccountApiService] Failed to fetch bookings", errorType: "SyntaxError" });
    expect(j.errorMessage).toContain("is not valid JSON");
    expect(j.frames.map((f) => f.internal)).toEqual([false, true, true, true, true]);
    expect(j.fields).toContainEqual(["tenant.id", "shop-pl"]);
    expect(j.fields).toContainEqual(["trace.id", null]);
    expect(j.fields).toContainEqual(["ecs.version", "8.10.0"]);
  });
  test("its time is this computer's, whatever its zone", () => {
    const zone = process.env.TZ;
    try {
      const at = (tz: string) => ((process.env.TZ = tz), (parseLog(NEXT_DEV_OUTPUT)[0] as JsonEvent).time);
      expect([at("UTC"), at("Europe/Warsaw"), at("America/New_York")]).toEqual(["08:58:19.260", "09:58:19.260", "03:58:19.260"]);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
  test("a Next request: status, time, the timing split, each fetch with its cache reason", () => {
    const r = events[2] as RequestEvent;
    expect(r).toMatchObject({ method: "GET", path: "/user/reservations", status: 200, ms: 1235 });
    expect(r.timing).toEqual([{ label: "next.js", ms: 43 }, { label: "proxy.ts", ms: 626 }, { label: "application-code", ms: 566 }]);
    expect(r.children.map((c) => [c.status, c.reason ?? ""])).toEqual([[200, ""], [200, "cache: no-store"], [503, "auto no cache"]]);
  });
  test("a [browser] error: app frames, the code frame with its marked line and caret, where it was reported", () => {
    const e = events[3] as ErrorEvent;
    expect(e).toMatchObject({ browser: true, errorType: "ResponseError", message: "Response returned an error code" });
    expect(e.frames[0]).toMatchObject({ fn: "BookingsApi.request", file: "src/services/CustomerAccountApiService/generated/runtime.ts", line: 140, col: 15, app: true });
    expect(e.frames[3]!.file).toBe("src/app/[appBasePath]/[locale]/(authorized)/reservations/(list)/page.tsx");
    expect(e.codeFrame!.lines.find((l) => l.mark)!.n).toBe(140);
    expect(e.codeFrame!.caret).toBe(14);
    expect(e.codeFrame!.lines.at(-1)!.text).not.toContain("useReportError");
    expect(e.reportedAt).toEqual({ file: "src/components/molecules/ErrorPage/useReportError.ts", line: 10, col: 13 });
  });
  test("without grouping, each error is its own event", () => {
    expect(parseLog(NEXT_DEV_OUTPUT).filter((e) => e.kind === "error")).toHaveLength(2);
  });
  test("bundle frames aren't the app's; node: frames are internal", () => {
    const j = events[1] as JsonEvent;
    expect(j.frames.map((f) => [f.app, f.internal])).toEqual([[false, false], [false, true], [false, false]]);
  });
});

describe("structured lines", () => {
  test("pino numbers and msg; bunyan / winston words; a JSON value that isn't a log stays text", () => {
    expect(parseJsonLine('{"level":50,"time":1766048299260,"msg":"boom","err":{"type":"Error","message":"x","stack":"Error: x\\n    at f (src/a.ts:1:2)"}}')).toMatchObject({ level: "error", message: "boom", errorType: "Error", frames: [{ file: "src/a.ts", line: 1, app: true }] });
    expect(parseJsonLine('{"level":"warn","message":"slow"}')?.level).toBe("warn");
    expect(parseJsonLine('{"a":1}')).toBeUndefined();
    expect(parseLog('{"a":1}\n[1,2]')[0]!.kind).toBe("text");
  });
  test("plain lines take their level from ⨯ / ⚠ / Error:", () => {
    expect(parseLog(" ⨯ Error: nope\n ⚠ slow\nready").map((e) => e.level)).toEqual(["error", "warn", "info"]);
  });
  test("a stack with no header line still reads as one", () => {
    const [e] = parseLog("    at f (src/a.ts:1:2)\n    at g (src/b.ts:3:4)") as ErrorEvent[];
    expect(e!.message).toBe("Stack trace");
    expect(e!.frames).toHaveLength(2);
  });
});

describe("the filter and the chips", () => {
  const events = parseLog(NEXT_DEV_OUTPUT, { group: true });
  test("counts: errors (repeats counted), requests, browser", () => {
    expect(logCounts(events)).toEqual({ errors: 4, warnings: 0, requests: 1, browser: 2 });
  });
  test("words, key:value on JSON fields, status:5xx on a request's fetches, -word, chips, hidden", () => {
    expect(filterEvents(events, "header", "all")).toHaveLength(1);
    expect(filterEvents(events, "tenant:shop-pl", "all")).toHaveLength(2);
    expect(filterEvents(events, "tenant.id:other", "all")).toHaveLength(0);
    expect(filterEvents(events, "status:5xx", "all").map((e) => e.kind)).toEqual(["request"]);
    expect(filterEvents(events, "status:404", "all")).toHaveLength(0);
    expect(filterEvents(events, "-SyntaxError", "errors").map((e) => e.kind)).toEqual(["json", "error"]);
    expect(filterEvents(events, "", "browser")).toHaveLength(1);
    expect(filterEvents(events, "", "requests")).toHaveLength(1);
  });
  test("secrets in URLs are masked on screen; paths shortened", () => {
    expect(maskSecrets("POST https://x.test/v1/a?key=AIzaSECRET&b=1 200")).toBe("POST https://x.test/v1/a?key=•••&b=1 200");
    expect(maskSecrets("?access_token=abc#x")).toBe("?access_token=•••#x");
    expect(shortPath("/r/apps/web/.next/dev/server/chunks/ssr/_1t._.js", "/r")).toBe("…/_1t._.js");
    expect(shortPath("src/services/CustomerAccountApiService/generated/runtime.ts")).toBe("…/generated/runtime.ts");
    expect(shortPath("src/a.ts")).toBe("src/a.ts");
  });
});

describe("console.log's format string", () => {
  const S = (v: string) => ({ t: "string" as const, v });
  test("%c styles the text after it (the STOP! banner), capped and filtered", () => {
    const segs = consoleFormat([S("%cSTOP!"), S("color:red;font-size:48px;font-weight:bold;")]);
    expect(segs).toEqual([{ text: "STOP!", style: { color: "red", fontSize: "32px", fontWeight: "bold" } }]);
    expect(plainConsoleText(segs)).toBeUndefined();
  });
  test("nothing that loads or escapes: url(), var(), unknown properties", () => {
    expect(safeConsoleCss("background:url(https://x.test/a.png);position:fixed;color:blue")).toEqual({ color: "blue" });
    expect(safeConsoleCss("padding: 40px 2px")).toEqual({ padding: "12px 2px" });
    expect(safeConsoleCss("font-size: abc")).toBeUndefined();
  });
  test("%s %d %i %f %o %%, missing arguments, the rest a space apart", () => {
    expect(consoleFormat([S("a %s b %d c %i %f 100%%"), S("x"), { t: "number", v: 3.7 }, S("42px"), { t: "number", v: 1.5 }])).toEqual([{ text: "a x b 3 c 42 1.5 100%" }]);
    expect(consoleFormat([S("%o!"), { t: "number", v: 1 }])).toEqual([{ value: { t: "number", v: 1 } }, { text: "!" }]);
    expect(consoleFormat([S("left %s")])).toEqual([{ text: "left %s" }]);
    expect(plainConsoleText(consoleFormat([S("one"), S("two")]))).toBe("one two");
    expect(consoleFormat([S("n ="), { t: "number", v: 2 }])).toEqual([{ text: "n =" }, { text: " " }, { value: { t: "number", v: 2 } }]);
  });
});

describe("an output event's menu", () => {
  const events = parseLog(NEXT_DEV_OUTPUT, { group: true });
  const noop = () => {};
  const acts = { open: noop, toggle: noop, filterBy: noop, hideLike: noop, showRaw: noop, clear: noop, noClaude: false };
  test("navigate · filter/hide · copy, Show in Raw · Ask Claude · Clear output last", () => {
    expect(labels(logEventMenu(events[3]!, acts))).toEqual(["Open first app frame", "Expand", "|", "Hide lines like this", "|", "Copy", "Show in Raw", "|", "Ask Claude about this error", "|", "Clear output"]);
  });
  test("a field chip adds Filter by; JSON has Copy ▸ JSON and Stack; text has no Expand", () => {
    const m = logEventMenu(events[0]!, { ...acts, field: ["tenant.id", "shop-pl"], expanded: true });
    expect(labels(m)).toContain("Filter by tenant.id = shop-pl");
    expect(labels(m)).toContain("Collapse");
    const copy = m.find((e) => e.type === "submenu" && e.value === "copy");
    expect(copy && copy.type === "submenu" ? labels(copy.entries) : []).toEqual(["Message", "JSON", "Stack", "Raw text"]);
    expect(labels(logEventMenu(events[4]!, acts))).not.toContain("Expand");
    expect(labels(logEventMenu(events[4]!, acts))).toContain("Ask Claude about this line");
  });
});
