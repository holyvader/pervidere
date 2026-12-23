import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { RunSummary, SetupInfo, Snapshot } from "@pervidere/schema";
import { fileRowEntries, opensEntries, stepEntries, ticketEntries, welcomeTabEntries } from "../src/components/welcome/welcomeMenus.tsx";
import { busiestRoute } from "../src/lib/fileViews.ts";
import { newsFirst, opensLabel, opensWelcome, welcomeIn, welcomeOpensOf } from "../src/lib/welcome.ts";
import { doAllLabel, INSTALL, stepsOf } from "../src/lib/welcomeSteps.ts";

/* The Welcome tab: when it opens, its steps, and its right-click menus. */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const noop = () => {};
const run = (script: string, over: Partial<RunSummary>) => ({ summary: { id: "1", dir: "/w", script, command: "", status: "running" as const, exitCode: null, startedAt: 0, endedAt: null, url: null, ...over }, log: "", next: 0 });
const SETUP: SetupInfo & { readAt: number } = {
  dir: "/w",
  kind: "worktree",
  stack: [],
  install: { command: "pnpm install", done: false },
  env: { from: "main", files: [".env.local"], done: false },
  dev: { script: "dev", command: "pnpm dev" },
  readAt: 100,
};
const states = (steps: ReturnType<typeof stepsOf>) => steps.map((s) => s.state).join(" ");

describe("when it opens", () => {
  test("new checkouts only, unless every project or never", () => {
    expect(opensWelcome("new", true, false)).toBe(true);
    expect(opensWelcome("new", false, false)).toBe(false);
    expect(opensWelcome("every", false, false)).toBe(true);
    expect(opensWelcome("every", false, true)).toBe(false);
    expect(opensWelcome("never", true, false)).toBe(false);
  });
  test("behind a file it stays a tab; with no file it is what shows", () => {
    expect(welcomeIn({}, "/w", undefined)).toEqual({ open: false, shown: false });
    expect(welcomeIn({ "/w": { shown: false } }, "/w", "a.ts")).toEqual({ open: true, shown: false });
    expect(welcomeIn({ "/w": { shown: false } }, "/w", undefined)).toEqual({ open: true, shown: true });
    expect(welcomeIn({ "/w": { shown: true } }, "/other", "a.ts").open).toBe(false);
  });
});

describe("what's new", () => {
  test("comes first after an update, or when asked for; a new checkout keeps its setup first", () => {
    expect(newsFirst({ fresh: true }, "/w", false)).toBe(true);
    expect(newsFirst({ fresh: true }, "/w", true)).toBe(false);
    expect(newsFirst({ fresh: false, asked: "/w" }, "/w", true)).toBe(true);
    expect(newsFirst({ fresh: false, asked: "/w" }, "/other", false)).toBe(false);
    expect(newsFirst({ fresh: false }, "/w", false)).toBe(false);
  });
  test("the footer says what opens the tab", () => {
    expect([opensLabel(welcomeOpensOf("new", true)), opensLabel(welcomeOpensOf("new", false)), opensLabel(welcomeOpensOf("never", true)), opensLabel(welcomeOpensOf("never", false)), opensLabel(welcomeOpensOf("every", true))]).toEqual(["For new checkouts, after updates", "For new checkouts", "After the app updates", "Only when you ask", "Every time, after updates"]);
    expect(labels(opensEntries(welcomeOpensOf("new", true)))).toEqual(["For new checkouts", "After the app updates", "Every time a project opens", "|", "Welcome settings…"]);
  });
});

describe("steps", () => {
  test("a new worktree: three to do", () => {
    const s = stepsOf(SETUP, {});
    expect(s.map((x) => x.title)).toEqual(["Install packages", "Copy .env.local", "Start the dev server"]);
    expect(s.map((x) => x.detail)).toEqual(["no node_modules here yet", "The main checkout has it, this worktree does not", "then opens the Live preview"]);
    expect(doAllLabel(s)).toBe("Do all three");
  });
  test("an install that just ended is done before the folder is read again; an older one isn't", () => {
    const ended = (endedAt: number) => stepsOf(SETUP, { [INSTALL]: run(INSTALL, { status: "exited", startedAt: endedAt - 14_000, endedAt }) })[0]!;
    expect(ended(200)).toMatchObject({ state: "done", detail: "Installed in 14 s" });
    expect(ended(50).state).toBe("todo");
  });
  test("running, failed, up and skipped", () => {
    expect(states(stepsOf(SETUP, { [INSTALL]: run(INSTALL, {}), dev: run("dev", {}) }, { copying: true }))).toBe("running running running");
    expect(states(stepsOf(SETUP, { [INSTALL]: run(INSTALL, { status: "failed", endedAt: 1 }), dev: run("dev", { url: "http://localhost:3000/" }) }, { error: "no" }))).toBe("failed failed done");
    expect(stepsOf(SETUP, { dev: run("dev", { url: "http://127.0.0.1:3000/" }) })[2]!.detail).toBe("Running at localhost:3000");
    // a dev server you stopped isn't a failure
    expect(stepsOf(SETUP, { dev: run("dev", { status: "stopped", endedAt: 1 }) })[2]!.state).toBe("todo");
    const skipped = stepsOf(SETUP, {}, undefined, ["env"]);
    expect(states(skipped)).toBe("todo skipped todo");
    expect(doAllLabel(skipped)).toBe("Do the other two");
  });
  test("an example file; nothing that doesn't apply", () => {
    const s = stepsOf({ ...SETUP, install: undefined, dev: undefined, env: { from: "example", files: [".env.local"], example: ".env.example", done: false } }, {});
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ title: "Create .env.local", action: "Create", detail: "Copied from .env.example, opened for your values" });
    expect(doAllLabel(s)).toBeUndefined();
  });
});

test("the busiest route", () => {
  const comp = (id: string, moduleId: string) => ({ id, kind: "component", name: id, moduleId, filePath: moduleId });
  const route = (url: string, page: string) => ({ id: `r:${url}`, kind: "route", name: url, filePath: "", route: { url, kind: "page", files: { page } } });
  const mod = (id: string) => ({ id, kind: "module", name: id, filePath: id });
  const s = {
    nodes: Object.fromEntries([route("/", "a.tsx"), route("/checkout", "b.tsx"), mod("a.tsx"), mod("b.tsx"), comp("A", "a.tsx"), comp("B", "b.tsx"), comp("C", "c.tsx"), comp("D", "d.tsx")].map((n) => [n.id, n])),
    edges: [["A", "C"], ["B", "C"], ["C", "D"], ["D", "C"], ["B", "D"], ["B", "A"]].map(([from, to]) => ({ from, to, kind: "renders" })),
  } as unknown as Snapshot;
  expect(busiestRoute(s)).toEqual({ id: "r:/checkout", url: "/checkout", file: "b.tsx" });
});

describe("right-click menus", () => {
  test("the tab and the page", () => {
    expect(labels(welcomeTabEntries({ opens: { new: true, update: true, every: false }, files: 0, check: noop }))).toEqual(["Check again what is missing", "|", "Open this tab", "Welcome settings…", "|", "Close", "Close others", "Close all"]);
  });
  test("a step", () => {
    const o = { run: noop, output: noop, skip: noop };
    const [install, env] = stepsOf(SETUP, {});
    expect(labels(stepEntries(install!, o))).toEqual(["Install", "Run in the Terminal", "Show its output", "Skip this step", "|", "Copy the command"]);
    expect(labels(stepEntries(env!, o))).toEqual(["Copy", "Skip this step"]);
    expect(labels(stepEntries({ ...env!, state: "skipped" }, o))).toEqual(["Copy", "Don't skip this step"]);
  });
  test("a file; Ask Claude only with an assistant on", () => {
    expect(labels(fileRowEntries("README.md", undefined, noop, true)).filter((l) => l !== "Reveal in Finder")).toEqual(["Open", "Open to the side", "|", "Copy", "|", "Ask Claude about this file"]);
    expect(labels(fileRowEntries("README.md", undefined, noop, false))).not.toContain("Ask Claude about this file");
  });
  test("the ticket; its link only when it's the tracker's own", () => {
    const issue = { plugin: "jira", view: "issues", row: "7", kicker: "ACME-7", title: "Fix login" };
    expect(labels(ticketEntries(issue, { url: "https://acme.test/ACME-7", open: noop, browser: noop, plan: noop, attach: noop, detach: noop }))).toEqual(["Open the ticket", "Open in the browser", "|", "Change ticket…", "Detach ticket", "|", "Copy the link", "Copy ACME-7", "|", "Ask Claude for a plan"]);
    expect(labels(ticketEntries(issue, { open: noop, browser: noop, attach: noop, detach: noop }))).toEqual(["Open the ticket", "|", "Change ticket…", "Detach ticket", "|", "Copy ACME-7"]);
  });
});
