import { describe, expect, test } from "bun:test";
import type { RunSummary } from "@pervidere/schema";
import type { MenuEntry } from "@pervidere/design-system";
import { onScreen, runWords, scriptLinkFile, portTaken, runFor, scriptPort, useScripts, type RunView } from "../src/lib/scripts.ts";
import { linkPieces } from "../src/lib/testsView.ts";
import { scriptRowMenu } from "../src/components/scripts/scriptsMenu.tsx";
import { isClearKey, runLogMenu } from "../src/components/scripts/runLogMenu.tsx";

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));
const noop = () => {};
const acts = { show: noop, run: noop, restart: noop, stop: noop, dismiss: noop, clearLog: noop, openPackageJson: noop };

const summary = (s: Partial<RunSummary>): RunSummary => ({ id: "r", dir: "/p", script: "dev", command: "vite", status: "running", exitCode: null, startedAt: 0, endedAt: 1000, url: null, ...s });
const view = (s: Partial<RunSummary>, log = ""): RunView => ({ summary: summary(s), log, next: 0 });

describe("scripts", () => {
  test("a run ended by a signal says so", () => {
    expect(runWords(summary({ status: "failed", exitCode: 0, signal: "SIGTERM" }))).toBe("failed · SIGTERM · 1s");
    expect(runWords(summary({ status: "failed", exitCode: 3 }))).toBe("failed · exit 3 · 1s");
  });
  test("a script's own screen shows once it asked something, unless it was put away", () => {
    expect(onScreen(view({ terminal: true }), {})).toBe(false);
    expect(onScreen(view({ terminal: true, asked: true }), {})).toBe(true);
    expect(onScreen(view({ terminal: true, asked: true }), { r: false })).toBe(false);
    expect(onScreen(view({ terminal: true }), { r: true })).toBe(true);
    expect(onScreen(view({ asked: true }), { r: true })).toBe(false);
    expect(runWords(summary({ asks: true }))).toBe("waiting for your answer");
  });
  test("the port a script serves on: its address, a port-in-use error, its command", () => {
    expect(scriptPort("vite", view({ url: "http://localhost:5173/" }))).toBe(5173);
    expect(scriptPort("vite", view({ status: "failed" }, "error when starting dev server:\nError: Port 5173 is in use"))).toBe(5173);
    expect(scriptPort("node server.js", view({ status: "failed" }, "Error: listen EADDRINUSE: address already in use :::3000"))).toBe(3000);
    expect(scriptPort("next dev -p 3001")).toBe(3001);
    expect(scriptPort("vite --port 5199 --strictPort")).toBe(5199);
    expect(scriptPort("PORT=8080 node server.js")).toBe(8080);
    expect(scriptPort("tsc -w")).toBeUndefined();
  });
  test("LOOK-R34 how long it runs, and the port it couldn't have", () => {
    const at = (secs: number) => runFor(summary({ startedAt: 1_000_000 }), 1_000_000 + secs * 1000);
    expect([at(0), at(42), at(59 * 60 + 59), at(2 * 3600 + 59 * 60 + 59)]).toEqual(["1 s", "42 s", "59 min", "2 h 59 min"]);
    expect([portTaken("Error: Port 5173 is in use"), portTaken("listening on port 5173")]).toEqual([5173, undefined]);
  });
  test("Clear output empties the shown output but keeps reading from where it was", () => {
    useScripts.setState({ runs: { dev: { summary: summary({ id: "r1" }), log: "a\nb\n", next: 7 } } });
    useScripts.getState().clearLog("dev");
    expect(useScripts.getState().runs.dev).toMatchObject({ log: "", next: 7 });
    expect(useScripts.getState().runs.dev!.summary.status).toBe("running");
  });
  test("a script row's menu: navigate · run · copy · clear and dismiss last", () => {
    expect(labels(scriptRowMenu("dev", { command: "vite", install: false }, acts))).toEqual(["Show output", "|", "Run", "Run with the debugger", "|", "Copy command", "Open package.json"]);
    expect(labels(scriptRowMenu("dev", { command: "vite", install: false, run: view({ status: "running", url: "http://localhost:5173/" }, "x") }, acts))).toEqual([
      "Show output", "|", "Restart", "Restart with the debugger", "Stop", "|", "Copy command", "Copy URL", "Open package.json", "|", "Clear output",
    ]);
    const done = scriptRowMenu("dev", { command: "vite", install: false, run: view({ status: "exited" }) }, acts);
    expect(labels(done).slice(-3)).toEqual(["|", "Clear output", "Dismiss this run"]);
    // a port it couldn't have
    expect(labels(scriptRowMenu("dev", { command: "vite", install: false, port: 5173, run: view({ status: "failed" }, "Port 5173 is in use") }, { ...acts, freePort: noop }))).toContain("Free port 5173…");
    // nothing to clear: there but off
    expect(done.find((e) => e.type === "item" && e.value === "clear")).toMatchObject({ disabled: true });
  });
  test("the output's menu: the link, the selection, copy, Clear output last", () => {
    const base = { selection: "", log: "x", selectAll: noop };
    expect(labels(runLogMenu(base))).toEqual(["Copy all output", "Select all"]);
    expect(labels(runLogMenu({ ...base, onClear: noop, onLink: noop, at: { file: "src/a.ts", line: 3 } }))).toEqual(["Open at line", "Copy path:line", "|", "Copy all output", "Select all", "|", "Clear output"]);
    expect(runLogMenu({ ...base, log: "", onClear: noop }).find((e) => e.type === "item" && e.value === "clear")).toMatchObject({ disabled: true });
  });
  test("⌃L clears; not with ⌘, ⌥ or ⇧", () => {
    const k = (o: object) => ({ code: "KeyL", ctrlKey: true, shiftKey: false, metaKey: false, altKey: false, ...o });
    expect(isClearKey(k({}))).toBe(true);
    expect(isClearKey(k({ shiftKey: true }))).toBe(false);
    expect(isClearKey(k({ metaKey: true }))).toBe(false);
    expect(isClearKey(k({ ctrlKey: false }))).toBe(false);
  });
  test("file links in a dev server's output: Next route folders, absolute, webpack-internal, not node: internals", () => {
    const files = (t: string) => linkPieces(t).flatMap((p) => ("file" in p ? [[p.file, p.line, p.col]] : []));
    expect(files("    at Page (src/app/[appBasePath]/[locale]/(authorized)/reservations/(list)/page.tsx:31:55)")).toEqual([["src/app/[appBasePath]/[locale]/(authorized)/reservations/(list)/page.tsx", 31, 55]]);
    expect(files("    at X (/Users/me/app/apps/web/.next/dev/server/chunks/ssr/_1t._.js:18450:15)")).toEqual([["/Users/me/app/apps/web/.next/dev/server/chunks/ssr/_1t._.js", 18450, 15]]);
    expect(files("at webpack-internal:///(rsc)/./src/x.tsx:12:3")).toEqual([["src/x.tsx", 12, 3]]);
    expect(files("    at parseJSONFromBytes (node:internal/deps/undici/undici:4394:19)")).toEqual([]);
    expect(files(" GET /user 200 in 1235ms (next.js: 43ms, proxy.ts: 626ms)")).toEqual([]);
  });
  test("a link's file: relative to the script's folder, absolute only inside the project", () => {
    expect(scriptLinkFile("src/a.ts", "/r/apps/web", "/r")).toBe("apps/web/src/a.ts");
    expect(scriptLinkFile("./src/a.ts", "/r", "/r/")).toBe("src/a.ts");
    expect(scriptLinkFile("/r/apps/web/.next/x.js", "/r/apps/web", "/r")).toBe("apps/web/.next/x.js");
    expect(scriptLinkFile("/elsewhere/x.js", "/r", "/r")).toBeUndefined();
    expect(scriptLinkFile("../other/x.js", "/r", "/r")).toBeUndefined();
  });
});
